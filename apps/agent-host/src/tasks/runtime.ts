import { withLocalInferenceSlot } from "./local-inference-queue.js";
import { adaptiveTurnId } from "./adaptive-reply-preview.js";
import { acceptsEmployerOpenAIModel, requestEmployerOpenAI } from "./employer-openai.js";
import type { EmployerConnection } from "./employer-connection.js";
import { readChatResources } from "./local-resource-policy.js";
import { resolveLocalTokenCounter } from "./local-token-counter.js";
import { localOllamaNativeOrigin, readOllamaChatWindow, sendOllamaBudgetedChat } from "./local-chat-runtime.js";
import { createLocalOllamaClient } from "../privacy/local-ollama.js";
import { createHash, randomUUID } from "node:crypto";
import { ollamaGrammarSchema } from "../kernel/local-canvas-wire.js";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { ChatOpenAI } from "@langchain/openai";
import OpenAI from "openai";
import { careerRuntimeBinding, parseNativeRuntimeSlot, resolveAntigravityModelSlug, supportsEmployerDiscoveryRuntime, type AgentMessageReasoningEffort, type FreeChatTask, type CareerTask, type ResumeCandidateSource } from "@better-me/agent-contracts";
import { localDecisionBudget, LocalPracticeBudgetSchema, LocalJdBudgetSchema, LocalChatAnalysisSchema, LocalDecisionBudgetSchema, careerTaskProtocol, careerProtocolInstructions, modelOutputIncomplete, modelOutputText, RejectedTaskModelOutput, type CareerTaskModelOutput, type CareerTaskModelPhase, type CareerTaskReasoner } from "../kernel/model-protocol.js";
import { resolvedSourceFreeNativeCapability } from "../kernel/source-free-native-capability.js";
import { FREE_CHAT_STREAM_LAYOUT_NOTE, mergeNativeSystemMessages } from "../kernel/native-chat-messages.js";
import { buildModel, configuredModelRequestEffort, DeepSeekApiError, streamConfiguredTaskReply } from "../model.js";
import { replyDraftObserver } from "./task-reply-stream.js";
import {CareerTaskError} from "./evidence.js";
import type { UnderstandingRuntime } from "../understanding/http.js";
import type { NativeAccountTools, NativeLease } from "../native-tools/service.js";
import { NativeToolError } from "../native-tools/process.js";
import {isSourceFreeReplyCandidate} from "../kernel/presentation-coverage.js";
import {recordNativeLocalDispatch,nativeFailureCode,preserveNativeFailureReceipt,preserveNativeProtocolIssueReceipt} from "../native-tools/dispatch-observation.js";
import { NativeTaskAdapters } from "../native-tools/task-adapters.js";
import type { ProjectContextBudget } from "../kernel/project-context-compiler.js";
import type { AgentRouting } from "../routing/service.js";
import type { ChatGptPlanService } from "../chatgpt/service.js";
import { ChatGptError } from "../chatgpt/errors.js";
import type { AntigravityAcpService } from "../antigravity/service.js";
import { AntigravityAcpError } from "../antigravity/client.js";
import type { TaskExecutionStreamHub } from "./execution-stream.js";
import { providerTokenCounts, type ModelUsageEntry, type ModelUsageMeter, type ProviderTokenUsage } from "./usage-meter.js";
import { providerObservation, recordProviderObservation, type NativeDispatchReceipt } from "./provider-observation.js";
import { isLoopbackHost } from "../privacy/http-cloud.js";
import { assertRuntimeAllowedForGrants, verifyRuntimeLocalExecution, type LocalOllamaVerifier } from "../sources/egress-policy.js";
import type { UnderstandingGrant } from "@better-me/agent-contracts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Only fixed transport categories and numeric HTTP status may cross the
 * boundary. SDK Error subclasses do not reliably set Error.name. Inspect a
 * short, acyclic causal chain without serializing any provider messages. */
function classifyModelProviderError(error: unknown): CareerTaskError | undefined {
  const chain: Array<{status?:unknown;statusCode?:unknown;name?:unknown;code?:unknown;cause?:unknown}>=[];
  const seen=new Set<object>();
  let current=error;
  while(current&&typeof current==="object"&&chain.length<5&&!seen.has(current)){
    seen.add(current);
    const record=current as typeof chain[number];
    chain.push(record);
    current=record.cause;
  }
  for(const record of chain){
    const rawStatus=typeof record.status==="number"?record.status:record.statusCode;
    if(typeof rawStatus==="number"&&Number.isInteger(rawStatus)&&rawStatus>=400&&rawStatus<=599){
      return new CareerTaskError(`model_provider_${rawStatus}`,rawStatus);
    }
  }
  const timeoutCodes=["ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_BODY_TIMEOUT"];
  const networkCodes=["ECONNREFUSED","ENOTFOUND","EAI_AGAIN","ECONNRESET","EHOSTUNREACH","ENETUNREACH","UND_ERR_SOCKET","EPIPE"];
  if(chain.some(record=>record instanceof OpenAI.APIConnectionTimeoutError||
    record.name==="APIConnectionTimeoutError"||record.name==="TimeoutError"||
    typeof record.code==="string"&&timeoutCodes.includes(record.code))){
    return new CareerTaskError("model_provider_timeout",504);
  }
  if(chain.some(record=>record instanceof OpenAI.APIConnectionError||record.name==="APIConnectionError"||
    typeof record.code==="string"&&networkCodes.includes(record.code))){
    return new CareerTaskError("model_provider_network",502);
  }
  return undefined;
}

function normalizeProviderDispatchError(error:unknown):CareerTaskError {
  if(error instanceof CareerTaskError)return error;
  if(error instanceof NativeToolError)return new CareerTaskError(error.code,error.status);
  if(error instanceof DeepSeekApiError)return new CareerTaskError(`model_provider_${error.status}`,error.status);
  return classifyModelProviderError(error)??new CareerTaskError("model_provider_unclassified",502);
}

/** One task, one explicitly chosen runtime. SDK retries and routing fallbacks are
 * disabled: every subsequent dispatch must pass the task's own budget gate. */
/** Local source-free ordinary chat defaults to direct output. Other runtimes opt in. */
export function nativeChatMessagesEnabled(location: "local" | "cloud" | "unknown", flag: string | undefined, admittedDirect: boolean) {
  return flag === "1" || (flag !== "0" && location === "local" && admittedDirect);
}

export function directFreeChatEnabled(location: "local" | "cloud" | "unknown", flag: string | undefined) {
  return flag === "1" || (flag !== "0" && location === "local");
}

export function createCareerTaskRuntimeResolver(deps: {
  employerOpenAI?: EmployerConnection;
  nativeTools: NativeAccountTools; routing: AgentRouting; scan: () => Promise<void>;
  chatGpt?: ChatGptPlanService;
  antigravity?: AntigravityAcpService;
  executionStreams?: TaskExecutionStreamHub;
  usage?: ModelUsageMeter;
  projectContextBudget?: ProjectContextBudget;
  /** Live local Ollama daemon verifier for private source `local_only` egress enforcement. */
  verifyLocalOllama?: LocalOllamaVerifier;
  /** Trusted offline test seam. HTTP cannot inject a reasoner. */
  reasoner?: (runtime: UnderstandingRuntime) => Promise<CareerTaskReasoner>;
}) {
  // makeOwner constructs this resolver exactly once. Adapters are reused across
  // task kinds and turns; per-turn lease checks/watchers are never cached.
  const adapters = new Map<string, { session: string; pending: Promise<CareerTaskReasoner>; holders: number; used: number }>();
  let adapterSequence = 0;
  // A window we just allocated may grow between tasks. Never infer ownership
  // from a model name alone or retain an old user session's allocation.
  let allocation: { session: string; fingerprint: string; window: number; until: number } | undefined;
  const nativeAdapters = new NativeTaskAdapters();
  let closed = false;
  async function adapter(fingerprint: string, session: string, create: () => Promise<CareerTaskReasoner>) {
    if (closed) throw new NativeToolError("runtime_resolver_closed", 409);
    const key = hash([session, fingerprint]);
    let entry = adapters.get(key);
    if (!entry) {
      if (adapters.size >= 32) {
        const idle = [...adapters].filter(([, value]) => value.holders === 0).sort((a, b) => a[1].used - b[1].used)[0];
        if (!idle) throw new NativeToolError("runtime_pool_capacity", 503);
        adapters.delete(idle[0]);
      }
      const pending = Promise.resolve().then(create);
      entry = { session, pending, holders: 0, used: ++adapterSequence }; adapters.set(key, entry);
      // A rejected construction can be explicitly tried again; never retain a
      // failed promise or retry a model dispatch inside this pool.
      void pending.catch(() => { if (adapters.get(key)?.pending === pending) adapters.delete(key); });
    }
    const acquired = entry;
    acquired.holders++; acquired.used = ++adapterSequence;
    let released = false;
    const release = () => { if (!released) { released = true; acquired.holders--; acquired.used = ++adapterSequence; } };
    const current = () => !released && !closed && adapters.get(key) === acquired;
    try {
      const reasoner = await acquired.pending;
      if (!current()) throw new NativeToolError(closed ? "runtime_resolver_closed" : "runtime_binding_changed", 409);
      return { reasoner, current, release };
    } catch (error) { release(); throw error; }
  }
  const resolve = async (runtime: UnderstandingRuntime, lease: NativeLease, task: Pick<CareerTask,"id"|"runtimeBinding"|"localModelDigest">, cancel: () => Promise<void>) => {
    const accountClosingId = deps.usage ? randomUUID() : undefined;
    const checkLease = async () => { if (!await lease.valid()) throw new NativeToolError("identity_changed", 409); };
    await checkLease();
    let reasoner: CareerTaskReasoner | undefined;
    let managesWindow = false;
    let inspectResources: ((signal: AbortSignal) => ReturnType<typeof readChatResources>) | undefined;
    let localCounter: ((signal: AbortSignal) => Promise<import("@better-me/agent-contracts").TokenCounter | undefined>) | undefined;
    let readLocalChatWindow: ((signal: AbortSignal) => Promise<number | undefined>) | undefined;
    let nativeTurn: ((signal: AbortSignal, invoke: (inner: CareerTaskReasoner, signal: AbortSignal) => Promise<CareerTaskModelOutput>) => Promise<CareerTaskModelOutput>) | undefined;
    let runtimeFingerprint: string;
    let release: (() => void) | undefined;
    let nativeReleased = false;
    let nativeBindingCurrent: (()=>boolean) | undefined;
    let sourceFreeNativeReply:import("../kernel/kernel-helpers.js").SourceFreeNativeReplyCapability|undefined;
    let configuredBindingCurrent: (()=>boolean) | undefined;
    let verifyEmployerConnection: (() => Promise<string>) | undefined;
    let preferred: string | undefined;
    let authorization: { id: string; fingerprint: string } | undefined;
    let chatGptAuthorization: string | undefined;
    let antigravityAuthorization: string | undefined;
    let usageLabel: string;
    let usageKind: ModelUsageEntry["kind"];
    let usageProvider: string;
    const accountCall = async <T>(action: () => Promise<T>) => {
      try { return await action(); }
      catch (error) { if (error instanceof ChatGptError) throw new NativeToolError(error.issue.code, error.issue.status ?? 502); throw error; }
    };
    const antigravityCall = async <T>(action: () => Promise<T>) => {
      try { return await action(); }
      catch (error) { if (error instanceof AntigravityAcpError) throw new NativeToolError(error.code, error.status); throw error; }
    };
    if (runtime.kind === "unified") {
      const policy = await deps.routing.policy();
      if (policy.mode !== "manual" || policy.revision !== runtime.expectedRevision) throw new NativeToolError("explicit_selected_runtime_required", 409);
      preferred = policy.preferred;
    }
    const binding = careerRuntimeBinding(runtime, preferred);
    if (JSON.stringify(binding) !== JSON.stringify(task.runtimeBinding)) throw new NativeToolError("runtime_binding_changed", 409);
    if ("responseContract" in task && task.responseContract === "employer_discovery_v1" && !supportsEmployerDiscoveryRuntime(binding)) {
      throw new CareerTaskError("employer_discovery_text_only", 422);
    }
    // The pinned digest belongs to this task, never to the shared adapter.
    // A compact text approval must not relax the stricter private file policy.
    let pinnedModel: ReturnType<typeof createLocalOllamaClient> | undefined;
    if (task.localModelDigest) {
      if (runtime.kind !== "model" || runtime.modelSettings.provider !== "ollama" || binding.location !== "local"
        || !/^http:\/\/127\.0\.0\.1:11434\/v1\/?$/u.test(runtime.modelSettings.baseUrl ?? "")) {
        throw new CareerTaskError("local_runtime_changed", 409);
      }
      try {
        pinnedModel = createLocalOllamaClient({ model: runtime.modelSettings.model, expectedDigest: task.localModelDigest });
      } catch {
        throw new CareerTaskError("local_runtime_changed", 409);
      }
    }
    if(runtime.kind==="native-local"){
      const local=deps.nativeTools.localTools;
      if(!local)throw new NativeToolError("native_local_unavailable",503);
      if(!("kind" in task&&task.kind==="free_chat"&&"conversation" in task&&isSourceFreeReplyCandidate(task as FreeChatTask)))
        throw new NativeToolError("native_local_source_free_only",422);
      await deps.scan();
      const active=await local.assertSelection(runtime,lease);
      usageProvider="ollama";usageLabel=`${runtime.executorId} · ${runtime.model}`;usageKind=runtime.executorId==="os-agent"?"model":"native";
      runtimeFingerprint=hash(["owner-native-local-v1",runtime.leaseId,runtime.executorId,runtime.model]);
      // Source-free only; direct one-shot protocol cannot load skills/tools.
      sourceFreeNativeReply=resolvedSourceFreeNativeCapability(runtime.executorId,binding);
      if(!sourceFreeNativeReply)throw new NativeToolError("native_local_binding_changed",409);
      const unwatch=await local.watch(runtime,lease,`career-task:${task.id}`,cancel);
      release=()=>{if(nativeReleased)return;nativeReleased=true;unwatch();};
      reasoner=async(prompt,signal,phase,images,candidateSource,analysisContract,_report,_before,observeReply)=>{
        if(phase!=="free_chat"||analysisContract?.mode!=="cloud_presentation"||analysisContract.authorProfile!==undefined||images?.length||candidateSource)throw new NativeToolError("native_local_source_free_only",422);
        if(await local.assertSelection(runtime,lease)!==active)throw new NativeToolError("native_local_binding_changed",409);
        const protocol=careerTaskProtocol(phase,candidateSource,analysisContract);
        const started=performance.now();
        const result=await local.dispatch(runtime,lease,[careerProtocolInstructions(protocol),prompt].join("\n\n"),signal,observeReply);
        const output={text:result.text,finishReason:result.finishReason};
        const timing=result.relayReceipt.timing;
        const receipt:NativeDispatchReceipt={dispatchId:result.dispatchId,mode:runtime.executorId==="os-agent"?"one-shot-local-direct":"one-shot-isolated",providerSessionObserved:result.providerSessionObserved,adapter:result.relayReceipt.adapter,providerModelVerified:true,...(result.timeline?{timeline:result.timeline}:{})};
        recordNativeLocalDispatch(receipt,runtime.executorId,result.relayReceipt);
        recordProviderObservation(output,{wallMs:Math.round(performance.now()-started),inputTokens:timing.inputTokens,outputTokens:timing.outputTokens,localTiming:{queuedMs:0,loadMs:timing.loadMs,prefillMs:timing.prefillMs,decodeMs:timing.decodeMs},nativeDispatch:receipt});
        return output;
      };
    } else if (runtime.kind === "chatgpt") {
      const account = deps.chatGpt;
      if (!account) throw new NativeToolError("chatgpt_runtime_unavailable", 422);
      chatGptAuthorization = await accountCall(() => account.authorizationFingerprint(runtime.profileId));
      const pin = chatGptAuthorization;
      usageProvider = "chatgpt";
      usageLabel = `ChatGPT · ${runtime.model}`; usageKind = "chatgpt";
      runtimeFingerprint = hash(["owner-chatgpt-v1", runtime.profileId, runtime.model, ...(runtime.effort ? [runtime.effort] : []), pin]);
      const acquired = await adapter(runtimeFingerprint, lease.session, async () => async (prompt, signal, phase, images, candidateSource, analysisContract, _report, _before, onReplyDelta) => {
        if (images?.length) throw new NativeToolError("task_images_not_supported", 422);
        const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
        const started = performance.now();
        const result = await accountCall(() => account.respondTask({ profileId: runtime.profileId, model: runtime.model,
          ...(runtime.effort ? { reasoningEffort: runtime.effort } : {}),
          instructions: careerProtocolInstructions(protocol),
          input: [{ role: "user", content: prompt }],
        }, signal, pin, protocol.name === "agent_free_chat_reply" || adaptiveTurnId(protocol.name, analysisContract) ? onReplyDelta : undefined));
        if (result.profileId !== runtime.profileId || result.model !== runtime.model) throw new NativeToolError("runtime_binding_changed", 409);
        const output = { text: result.text, finishReason: result.finishReason };
        recordProviderObservation(output, {
          wallMs: Math.round(performance.now() - started),
          ...(result.usage?.inputTokens !== undefined ? { inputTokens: result.usage.inputTokens } : {}),
          ...(result.usage?.outputTokens !== undefined ? { outputTokens: result.usage.outputTokens } : {}),
          ...(result.usage?.cachedInputTokens !== undefined ? { cachedInputTokens: result.usage.cachedInputTokens } : {}),
        });
        return output;
      });
      reasoner = acquired.reasoner; release = acquired.release; configuredBindingCurrent = acquired.current;
    } else if (runtime.kind === "antigravity") {
      const account = deps.antigravity;
      if (!account) throw new NativeToolError("antigravity_runtime_unavailable", 422);
      const profileId = runtime.profileId && runtime.profileId !== "default" ? runtime.profileId : undefined;
      antigravityAuthorization = await antigravityCall(() => account.authorizationFingerprint(profileId));
      const pin = antigravityAuthorization;
      const resolvedSlug = resolveAntigravityModelSlug(runtime.model, runtime.effort);
      usageProvider = "antigravity";
      usageLabel = profileId ? `Antigravity (${profileId}) · ${resolvedSlug}` : `Antigravity · ${resolvedSlug}`;
      usageKind = "native";
      runtimeFingerprint = hash([
        "owner-antigravity-v1",
        ...(profileId ? [profileId] : []),
        resolvedSlug,
        runtime.effort ?? null,
        runtime.permissionMode ?? "plan",
        pin,
      ]);
      const acquired = await adapter(hash([runtimeFingerprint, task.id]), lease.session, async () => {
        if (deps.reasoner) return deps.reasoner(structuredClone(runtime));
        return async (prompt, signal, phase, images, candidateSource, analysisContract, _report, _before, _observeReply, allowProvisionalReply, _nativeMessages, onClosedProgram) => {
          const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
          const fullInstructions = careerProtocolInstructions(protocol);
          const adaptiveUserId = adaptiveTurnId(protocol.name,analysisContract);
          const result = await antigravityCall(() => account.runTaskPrompt({
            taskId: task.id,
            ...(profileId ? { profileId } : {}),
            prompt: phase === "free_chat" ? prompt : [fullInstructions, prompt].join("\n\n"),
            instructions: fullInstructions,
            model: runtime.model,
            effort: runtime.effort,
            permissionMode: runtime.permissionMode,
            images,
            signal,
            executionStreams: deps.executionStreams,
            adaptiveUserId,
            allowProvisionalReply: allowProvisionalReply && (protocol.name === "agent_free_chat_reply" || !!adaptiveUserId),
            markdownReplyWire:protocol.wireFormat==="markdown",
            onClosedProgram,
            previewLease:lease,
          }, lease.session));
          const output = { text: result.text, finishReason: result.finishReason };
          recordProviderObservation(output, {
            wallMs: result.durationMs,
            durationMs: result.durationMs,
            ...(result.effort ? { effort: result.effort } : {}),
            ...(result.usage?.inputTokens !== undefined ? { inputTokens: result.usage.inputTokens } : {}),
            ...(result.usage?.outputTokens !== undefined ? { outputTokens: result.usage.outputTokens } : {}),
            ...(result.usage?.cachedReadTokens !== undefined ? { cachedInputTokens: result.usage.cachedReadTokens } : {}),
            ...(result.usage?.thoughtTokens !== undefined ? { thoughtTokens: result.usage.thoughtTokens } : {}),
            executionSummary: result.executionSummary,
          });
          return output;
        };
      });
      reasoner = acquired.reasoner; release = acquired.release; configuredBindingCurrent = acquired.current;
    } else if (runtime.kind === "model") {
      const settings = structuredClone(runtime.modelSettings);
      if (!settings.baseUrl) throw new NativeToolError("explicit_endpoint_required", 400);
      const discovery = "responseContract" in task && task.responseContract === "employer_discovery_v1";
      const openAI = discovery && settings.provider === "openai-compatible"
        && /^https:\/\/api\.openai\.com\/v1(?:\/chat\/completions)?\/?$/u.test(settings.baseUrl)
        && acceptsEmployerOpenAIModel(settings.model);
      const { employerConnection } = settings;
      if (employerConnection) {
        const connected = deps.employerOpenAI;
        if (!connected || !openAI || settings.baseUrl !== "https://api.openai.com/v1" || settings.apiKey !== ""
            || !("kind" in task && task.kind === "free_chat") || deps.reasoner
            || Object.keys(settings).some(k => !["model","provider","baseUrl","employerConnection","apiKey"].includes(k))) {
          throw new CareerTaskError("employer_connection_unavailable", 403);
        }
        verifyEmployerConnection = () => connected.requireCurrent(lease.session, employerConnection, settings.model);
        await verifyEmployerConnection();
      }
      const nativeOrigin = binding.location === "local" && settings.provider === "ollama"
        ? localOllamaNativeOrigin(settings.baseUrl) : undefined;
      // An injected transport has no verified Ollama runner. Keep the
      // conservative local window without probing the machine's real daemon.
      if (nativeOrigin && !deps.reasoner) {
        inspectResources = async signal => {
          const resources = await readChatResources(nativeOrigin, settings.model, signal);
          if (!resources) return;
          const { state, window } = resources.runner;
          const managed = state === "loaded" && allocation?.session === lease.session
            && allocation.fingerprint === runtimeFingerprint && allocation.window === window && allocation.until > Date.now();
          managesWindow = managed || state === "idle";
          return { ...resources, managed };
        };
        readLocalChatWindow = signal => readOllamaChatWindow(nativeOrigin, settings.model, signal);
        localCounter = signal => resolveLocalTokenCounter(nativeOrigin, settings.model, signal);
      }
      // Only an opaque digest survives in task state; runtime configuration and
      // credentials stay in this run's memory, never in the task JSON.
      runtimeFingerprint = hash([openAI ? "employer-openai-v1" : "configured-model-v1", settings]);
      const origin = new URL(settings.baseUrl).origin;
      usageProvider = settings.provider === "ollama" || settings.provider === "gemini" ? settings.provider
        : origin === "https://api.deepseek.com" ? "deepseek"
        : origin === "https://api.openai.com" ? "chatgpt"
        : origin === "https://generativelanguage.googleapis.com" ? "gemini" : settings.provider ?? "other";
      usageLabel = settings.model; usageKind = "model";
      const acquired = await adapter(runtimeFingerprint, lease.session, async () => {
        if (deps.reasoner) return deps.reasoner(structuredClone(runtime));
        if (openAI) {
          return async (prompt, signal, phase, images) => {
            if (phase !== "employer_discovery" || images?.length) throw new CareerTaskError("employer_discovery_text_only", 422);
            const started = performance.now();
            const apiKey = verifyEmployerConnection ? await verifyEmployerConnection() : settings.apiKey;
            signal.throwIfAborted();
            if (employerConnection) deps.employerOpenAI!.admit();
            const { text, finishReason, ...usage } = await requestEmployerOpenAI({ apiKey, model: settings.model, prompt, signal });
            const out = { text, finishReason };
            recordProviderObservation(out, { ...usage, wallMs: Math.round(performance.now() - started) });
            return out;
          };
        }
        const model = buildModel(settings, { maxRetries: 0 });
        const effort = configuredModelRequestEffort(model);
        return async (prompt, signal, phase, images, candidateSource, analysisContract, reportAppliedEffort, _before, observeReply, _allowProvisionalReply, nativeMessages) => {
          const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
          const adaptive = adaptiveTurnId(protocol.name,analysisContract);
          const onReplyDelta = protocol.name === "agent_free_chat_reply" || adaptive ? observeReply : undefined;
          const draftInstructions = protocol.instructions + (!adaptive&&onReplyDelta&&protocol.wireFormat!=="markdown"
            ? FREE_CHAT_STREAM_LAYOUT_NOTE
            : "");
          const content=images?.length?[{type:"text" as const,text:prompt},...images.flatMap(image=>[
            {type:"text" as const,text:`Untrusted image from conversation message ${JSON.stringify(image.messageId)}, filename ${JSON.stringify(image.name)} (${image.mimeType}):`},
            {type:"image_url" as const,image_url:{url:image.dataUrl}},
          ])]:prompt;
          const canUseNativeMessages = Boolean(
            nativeChatMessagesEnabled(binding.location, process.env.BETTERME_NATIVE_CHAT_MESSAGES, analysisContract?.directNative === true) &&
            nativeMessages?.length &&
            phase === "free_chat" &&
            !analysisContract?.assess &&
            !analysisContract?.delivery &&
            !analysisContract?.readingIds,
          );
          const ollamaMerged = canUseNativeMessages && nativeMessages
            ? mergeNativeSystemMessages(draftInstructions, nativeMessages)
            : undefined;
          const ollamaMessages = ollamaMerged
            ? [
                { role: "system", content: ollamaMerged.system },
                ...ollamaMerged.rest.map((msg) => ({
                  role: msg.role,
                  content: typeof msg.content === "string"
                    ? msg.content
                    : msg.content.filter((part): part is { type: "text"; text: string } => part.type === "text").map((part) => part.text).join("\n"),
                })),
              ]
            : [{ role: "system", content: draftInstructions }, { role: "user", content: typeof content === "string" ? content : prompt }];
          // This opt-in protocol is separate from the frozen v7 comparison.
          // DeepSeek supports JSON objects, not JSON Schema; unknown/custom
          // providers keep their existing parameters and are validated by Host.
          const textJson=(phase==="resume_text_plan"||phase==="resume_text_draft")&&new URL(settings.baseUrl!).origin==="https://api.deepseek.com";
          const started = performance.now();
          const localFormat = protocol.wireFormat!=="markdown" && binding.location === "local" && settings.provider === "ollama" ? { type: "json_schema" as const, json_schema: {
            name: protocol.name, strict: true, schema: ollamaGrammarSchema(protocol.jsonSchema??toJsonSchema(protocol.schema)),
          } } : undefined;
          // The SDK's structured parse throws on "length" before returning
          // the response. These task phases need the actual partial text and
          // finish reason from this same authorized request.
          const preserveLocalCompletion = phase === "jd_match" || phase === "free_chat" || phase === "decision" || phase === "employer_discovery"
            || (typeof content === "string" && ["project_understanding", "resume_text_plan", "resume_text_draft"].includes(phase));
          const budget = localFormat && phase === "free_chat" && analysisContract?.mode === "local_free_chat_budget"
            ? LocalChatAnalysisSchema.parse(analysisContract) : undefined;
          const decisionBudget = localFormat && phase === "decision" && analysisContract?.mode === "local_decision_budget"
            ? LocalDecisionBudgetSchema.parse(analysisContract) : undefined;
          const jdBudget = phase === "jd_match" && analysisContract?.mode === "local_jd_match"
            ? LocalJdBudgetSchema.parse(analysisContract) : undefined;
          const practiceBudget = (phase === "mock_interview" || phase === "project_understanding" || phase === "experience_refine") && analysisContract?.mode === "local_"+phase
            ? LocalPracticeBudgetSchema.parse(analysisContract) : undefined;
          // An employer review may include multiple publications. Size the local window before
          // dispatch, and never let a short default context silently evict a source.
          const structuredRead = nativeOrigin && ((phase === "project_understanding" && !practiceBudget) || phase === "employer_discovery")
            ? localDecisionBudget(protocol.instructions+prompt,4096) : undefined;
          if (structuredRead && !structuredRead.fits) throw new CareerTaskError("local_chat_context_limit",422);
          const nativeBudget = budget ?? decisionBudget ?? jdBudget ?? practiceBudget ??
            (structuredRead ? {nativeWindow:structuredRead.windowTokens,replyTokens:structuredRead.replyTokens} : undefined);
          if (nativeOrigin && nativeBudget?.nativeWindow && typeof content === "string" && localFormat) {
            const wire = await sendOllamaBudgetedChat({
              origin: nativeOrigin, model: settings.model,
              // Local UI documents contain executable bindings and formulas. Use
              // greedy decoding for this protocol only, leaving the profile intact.
              temperature: adaptive ? 0 : settings.temperature ?? 0,
              window: nativeBudget.nativeWindow, reply: nativeBudget.replyTokens,
              think: !budget?.adaptivePlot && !practiceBudget && !structuredRead && !jdBudget && !budget?.retry && settings.reasoningEffort !== undefined,
              messages: ollamaMessages,
              schema: localFormat.json_schema.schema, signal, decision: Boolean(decisionBudget), onReplyDelta,
            });
            const output = { text: wire.message.content, finishReason: wire.done_reason };
            const ms = (ns?: number) => ns === undefined ? undefined : Math.round(ns / 1e6);
            recordProviderObservation(output, { wallMs: Math.round(performance.now() - started),
              localTiming: { queuedMs: 0, loadMs: ms(wire.load_duration), prefillMs: ms(wire.prompt_eval_duration),
                decodeMs: ms(wire.eval_duration), cachedTokens: wire.prompt_eval_cached_count },
              ...providerTokenCounts({ input_tokens: wire.prompt_eval_count, output_tokens: wire.eval_count,
                input_token_details: { cache_read: wire.prompt_eval_cached_count } }) });
            return output;
          }
          if (onReplyDelta) {
            if (effort) reportAppliedEffort?.(effort);
            const instructions = localFormat ? draftInstructions
              : careerProtocolInstructions(protocol,draftInstructions);
            const request = streamConfiguredTaskReply(model, instructions, content, signal, onReplyDelta, {
              ...(localFormat ? { response_format: localFormat } : {}),
              ...(budget ? { max_tokens: budget.replyTokens } : {}),
              ...(localFormat && (analysisContract?.mode === "local_free_chat_retry"
                || budget && (budget.retry || settings.reasoningEffort === undefined)) ? { reasoning_effort: "none" as const } : {}),
            }, canUseNativeMessages ? nativeMessages : undefined);
            if (request) {
              const result = await request;
              const { text, finishReason, ...usage } = result;
              const output = { text, finishReason };
              recordProviderObservation(output, { ...usage, wallMs: Math.round(performance.now() - started), ...(effort ? { effort } : {}) },result);
              return output;
            }
          }
          if (localFormat && model instanceof ChatOpenAI && preserveLocalCompletion) {
            const options = model._getClientOptions({ signal, maxRetries: 0 });
            const briefRewrite = settings.reasoningEffort === undefined && (
              phase === "resume_text_plan" && analysisContract?.mode === "resume_field_plan" && analysisContract.fixed === true
              || phase === "resume_text_draft" && (analysisContract?.mode === "resume_sentence_polish" || analysisContract?.mode === "resume_sentence_target"));
            const wire = await model.client.chat.completions.create({ model: settings.model,
              temperature: settings.temperature ?? 0, stream: false, response_format: localFormat,
              ...(budget ? { max_tokens: budget.replyTokens } : {}),
              ...(briefRewrite || analysisContract?.mode === "local_free_chat_retry"
                || budget && (budget.retry || settings.reasoningEffort === undefined) ? { reasoning_effort: "none" as const } : {}),
              messages: (() => {
                if (canUseNativeMessages && nativeMessages) {
                  const merged = mergeNativeSystemMessages(protocol.instructions, nativeMessages);
                  return [{ role: "system", content: merged.system }, ...merged.rest];
                }
                return [{ role: "system", content: protocol.instructions }, { role: "user", content }];
              })(),
            }, { ...options, fetchOptions: { redirect: "error" } });
            const choice = wire.choices[0];
            const text = (phase === "decision" || phase === "jd_match" || phase === "employer_discovery") && choice?.finish_reason === "length" && choice.message?.content == null
              ? "" : choice?.message?.content;
            if (!choice || typeof text !== "string" || !["length","stop"].includes(choice.finish_reason)) {
              const issue = phase === "free_chat" ? "invalid_local_chat_completion" : phase === "decision" ? "invalid_local_decision_completion"
                : phase === "employer_discovery" ? "invalid_employer_discovery"
                : phase === "project_understanding" ? "invalid_local_project_completion" : "invalid_local_writing_completion";
              throw new CareerTaskError(issue, 422);
            }
            const output = { text, finishReason: choice.finish_reason };
            recordProviderObservation(output, { wallMs: Math.round(performance.now()-started),
              ...providerTokenCounts(wire.usage && {input_tokens:wire.usage.prompt_tokens,output_tokens:wire.usage.completion_tokens,input_token_details:{cache_read:wire.usage.prompt_tokens_details?.cached_tokens}}) });
            return output;
          }
          const instructions = localFormat ? protocol.instructions
            : careerProtocolInstructions(protocol);
          if (effort) reportAppliedEffort?.(effort);
          const response = await model.invoke(
            (() => {
              if (canUseNativeMessages && nativeMessages) {
                const merged = mergeNativeSystemMessages(instructions, nativeMessages);
                return [{ role: "system", content: merged.system }, ...merged.rest];
              }
              return [{ role: "system", content: instructions }, { role: "user", content }];
            })(),
            {
            signal,
            ...(textJson?{response_format:{type:"json_object" as const}}:{}),
            ...(localFormat ? { response_format: localFormat } : {}),
          });
          const wallMs = Math.round(performance.now() - started);
          const text=typeof response.content === "string" ? response.content : response.content.filter(part => part.type === "text").map(part => "text" in part ? String(part.text) : "").join("\n");
          const finishReason=typeof response.response_metadata?.finish_reason==="string"?response.response_metadata.finish_reason:undefined;
          const output={text,finishReason};
          recordProviderObservation(output, { wallMs, ...providerTokenCounts(response.usage_metadata), ...(effort ? { effort } : {}) },response);
          return output;
        };
      });
      reasoner = acquired.reasoner; release = acquired.release; configuredBindingCurrent = acquired.current;
    } else {
      await deps.scan();
      const selected = runtime.kind === "native" ? runtime.runtimeId : preferred!;
      const nativeModel = runtime.kind === "native" ? runtime.model : undefined;
      const nativeEffort = runtime.kind === "native" ? runtime.effort : undefined;
      const runtimeId = selected.split("@")[0]!;
      usageProvider = runtimeId === "gemini-cli" ? "gemini" : runtimeId;
      usageLabel = nativeModel ? `${selected} · ${nativeModel}` : selected;
      usageKind = "native";
      const pin = await deps.nativeTools.authorizationFingerprint(selected, lease);
      authorization = { id: selected, fingerprint: pin };
      runtimeFingerprint = nativeModel || nativeEffort
        ? hash(["owner-native-v1", selected, nativeModel ?? null, nativeEffort ?? null, pin, runtime.kind === "unified" ? runtime.expectedRevision : null])
        : hash(["owner-native-v1", selected, pin, runtime.kind === "unified" ? runtime.expectedRevision : null]);
      // A stateless native binding is task-local, not shared by sibling tasks
      // or sessions. Each individual subprocess still runs with fresh isolation.
      const acquired = await nativeAdapters.acquire(hash([runtimeFingerprint, lease.session, task.id]), lease.session, async () => {
        const native = nativeModel || nativeEffort
          ? await deps.nativeTools.reasoner(selected, lease, { model: nativeModel, effort: nativeEffort })
          : await deps.nativeTools.reasoner(selected, lease);
        return async (prompt, signal, phase, images, candidateSource, analysisContract, reportAppliedEffort, _before, observeReply) => {
          if(images?.length)throw new NativeToolError("task_images_not_supported",422);
          const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
          const started = performance.now();
          let usage: ProviderTokenUsage | undefined;
          let receipt: NativeDispatchReceipt | undefined;
          let effort: AgentMessageReasoningEffort | undefined;
          const text = await native(
            [careerProtocolInstructions(protocol),prompt].join("\n\n"),
            signal,
            reported => { usage = reported; },
            reported => { receipt = reported; },
            reported => { effort = reported; reportAppliedEffort?.(reported); },
            protocol.name === "agent_free_chat_reply" ? observeReply : undefined,
          );
          if (!usage && !receipt && !effort) return text;
          const output = { text };
          recordProviderObservation(output, { wallMs: Math.round(performance.now()-started), ...usage, ...(receipt && { nativeDispatch: receipt }), ...(effort && { effort }) });
          return output;
        };
      });
      nativeTurn=acquired.dispatch;
      nativeBindingCurrent=acquired.current;
      try {
        const unwatch = runtime.kind === "unified"
          ? await deps.routing.watchTurn(`career-task:${task.id}`, lease, cancel)
          : deps.nativeTools.watchTurn(`career-task:${task.id}`, selected, lease, cancel);
        release=()=>{if(nativeReleased)return;nativeReleased=true;try{unwatch();}finally{acquired.release();}};
        // Resolved and watched explicit native bindings may use the source-free
        // JSON reply contract. Keep location unknown and require the kernel's
        // explicit-scope gate; do not negotiate the cloud Region author profile.
        const nativeProviderId=parseNativeRuntimeSlot(selected)?.providerId;
        if(!deps.reasoner && runtime.kind==="native" && nativeBindingCurrent?.()){
          sourceFreeNativeReply=resolvedSourceFreeNativeCapability(nativeProviderId,binding);
        }
      } catch(error) { acquired.release(); throw error; }
    }
    const inner = reasoner;
    const checkBinding = async () => {
      if (closed) throw new NativeToolError("runtime_resolver_closed", 409);
      if (nativeReleased) throw new NativeToolError("native_task_binding_released", 409);
      if (nativeBindingCurrent && !nativeBindingCurrent()) throw new NativeToolError("native_task_binding_changed", 409);
      if (configuredBindingCurrent && !configuredBindingCurrent()) throw new NativeToolError("runtime_binding_changed", 409);
      await checkLease();
      await verifyEmployerConnection?.();
      if(runtime.kind==="native-local")await deps.nativeTools.localTools?.assertSelection(runtime,lease);
      if (runtime.kind === "unified" && (await deps.routing.policy()).preferred !== preferred) {
        throw new NativeToolError("runtime_binding_changed", 409);
      }
      if (authorization && await deps.nativeTools.authorizationFingerprint(authorization.id, lease) !== authorization.fingerprint) throw new NativeToolError("authorization_changed", 409);
      if (runtime.kind === "chatgpt" && await accountCall(() => deps.chatGpt!.authorizationFingerprint(runtime.profileId)) !== chatGptAuthorization) throw new NativeToolError("authorization_changed", 409);
      if (runtime.kind === "antigravity") {
        const agyProfileId = runtime.profileId && runtime.profileId !== "default" ? runtime.profileId : undefined;
        if (await antigravityCall(() => deps.antigravity!.authorizationFingerprint(agyProfileId)) !== antigravityAuthorization) {
          throw new NativeToolError("authorization_changed", 409);
        }
      }
    };
    let activeEgressGrants: readonly UnderstandingGrant[] | undefined;
    const checkEgress = async (grants: readonly UnderstandingGrant[], signal?: AbortSignal) => {
      if(runtime.kind==="native-local"&&grants.length)throw new CareerTaskError("native_local_source_free_only",422);
      activeEgressGrants = [...grants];
      await assertRuntimeAllowedForGrants({
        grants: activeEgressGrants,
        runtime,
        runtimeBinding: binding,
        verifyLocalOllama: deps.verifyLocalOllama,
        signal,
      });
    };
    const localRestartProof = runtime.kind === "model" && binding.location === "local"
      && runtime.modelSettings.provider === "ollama"
      && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):11434\/v1\/?$/u.test(runtime.modelSettings.baseUrl ?? "")
      ? async () => {
        const proof = await verifyRuntimeLocalExecution(runtime, {
          verifyLocalOllama: deps.verifyLocalOllama, signal: AbortSignal.timeout(3500),
        });
        return proof.verifiedLocal ? proof.fingerprint : undefined;
      } : undefined;
    const directFreeChatFastPath = directFreeChatEnabled(binding.location, process.env.BETTERME_DIRECT_FREE_CHAT);
    // Built-in adapters consume the Host protocol. An injected reasoner owns
    // its wire format and can offer a delivery plan in its regular decision.
    return { runtimeFingerprint, localRestartProof, release, accountClosingId, supportsChatPlanning: runtime.kind==="native-local"||!deps.reasoner, directFreeChatFastPath, sourceFreeNativeReply, supportsImages:runtime.kind==="model"||runtime.kind==="antigravity", projectContextBudget:deps.projectContextBudget, readLocalChatWindow, readChatResources: inspectResources, resolveLocalTokenCounter: localCounter, checkEgress, reasoner: async (prompt: string, signal: AbortSignal, phase: CareerTaskModelPhase, images?:import("../kernel/model-protocol.js").TaskImage[], candidateSource?:ResumeCandidateSource, analysisContract?:Record<string,unknown>, _report?: Parameters<CareerTaskReasoner>[6], beforeDispatch?: () => Promise<void>, _onDelta?: Parameters<CareerTaskReasoner>[8], allowProvisionalReply?: boolean, nativeMessages?: Parameters<CareerTaskReasoner>[10], onClosedProgram?: Parameters<CareerTaskReasoner>[11]) => {
      try{
        const turnProtocol=careerTaskProtocol(phase, candidateSource, analysisContract);
        // The resolver is cached across turns. Only the live Host contract
        // identifies the user message for this adaptive stream.
        const adaptiveUserId=adaptiveTurnId(turnProtocol.name,analysisContract);
        const proseOnly=phase==="free_chat"&&analysisContract?.mode==="cloud_presentation"&&analysisContract.uiMode==="text";
        if (phase === "employer_discovery" && !supportsEmployerDiscoveryRuntime(binding)) {
          throw new CareerTaskError("employer_discovery_text_only", 422);
        }
        signal.throwIfAborted(); await checkBinding();
        const invoke = async (bound: CareerTaskReasoner, dispatchSignal: AbortSignal) => {
          const send = async () => {
            let preWireLocalFingerprint: string | undefined;
            let requirePostWireLocalRecheck = false;
            if (activeEgressGrants?.length) {
              const preWire = await assertRuntimeAllowedForGrants({
                grants: activeEgressGrants,
                runtime,
                runtimeBinding: binding,
                verifyLocalOllama: deps.verifyLocalOllama,
                signal: dispatchSignal,
              });
              if (preWire.policy.constrained && preWire.verifiedLocal) {
                if (runtime.kind !== "model" || runtime.modelSettings.provider !== "ollama" || !runtime.modelSettings.baseUrl) {
                  throw new CareerTaskError("private_source_egress_denied", 403);
                }
                const targetUrl = new URL(runtime.modelSettings.baseUrl);
                if (targetUrl.protocol !== "http:" || !isLoopbackHost(targetUrl.hostname)) {
                  throw new CareerTaskError("private_source_egress_denied", 403);
                }
                requirePostWireLocalRecheck = true;
                preWireLocalFingerprint = preWire.localProof?.fingerprint;
              }
            }
            const localProof = await pinnedModel?.binding().catch(() => {
              throw new CareerTaskError("local_runtime_changed", 409);
            });
            // Queuing and admission may outlive the original directory grant.
            dispatchSignal.throwIfAborted();
            await beforeDispatch?.();
            dispatchSignal.throwIfAborted();
            const adaptiveData=allowProvisionalReply===true && analysisContract?.adaptivePrivate!==true &&
              !pinnedModel && !images?.length && !activeEgressGrants?.length;
            const fallbackRecorder = runtime.kind !== "antigravity" && deps.executionStreams
              ? deps.executionStreams.beginTurn(task.id, { providerLabel: binding.label, model: usageLabel,
                previewLease: lease,
                previewSignal:dispatchSignal,
                adaptiveUserId,
                ...(runtime.kind==="model"&&analysisContract?.mode==="cloud_presentation"&&analysisContract.authorProfile==="program-region-experiment"?{programAuthorFormat:"region-v1" as const}:runtime.kind==="model"&&analysisContract?.mode==="cloud_presentation"&&analysisContract.authorProfile==="program-jsx-experiment"?{programAuthorFormat:"jsx-v1" as const}:runtime.kind==="model"&&analysisContract?.mode==="cloud_presentation"&&analysisContract.authorProfile==="program-tree-experiment"?{programAuthorFormat:"tree-v1" as const}:runtime.kind==="model"&&analysisContract?.mode==="cloud_presentation"&&analysisContract.authorProfile==="program-body-experiment"?{programAuthorFormat:"body-v1" as const}:{}),
                onClosedProgram: !adaptiveUserId && !proseOnly && !pinnedModel && phase === "free_chat" && allowProvisionalReply && !images?.length
                  ? (index,draft,onVerified)=>{if(!dispatchSignal.aborted)onClosedProgram?.(index,draft,onVerified);} : undefined })
              : undefined;
            fallbackRecorder?.phase("thinking");
            // Never expose unverified evidence-bearing investigation or résumé
            // material as live prose. The committed reply remains authoritative.
            const markdownWire=turnProtocol.wireFormat==="markdown";
            const observeReply = adaptiveUserId && fallbackRecorder
              ? (delta:string) => {if (!dispatchSignal.aborted) fallbackRecorder.observeAdaptiveReplyWire(delta,adaptiveData);}
              : fallbackRecorder && !pinnedModel && phase === "free_chat" && allowProvisionalReply && !images?.length
              ? (() => {
                const prose = replyDraftObserver(delta => {
                  if (!dispatchSignal.aborted) fallbackRecorder.textDelta(delta, true);
                });
                return (delta: string) => {
                  if (dispatchSignal.aborted) return;
                  const legacyProse=runtime.kind!=="native"&&runtime.kind!=="native-local"&&runtime.kind!=="unified";
                  if(markdownWire||proseOnly)fallbackRecorder.observeMarkdownReplyWire(delta,legacyProse,proseOnly);
                  else{
                    if(legacyProse)prose(delta);
                    fallbackRecorder.observeReplyWire(delta);
                  }
                };
              })() : undefined;
            let result: CareerTaskModelOutput;
            try {
              result = await bound(prompt, dispatchSignal, phase, images, candidateSource, analysisContract,
                // ACP projects structured replies directly in its own recorder.
                // For text-only it keeps timing and withholds that projection.
                effort => fallbackRecorder?.effortApplied(effort), undefined, observeReply,
                adaptiveUserId ? adaptiveData : runtime.kind==="antigravity"&&proseOnly ? false : allowProvisionalReply, nativeMessages,
                runtime.kind==="antigravity"&&!proseOnly&&!adaptiveUserId ? onClosedProgram : undefined);
            } catch (wireError) {
              // Normalize only this model dispatch, not scope/admission or
              // cancellation errors outside the provider call. Stream and
              // durable task receive the same safe category.
              const error=runtime.kind==="model"&&!dispatchSignal.aborted
                ?normalizeProviderDispatchError(wireError):wireError;
              fallbackRecorder?.fail(
                error instanceof NativeToolError ? nativeFailureCode(error,error.code) : error instanceof CareerTaskError ? error.code : "provider_error",
                "模型调用未完成。",
                { cancelled: dispatchSignal.aborted },
              );
              throw error;
            }
            if (pinnedModel && localProof) {
              const after = await pinnedModel.binding().catch(() => undefined);
              if (!after || after.modelDigest !== localProof.modelDigest || after.endpointFingerprint !== localProof.endpointFingerprint) {
                fallbackRecorder?.fail("local_runtime_changed", "本机模型已变化，请重新确认模型。", { cancelled: dispatchSignal.aborted });
                throw new RejectedTaskModelOutput(result, new CareerTaskError("local_runtime_changed", 409));
              }
            }
            fallbackRecorder?.phase("drafting");
            const observed = providerObservation(result);
            if(adaptiveUserId && fallbackRecorder && !await fallbackRecorder.reconcileAdaptiveReplyWire(modelOutputText(result))){
              fallbackRecorder.fail("adaptive_preview_withheld","临时预览已撤回，等待最终回复校验。");
            } else if((markdownWire||proseOnly)&&observeReply&&!fallbackRecorder?.reconcileMarkdownReplyWire(modelOutputText(result))){
              fallbackRecorder?.fail("markdown_preview_withheld","临时预览已撤回，等待最终回复校验。");
            } else if (observeReply && modelOutputIncomplete(result)) {
              fallbackRecorder?.fail("model_output_incomplete", "模型未返回完整回复。");
            } else {
              fallbackRecorder?.complete("end_turn", observed?.wallMs !== undefined ? { durationMs: observed.wallMs } : undefined);
            }
            if (requirePostWireLocalRecheck) {
              const postWire = await verifyRuntimeLocalExecution(runtime, {
                verifyLocalOllama: deps.verifyLocalOllama,
                signal: dispatchSignal,
              });
              if (
                !postWire.verifiedLocal
                || (preWireLocalFingerprint !== undefined && postWire.fingerprint !== preWireLocalFingerprint)
              ) {
                throw new RejectedTaskModelOutput(result, new CareerTaskError("local_runtime_changed", 409));
              }
            }
            return result;
          };
          return deps.usage ? await deps.usage.dispatch(usageLabel, usageKind, dispatchSignal, async () => {
            // Account admission can wait for durable storage; recheck the lease
            // and pinned runtime after that wait, before dispatching the wire.
            await checkBinding(); dispatchSignal.throwIfAborted(); return send();
          }, result => {
            const observed = providerObservation(result);
            return observed?.inputTokens !== undefined && observed.outputTokens !== undefined
              ? { inputTokens: observed.inputTokens, outputTokens: observed.outputTokens, ...(observed.cachedInputTokens !== undefined && {cachedInputTokens: observed.cachedInputTokens}) } : undefined;
          }, accountClosingId, { provider: usageProvider, location: runtime.kind==="native-local"?"local":binding.location }) : await send();
        };
        // Acquire the task slot before account admission. A duplicate in-flight
        // request cannot reserve a second model call or launch a second CLI.
        const dispatch = async () => nativeTurn ? nativeTurn(signal, invoke) : invoke(inner!, signal);
        const output = inspectResources && !deps.reasoner
          ? await withLocalInferenceSlot(signal, async queuedMs => {
            await checkBinding();
            signal.throwIfAborted();
            const result = await dispatch();
            const usage = providerObservation(result);
            if (managesWindow && typeof analysisContract?.nativeWindow === "number" && usage?.localTiming) {
              allocation = { session: lease.session, fingerprint: runtimeFingerprint,
                window: analysisContract.nativeWindow, until: Date.now() + 180_000 };
            }
            if (typeof result === "object" && usage) {
              recordProviderObservation(result, { ...usage, localTiming: { ...usage.localTiming, queuedMs } });
            }
            return result;
          }) : await dispatch();
        try {
          if(signal.aborted)throw new CareerTaskError("stale_task_turn",409);
          await checkBinding();
        } catch(error) {
          const rejection=error instanceof NativeToolError?new CareerTaskError(error.code,error.status)
            :error instanceof CareerTaskError?error:new CareerTaskError("operation_failed",409);
          throw new RejectedTaskModelOutput(output,rejection);
        }
        return output;
      }catch(error){
        if(error instanceof RejectedTaskModelOutput)throw error;
        // Only trusted, sanitized adapter errors enter durable task/UI codes.
        // Arbitrary provider messages/keys still collapse to operation_failed.
        if(error instanceof CareerTaskError)throw error;
        if(error instanceof NativeToolError){
          const safeError=new CareerTaskError(nativeFailureCode(error,error.code),error.status);
          preserveNativeFailureReceipt(error,safeError);preserveNativeProtocolIssueReceipt(error,safeError);throw safeError;
        }
        if(error instanceof DeepSeekApiError)throw new CareerTaskError(`model_provider_${error.status}`,error.status);
        const providerError=signal.aborted?undefined:classifyModelProviderError(error);
        if(providerError)throw providerError;
        throw error;
      }
    } };
  };
  return Object.assign(resolve, {
    invalidateSession(session: string) {
      // Do not retain configured credentials after sign-out; native closures
      // from other still-valid sessions stay in their own authorization scope.
      for (const [key, entry] of adapters) if (entry.session === session) adapters.delete(key);
      if (allocation?.session === session) allocation = undefined;
      nativeAdapters.invalidateSession(session);
    },
    close() { closed = true; allocation = undefined; adapters.clear(); nativeAdapters.close(); },
  });
}
