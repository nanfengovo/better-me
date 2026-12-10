import { createHash, randomUUID } from "node:crypto";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { ChatOpenAI } from "@langchain/openai";
import { careerRuntimeBinding, resolveAntigravityModelSlug, type AgentMessageReasoningEffort, type CareerTask, type ResumeCandidateSource } from "@better-me/agent-contracts";
import { careerTaskProtocol, RejectedTaskModelOutput, type CareerTaskModelOutput, type CareerTaskModelPhase, type CareerTaskReasoner } from "../kernel/model-protocol.js";
import { buildModel, configuredModelRequestEffort, DeepSeekApiError } from "../model.js";
import {CareerTaskError} from "./evidence.js";
import type { UnderstandingRuntime } from "../understanding/http.js";
import type { NativeAccountTools, NativeLease } from "../native-tools/service.js";
import { NativeToolError } from "../native-tools/process.js";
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

function classifyModelProviderError(error: unknown): CareerTaskError | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { status?: unknown; statusCode?: unknown; name?: unknown; code?: unknown; cause?: unknown };
  const cause = record.cause && typeof record.cause === "object"
    ? (record.cause as { status?: unknown; statusCode?: unknown; name?: unknown; code?: unknown })
    : undefined;
  const rawStatus = typeof record.status === "number" ? record.status
    : typeof record.statusCode === "number" ? record.statusCode
    : typeof cause?.status === "number" ? cause.status
    : typeof cause?.statusCode === "number" ? cause.statusCode
    : undefined;
  if (rawStatus !== undefined && Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599) {
    return new CareerTaskError(`model_provider_${rawStatus}`, rawStatus);
  }
  const name = typeof record.name === "string" ? record.name : "";
  const code = typeof record.code === "string" ? record.code : typeof cause?.code === "string" ? cause.code : "";
  if (
    name === "APIConnectionTimeoutError" ||
    name === "TimeoutError" ||
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT"
  ) {
    return new CareerTaskError("model_provider_timeout", 504);
  }
  if (
    name === "APIConnectionError" ||
    ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_SOCKET"].includes(code)
  ) {
    return new CareerTaskError("model_provider_network", 502);
  }
  return undefined;
}

/** One task, one explicitly chosen runtime. SDK retries and routing fallbacks are
 * disabled: every subsequent dispatch must pass the task's own budget gate. */
export function createCareerTaskRuntimeResolver(deps: {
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
  const resolve = async (runtime: UnderstandingRuntime, lease: NativeLease, task: Pick<CareerTask,"id"|"runtimeBinding">, cancel: () => Promise<void>) => {
    const accountClosingId = deps.usage ? randomUUID() : undefined;
    const checkLease = async () => { if (!await lease.valid()) throw new NativeToolError("identity_changed", 409); };
    await checkLease();
    let reasoner: CareerTaskReasoner | undefined;
    let nativeTurn: ((signal: AbortSignal, invoke: (inner: CareerTaskReasoner, signal: AbortSignal) => Promise<CareerTaskModelOutput>) => Promise<CareerTaskModelOutput>) | undefined;
    let runtimeFingerprint: string;
    let release: (() => void) | undefined;
    let nativeReleased = false;
    let nativeBindingCurrent: (()=>boolean) | undefined;
    let configuredBindingCurrent: (()=>boolean) | undefined;
    let preferred: string | undefined;
    let authorization: { id: string; fingerprint: string } | undefined;
    let chatGptAuthorization: string | undefined;
    let antigravityAuthorization: string | undefined;
    let usageLabel: string;
    let usageKind: ModelUsageEntry["kind"];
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
    if (runtime.kind === "chatgpt") {
      const account = deps.chatGpt;
      if (!account) throw new NativeToolError("chatgpt_runtime_unavailable", 422);
      chatGptAuthorization = await accountCall(() => account.authorizationFingerprint(runtime.profileId));
      const pin = chatGptAuthorization;
      usageLabel = `ChatGPT · ${runtime.model}`; usageKind = "chatgpt";
      runtimeFingerprint = hash(["owner-chatgpt-v1", runtime.profileId, runtime.model, ...(runtime.effort ? [runtime.effort] : []), pin]);
      const acquired = await adapter(runtimeFingerprint, lease.session, async () => async (prompt, signal, phase, images, candidateSource, analysisContract) => {
        if (images?.length) throw new NativeToolError("task_images_not_supported", 422);
        const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
        const started = performance.now();
        const result = await accountCall(() => account.respondTask({ profileId: runtime.profileId, model: runtime.model,
          ...(runtime.effort ? { reasoningEffort: runtime.effort } : {}),
          instructions: [protocol.instructions, `Host output schema: ${JSON.stringify(protocol.jsonSchema??toJsonSchema(protocol.schema))}`].join("\n\n"),
          input: [{ role: "user", content: prompt }],
        }, signal, pin));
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
        return async (prompt, signal, phase, images, candidateSource, analysisContract) => {
          const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
          const fullInstructions = [
            protocol.instructions,
            `Host output schema: ${JSON.stringify(protocol.jsonSchema ?? toJsonSchema(protocol.schema))}`,
          ].join("\n\n");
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
      // Only an opaque digest survives in task state; runtime configuration and
      // credentials stay in this run's memory, never in the task JSON.
      runtimeFingerprint = hash(["configured-model-v1", settings]);
      usageLabel = settings.model; usageKind = "model";
      const acquired = await adapter(runtimeFingerprint, lease.session, async () => {
        if (deps.reasoner) return deps.reasoner(structuredClone(runtime));
        const model = buildModel(settings, { maxRetries: 0 });
        const effort = configuredModelRequestEffort(model);
        return async (prompt, signal, phase, images, candidateSource, analysisContract, reportAppliedEffort) => {
          const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
          const content=images?.length?[{type:"text" as const,text:prompt},...images.flatMap(image=>[
            {type:"text" as const,text:`Untrusted image from conversation message ${JSON.stringify(image.messageId)}, filename ${JSON.stringify(image.name)} (${image.mimeType}):`},
            {type:"image_url" as const,image_url:{url:image.dataUrl}},
          ])]:prompt;
          // This opt-in protocol is separate from the frozen v7 comparison.
          // DeepSeek supports JSON objects, not JSON Schema; unknown/custom
          // providers keep their existing parameters and are validated by Host.
          const textJson=(phase==="resume_text_plan"||phase==="resume_text_draft")&&new URL(settings.baseUrl!).origin==="https://api.deepseek.com";
          const started = performance.now();
          const localFormat = binding.location === "local" && settings.provider === "ollama" ? { type: "json_schema" as const, json_schema: {
            name: protocol.name, strict: true, schema: protocol.jsonSchema??toJsonSchema(protocol.schema),
          } } : undefined;
          // The SDK's structured parse throws on "length" before returning
          // the response. These task phases need the actual partial text and
          // finish reason from this same authorized request.
          const preserveLocalCompletion = phase === "free_chat"
            || (typeof content === "string" && ["project_understanding", "resume_text_plan", "resume_text_draft"].includes(phase));
          if (localFormat && model instanceof ChatOpenAI && preserveLocalCompletion) {
            const options = model._getClientOptions({ signal, maxRetries: 0 });
            const wire = await model.client.chat.completions.create({ model: settings.model,
              temperature: settings.temperature ?? 0, stream: false, response_format: localFormat,
              messages: [{role:"system",content:protocol.instructions},{role:"user",content}],
            }, options);
            const choice = wire.choices[0];
            if (!choice || typeof choice.message.content !== "string" || !["length","stop"].includes(choice.finish_reason)) {
              const issue = phase === "free_chat" ? "invalid_local_chat_completion"
                : phase === "project_understanding" ? "invalid_local_project_completion" : "invalid_local_writing_completion";
              throw new CareerTaskError(issue, 422);
            }
            const output = { text: choice.message.content, finishReason: choice.finish_reason };
            recordProviderObservation(output, { wallMs: Math.round(performance.now()-started),
              ...providerTokenCounts(wire.usage && {input_tokens:wire.usage.prompt_tokens,output_tokens:wire.usage.completion_tokens,input_token_details:{cache_read:wire.usage.prompt_tokens_details?.cached_tokens}}) });
            return output;
          }
          const instructions = localFormat ? protocol.instructions
            : `${protocol.instructions}\n\nHost output schema: ${JSON.stringify(protocol.jsonSchema??toJsonSchema(protocol.schema))}`;
          if (effort) reportAppliedEffort?.(effort);
          const response = await model.invoke([{ role: "system", content: instructions }, { role: "user", content }], {
            signal,
            ...(textJson?{response_format:{type:"json_object" as const}}:{}),
            ...(localFormat ? { response_format: localFormat } : {}),
          });
          const wallMs = Math.round(performance.now() - started);
          const text=typeof response.content === "string" ? response.content : response.content.filter(part => part.type === "text").map(part => "text" in part ? String(part.text) : "").join("\n");
          const finishReason=typeof response.response_metadata?.finish_reason==="string"?response.response_metadata.finish_reason:undefined;
          const output={text,finishReason};
          recordProviderObservation(output, { wallMs, ...providerTokenCounts(response.usage_metadata), ...(effort ? { effort } : {}) });
          return output;
        };
      });
      reasoner = acquired.reasoner; release = acquired.release; configuredBindingCurrent = acquired.current;
    } else {
      await deps.scan();
      const selected = runtime.kind === "native" ? runtime.runtimeId : preferred!;
      const nativeModel = runtime.kind === "native" ? runtime.model : undefined;
      const nativeEffort = runtime.kind === "native" ? runtime.effort : undefined;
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
        return async (prompt, signal, phase, images, candidateSource, analysisContract, reportAppliedEffort) => {
          if(images?.length)throw new NativeToolError("task_images_not_supported",422);
          const protocol = careerTaskProtocol(phase, candidateSource, analysisContract);
          const started = performance.now();
          let usage: ProviderTokenUsage | undefined;
          let receipt: NativeDispatchReceipt | undefined;
          let effort: AgentMessageReasoningEffort | undefined;
          const text = await native(
            [protocol.instructions, `Host output schema: ${JSON.stringify(protocol.jsonSchema??toJsonSchema(protocol.schema))}`, prompt].join("\n\n"),
            signal,
            reported => { usage = reported; },
            reported => { receipt = reported; },
            reported => { effort = reported; reportAppliedEffort?.(reported); },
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
      } catch(error) { acquired.release(); throw error; }
    }
    const inner = reasoner;
    const checkBinding = async () => {
      if (closed) throw new NativeToolError("runtime_resolver_closed", 409);
      if (nativeReleased) throw new NativeToolError("native_task_binding_released", 409);
      if (nativeBindingCurrent && !nativeBindingCurrent()) throw new NativeToolError("native_task_binding_changed", 409);
      if (configuredBindingCurrent && !configuredBindingCurrent()) throw new NativeToolError("runtime_binding_changed", 409);
      await checkLease();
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
      activeEgressGrants = [...grants];
      await assertRuntimeAllowedForGrants({
        grants: activeEgressGrants,
        runtime,
        runtimeBinding: binding,
        verifyLocalOllama: deps.verifyLocalOllama,
        signal,
      });
    };
    return { runtimeFingerprint, release, accountClosingId, supportsImages:runtime.kind==="model"||runtime.kind==="antigravity", projectContextBudget:deps.projectContextBudget, checkEgress, reasoner: async (prompt: string, signal: AbortSignal, phase: CareerTaskModelPhase, images?:import("../kernel/model-protocol.js").TaskImage[], candidateSource?:ResumeCandidateSource, analysisContract?:Record<string,unknown>) => {
      try{
        careerTaskProtocol(phase, candidateSource, analysisContract);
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
            const fallbackRecorder = runtime.kind !== "antigravity" && deps.executionStreams
              ? deps.executionStreams.beginTurn(task.id, { providerLabel: binding.label, model: usageLabel })
              : undefined;
            fallbackRecorder?.phase("thinking");
            let result: CareerTaskModelOutput;
            try {
              result = await bound(prompt, dispatchSignal, phase, images, candidateSource, analysisContract,
                effort => fallbackRecorder?.effortApplied(effort));
            } catch (wireError) {
              fallbackRecorder?.fail(
                wireError instanceof NativeToolError ? wireError.code : wireError instanceof CareerTaskError ? wireError.code : "provider_error",
                "模型调用未完成。",
                { cancelled: dispatchSignal.aborted },
              );
              throw wireError;
            }
            fallbackRecorder?.phase("drafting");
            const observed = providerObservation(result);
            fallbackRecorder?.complete("end_turn", observed?.wallMs !== undefined ? { durationMs: observed.wallMs } : undefined);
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
          }, accountClosingId) : await send();
        };
        // Acquire the task slot before account admission. A duplicate in-flight
        // request cannot reserve a second model call or launch a second CLI.
        const output = nativeTurn ? await nativeTurn(signal, invoke) : await invoke(inner!, signal);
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
        if(error instanceof NativeToolError)throw new CareerTaskError(error.code,error.status);
        if(error instanceof DeepSeekApiError)throw new CareerTaskError(`model_provider_${error.status}`,error.status);
        const providerError=classifyModelProviderError(error);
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
      nativeAdapters.invalidateSession(session);
    },
    close() { closed = true; adapters.clear(); nativeAdapters.close(); },
  });
}
