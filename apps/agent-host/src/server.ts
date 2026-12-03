/**
 * server.ts — Minimal HTTP API for agent-host.
 *
 * Routes:
 *
 *   POST /api/v1/agent/tasks, /:id/start, /:id/jd-review
 *     → Owner-kernel JD analysis, explicit frozen-material grant, shared ledger.
 *   POST /api/v1/agent/jd-match/{start,resume}
 *     → 410. No legacy executor or fallback bypasses the task ledger.
 *
 *   GET  /api/v1/agent/jd-match/state/:threadId
 *     → Returns current checkpoint state for debugging / page-refresh recovery.
 *
 * Security:
 *   - modelSettings.apiKey is consumed in-flight only; never logged or stored.
 *   - CORS is restricted to the same origins as job-service.
 *   - Bearer token auth mirrors job-service pattern.
 */

import http from "node:http";
import { isDeepStrictEqual } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import path from "node:path";
import { z } from "zod";
import { DeepSeekApiError } from "./model.js";
import type { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { AgentRunManager } from "./runs/run-manager.js";
import type { SandboxMode } from "./runs/sandbox.js";
import { RuntimeRegistry } from "./runtime/registry.js";
import type { RuntimeAgentDef } from "@better-me/agent-contracts";
import { PricingSyncService } from "./pricing/sync-service.js";
import { SqlitePricingStore } from "./pricing/sqlite-store.js";
import { handleUsageAndPricingHttp } from "./pricing/http.js";
import { resolveCheckpointPath } from "./checkpointer.js";
import { ProjectUnderstandingService } from "./understanding/service.js";
import { createUnderstandingHandler, type UnderstandingRuntime } from "./understanding/http.js";
import { AgentRouting } from "./routing/service.js";
import { createRoutingHandler } from "./routing/http.js";
import { NativeAccountTools } from "./native-tools/service.js";
import type { NativeProcessRunner } from "./native-tools/process.js";
import type { UnderstandingReasoner } from "@better-me/agent-contracts";
import { studioAnalysisRuntime } from "@better-me/agent-contracts";
import { mockInterviewModeIdentity } from "@better-me/agent-contracts";
import type { LocalOllamaClient } from "./privacy/local-ollama.js";
import type { StudioLocalRuntime } from "@better-me/agent-contracts/career-studio";
import { StudioError } from "./career-studio/storage.js";
import { CareerTaskError } from "./tasks/evidence.js";
import { ChatGptPlanService } from "./chatgpt/service.js";
import { createChatGptHandler } from "./chatgpt/http.js";
import type { CredentialEncryption } from "@siwc/local";
import { createHash, timingSafeEqual } from "node:crypto";
import { IdentityService, IdentityError, type Principal } from "./identity/service.js";
import { handleAuthenticatedIdentityRoutes, handlePublicIdentityRoutes, handlePublicOidcCallback } from "./identity/http.js";
import { OwnedStore } from "./identity/owned-store.js";
import { CoachStateSchema, resolveCareerTrainingTarget } from "@better-me/agent-contracts/career-coach";
import { handleInventory } from "./inventory/http.js";
import { handleJobSearchHttp } from "./job-search/http.js";
import { handleLegacyAndRuntimeHttp } from "./runs/legacy-http.js";
import { RecoveryCatalog } from "./identity/recovery.js";
import { OidcService, type OidcOptions } from "./identity/oidc.js";
import { EvidenceBroker } from "./understanding/evidence-broker.js";
import { vorkService, VorkRenderError } from "./vork/service.js";
import {
  attachDeviceMirrorWsServer,
  deviceMirrorService as defaultDeviceMirrorService,
  isValidAdbWifiAddress,
  StreamTicketStore,
  STRICT_ADB_WIFI_ADDRESS_RE,
  type DeviceMirrorService,
} from "./device-mirror/index.js";
import {
  createPhoneUseService,
  PhoneUseError,
  type PhoneUseService,
} from "./phone-use/index.js";
import { CareerCapabilities } from "./capabilities/service.js";
import { handleCapabilities } from "./capabilities/http.js";
import type { ToolBuilder } from "./capabilities/ollama.js";
import { SandboxBuildService, SandboxBuildError } from "./sandbox/build-service.js";
import { CodingTaskService, CodingTaskError } from "./sandbox/coding-tasks.js";
import { CodingLeases } from "./sandbox/coding-leases.js";
import { CodingAutoRuns } from "./sandbox/coding-auto.js";
import { handleSandboxCoding } from "./sandbox/coding-http.js";
import { AgentTaskKernel } from "./kernel/service.js";
import type { ProjectContextBudget } from "./kernel/project-context-compiler.js";
import { createCareerTaskHandler } from "./tasks/http.js";
import { createCareerTaskRuntimeResolver } from "./tasks/runtime.js";
import { ModelUsageMeter } from "./tasks/usage-meter.js";
import { AccountModelBudget, AccountModelBudgetError } from "./tasks/account-dispatch.js";
import {
  meteredCloudPrivacyAdapter,
  meteredCodingGenerator,
  meteredLocalOllamaClient,
  meteredToolBuilder,
  measureToolGeneration,
  meteredTrainingAuthor,
  meteredTranslationEngine,
} from "./tasks/metered-adapters.js";
import { createLocalOllamaClient } from "./privacy/local-ollama.js";
import { semanticVerifierFromEnvironment, type SemanticVerifier } from "./verification/semantic-verifier.js";
import { localTrainingAuthor } from "./growth/training-model.js";
import { generateLocalCodingCandidate } from "./sandbox/coding-engine.js";
import type { CareerTaskReasoner } from "./kernel/model-protocol.js";
import { CareerStudio } from "./career-studio/service.js";
import { createCareerStudioHttp } from "./career-studio/http.js";
import type { CareerFinalExportRenderer } from "./career-studio/final-export-http.js";
import type { VerifiedJobResolver } from "./career-studio/verified-jobs.js";
import type { ConfiguredCareerMcpServer } from "./career-studio/mcp-client-http.js";
import type { CloudPrivacyAdapter } from "./privacy/types.js";
import type { loadCareerOperatorConfig } from "./career-studio/operator-config.js";
import { GrowthJourneys, GrowthJourneyError } from "./growth/service.js";
import { handleGrowthJourneys } from "./growth/http.js";
import { LearningPaths } from "./growth/learning-service.js";
import { handleLearning } from "./growth/learning-http.js";
import type { LearningTranslationEngine } from "./growth/learning-translations.js";
import { createPdf2zhEngine } from "./growth/pdf2zh-engine.js";
import { handleEvalsHttp } from "./evals/http.js";
import { SqliteEvalStore } from "./evals/store.js";
import type { EvalRunDependencies } from "./evals/types.js";
import { SourceCredentialVault } from "./sources/credential-vault.js";
import { TrustedIntranetRegistry } from "./sources/intranet-registry.js";
import { AccountSourceLibraryStore } from "./sources/library-store.js";
import { ControlledRemoteTransport, type RawRemoteSender, type RemoteDnsResolver } from "./sources/remote-transport.js";
import { SnapshotStore } from "./sources/snapshot-store.js";
import { EphemeralCloneManager } from "./sources/ephemeral-clone.js";
import { CompositeEvidenceBroker } from "./sources/composite-broker.js";
import { createSourcesHandler } from "./sources/http.js";
import type { LocalOllamaVerifier } from "./sources/egress-policy.js";
import { checkPublicResumeLinks, LocalRepoHarvesterError, scanLocalProjectDirectory } from "./local-repo-harvester/service.js";
import { createCuaDriverService, CuaDriverError, type CuaDriverService } from "./cua-driver/service.js";
import {
  createRuntimeTelemetryCollector,
  normalizeAgentHostRoute,
  runWithSqliteRequestTiming,
} from "./telemetry.js";

// ── Server factory ────────────────────────────────────────────────────────────

export interface ServerOptions {
  port: number;
  host: string;
  /** Allowed origins for CORS (should match job-service origins). */
  allowedOrigins: string[];
  /** Bearer token expected on all requests. */
  authToken: string;
  checkpointer: SqliteSaver;
  /** Optional override used by tests and local development. */
  runsDirectory?: string;
  pricingDbPath?: string;
  pricingSyncEnabled?: boolean;
  pricingNetworkSettingsPath?: string;
  pricingFetchFn?: typeof fetch;
  /** Optional isolated eval runs SQLite path and synthetic API seam for tests. */
  evalDbPath?: string;
  evalApiInvoke?: EvalRunDependencies["apiInvoke"];
  /** Optional registry definitions override for embedded hosts and tests. */
  runtimeDefinitions?: RuntimeAgentDef[];
  /** Global process isolation policy; individual runs may tighten it. */
  sandboxMode?: SandboxMode;
  /** Separate opt-in evidence/history store; never the resume or jobs database. */
  understandingDirectory?: string;
  understandingTurnTimeoutMs?: number;
  /** @deprecated Legacy turns are retired. Use careerTaskReasoner for isolated task fixtures. */
  understandingReasoner?: (runtime: UnderstandingRuntime) => Promise<UnderstandingReasoner>;
  /** Trusted synthetic task fixture only; never accepted from HTTP. */
  careerTaskReasoner?: (runtime: UnderstandingRuntime) => Promise<CareerTaskReasoner>;
  /** Host startup policy; not supplied by task prompts or the HTTP request. */
  projectContextBudget?: ProjectContextBudget;
  /** Trusted metadata fixture; never accepted from HTTP. */
  careerStudioLocalClient?: (runtime: StudioLocalRuntime) => LocalOllamaClient;
  /** Local semantic draft check. "environment" reads BETTERME_SEMANTIC_VERIFIER*
   * (default: pinned local gemma4:e2b-it-qat; "off" disables). Omitted means none,
   * so embedded/test hosts never reach a local daemon implicitly. */
  careerSemanticVerifier?: SemanticVerifier | "environment";
  /** Separate OAuth store; never a resume/jobs database or a CLI auth directory. */
  chatGptDirectory?: string;
  chatGptAuthorizationUnavailableReason?: string;
  /** OS-backed credential encryption provider for @siwc/local (e.g., Electron safeStorage IPC). */
  chatGptCredentialEncryption?: CredentialEncryption;
  /** Optional isolated transport, encryption, local-Ollama verifier, and git test seams for remote sources. */
  sourceCredentialEncryption?: CredentialEncryption;
  sourceTransportSend?: RawRemoteSender;
  sourceTransportResolveDns?: RemoteDnsResolver;
  verifyLocalOllama?: LocalOllamaVerifier;
  allowLocalTestGitRepos?: boolean;
  /** Trusted embedding/testing seam, never supplied through HTTP. */
  chatGptService?: ChatGptPlanService;
  /** New owner-only root. Legacy runs, sessions, credentials and checkpoints are never claimed. */
  identityDirectory?: string;
  /** Controlled-clock acceptance seam; never exposed in production HTTP or CLI. */
  learningClock?: () => number;
  /** Trusted isolated QA seam; HTTP cannot select a training author or executable. */
  learningTrainingAuthor?: import("./growth/training-model.js").TrainingAuthor;
  /** Trusted PDF converter installation/QA seam. No HTTP executable, URL or credentials. */
  learningTranslationEngine?: LearningTranslationEngine;
  /** Trusted installation configuration, never accepted from an HTTP request. */
  oidc?: OidcOptions;
  /** Trusted single-OS-user embedding only. Not exposed by CLI or HTTP. Unsafe for account isolation. */
  trustedSingleUserRuntimeExecution?: boolean;
  /** Trusted synthetic regression seam only; no HTTP-provided executables/runners. */
  nativeProcessRunner?: NativeProcessRunner;
  /** Trusted regression seam only; HTTP cannot supply executable source/builders. */
  capabilityBuilder?: ToolBuilder;
  /** Local coding contract fixtures for trusted embeddings; never configurable by HTTP. */
  sandboxCoding?: Pick<ConstructorParameters<typeof CodingTaskService>[0],"generate"|"resolveModel">;
  /** Trusted operator configuration; HTTP/model output cannot install servers. */
  careerMcpServers?: readonly ConfiguredCareerMcpServer[];
  careerPrivacyCloud?: CloudPrivacyAdapter;
  careerOperator?: Awaited<ReturnType<typeof loadCareerOperatorConfig>>;
  /** Trusted Vork installation path only. Source scenes are never accepted. */
  careerVorkBinary?: string;
  /** Trusted device-mirror service seam for unit/HTTP tests; never supplied from HTTP. */
  deviceMirrorService?: DeviceMirrorService;
  /** Trusted phone-use service seam for unit/HTTP tests; never supplied from HTTP. */
  phoneUseService?: PhoneUseService;
  /** Trusted cua-driver service seam for unit/HTTP tests; never supplied from HTTP. */
  cuaDriverService?: CuaDriverService;
  /** Installation-owned renderer; browser requests cannot select executables. */
  careerFinalExportRenderer?: CareerFinalExportRenderer;
  /** Read-only JobService authority; HTTP coordinate flags are never trusted. */
  careerVerifiedJobResolver?: VerifiedJobResolver;
}

const AGENT_COMPRESS_MIN_BYTES = 1024;

function negotiateAgentEncoding(acceptEncoding: string | string[] | undefined): "br" | "gzip" | null {
  if (!acceptEncoding) return null;
  const header = Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding;
  const lower = header.toLowerCase();
  if (/\bbr\b/.test(lower)) return "br";
  if (/\bgzip\b/.test(lower)) return "gzip";
  return null;
}

function jsonResponse(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  const encoding = payload.byteLength >= AGENT_COMPRESS_MIN_BYTES
    ? negotiateAgentEncoding(res.req?.headers["accept-encoding"])
    : null;
  if (encoding) {
    const finish = (err: Error | null, compressed: Buffer) => {
      if (res.destroyed || res.writableEnded) return;
      if (!err && compressed.byteLength < payload.byteLength) {
        res.writeHead(status, {
          "Content-Type": "application/json",
          "Content-Encoding": encoding,
          "Content-Length": compressed.byteLength,
        });
        res.end(compressed);
        return;
      }
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": payload.byteLength,
      });
      res.end(payload);
    };
    if (encoding === "br") {
      brotliCompress(payload, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }, finish);
    } else {
      gzip(payload, { level: 3 }, finish);
    }
    return;
  }
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": payload.byteLength,
  });
  res.end(payload);
}

async function readBody(req: http.IncomingMessage, maxBytes = 16 * 1024 * 1024, allowEmpty = false): Promise<unknown> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  let oversized = false;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    byteLength += buffer.length;
    if (byteLength > maxBytes) {
      oversized = true;
      continue;
    }
    chunks.push(buffer);
  }
  if (oversized) {
    const error = Object.assign(new Error("request_body_too_large"),{code:"request_body_too_large",status:413});
    error.name = "PayloadTooLargeError";
    throw error;
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (allowEmpty && !text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw Object.assign(new Error("invalid_json_body"), { name: "BadJsonBodyError", status: 400 });
    }
    throw error;
  }
}

export function createAgentServer(opts: ServerOptions): http.Server {
  const runtimeRegistry = new RuntimeRegistry({ definitions: opts.runtimeDefinitions });
  const understandingRegistry = new RuntimeRegistry({ definitions: opts.runtimeDefinitions });
  let runtimeScan: Promise<unknown> | undefined;
  const identityRoot = opts.identityDirectory ?? path.join(opts.runsDirectory ?? path.dirname(resolveCheckpointPath()), "accounts-v1");
  const identities = new IdentityService(identityRoot);
  const pricingFixture = process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT || opts.careerTaskReasoner);
  const pricingDirectory = (opts.runsDirectory || opts.identityDirectory)
    ? path.resolve(opts.runsDirectory ?? identityRoot)
    : path.dirname(resolveCheckpointPath());
  const pricingPath = opts.pricingDbPath ?? path.join(pricingDirectory, "model-pricing.sqlite");
  const allowPricingNetwork = opts.pricingSyncEnabled ?? !pricingFixture;
  let pricingSync: PricingSyncService | undefined;
  const getPricing = () => pricingSync ??= new PricingSyncService(new SqlitePricingStore(pricingPath), {
    allowNetwork: allowPricingNetwork,
    networkSettingsPath: opts.pricingNetworkSettingsPath,
    fetchFn: opts.pricingFetchFn,
  });
  const jobSearchPreviewOwners = new Set<string>();
  const codingLeases = new CodingLeases(identityRoot);
  const codingOwners = new Map<string,{tasks:CodingTaskService;auto:CodingAutoRuns}>();
  const oidc = opts.oidc ? new OidcService(opts.oidc, identities) : undefined;
  function makeOwner(principal: Principal) {
    // principal.id is server-generated and authenticated, never a request path/body field.
    const root = path.join(identityRoot, "owners", principal.id);
    const recovery = new RecoveryCatalog(root, principal.id);
    const store = new OwnedStore(path.join(root, "records"), principal.id,
      (namespace, key) => namespace === "continuity" ? recovery.continuity(key) : Promise.resolve(undefined));
    const forbiddenRoots = [identityRoot, path.dirname(resolveCheckpointPath()),
      ...[opts.runsDirectory, opts.understandingDirectory, opts.chatGptDirectory].filter((value): value is string => Boolean(value))];
    const sourcesDir = path.join(root, "sources-v1");
    const intranetRegistry = new TrustedIntranetRegistry({ ownerId: principal.id, directory: sourcesDir });
    const sourceCredentials = new SourceCredentialVault({
      ownerId: principal.id,
      directory: sourcesDir,
      ...(opts.sourceCredentialEncryption ?? opts.chatGptCredentialEncryption
        ? { encryption: opts.sourceCredentialEncryption ?? opts.chatGptCredentialEncryption }
        : {}),
    });
    const sourceLibrary = new AccountSourceLibraryStore({ ownerId: principal.id, directory: sourcesDir });
    const sourceTransport = new ControlledRemoteTransport({
      intranetRegistry,
      ...(opts.sourceTransportSend ? { send: opts.sourceTransportSend } : {}),
      ...(opts.sourceTransportResolveDns ? { resolveDns: opts.sourceTransportResolveDns } : {}),
    });
    const snapshotStore = new SnapshotStore({ directory: path.join(root, "remote-snapshots") });
    const ephemeralClones = new EphemeralCloneManager({
      directory: path.join(root, "ephemeral-sources"),
      transport: sourceTransport,
      allowLocalTestRepos: opts.allowLocalTestGitRepos === true,
    });
    // Startup orphan sweep: ensure zero stale temporary clones survive restarts.
    void ephemeralClones.sweepOrphans().catch(() => {});
    const compositeBroker = new CompositeEvidenceBroker({
      ownerId: principal.id,
      transport: sourceTransport,
      credentialVault: sourceCredentials,
      intranetRegistry,
      snapshotStore,
      ephemeralClones,
      forbiddenRoots,
    });
    const handleSources = createSourcesHandler({
      ownerId: principal.id,
      broker: compositeBroker,
      library: sourceLibrary,
      credentials: sourceCredentials,
      instances: intranetRegistry,
      readBody,
      sendJson: jsonResponse,
    });
    const understanding = new ProjectUnderstandingService({ storageDir: path.join(root, "understanding"), turnTimeoutMs: opts.understandingTurnTimeoutMs,
      recovered: id => recovery.session(id),
      broker: compositeBroker,
    });
    const chatGpt = new ChatGptPlanService({
      directory: path.join(root, "chatgpt"),
      authorizationUnavailableReason: opts.chatGptAuthorizationUnavailableReason,
      ...(opts.chatGptCredentialEncryption ? { credentialEncryption: opts.chatGptCredentialEncryption } : {}),
    });
    // A trusted injected fixture is single-owner only; it can never become a shared credential service.
    const provider: ChatGptPlanService = opts.chatGptService && owners.size === 0 ? opts.chatGptService : chatGpt;
    const nativeTools = new NativeAccountTools({ directory: path.join(root, "native-tools-v1"), registry: understandingRegistry, runner: opts.nativeProcessRunner });
    const routing = new AgentRouting({ directory: path.join(root, "routing-v1"), native: nativeTools, scan: async () => { await understandingRegistry.discoverExecutables(); } });
    const accountBudget = new AccountModelBudget({ ownerId: principal.id, directory: path.join(root, "model-dispatch-v1") });
    // Metering wraps the pinned client lazily, after modelUsage exists.
    const semanticVerifier = opts.careerSemanticVerifier === "environment"
      ? semanticVerifierFromEnvironment(process.env, (client, model) => meteredLocalOllamaClient(modelUsage, client, model))
      : opts.careerSemanticVerifier;
    const careerTasks = new AgentTaskKernel({ ownerId: principal.id, directory: path.join(root, "career-tasks-v1"), accountBudget,
      ...(semanticVerifier ? { semanticVerifier } : {}),
      validateStudioAnalysis: async (task, access) => {
        try { await getStudioHttp().studio.validateAnalysis(task, access); }
        catch (error) { if (error instanceof StudioError) throw new CareerTaskError(error.code, error.status); throw error; }
      },
      validateStudioCommittee: async (task, access) => {
        try { return await getStudioHttp().studio.validateAnalysis(task, access); }
        catch (error) { if (error instanceof StudioError) throw new CareerTaskError(error.code, error.status); throw error; }
      },
      broker: compositeBroker,
    });
    const modelUsage = new ModelUsageMeter({
      filePath: path.join(root, "usage-metrics.json"), accountBudget,
      getPricingCatalog: () => {
        try { return getPricing().snapshot(); }
        catch { return undefined; } // A cache I/O failure must never turn a successful inference into a failed task.
      },
      onUnknownModel: allowPricingNetwork ? (label, catalog) => {
        if (catalog) pricingSync?.ensureFreshForModels([label], catalog);
      } : undefined,
    });
    const taskRuntime = createCareerTaskRuntimeResolver({ nativeTools, routing, chatGpt: provider, usage: modelUsage, reasoner: opts.careerTaskReasoner, projectContextBudget:opts.projectContextBudget,
      ...(opts.verifyLocalOllama ? { verifyLocalOllama: opts.verifyLocalOllama } : {}),
      scan: async () => { await understandingRegistry.discoverExecutables(); } });
    // Studio's private ledger is opt-in. Ordinary resume/routing requests must
    // not create its stores or depend on its optional renderer/adapters.
    let studioHttp: ReturnType<typeof createCareerStudioHttp> | undefined;
    const getStudioHttp = () => {
      if (studioHttp) return studioHttp;
      const studioBroker = new EvidenceBroker({ forbiddenRoots: [identityRoot, path.dirname(resolveCheckpointPath()),
        ...[opts.runsDirectory, opts.understandingDirectory, opts.chatGptDirectory].filter((value): value is string => Boolean(value))] });
      const studio = new CareerStudio({ ownerId: principal.id, directory: path.join(root, "career-studio-v1"), vorkBinary: opts.careerVorkBinary, resolveVerifiedJob: opts.careerVerifiedJobResolver,
        ...(opts.careerOperator ? { resolveVorkBinary: () => opts.careerOperator!.getVorkBinary() } : {}),
        broker: studioBroker,
        committeeTasks: {
          get: async (id, access) => { if (!await access.valid()) throw new StudioError("studio_interaction_invalid", 403);
            const task = await careerTasks.readTask(id); if (task.kind !== "studio_committee") throw new StudioError("studio_operation_not_found", 404); return task; },
          list: async (contextId, access) => { if (!await access.valid()) throw new StudioError("studio_interaction_invalid", 403);
            return (await careerTasks.listTasks()).filter((task): task is import("@better-me/agent-contracts").StudioCommitteeTask => task.kind === "studio_committee" && task.request.contextId === contextId); },
          describe: (id, access) => careerTasks.describeStudioCommittee(id, access),
          review: (id, access) => careerTasks.reviewStudioCommittee(id, access),
        },
        localClient: (runtime) => meteredLocalOllamaClient(
          modelUsage,
          opts.careerStudioLocalClient
            ? opts.careerStudioLocalClient(runtime)
            : createLocalOllamaClient({ model: runtime.model, expectedDigest: runtime.modelDigest }),
          runtime.model,
        ),
      });
      studioHttp = createCareerStudioHttp({ studio, ownerId: principal.id, baseURL: serverOrigin(), allowedOrigins: [...new Set([...opts.allowedOrigins, serverOrigin()])],
        mcpServers: opts.careerMcpServers, cloud: meteredCloudPrivacyAdapter(modelUsage, opts.careerOperator?.configuredCloud ?? opts.careerPrivacyCloud),
        localEmbeddingClient: (runtime, embedding) => meteredLocalOllamaClient(modelUsage, createLocalOllamaClient({
          model: runtime.model, expectedDigest: runtime.modelDigest, embeddingModel: embedding.model, expectedEmbeddingDigest: embedding.modelDigest,
        }), runtime.model, embedding.model),
        ...(opts.careerOperator ? { getMcpServers: () => opts.careerOperator!.getMcpServers(), assertConfiguration: () => opts.careerOperator!.assertCurrent() } : {}),
        readInterviewKit: (id, access) => getLearning().training.get(id, access),
        privacyBroker: studioBroker, finalExportRenderer: opts.careerFinalExportRenderer, readBody, sendJson: jsonResponse });
      return studioHttp;
    };
    let growthJourneys: GrowthJourneys | undefined;
    let growthKernel: AgentTaskKernel | undefined;
    let learning: LearningPaths | undefined;
    let learningKernel: AgentTaskKernel | undefined;
    const getLearning = () => {
      learningKernel ??= new AgentTaskKernel({ ownerId: principal.id, directory: path.join(root, "growth-material-tasks-v1"), accountBudget });
      return learning ??= new LearningPaths({ ownerId: principal.id, directory: path.join(root, "growth-learning-v1"), kernel: learningKernel, clock: opts.learningClock,
        trainingAuthor: meteredTrainingAuthor(modelUsage, opts.learningTrainingAuthor ?? localTrainingAuthor),
        trainingCareerTarget: async (ref, access) => {
          if (!await access.valid()) return undefined;
          const saved = await store.read("growth", ref.workspaceKey);
          const state = CoachStateSchema.safeParse(saved?.value);
          return state.success && await access.valid() ? resolveCareerTrainingTarget(state.data, ref) : undefined;
        },
        trainingMockInterviewSource: async (ref, access) => {
          if (!await access.valid()) return undefined;
          let task;
          try {
            task = await careerTasks.readTask(ref.taskId);
          } catch {
            return undefined;
          }
          if (
            !(await access.valid()) ||
            task.ownerId !== principal.id ||
            task.kind !== "mock_interview" ||
            task.status !== "completed" ||
            !task.interview.receipt
          ) {
            return undefined;
          }
          const item = task.interview.receipt.answers.find(entry => entry.answerId === ref.answerId);
          if (!item || (item.assessment !== "partial" && item.assessment !== "unsupported")) return undefined;
          return {
            taskId: task.id,
            answerId: item.answerId,
            quote: item.quote.trim().slice(0, 1600),
            assessment: item.assessment,
            gap: item.gap.trim().slice(0, 600),
            focusQuestion: task.interview.focus.question.trim().slice(0, 600),
            gapItem: task.interview.focus.gapItem.trim().slice(0, 400),
            // Only non-default modes, so legacy kit provenance stays byte-identical.
            ...mockInterviewModeIdentity(task.interview),
          };
        },
        translationEngine: meteredTranslationEngine(modelUsage, opts.learningTranslationEngine ?? createPdf2zhEngine({ python: process.env["BETTERME_PDF2ZH_PYTHON"], assets: process.env["BETTERME_PDF2ZH_ASSETS"] })) });
    };
    const getGrowthJourneys = () => {
      // Synthetic validation uses the existing Kernel implementation, but never
      // scans or claims the user's real career-task history or root ledger.
      growthKernel ??= new AgentTaskKernel({ ownerId: principal.id, directory: path.join(root, "growth-synthetic-tasks-v1"), accountBudget });
      return growthJourneys ??= new GrowthJourneys({ ownerId: principal.id, directory: path.join(root, "growth-journeys-v1"), kernel: growthKernel });
    };
    const closeGrowthJourneys = async () => { try { await growthJourneys?.close(); await learning?.close(); } finally { await growthKernel?.close(); await learningKernel?.close(); } };
    const invalidateGrowthSession = async (session: string) => { growthJourneys?.invalidateSession(session); learning?.invalidateSession(session); await growthKernel?.invalidateSession(session); await learningKernel?.invalidateSession(session); };
    let runManager: AgentRunManager | undefined;
    const getRunManager = () => runManager ??= new AgentRunManager({ registry: runtimeRegistry, rootDirectory: path.join(root, "runs"), sandboxMode: opts.sandboxMode });
    let evalStore: SqliteEvalStore | undefined;
    const evalStorePath = opts.evalDbPath && owners.size === 0 ? opts.evalDbPath : path.join(root, "eval-runs.sqlite");
    const getEvalStore = () => evalStore ??= new SqliteEvalStore(evalStorePath);
    const closeEvalStore = () => { evalStore?.close(); };
    return { understanding, nativeTools, routing, careerTasks, taskRuntime, getGrowthJourneys, getLearning, closeGrowthJourneys, invalidateGrowthSession, getStudioHttp, peekStudioHttp: () => studioHttp, chatGpt: provider, recovery, store,
      getRunManager, peekRunManager: () => runManager, getEvalStore, closeEvalStore, compositeBroker, handleSources,
      handleChatGpt: createChatGptHandler({ service: provider, allowedOrigins: opts.allowedOrigins, readBody, sendJson: jsonResponse }),
      handleRouting: createRoutingHandler({ service: routing, readBody, sendJson: jsonResponse }),
      modelUsage, accountBudget,
      handleCareerTasks: createCareerTaskHandler({ ownerId:principal.id, service: careerTasks, readBody, sendJson: jsonResponse,
        resolveReasoner: async (runtime, lease, task, cancel) => {
          if (task.kind === "studio_analysis" || task.kind === "studio_committee") {
            if (!isDeepStrictEqual(runtime, studioAnalysisRuntime(task.request.runtime.model))) throw Object.assign(new Error("studio_task_runtime_mismatch"), { code: "studio_task_runtime_mismatch", status: 422 });
            await getStudioHttp().studio.validateAnalysis(task, lease);
          }
          return taskRuntime(runtime, lease, task, cancel);
        },
      }),
      handleUnderstanding: createUnderstandingHandler({ service: understanding, registry: understandingRegistry,
        nativeTools: opts.trustedSingleUserRuntimeExecution ? undefined : nativeTools,
        allowNativeExecution: opts.trustedSingleUserRuntimeExecution === true,
        ensureRuntimeScan: async () => { await understandingRegistry.discoverExecutables(); }, readBody, sendJson: jsonResponse }),
    };
  }
  const owners = new Map<string, ReturnType<typeof makeOwner>>();
  const ownerStreams = new Map<string, Set<http.ServerResponse>>();
  const capabilityOwners = new Map<string, CareerCapabilities>();
  const activeEvalRuns = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  const capabilitySession = (cookie: string | undefined) => createHash("sha256")
    .update((cookie ?? "").split(";").map(item => item.trim()).find(item => item.startsWith("betterme_session=")) ?? "").digest("hex");
  const invalidateCapabilitySession = async (cookie: string | undefined) => {
    if (!cookie) return;
    const previous = await identities.authenticate(cookie);
    if (previous) {
      owners.get(previous.id)?.taskRuntime.invalidateSession(capabilitySession(cookie));
      await codingLeases.revoke(previous.id,capabilitySession(cookie));
      await capabilityOwners.get(previous.id)?.invalidateSession(capabilitySession(cookie));
      await owners.get(previous.id)?.nativeTools.invalidateSession(capabilitySession(cookie));
      await owners.get(previous.id)?.routing.invalidateSession(capabilitySession(cookie));
      await owners.get(previous.id)?.careerTasks.invalidateSession(capabilitySession(cookie));
      await owners.get(previous.id)?.invalidateGrowthSession(capabilitySession(cookie));
      await owners.get(previous.id)?.peekStudioHttp()?.invalidateSession(capabilitySession(cookie));
    }
  };

  async function ensureRuntimeScan(): Promise<void> {
    if (runtimeRegistry.list().length > 0) return;
    runtimeScan ??= (opts.trustedSingleUserRuntimeExecution ? runtimeRegistry.scan() : runtimeRegistry.discoverExecutables()).finally(() => { runtimeScan = undefined; });
    await runtimeScan;
  }

  const sandboxBuildService = new SandboxBuildService();
  const activeDeviceMirror = opts.deviceMirrorService ?? defaultDeviceMirrorService;
  const activePhoneUse =
    opts.phoneUseService ?? createPhoneUseService({ deviceMirrorService: activeDeviceMirror });
  const activeCuaDriver = opts.cuaDriverService ?? createCuaDriverService();
  const mirrorTicketStore = new StreamTicketStore({ ttlMs: 30_000 });

  function serverOrigin() {
    const address = server.address(), port = address && typeof address === "object" ? address.port : opts.port;
    const host = opts.host === "0.0.0.0" || opts.host === "::" ? "127.0.0.1" : opts.host;
    return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
  }

  function isLoopbackRemote(address: string | undefined): boolean {
    if (!address) return false;
    return address === "127.0.0.1"
      || address === "::1"
      || address === "::ffff:127.0.0.1"
      || /^127\.\d+\.\d+\.\d+$/.test(address)
      || /^::ffff:127\.\d+\.\d+\.\d+$/.test(address);
  }

  function isLoopbackOriginUrl(candidate: string): boolean {
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host.endsWith(".localhost");
    } catch {
      return false;
    }
  }

  const localDevTelemetryAllowed = opts.allowedOrigins.length > 0 && opts.allowedOrigins.every(isLoopbackOriginUrl);
  const telemetry = createRuntimeTelemetryCollector("agent-host");

  const server = http.createServer((req, res) => runWithSqliteRequestTiming(async () => {
    let routeLabel = `${(req.method ?? "GET").toUpperCase()} /invalid`;
    telemetry.instrumentResponse(res, () => routeLabel);
    // ── CORS ──────────────────────────────────────────────────────────────────
    const origin = req.headers["origin"] ?? "";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Origin, Accept-Encoding");
    const allowedOrigin = opts.allowedOrigins.includes(origin) || origin === serverOrigin();
    if (origin && !allowedOrigin) return jsonResponse(res, 403, { error: "origin_rejected" });
    if (typeof origin === "string" && allowedOrigin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-BetterMe-Owner");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const { pathname } = url;
    routeLabel = normalizeAgentHostRoute(req.method, pathname);
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    // Capsule/MCP capabilities use their own narrow, expiring bearer tokens;
    // never require or expose the private installation transport token here.
    if (pathname.startsWith("/api/v1/agent/career-studio/public/")) {
      for (const owner of owners.values()) if (await owner.peekStudioHttp()?.handlePublic(req, res, pathname)) return;
      return jsonResponse(res, 404, { error: "public_capability_unavailable" });
    }
    // Only the registered OIDC callback is a browser navigation without the transport token.
    // Its own one-use state + browser cookie + nonce + PKCE + signed JWT checks are mandatory.
    if (await handlePublicOidcCallback(req, res, pathname, url, oidc, identities, invalidateCapabilitySession)) return;
    // ── Auth ──────────────────────────────────────────────────────────────────
    const auth = req.headers["authorization"] ?? "";
    const expectedBearer = Buffer.from(`Bearer ${opts.authToken}`, "utf8");
    const actualBearer = Buffer.from(auth, "utf8");
    const bearerMatched = actualBearer.length === expectedBearer.length && timingSafeEqual(actualBearer, expectedBearer);
    if (req.method === "GET" && pathname === "/api/v1/agent/perf") {
      if (req.headers["sec-fetch-site"] === "cross-site") {
        return jsonResponse(res, 403, { error: "origin_rejected" });
      }
      if (auth.length > 0) {
        if (!bearerMatched) return jsonResponse(res, 401, { error: "unauthorized" });
        return jsonResponse(res, 200, telemetry.snapshot());
      }
      if (localDevTelemetryAllowed && isLoopbackRemote(req.socket.remoteAddress)) {
        return jsonResponse(res, 200, telemetry.snapshot());
      }
      return jsonResponse(res, 401, { error: "unauthorized" });
    }
    if (!bearerMatched) {
      return jsonResponse(res, 401, { error: "unauthorized" });
    }

    try {
      // Keep the browser health probe explicit; probing an unknown checkpoint
      // thread produces noisy 404s even when the daemon is healthy.
      if (req.method === "GET" && pathname === "/api/v1/agent/health") {
        return jsonResponse(res, 200, { status: "ok", service: "agent-host" });
      }
      const principal = (req.method === "GET" && pathname === "/api/v1/agent/identity/providers") ||
        (req.method === "POST" && ["/api/v1/agent/identity/register", "/api/v1/agent/identity/sign-in"].includes(pathname))
        ? null
        : await identities.authenticate(req.headers.cookie);
      if (await handlePublicIdentityRoutes(req, res, pathname, url, origin, opts.allowedOrigins, identities, oidc, principal ?? null, invalidateCapabilitySession, readBody, jsonResponse)) {
        return;
      }
      if (!principal) return jsonResponse(res, 401, { error: "identity_required" });
      if (req.headers["x-betterme-owner"] !== principal.id) return jsonResponse(res, 409, { error: "identity_changed" });
      if (await handleAuthenticatedIdentityRoutes(req, res, pathname, principal, identities, oidc, ownerStreams, invalidateCapabilitySession, jsonResponse)) {
        return;
      }
      const isCurrentOwner = async () => (await identities.authenticate(req.headers.cookie))?.id === principal.id;
      if (await handleJobSearchHttp(req, res, pathname, { ownerId: principal.id, activeOwners: jobSearchPreviewOwners, isCurrentOwner, readBody, sendJson: jsonResponse })) {
        return;
      }
      // ── Device Mirror (macOS ScreenCaptureKit iOS + Android scrcpy + WS ticket) ─
      if (req.method === "GET" && pathname === "/api/v1/agent/device-mirror/status") {
        return jsonResponse(res, 200, await activeDeviceMirror.getStatus());
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/launch") {
        const body = z.object({
          target: z.enum(["iphone-mirroring", "quicktime"]),
        }).strict().parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activeDeviceMirror.launch(body.target));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/open-privacy") {
        const body = z.object({
          pane: z.enum(["screen-recording", "accessibility"]),
        }).strict().parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activeDeviceMirror.openPrivacy(body.pane));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/hide-native") {
        const rawBody = await readBody(req, 16 * 1024, true);
        const parsed =
          rawBody === undefined
            ? undefined
            : z
                .object({
                  parkX: z.number().finite().min(-16000).max(16000).optional(),
                  parkY: z.number().finite().min(-16000).max(16000).optional(),
                })
                .strict()
                .parse(rawBody);
        return jsonResponse(
          res,
          200,
          await activeDeviceMirror.hideNativeWindow(
            parsed && parsed.parkX !== undefined && parsed.parkY !== undefined
              ? { parkX: parsed.parkX, parkY: parsed.parkY }
              : undefined,
          ),
        );
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/show-native") {
        const rawBody = await readBody(req, 16 * 1024, true);
        if (rawBody !== undefined) {
          z.object({}).strict().parse(rawBody);
        }
        return jsonResponse(res, 200, await activeDeviceMirror.showNativeWindow());
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/android/connect") {
        const body = z.object({
          address: z.string().trim().min(3).max(128).regex(STRICT_ADB_WIFI_ADDRESS_RE),
        }).strict().parse(await readBody(req, 16 * 1024));
        if (!isValidAdbWifiAddress(body.address)) {
          return jsonResponse(res, 400, { error: "invalid_request" });
        }
        return jsonResponse(res, 200, await activeDeviceMirror.connectAndroid(body.address));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/stream-ticket") {
        const body = z.object({
          deviceType: z.enum(["ios-continuity", "android-scrcpy"]),
          serial: z.string().trim().min(1).max(128).optional(),
          maxDim: z.number().int().min(360).max(2560).optional(),
          fps: z.number().int().min(15).max(60).optional(),
        }).strict().parse(await readBody(req, 16 * 1024));
        const minted = mirrorTicketStore.mint({
          ownerId: principal.id,
          deviceType: body.deviceType,
          ...(body.serial ? { serial: body.serial } : {}),
          ...(body.maxDim !== undefined ? { maxDim: body.maxDim } : {}),
          ...(body.fps !== undefined ? { fps: body.fps } : {}),
        });
        const address = server.address();
        const actualPort = address && typeof address === "object" ? address.port : opts.port;
        const wsPath = `/api/v1/agent/device-mirror/stream?ticket=${minted.ticket}`;
        const wsUrl = `ws://127.0.0.1:${actualPort}${wsPath}`;
        return jsonResponse(res, 200, {
          ok: true,
          ticket: minted.ticket,
          wsPath,
          wsUrl,
          deviceType: body.deviceType,
          expiresAt: minted.expiresAt,
        });
      }
      // ── Phone-Use Visual Perception & 5-Platform Collector (authenticated owner) ─
      if (req.method === "GET" && pathname === "/api/v1/agent/phone-use/status") {
        return jsonResponse(res, 200, await activePhoneUse.driver.getStatus());
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/observe") {
        const rawBody = await readBody(req, 32 * 1024, true);
        const body =
          rawBody === undefined
            ? {}
            : z
                .object({
                  platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]).optional(),
                  deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
                  serial: z.string().trim().min(1).max(128).optional(),
                  renderSom: z.boolean().optional(),
                  fast: z.boolean().optional(),
                })
                .strict()
                .parse(rawBody);
        return jsonResponse(res, 200, await activePhoneUse.driver.observe(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/tap") {
        const body = z
          .object({
            x: z.number().finite().min(0).max(1).optional(),
            y: z.number().finite().min(0).max(1).optional(),
            targetText: z.string().trim().min(1).max(200).optional(),
            index: z.number().int().min(0).max(50).optional(),
            deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
            serial: z.string().trim().min(1).max(128).optional(),
          })
          .strict()
          .refine(
            (val) =>
              Boolean(val.targetText) ||
              (typeof val.x === "number" && typeof val.y === "number"),
            "Either targetText or both x and y coordinates are required.",
          )
          .parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activePhoneUse.driver.tap(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/swipe") {
        const body = z
          .object({
            from: z.tuple([z.number().finite().min(0).max(1), z.number().finite().min(0).max(1)]),
            to: z.tuple([z.number().finite().min(0).max(1), z.number().finite().min(0).max(1)]),
            durationMs: z.number().int().min(80).max(2000).optional(),
            deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
            serial: z.string().trim().min(1).max(128).optional(),
          })
          .strict()
          .parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activePhoneUse.driver.swipe(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/type") {
        const body = z
          .object({
            text: z.string().min(1).max(1000),
            submit: z.boolean().optional(),
            deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
            serial: z.string().trim().min(1).max(128).optional(),
          })
          .strict()
          .parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activePhoneUse.driver.type(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/key") {
        const body = z
          .object({
            key: z.enum(["home", "back", "switcher", "enter", "spotlight", "escape", "clear"]),
            deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
            serial: z.string().trim().min(1).max(128).optional(),
          })
          .strict()
          .parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activePhoneUse.driver.key(body));
      }
      const phoneVisionModelSchema = z
        .object({
          provider: z.enum(["openai-compatible", "gemini", "ollama", "custom"]).optional(),
          baseUrl: z.string().url().max(500).optional(),
          model: z.string().trim().min(1).max(120),
          apiKey: z.string().max(4096).optional(),
        })
        .strict();
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/apps/discover") {
        const rawBody = await readBody(req, 16 * 1024, true);
        const body =
          rawBody === undefined
            ? {}
            : z
                .object({
                  strategy: z.enum(["auto", "fast", "spotlight", "homescreen"]).optional(),
                  platforms: z
                    .array(z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]))
                    .min(1)
                    .max(5)
                    .optional(),
                  deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
                  serial: z.string().trim().min(1).max(128).optional(),
                  visionModel: phoneVisionModelSchema.optional(),
                })
                .strict()
                .parse(rawBody);
        return jsonResponse(res, 200, await activePhoneUse.navigator.discoverApps(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/apps/launch") {
        const body = z
          .object({
            platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]),
            deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
            serial: z.string().trim().min(1).max(128).optional(),
            visionModel: phoneVisionModelSchema.optional(),
          })
          .strict()
          .parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activePhoneUse.navigator.launchApp(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/apps/search") {
        const body = z
          .object({
            platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]),
            keyword: z.string().trim().min(1).max(120),
            city: z.string().trim().min(1).max(40).optional(),
            deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
            serial: z.string().trim().min(1).max(128).optional(),
            visionModel: phoneVisionModelSchema.optional(),
          })
          .strict()
          .parse(await readBody(req, 16 * 1024));
        return jsonResponse(res, 200, await activePhoneUse.navigator.searchJobs(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/start") {
        const body = z
          .object({
            platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]),
            maxJobs: z.number().int().min(1).max(50).optional(),
            openDetail: z.boolean().optional(),
            maxScrolls: z.number().int().min(1).max(30).optional(),
            autoRun: z.boolean().optional(),
            keyword: z.string().trim().min(1).max(120).optional(),
            city: z.string().trim().min(1).max(40).optional(),
            autoNavigate: z.boolean().optional(),
            deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
            serial: z.string().trim().min(1).max(128).optional(),
            visionModel: phoneVisionModelSchema.optional(),
          })
          .strict()
          .parse(await readBody(req, 16 * 1024));
        return jsonResponse(
          res,
          200,
          await activePhoneUse.collector.startCollection(principal.id, body),
        );
      }
      if (req.method === "GET" && pathname === "/api/v1/agent/phone-use/collect/status") {
        const rawSessionId = url.searchParams.get("sessionId") ?? undefined;
        const sessionId =
          rawSessionId !== undefined
            ? z.string().trim().min(1).max(128).parse(rawSessionId)
            : undefined;
        return jsonResponse(
          res,
          200,
          activePhoneUse.collector.getCollectionStatus(principal.id, sessionId),
        );
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/step") {
        const rawBody = await readBody(req, 16 * 1024, true);
        const body =
          rawBody === undefined
            ? {}
            : z
                .object({ sessionId: z.string().trim().min(1).max(128).optional() })
                .strict()
                .parse(rawBody);
        return jsonResponse(
          res,
          200,
          await activePhoneUse.collector.stepCollection(principal.id, body.sessionId),
        );
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/resume") {
        const rawBody = await readBody(req, 16 * 1024, true);
        const body =
          rawBody === undefined
            ? {}
            : z
                .object({ sessionId: z.string().trim().min(1).max(128).optional() })
                .strict()
                .parse(rawBody);
        return jsonResponse(
          res,
          200,
          await activePhoneUse.collector.resumeCollection(principal.id, body.sessionId),
        );
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/stop") {
        const rawBody = await readBody(req, 16 * 1024, true);
        const body =
          rawBody === undefined
            ? {}
            : z
                .object({ sessionId: z.string().trim().min(1).max(128).optional() })
                .strict()
                .parse(rawBody);
        return jsonResponse(
          res,
          200,
          await activePhoneUse.collector.stopCollection(principal.id, body.sessionId),
        );
      }
      // ── vork 3D Raytracing Engine (authenticated owner + validated preset only) ─
      if (req.method === "GET" && pathname === "/api/v1/agent/vork/status") {
        return jsonResponse(res, 200, vorkService.getStatus());
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/vork/render") {
        const request = z.object({
          presetId: z.string().min(1).max(64).optional(),
          resolution: z.tuple([z.number().int().min(64).max(4096), z.number().int().min(64).max(4096)]).optional(),
          profile: z.enum(["std/draft", "std/final", "std/path"]).optional(),
          samples: z.number().int().min(4).max(128).optional(),
          customText: z.object({
            title: z.string().max(32).optional(),
            subtitle: z.string().max(48).optional(),
            materialStyle: z.enum(["gold", "titanium", "crystal", "obsidian"]).optional(),
          }).strict().optional(),
        }).strict().parse(await readBody(req));
        const result = await vorkService.render(request);
        return jsonResponse(res, 200, result);
      }
      // ── cua-driver Background Desktop Automation & Gemini Computer-Use Loop ───
      if (req.method === "GET" && pathname === "/api/v1/agent/cua/status") {
        return jsonResponse(res, 200, await activeCuaDriver.getStatus());
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/cua/invoke") {
        const body = z
          .object({
            tool: z.string().trim().min(1).max(120),
            args: z.record(z.string(), z.unknown()).optional(),
            consent: z.boolean(),
          })
          .strict()
          .parse(await readBody(req, 64 * 1024));
        return jsonResponse(res, 200, await activeCuaDriver.invokeTool(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/cua/run") {
        const body = z
          .object({
            goal: z.string().trim().min(1).max(2000),
            apiKey: z.string().trim().min(1).max(4096).optional(),
            model: z.string().trim().min(1).max(120).optional(),
            endpoint: z.string().url().max(500).optional(),
            targetApp: z.string().trim().min(1).max(160).optional(),
            maxSteps: z.number().int().min(1).max(20).optional(),
            consent: z.boolean(),
          })
          .strict()
          .parse(await readBody(req, 64 * 1024));
        return jsonResponse(res, 200, await activeCuaDriver.runGeminiLoop(body));
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/sandbox/build") {
        const artifact = await sandboxBuildService.build(await readBody(req,192*1024));
        return jsonResponse(res, 200, { ok: true, app: artifact, verification: artifact.verification });
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/evidence-harvester/scan-local-dir") {
        try {
          const body = z.object({
            directoryPath: z.string().trim().min(1).max(1024),
            redactTerms: z.array(z.string().trim().max(120)).max(40).optional(),
          }).strict().parse(await readBody(req, 32 * 1024));
          const result = await scanLocalProjectDirectory(body);
          return jsonResponse(res, 200, result);
        } catch (err) {
          if (err instanceof LocalRepoHarvesterError) {
            return jsonResponse(res, err.status, { error: err.message, code: err.code });
          }
          throw err;
        }
      }
      if (req.method === "POST" && pathname === "/api/v1/agent/evidence-harvester/check-links") {
        const body = z.object({
          urls: z.array(z.string().trim().min(1).max(1024)).max(10),
        }).strict().parse(await readBody(req, 32 * 1024));
        const results = await checkPublicResumeLinks(body.urls);
        return jsonResponse(res, 200, { results });
      }
      let owner = owners.get(principal.id);
      if (!owner) { owner = makeOwner(principal); owners.set(principal.id, owner); }
      if (pathname.startsWith("/api/v1/agent/sandbox/coding/")) {
        let coding=codingOwners.get(principal.id);
        if (!coding) {
          const tasks = new CodingTaskService({directory:path.join(identityRoot,"owners",principal.id,"sandbox-coding-v1"),
            ownerId:principal.id,
            resolveModel: opts.sandboxCoding?.resolveModel,
            generate: meteredCodingGenerator(owner.modelUsage, opts.sandboxCoding?.generate ?? generateLocalCodingCandidate),
          });
          coding={tasks,auto:new CodingAutoRuns(tasks)};
          codingOwners.set(principal.id,coding);
        }
        const cookie=req.headers.cookie,sessionId=capabilitySession(cookie),ownerId=principal.id;
        const acquire=()=>codingLeases.open(ownerId,sessionId,async()=>(await identities.authenticate(cookie))?.id===ownerId);
        const lease=acquire();
        try { return await handleSandboxCoding(req,res,pathname,coding.tasks,coding.auto,lease.valid,acquire,readBody,jsonResponse); }
        finally { lease.release(); }
      }
      const { handleChatGpt, handleUnderstanding, getRunManager } = owner;
      if (pathname.startsWith("/api/v1/agent/inventory/")) return await handleInventory(req,res,pathname,owner.store,principal.id,
        isCurrentOwner,readBody,jsonResponse);
      if (pathname.startsWith("/api/v1/agent/growth/learning/")) return await handleLearning(req, res, pathname, owner.getLearning(), {
        session: capabilitySession(req.headers.cookie), valid: isCurrentOwner,
      }, readBody, jsonResponse);
      if (pathname.startsWith("/api/v1/agent/growth/")) return await handleGrowthJourneys(req, res, pathname, owner.getGrowthJourneys(), {
        session: capabilitySession(req.headers.cookie), valid: isCurrentOwner,
      }, readBody, jsonResponse);
      if (pathname.startsWith("/api/v1/agent/career-studio/") && await owner.getStudioHttp().handleOwner(req, res, pathname, { session: capabilitySession(req.headers.cookie),
        valid: isCurrentOwner })) return;
      if (pathname.startsWith("/api/v1/agent/capabilities")) {
        let capabilities = capabilityOwners.get(principal.id);
        if (!capabilities) {
          capabilities = new CareerCapabilities({ directory: path.join(identityRoot, "owners", principal.id, "career-capabilities-v1"),
            ownerId: principal.id,
            builder: opts.capabilityBuilder && meteredToolBuilder(owner.modelUsage, opts.capabilityBuilder),
            measureGeneration: measureToolGeneration(owner.modelUsage),
          });
          capabilityOwners.set(principal.id, capabilities);
        }
        if (await handleCapabilities(req, res, pathname, capabilities, { session: capabilitySession(req.headers.cookie),
          valid: isCurrentOwner }, readBody, jsonResponse)) return;
      }
      if (await handleUsageAndPricingHttp(req, res, pathname, {
        ownerId: principal.id,
        accountBudget: owner.accountBudget,
        modelUsage: owner.modelUsage,
        getPricing,
        isCurrentOwner,
        canModifyGlobalPricing: async () => (await isCurrentOwner()) && identities.isPricingAdmin(principal.id, process.env["BETTERME_ADMIN_OWNERS"]),
        readBody,
        sendJson: jsonResponse,
      })) return;
      if (await handleEvalsHttp(req, res, pathname, url, {
        ownerId: principal.id,
        getStore: owner.getEvalStore,
        getPricingSnapshot: () => {
          try { return getPricing().snapshot(); }
          catch { return undefined; }
        },
        chatGpt: owner.chatGpt,
        nativeTools: owner.nativeTools,
        ensureNativeScan: async () => { await understandingRegistry.discoverExecutables(); },
        modelUsage: owner.modelUsage,
        lease: {
          session: capabilitySession(req.headers.cookie),
          valid: isCurrentOwner,
        },
        readBody,
        sendJson: jsonResponse,
        evalApiInvoke: opts.evalApiInvoke,
        activeEvalRuns,
      })) return;
      if (req.method === "GET" && pathname === "/api/v1/agent/recovery") return jsonResponse(res, 200, { ownerId: principal.id, archives: await owner.recovery.list() });
      const recoveryDocument = pathname.match(/^\/api\/v1\/agent\/recovery\/([a-f0-9]{32})\/documents\/([a-zA-Z0-9_-]{1,100})$/);
      if (req.method === "GET" && recoveryDocument) return jsonResponse(res, 200, { ownerId: principal.id, document: await owner.recovery.document(recoveryDocument[1]!, recoveryDocument[2]!) });
      const recoverySession = pathname.match(/^\/api\/v1\/agent\/recovery\/([a-f0-9]{32})\/sessions\/([a-zA-Z0-9_-]{1,100})$/);
      if (req.method === "GET" && recoverySession) return jsonResponse(res, 200, { ownerId: principal.id, session: await owner.recovery.archivedSession(recoverySession[1]!, recoverySession[2]!) });
      if (await handleChatGpt(req, res, pathname)) return;
      if (await owner.handleSources(req, res, pathname, { session: capabilitySession(req.headers.cookie), valid: isCurrentOwner })) return;
      if (await owner.handleRouting(req, res, pathname, { session: capabilitySession(req.headers.cookie), valid: isCurrentOwner })) return;
      if (await handleUnderstanding(req, res, pathname, { session: capabilitySession(req.headers.cookie), valid: isCurrentOwner })) return;
      if (await owner.handleCareerTasks(req, res, pathname, { session: capabilitySession(req.headers.cookie), valid: isCurrentOwner })) return;
      const recordMatch = pathname.match(/^\/api\/v1\/agent\/records\/(continuity|growth)$/);
      if (recordMatch) {
        const namespace = recordMatch[1] as "continuity" | "growth";
        const key = url.searchParams.get("key") ?? "";
        if (req.method === "GET") {
          const record = await owner.store.read(namespace, key);
          return jsonResponse(res, 200, { ownerId: principal.id, revision: record?.revision ?? 0, value: record?.value ?? null });
        }
        if (req.method === "POST") {
          const body = z.object({ expectedRevision: z.number().int().nonnegative(), value: z.unknown() }).strict().parse(await readBody(req));
          await owner.store.write(namespace, key, body.expectedRevision, body.value);
          return jsonResponse(res, 200, { ownerId: principal.id, revision: body.expectedRevision + 1 });
        }
      }
      if (await handleLegacyAndRuntimeHttp(req, res, pathname, url, {
        ownerId: principal.id,
        checkpointer: opts.checkpointer,
        runtimeRegistry,
        trustedSingleUserRuntimeExecution: opts.trustedSingleUserRuntimeExecution === true,
        ensureRuntimeScan,
        getRunManager,
        ownerStreams,
        isCurrentOwner,
        sendJson: jsonResponse,
      })) return;

      routeLabel = `${(req.method ?? "GET").toUpperCase()} /unmatched`;
      return jsonResponse(res, 404, { error: "not_found" });
    } catch (err: any) {
      if (err instanceof AccountModelBudgetError) return jsonResponse(res, err.status, { error: err.code });
      if (err instanceof PhoneUseError) return jsonResponse(res, err.status, { ok: false, error: err.code });
      if (err instanceof CuaDriverError) return jsonResponse(res, err.status, { ok: false, error: err.code, message: err.message });
      if (err instanceof CodingTaskError || err instanceof SandboxBuildError) return jsonResponse(res, err.status, { error:err.code });
      if (err instanceof VorkRenderError) return jsonResponse(res, err.status, { success: false, error: err.code, message: err.message });
      if (err instanceof GrowthJourneyError) return jsonResponse(res, err.status, { error: err.code });
      if (err instanceof IdentityError) return jsonResponse(res, err.status, { error: err.code });
      if (err instanceof DeepSeekApiError) {
        return jsonResponse(res, err.status, { error: "model_provider_error", message: err.message });
      }
      if (err?.name === "PayloadTooLargeError") {
        return jsonResponse(res, 413, { error: "request_body_too_large" });
      }
      if (err?.name === "BadJsonBodyError" || err instanceof SyntaxError) {
        return jsonResponse(res, 400, { error: "invalid_request" });
      }
      if (err?.name === "ZodError") {
        return jsonResponse(res, 400, { error: "invalid_request", details: err.issues });
      }
      // Provider/IO errors may contain prompts, paths or credentials from a private owner.
      // Installation-wide logs must not become a second, unscoped memory store.
      console.error("[agent-host] private request failed:", err instanceof Error ? err.name : "UnknownError");
      return jsonResponse(res, 500, { error: "internal_error" });
    }
  }));

  const mirrorWsServer = attachDeviceMirrorWsServer({
    server,
    allowedOrigins: opts.allowedOrigins,
    getServerOrigin: serverOrigin,
    ticketStore: mirrorTicketStore,
    onSession: async (conn, ticket) => {
      await activeDeviceMirror.startStreamSession(conn, ticket);
    },
  });

  let draining:Promise<void>|undefined;
  const drain=()=>draining??=(async()=>{
    telemetry.close();
    mirrorWsServer.closeAll();
    await activePhoneUse.close().catch(() => {});
    await activeCuaDriver.close().catch(() => {});
    codingLeases.close();
    for (const streams of ownerStreams.values()) {
      for (const stream of streams) {
        if (!stream.writableEnded) stream.end();
      }
    }
    ownerStreams.clear();
    const pendingEvals: Promise<void>[] = [];
    for (const active of activeEvalRuns.values()) {
      active.controller.abort();
      pendingEvals.push(active.promise);
    }
    const work:Promise<unknown>[]=[];
    for(const owner of owners.values()){
      owner.taskRuntime.close();
      work.push(
        (async () => { try { await owner.closeGrowthJourneys(); } finally { await owner.careerTasks.close(); } })(),
        Promise.resolve(owner.peekStudioHttp()?.close()),
        Promise.resolve(owner.peekRunManager()?.close()),
        owner.routing.close(),
        owner.nativeTools.close(),
        owner.understanding.dispose(),
        owner.compositeBroker.dispose(),
        owner.chatGpt.dispose(),
      );
    }
    for(const service of capabilityOwners.values())work.push(service.close());
    for(const coding of codingOwners.values())work.push(coding.auto.close().finally(()=>coding.tasks.close()));
    const results=await Promise.allSettled([...work, ...pendingEvals]);
    for(const owner of owners.values()) owner.closeEvalStore();
    const flushed=await Promise.allSettled([...owners.values()].map(async owner=>{try {await owner.modelUsage.flush();} finally {await owner.accountBudget.close();}}));
    pricingSync?.close();
    opts.careerOperator?.close();opts.careerFinalExportRenderer?.close();
    if([...results,...flushed].some(result=>result.status==="rejected"))throw Error("agent_shutdown_failed");
  })();
  // The close callback is also the storage lifetime gate for embedded Hosts.
  // Await kernel writers before a caller can release the private directories.
  const close=server.close.bind(server);
  server.close=callback=>close(error=>{void drain().then(()=>callback?.(error),()=>callback?.(error??Error("agent_shutdown_failed")));});
  server.once("close",()=>{void drain().catch(()=>{ /* close callback reports a sanitized shutdown failure */ });});
  server.listen(opts.port, opts.host, () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
      console.log(`[agent-host] listening on http://${host}:${address.port}`);
    }
  });

  return server;
}
