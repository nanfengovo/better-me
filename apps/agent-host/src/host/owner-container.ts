import type http from "node:http";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { mockInterviewModeIdentity, studioAnalysisRuntime, type StudioCommitteeTask } from "@better-me/agent-contracts";
import { CoachStateSchema, resolveCareerTrainingTarget } from "@better-me/agent-contracts/career-coach";
import { createAntigravityHandler } from "../antigravity/http.js";
import { AntigravityAcpService } from "../antigravity/service.js";
import { createCareerStudioHttp } from "../career-studio/http.js";
import { CareerStudio } from "../career-studio/service.js";
import { StudioError } from "../career-studio/storage.js";
import { createChatGptHandler } from "../chatgpt/http.js";
import { ChatGptPlanService } from "../chatgpt/service.js";
import { resolveCheckpointPath } from "../checkpointer.js";
import { SqliteEvalStore } from "../evals/store.js";
import { LearningPaths } from "../growth/learning-service.js";
import { createPdf2zhEngine } from "../growth/pdf2zh-engine.js";
import { GrowthJourneys } from "../growth/service.js";
import { localTrainingAuthor } from "../growth/training-model.js";
import { OwnedStore } from "../identity/owned-store.js";
import { RecoveryCatalog } from "../identity/recovery.js";
import type { Principal } from "../identity/service.js";
import { AgentTaskKernel } from "../kernel/service.js";
import { ModelProfileVault } from "../model-profiles/vault.js";
import { createModelProfilesHandler } from "../model-profiles/http.js";
import { NativeAccountTools } from "../native-tools/service.js";
import {NativeLocalTools} from "../native-tools/native-local-tools.js";
import { AgentPlansService } from "../plans/service.js";
import type { PricingSyncService } from "../pricing/sync-service.js";
import { localConsolidator } from "../memory/consolidation.js";
import { createLocalOllamaClient } from "../privacy/local-ollama.js";
import { privacyDigest } from "../privacy/content-guard.js";
import { createRoutingHandler } from "../routing/http.js";
import { AgentRouting } from "../routing/service.js";
import { AgentRunManager } from "../runs/run-manager.js";
import type { RuntimeRegistry } from "../runtime/registry.js";
import type { ServerOptions } from "../server.js";
import { CompositeEvidenceBroker } from "../sources/composite-broker.js";
import { SourceCredentialVault } from "../sources/credential-vault.js";
import { EphemeralCloneManager } from "../sources/ephemeral-clone.js";
import { createSourcesHandler } from "../sources/http.js";
import { TrustedIntranetRegistry } from "../sources/intranet-registry.js";
import { AccountSourceLibraryStore } from "../sources/library-store.js";
import { ControlledRemoteTransport } from "../sources/remote-transport.js";
import { SnapshotStore } from "../sources/snapshot-store.js";
import { AccountModelBudget } from "../tasks/account-dispatch.js";
import { CareerTaskError } from "../tasks/evidence.js";
import { TaskExecutionJournal } from "../tasks/execution-journal.js";
import { TaskExecutionStreamHub } from "../tasks/execution-stream.js";
import { createA2aDelegationHandler } from "../tasks/a2a-delegation.js";
import { createCareerTaskHandler } from "../tasks/http.js";
import {
  meteredCloudPrivacyAdapter,
  meteredLocalOllamaClient,
  meteredTrainingAuthor,
  meteredTranslationEngine,
} from "../tasks/metered-adapters.js";
import { createCareerTaskRuntimeResolver } from "../tasks/runtime.js";
import { createEmployerConnection } from "../tasks/employer-connection.js";
import { ModelUsageMeter } from "../tasks/usage-meter.js";
import { EvidenceBroker } from "../understanding/evidence-broker.js";
import { createUnderstandingHandler } from "../understanding/http.js";
import { ProjectUnderstandingService } from "../understanding/service.js";
import { semanticVerifierFromEnvironment } from "../verification/semantic-verifier.js";
import { AtlasTranslationCache } from "../http/atlas-translation-cache.js";
import { jsonResponse, readBody } from "../http/transport.js";

export interface OwnerContainerDeps {
  opts: ServerOptions;
  identityRoot: string;
  runtimeRegistry: RuntimeRegistry;
  understandingRegistry: RuntimeRegistry;
  ownerStreams: Map<string, Set<http.ServerResponse>>;
  allowPricingNetwork: boolean;
  getPricing: () => PricingSyncService;
  peekPricingSync: () => PricingSyncService | undefined;
  serverOrigin: () => string;
  isFirstOwner: () => boolean;
}

export function createOwnerContext(principal: Principal, deps: OwnerContainerDeps) {
  const { opts, identityRoot, runtimeRegistry, understandingRegistry, ownerStreams } = deps;
  const hostFilesystemAccess = opts.hostFilesystemAccess;
  const allowPrivateNetwork = hostFilesystemAccess !== "hosted";
  const root = path.join(identityRoot, "owners", principal.id);
  const recovery = new RecoveryCatalog(root, principal.id);
  const store = new OwnedStore(
    path.join(root, "records"),
    principal.id,
    (namespace, key) => (namespace === "continuity" ? recovery.continuity(key) : Promise.resolve(undefined)),
  );
  const atlasTranslations = new AtlasTranslationCache(path.join(root, "atlas-translations-v1"), principal.id);
  const forbiddenRoots = [
    identityRoot,
    path.dirname(resolveCheckpointPath()),
    ...[opts.runsDirectory, opts.understandingDirectory, opts.chatGptDirectory].filter((value): value is string =>
      Boolean(value),
    ),
  ];
  const sourcesDir = path.join(root, "sources-v1");
  const intranetRegistry = new TrustedIntranetRegistry({ ownerId: principal.id, directory: sourcesDir, allowPrivateNetwork });
  const sourceCredentials = new SourceCredentialVault({
    ownerId: principal.id,
    directory: sourcesDir,
    ...(opts.sourceCredentialEncryption ?? opts.chatGptCredentialEncryption
      ? { encryption: opts.sourceCredentialEncryption ?? opts.chatGptCredentialEncryption }
      : {}),
  });
  const sourceLibrary = new AccountSourceLibraryStore({ ownerId: principal.id, directory: sourcesDir });
  const sourceTransport = new ControlledRemoteTransport({
    ...(allowPrivateNetwork ? { intranetRegistry } : {}),
    ...(opts.sourceTransportSend ? { send: opts.sourceTransportSend } : {}),
    ...(opts.sourceTransportResolveDns ? { resolveDns: opts.sourceTransportResolveDns } : {}),
  });
  const snapshotStore = new SnapshotStore({ directory: path.join(root, "remote-snapshots") });
  const ephemeralClones = new EphemeralCloneManager({
    directory: path.join(root, "ephemeral-sources"),
    transport: sourceTransport,
    allowLocalTestRepos: hostFilesystemAccess !== "hosted" && opts.allowLocalTestGitRepos === true,
  });
  void ephemeralClones.sweepOrphans().catch(() => {});
  const compositeBroker = new CompositeEvidenceBroker({
    ownerId: principal.id,
    transport: sourceTransport,
    credentialVault: sourceCredentials,
    intranetRegistry,
    snapshotStore,
    ephemeralClones,
    forbiddenRoots,
    hostFilesystemAccess,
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
  const understanding = new ProjectUnderstandingService({
    storageDir: path.join(root, "understanding"),
    turnTimeoutMs: opts.understandingTurnTimeoutMs,
    recovered: (id) => recovery.session(id),
    broker: compositeBroker,
  });
  const chatGpt = new ChatGptPlanService({
    directory: path.join(root, "chatgpt"),
    authorizationUnavailableReason: opts.chatGptAuthorizationUnavailableReason,
    ...(opts.chatGptCredentialEncryption ? { credentialEncryption: opts.chatGptCredentialEncryption } : {}),
  });
  const firstOwner = deps.isFirstOwner();
  const provider: ChatGptPlanService = opts.chatGptService && firstOwner ? opts.chatGptService : chatGpt;
  const antigravity = new AntigravityAcpService({
    ownerId: principal.id,
    directory: path.join(root, "antigravity-v1"),
    storageDirectory: path.join(root, "antigravity-v1"),
  });
  const antigravityProvider: AntigravityAcpService =
    opts.antigravityService && firstOwner ? opts.antigravityService : antigravity;
  // Both trusted local server surface and an explicit process opt-in are
  // required; hosted/desktop defaults and model settings cannot enable it.
  const offlineHtmlAuthorDevEnabled=hostFilesystemAccess==="local"&&opts.localEmployerOpenAI==="dev"&&
    process.env.BETTERME_OFFLINE_HTML_AUTHOR_DEV==="1";
  const executionStreams = new TaskExecutionStreamHub({
    ...(offlineHtmlAuthorDevEnabled?{offlineHtmlAuthorDevOwner:principal.id}:{}),
    journal: new TaskExecutionJournal(principal.id, path.join(root, "task-execution-observations-v1")),
  });
  const modelProfileVault=new ModelProfileVault({ownerId:principal.id,directory:root,...(opts.sourceCredentialEncryption ?? opts.chatGptCredentialEncryption ? {encryption:opts.sourceCredentialEncryption ?? opts.chatGptCredentialEncryption}: {})});
  const nativeLocalTools=hostFilesystemAccess==="local"&&process.platform==="darwin"&&!opts.trustedSingleUserRuntimeExecution
    ?new NativeLocalTools({ownerId:principal.id,registry:understandingRegistry,enabled:true,runner:opts.nativeProcessRunner}):undefined;
  const nativeTools = new NativeAccountTools({
    localTools:nativeLocalTools,
    ...(hostFilesystemAccess!=="hosted"?{modelProfileVault}:{}),
    directory: path.join(root, "native-tools-v1"),
    registry: understandingRegistry,
    runner: opts.nativeProcessRunner,
    antigravity: antigravityProvider,
    networkSettingsPath: opts.pricingNetworkSettingsPath,
  });
  const routing = new AgentRouting({
    directory: path.join(root, "routing-v1"),
    native: nativeTools,
    scan: async () => {
      await understandingRegistry.discoverExecutables();
    },
  });
  const accountBudget = new AccountModelBudget({ ownerId: principal.id, directory: path.join(root, "model-dispatch-v1") });
  const modelUsage = new ModelUsageMeter({
    filePath: path.join(root, "usage-metrics.json"),
    accountBudget,
    getPricingCatalog: () => {
      try {
        return deps.getPricing().snapshot();
      } catch {
        return undefined;
      }
    },
    onUnknownModel: deps.allowPricingNetwork
      ? (label, catalog) => {
          if (catalog) deps.peekPricingSync()?.ensureFreshForModels([label], catalog);
        }
      : undefined,
  });
  const semanticVerifier =
    opts.careerSemanticVerifier === "environment"
      ? semanticVerifierFromEnvironment(process.env, (client, model) =>
          meteredLocalOllamaClient(modelUsage, client, model),
        )
      : opts.careerSemanticVerifier;
  const careerTasks: AgentTaskKernel = new AgentTaskKernel({
    onTurnStarted: task => executionStreams.prepareTurn(task.id, task.revision, task),
    onTurnSettled: task => executionStreams.finishTurn(task),
    ownerId: principal.id,
    directory: path.join(root, "career-tasks-v1"),
    accountBudget,
    correctionMemoryStore: () => getStudioHttp().studio.store,
    resolvedInterviewSources: (taskIds, access) => getLearning().training.resolvedInterviewSources(taskIds, access),
    memoryReasoner: localConsolidator((client, model) => meteredLocalOllamaClient(modelUsage, client, model)),
    resolveWritingMemory: async (reference, scope, access) => {
      try {
        return (await getStudioHttp().replay.writingOption(reference, scope, access))?.receipt;
      } catch (error) {
        if (error instanceof StudioError || (error instanceof Error &&
            ["training_kit_not_found", "training_interview_source_changed"].includes(error.message))) {
          throw new CareerTaskError("task_memory_invalidated", 409);
        }
        throw error;
      }
    },
    ...(semanticVerifier ? { semanticVerifier } : {}),
    validateStudioAnalysis: async (task, access) => {
      try {
        await getStudioHttp().studio.validateAnalysis(task, access);
      } catch (error) {
        if (error instanceof StudioError) throw new CareerTaskError(error.code, error.status);
        throw error;
      }
    },
    validateStudioCommittee: async (task, access) => {
      try {
        return await getStudioHttp().studio.validateAnalysis(task, access);
      } catch (error) {
        if (error instanceof StudioError) throw new CareerTaskError(error.code, error.status);
        throw error;
      }
    },
    broker: compositeBroker,
  });
  const employerOpenAI = opts.localEmployerOpenAI && opts.host === "127.0.0.1"
    ? createEmployerConnection(root, principal.id) : undefined;
  const taskRuntime = createCareerTaskRuntimeResolver({
    employerOpenAI,
    nativeTools,
    routing,
    chatGpt: provider,
    antigravity: antigravityProvider,
    executionStreams,
    usage: modelUsage,
    reasoner: opts.careerTaskReasoner,
    projectContextBudget: opts.projectContextBudget,
    ...(opts.verifyLocalOllama ? { verifyLocalOllama: opts.verifyLocalOllama } : {}),
    scan: async () => {
      await understandingRegistry.discoverExecutables();
    },
  });

  let studioHttp: ReturnType<typeof createCareerStudioHttp> | undefined;
  const getStudioHttp = () => {
    if (studioHttp) return studioHttp;
    const studioBroker = new EvidenceBroker({ forbiddenRoots, hostFilesystemAccess });
    const studio = new CareerStudio({
      ownerId: principal.id,
      directory: path.join(root, "career-studio-v1"),
      vorkBinary: opts.careerVorkBinary,
      resolveVerifiedJob: opts.careerVerifiedJobResolver,
      ...(opts.careerOperator ? { resolveVorkBinary: () => opts.careerOperator!.getVorkBinary() } : {}),
      broker: studioBroker,
      hostFilesystemAccess,
      committeeTasks: {
        get: async (id, access) => {
          if (!(await access.valid())) throw new StudioError("studio_interaction_invalid", 403);
          const task = await careerTasks.readTask(id);
          if (task.kind !== "studio_committee") throw new StudioError("studio_operation_not_found", 404);
          return task;
        },
        list: async (contextId, access) => {
          if (!(await access.valid())) throw new StudioError("studio_interaction_invalid", 403);
          return (await careerTasks.listTasks({ kind: "studio_committee" })).filter(
            (task): task is StudioCommitteeTask =>
              task.kind === "studio_committee" && task.request.contextId === contextId,
          );
        },
        describe: (id, access) => careerTasks.describeStudioCommittee(id, access),
        review: (id, access) => careerTasks.reviewStudioCommittee(id, access),
      },
      localClient: (runtime) =>
        meteredLocalOllamaClient(
          modelUsage,
          opts.careerStudioLocalClient
            ? opts.careerStudioLocalClient(runtime)
            : createLocalOllamaClient({ model: runtime.model, expectedDigest: runtime.modelDigest }),
          runtime.model,
        ),
    });
    studioHttp = createCareerStudioHttp({
      studio,
      ownerId: principal.id,
      baseURL: deps.serverOrigin(),
      allowedOrigins: [...new Set([...opts.allowedOrigins, deps.serverOrigin()])],
      mcpServers: opts.careerMcpServers,
      cloud: meteredCloudPrivacyAdapter(modelUsage, opts.careerOperator?.configuredCloud ?? opts.careerPrivacyCloud),
      localEmbeddingClient: (runtime, embedding) =>
        meteredLocalOllamaClient(
          modelUsage,
          createLocalOllamaClient({
            model: runtime.model,
            expectedDigest: runtime.modelDigest,
            embeddingModel: embedding.model,
            expectedEmbeddingDigest: embedding.modelDigest,
          }),
          runtime.model,
          embedding.model,
        ),
      ...(opts.careerOperator
        ? {
            getMcpServers: () => opts.careerOperator!.getMcpServers(),
            assertConfiguration: () => opts.careerOperator!.assertCurrent(),
          }
        : {}),
      readInterviewKit: (id, access) => getLearning().training.get(id, access),
      privacyBroker: studioBroker,
      finalExportRenderer: opts.careerFinalExportRenderer,
      readBody,
      sendJson: jsonResponse,
    });
    return studioHttp;
  };

  let growthJourneys: GrowthJourneys | undefined;
  let growthKernel: AgentTaskKernel | undefined;
  let learning: LearningPaths | undefined;
  let learningKernel: AgentTaskKernel | undefined;
  const getLearning = () => {
    learningKernel ??= new AgentTaskKernel({
      ownerId: principal.id,
      directory: path.join(root, "growth-material-tasks-v1"),
      hostFilesystemAccess,
      accountBudget,
    });
    return (learning ??= new LearningPaths({
      ownerId: principal.id,
      directory: path.join(root, "growth-learning-v1"),
      kernel: learningKernel,
      clock: opts.learningClock,
      trainingAuthor: meteredTrainingAuthor(modelUsage, opts.learningTrainingAuthor ?? localTrainingAuthor),
      trainingCareerTarget: async (ref, access) => {
        if (!(await access.valid())) return undefined;
        const saved = await store.read("growth", ref.workspaceKey);
        const state = CoachStateSchema.safeParse(saved?.value);
        return state.success && (await access.valid()) ? resolveCareerTrainingTarget(state.data, ref) : undefined;
      },
      trainingMemory: (reference, access) => getStudioHttp().replay.trainingMemory(reference, access),
      trainingMockInterviewSource: async (ref, access) => {
        if (!(await access.valid())) return undefined;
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
        const item = task.interview.receipt.answers.find((entry) => entry.answerId === ref.answerId);
        if (!item || (item.assessment !== "partial" && item.assessment !== "unsupported")) return undefined;
        return {
          taskId: task.id,
          answerId: item.answerId,
          quote: item.quote.trim().slice(0, 1600),
          assessment: item.assessment,
          gap: item.gap.trim().slice(0, 600),
          focusQuestion: task.interview.focus.question.trim().slice(0, 600),
          gapItem: task.interview.focus.gapItem.trim().slice(0, 400),
          ...mockInterviewModeIdentity(task.interview),
        };
      },
      translationEngine: meteredTranslationEngine(
        modelUsage,
        opts.learningTranslationEngine ??
          createPdf2zhEngine({
            python: process.env["BETTERME_PDF2ZH_PYTHON"],
            assets: process.env["BETTERME_PDF2ZH_ASSETS"],
          }),
      ),
    }));
  };

  const getGrowthJourneys = () => {
    growthKernel ??= new AgentTaskKernel({
      ownerId: principal.id,
      directory: path.join(root, "growth-synthetic-tasks-v1"),
      hostFilesystemAccess,
      accountBudget,
    });
    return (growthJourneys ??= new GrowthJourneys({
      ownerId: principal.id,
      directory: path.join(root, "growth-journeys-v1"),
      kernel: growthKernel,
    }));
  };

  let agentPlans: AgentPlansService | undefined;
  const getAgentPlans = () =>
    (agentPlans ??= new AgentPlansService({ ownerId: principal.id, directory: path.join(root, "agent-plans-v1") }));
  const closeGrowthJourneys = async () => {
    try {
      await growthJourneys?.close();
      await learning?.close();
      await agentPlans?.close();
    } finally {
      await growthKernel?.close();
      await learningKernel?.close();
    }
  };
  const invalidateGrowthSession = async (session: string) => {
    growthJourneys?.invalidateSession(session);
    learning?.invalidateSession(session);
    agentPlans?.invalidateSession(session);
    await growthKernel?.invalidateSession(session);
    await learningKernel?.invalidateSession(session);
  };

  let runManager: AgentRunManager | undefined;
  const getRunManager = () =>
    (runManager ??= new AgentRunManager({
      registry: runtimeRegistry,
      rootDirectory: path.join(root, "runs"),
      sandboxMode: opts.sandboxMode,
    }));
  let evalStore: SqliteEvalStore | undefined;
  const evalStorePath = opts.evalDbPath && firstOwner ? opts.evalDbPath : path.join(root, "eval-runs.sqlite");
  const getEvalStore = () => (evalStore ??= new SqliteEvalStore(evalStorePath));
  const closeEvalStore = () => {
    evalStore?.close();
  };

  return {
    publicOwnerTag: privacyDigest({ domain: "betterme-public-owner-v1", ownerId: principal.id }).slice(0, 32),
    understanding,
    nativeTools,
    routing,
    careerTasks,
    taskRuntime,
    getGrowthJourneys,
    getAgentPlans,
    getLearning,
    closeGrowthJourneys,
    invalidateGrowthSession,
    getStudioHttp,
    peekStudioHttp: () => studioHttp,
    chatGpt: provider,
    antigravity: antigravityProvider,
    executionStreams,
    recovery,
    store,
    atlasTranslations,
    getRunManager,
    peekRunManager: () => runManager,
    getEvalStore,
    closeEvalStore,
    compositeBroker,
    handleSources,
    handleModelProfiles: createModelProfilesHandler({ownerId:principal.id,local:hostFilesystemAccess!=="hosted",vault:modelProfileVault,readBody,sendJson:jsonResponse}),
    forbiddenRoots,
    handleChatGpt: createChatGptHandler({
      service: provider,
      allowedOrigins: opts.allowedOrigins,
      readBody,
      sendJson: jsonResponse,
    }),
    handleAntigravity: (() => {
      let cachedOrigin: string | undefined;
      let cachedHandler: ReturnType<typeof createAntigravityHandler> | undefined;
      return (
        req: http.IncomingMessage,
        res: http.ServerResponse,
        pathname: string,
        lease: { session: string; valid: () => Promise<boolean> },
      ) => {
        const origin = deps.serverOrigin();
        if (!cachedHandler || cachedOrigin !== origin) {
          cachedOrigin = origin;
          cachedHandler = createAntigravityHandler({
            service: antigravityProvider,
            allowedOrigins: [...new Set([...opts.allowedOrigins, origin])],
            readBody,
            sendJson: jsonResponse,
          });
        }
        return cachedHandler(req, res, pathname, lease);
      };
    })(),
    handleRouting: createRoutingHandler({ service: routing, readBody, sendJson: jsonResponse }),
    modelUsage,
    accountBudget,
    handleCareerTasks: createCareerTaskHandler({
      employerSurface: opts.localEmployerOpenAI,
      employerOpenAI,
      ownerId: principal.id,
      serverOrigin: deps.serverOrigin,
      a2aDelegations: () => getStudioHttp().studio.store,
      a2aPeerTool: createA2aDelegationHandler({
        peers: () => opts.careerOperator?.getA2aPeers() ?? Promise.resolve([]),
        transport: sourceTransport, store: () => getStudioHttp().studio.store, readBody, sendJson: jsonResponse,
      }),
      service: careerTasks,
      readBody,
      sendJson: jsonResponse,
      executionStreams,
      offlineHtmlAuthorDevEnabled,
      getOwnerStreams: () => {
        let streams = ownerStreams.get(principal.id);
        if (!streams) {
          streams = new Set();
          ownerStreams.set(principal.id, streams);
        }
        return streams;
      },
      resolveReasoner: async (runtime, lease, task, cancel) => {
        if (task.kind === "studio_analysis" || task.kind === "studio_committee") {
          if (!isDeepStrictEqual(runtime, studioAnalysisRuntime(task.request.runtime.model))) {
            throw Object.assign(new Error("studio_task_runtime_mismatch"), {
              code: "studio_task_runtime_mismatch",
              status: 422,
            });
          }
          await getStudioHttp().studio.validateAnalysis(task, lease);
        }
        return taskRuntime(runtime, lease, task, cancel);
      },
    }),
    handleUnderstanding: (() => {
      let understandingScan: Promise<unknown> | undefined;
      return createUnderstandingHandler({
        service: understanding,
        registry: understandingRegistry,
        nativeTools: opts.trustedSingleUserRuntimeExecution ? undefined : nativeTools,
        nativeLocalTools,
        allowNativeExecution: opts.trustedSingleUserRuntimeExecution === true,
        ensureRuntimeScan: async () => {
          if (understandingRegistry.list().length > 0) return;
          understandingScan ??= understandingRegistry.discoverExecutables().finally(() => {
            understandingScan = undefined;
          });
          await understandingScan;
        },
        readBody,
        sendJson: jsonResponse,
      });
    })(),
  };
}

export type OwnerContext = ReturnType<typeof createOwnerContext>;
