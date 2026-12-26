import { changePhonePreference, phonePreferenceChange, readPhonePreference } from "./phone-use/search-preference.js";
/**
 * server.ts — Modular HTTP/WS Gateway for `@better-me/agent-host`.
 *
 * Delegates transport/CORS/error serialization to `./http/transport.js`,
 * per-owner multi-tenant service containers to `./host/owner-container.js`,
 * hardware/automation route groups (fenced by `HostHardwareLeaseManager`) to
 * `./http/device-and-automation-routes.js`, and owner domain route groups to
 * `./http/owner-domain-routes.js`.
 */

import { readdir, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { CredentialEncryption, RuntimeAgentDef, UnderstandingReasoner } from "@better-me/agent-contracts";
import type { StudioLocalRuntime } from "@better-me/agent-contracts/career-studio";
import type { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { AntigravityAcpService } from "./antigravity/service.js";
import type { ToolBuilder } from "./capabilities/ollama.js";
import type { CareerCapabilities } from "./capabilities/service.js";
import type { CareerFinalExportRenderer } from "./career-studio/final-export-http.js";
import type { ConfiguredCareerMcpServer } from "./career-studio/mcp-client-http.js";
import type { loadCareerOperatorConfig } from "./career-studio/operator-config.js";
import type { VerifiedJobResolver } from "./career-studio/verified-jobs.js";
import type { ChatGptPlanService } from "./chatgpt/service.js";
import { resolveCheckpointPath } from "./checkpointer.js";
import { createCuaDriverService, type CuaDriverService } from "./cua-driver/service.js";
import { attachDeviceMirrorWsServer, deviceMirrorService as defaultDeviceMirrorService, StreamTicketStore, type DeviceMirrorService } from "./device-mirror/index.js";
import type { EvalRunDependencies } from "./evals/types.js";
import type { LearningTranslationEngine } from "./growth/learning-translations.js";
import { HardwareLeaseError, HostHardwareLeaseManager, type AcquireHardwareLeaseInput, type HostHardwareLeaseSnapshot } from "./hardware/lease-manager.js";
import { guardMirrorControls } from "./hardware/phone-control.js";
import { readCompanionNetwork } from "./host/companion-network.js";
import { createOwnerContext, type OwnerContext } from "./host/owner-container.js";
import { handleDeviceAndAutomationRoutes } from "./http/device-and-automation-routes.js";
import { handleOwnerDomainRoutes } from "./http/owner-domain-routes.js";
import { applyCorsHeaders, capabilitySessionDigest, handleAgentServerError, isLoopbackOriginUrl, isLoopbackRemote, jsonResponse, matchesBearerToken, readBody } from "./http/transport.js";
import { handleAuthenticatedIdentityRoutes, handlePublicIdentityRoutes, handlePublicOidcCallback } from "./identity/http.js";
import { OidcService, type OidcOptions } from "./identity/oidc.js";
import { IdentityService } from "./identity/service.js";
import { handleJobSearchHttp } from "./job-search/http.js";
import type { CareerTaskReasoner } from "./kernel/model-protocol.js";
import type { ProjectContextBudget } from "./kernel/project-context-compiler.js";
import type { NativeProcessRunner } from "./native-tools/process.js";
import { PhoneCollectionMemory } from "./phone-use/collection-memory.js";
import { createPhoneUseService, type PhoneUseService } from "./phone-use/index.js";
import { SqlitePricingStore } from "./pricing/sqlite-store.js";
import { PricingSyncService } from "./pricing/sync-service.js";
import type { LocalOllamaClient } from "./privacy/local-ollama.js";
import { privacyDigest } from "./privacy/content-guard.js";
import type { CloudPrivacyAdapter } from "./privacy/types.js";
import type { SandboxMode } from "./runs/sandbox.js";
import { RuntimeRegistry } from "./runtime/registry.js";
import { SandboxBuildService } from "./sandbox/build-service.js";
import type { CodingAutoRuns } from "./sandbox/coding-auto.js";
import { CodingLeases } from "./sandbox/coding-leases.js";
import type { CodingTaskService } from "./sandbox/coding-tasks.js";
import type { LocalOllamaVerifier } from "./sources/egress-policy.js";
import type { HostFilesystemAccess } from "./sources/host-filesystem-access.js";
import type { RawRemoteSender, RemoteDnsResolver } from "./sources/remote-transport.js";
import { createRuntimeTelemetryCollector, normalizeAgentHostRoute, runWithSqliteRequestTiming } from "./telemetry.js";
import type { UnderstandingRuntime } from "./understanding/http.js";
import type { SemanticVerifier } from "./verification/semantic-verifier.js";

export { HardwareLeaseError, HostHardwareLeaseManager, type AcquireHardwareLeaseInput, type HostHardwareLeaseSnapshot };

export interface ServerOptions {
  /** Only local clients can opt into owner-provisioned, purpose-specific GPT connections. */
  localEmployerOpenAI?: import("./tasks/employer-connection.js").EmployerSurface;
  port: number;
  host: string;
  allowedOrigins: string[];
  authToken: string;
  checkpointer: SqliteSaver;
  runsDirectory?: string;
  pricingDbPath?: string;
  pricingSyncEnabled?: boolean;
  pricingNetworkSettingsPath?: string;
  pricingFetchFn?: typeof fetch;
  evalDbPath?: string;
  evalApiInvoke?: EvalRunDependencies["apiInvoke"];
  runtimeDefinitions?: RuntimeAgentDef[];
  sandboxMode?: SandboxMode;
  understandingDirectory?: string;
  understandingTurnTimeoutMs?: number;
  /** @deprecated Legacy turns are retired. Use careerTaskReasoner for isolated task fixtures. */
  understandingReasoner?: (runtime: UnderstandingRuntime) => Promise<UnderstandingReasoner>;
  careerTaskReasoner?: (runtime: UnderstandingRuntime) => Promise<CareerTaskReasoner>;
  projectContextBudget?: ProjectContextBudget;
  careerStudioLocalClient?: (runtime: StudioLocalRuntime) => LocalOllamaClient;
  careerSemanticVerifier?: SemanticVerifier | "environment";
  chatGptDirectory?: string;
  chatGptAuthorizationUnavailableReason?: string;
  chatGptCredentialEncryption?: CredentialEncryption;
  sourceCredentialEncryption?: CredentialEncryption;
  sourceTransportSend?: RawRemoteSender;
  sourceTransportResolveDns?: RemoteDnsResolver;
  verifyLocalOllama?: LocalOllamaVerifier;
  allowLocalTestGitRepos?: boolean;
  chatGptService?: ChatGptPlanService;
  antigravityService?: AntigravityAcpService;
  identityDirectory?: string;
  learningClock?: () => number;
  learningTrainingAuthor?: import("./growth/training-model.js").TrainingAuthor;
  learningTranslationEngine?: LearningTranslationEngine;
  oidc?: OidcOptions;
  trustedSingleUserRuntimeExecution?: boolean;
  nativeProcessRunner?: NativeProcessRunner;
  capabilityBuilder?: ToolBuilder;
  sandboxCoding?: Pick<ConstructorParameters<typeof CodingTaskService>[0], "generate" | "resolveModel">;
  careerMcpServers?: readonly ConfiguredCareerMcpServer[];
  careerPrivacyCloud?: CloudPrivacyAdapter;
  careerOperator?: Awaited<ReturnType<typeof loadCareerOperatorConfig>>;
  careerVorkBinary?: string;
  deviceMirrorService?: DeviceMirrorService;
  phoneUseService?: PhoneUseService;
  cuaDriverService?: CuaDriverService;
  hardwareLeaseManager?: HostHardwareLeaseManager;
  careerFinalExportRenderer?: CareerFinalExportRenderer;
  careerVerifiedJobResolver?: VerifiedJobResolver;
  allowedLocalRepoRoot?: string;
  /** Set by the entry point. A hosted loopback service must not inherit desktop path access. */
  hostFilesystemAccess?: HostFilesystemAccess;
}

export function createAgentServer(options: ServerOptions): http.Server {
  const localListener = options.host === "localhost" || isLoopbackRemote(options.host);
  const opts: ServerOptions = { ...options, hostFilesystemAccess: localListener ? options.hostFilesystemAccess ?? "local" : "hosted" };
  const runtimeRegistry = new RuntimeRegistry({ definitions: opts.runtimeDefinitions, discoveryCacheTtlMs: 30_000 });
  const understandingRegistry = new RuntimeRegistry({ definitions: opts.runtimeDefinitions, discoveryCacheTtlMs: 30_000 });
  let runtimeScan: Promise<unknown> | undefined;
  const identityRoot =
    opts.identityDirectory ?? path.join(opts.runsDirectory ?? path.dirname(resolveCheckpointPath()), "accounts-v1");
  const identities = new IdentityService(identityRoot);
  const pricingFixture =
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT || opts.careerTaskReasoner);
  const pricingDirectory =
    opts.runsDirectory || opts.identityDirectory
      ? path.resolve(opts.runsDirectory ?? identityRoot)
      : path.dirname(resolveCheckpointPath());
  const pricingPath = opts.pricingDbPath ?? path.join(pricingDirectory, "model-pricing.sqlite");
  const allowPricingNetwork = opts.pricingSyncEnabled ?? !pricingFixture;
  let pricingSync: PricingSyncService | undefined;
  const getPricing = () =>
    (pricingSync ??= new PricingSyncService(new SqlitePricingStore(pricingPath), {
      allowNetwork: allowPricingNetwork,
      networkSettingsPath: opts.pricingNetworkSettingsPath,
      fetchFn: opts.pricingFetchFn,
      cooldownMs: pricingFixture ? undefined : 15 * 60_000,
      failureCooldownMs: pricingFixture ? undefined : 60_000,
    }));

  const jobSearchPreviewOwners = new Set<string>();
  const codingLeases = new CodingLeases(identityRoot);
  const codingOwners = new Map<string, { tasks: CodingTaskService; auto: CodingAutoRuns }>();
  const oidc = opts.oidc ? new OidcService(opts.oidc, identities) : undefined;
  const owners = new Map<string, OwnerContext>();
  const ownerStreams = new Map<string, Set<http.ServerResponse>>();
  const capabilityOwners = new Map<string, CareerCapabilities>();
  const activeEvalRuns = new Map<string, { controller: AbortController; promise: Promise<void> }>();

  const sandboxBuildService = new SandboxBuildService();
  const activeDeviceMirror = opts.deviceMirrorService ?? defaultDeviceMirrorService;
  const phoneMemory = new PhoneCollectionMemory(path.join(identityRoot, "owners"));
  const activePhoneUse = opts.phoneUseService ?? createPhoneUseService({
    deviceMirrorService: activeDeviceMirror, memory: phoneMemory,
  });
  const hardwareLeases = opts.hardwareLeaseManager ?? new HostHardwareLeaseManager();
  const activeCuaDriver = opts.cuaDriverService ?? createCuaDriverService({ hardwareLeases });
  const mirrorTicketStore = new StreamTicketStore({ ttlMs: 30_000 });

  function getActualPort(): number {
    const address = server.address();
    return address && typeof address === "object" ? address.port : opts.port;
  }

  function serverOrigin(): string {
    const port = getActualPort();
    const host = opts.host === "0.0.0.0" || opts.host === "::" ? "127.0.0.1" : opts.host;
    return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
  }

  const mirrorWsRef: { current?: ReturnType<typeof attachDeviceMirrorWsServer> } = {};

  const invalidateCapabilitySession = async (cookie: string | undefined) => {
    if (!cookie) return;
    const previous = await identities.authenticate(cookie);
    if (previous) {
      const digest = capabilitySessionDigest(cookie);
      const hadHardwareLease = hardwareLeases.invalidateSession(previous.id, digest);
      mirrorWsRef.current?.closeAll();
      if (hadHardwareLease) {
        await activePhoneUse.collector.stopCollection(previous.id).catch(() => {});
      }
      owners.get(previous.id)?.taskRuntime.invalidateSession(digest);
      owners.get(previous.id)?.antigravity.invalidateSession(digest);
      owners.get(previous.id)?.executionStreams.invalidateSession(digest);
      await codingLeases.revoke(previous.id, digest);
      await capabilityOwners.get(previous.id)?.invalidateSession(digest);
      await owners.get(previous.id)?.nativeTools.invalidateSession(digest);
      await owners.get(previous.id)?.routing.invalidateSession(digest);
      await owners.get(previous.id)?.careerTasks.invalidateSession(digest);
      await owners.get(previous.id)?.invalidateGrowthSession(digest);
      await owners.get(previous.id)?.peekStudioHttp()?.invalidateSession(digest);
    }
  };

  async function ensureRuntimeScan(): Promise<void> {
    if (runtimeRegistry.list().length > 0) return;
    runtimeScan ??= (
      opts.trustedSingleUserRuntimeExecution ? runtimeRegistry.scan() : runtimeRegistry.discoverExecutables()
    ).finally(() => {
      runtimeScan = undefined;
    });
    await runtimeScan;
  }

  const localDevTelemetryAllowed = opts.allowedOrigins.length > 0 && opts.allowedOrigins.every(isLoopbackOriginUrl);
  const telemetry = createRuntimeTelemetryCollector("agent-host");
  let publicTagIndex: { mtimeMs: number; tags: Map<string, string> } | undefined;
  const resolveOwnerByPublicTag = async (targetTag: string): Promise<string | undefined> => {
    const ownersDir = path.join(identityRoot, "owners");
    const dirStat = await stat(ownersDir).catch(() => undefined);
    if (!dirStat) return undefined;
    if (!publicTagIndex || publicTagIndex.mtimeMs !== dirStat.mtimeMs) {
      const entries = await readdir(ownersDir, { withFileTypes: true }).catch(() => []);
      const tags = new Map<string, string>();
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidateTag = privacyDigest({ domain: "betterme-public-owner-v1", ownerId: entry.name }).slice(0, 32);
        tags.set(candidateTag, entry.name);
      }
      publicTagIndex = { mtimeMs: dirStat.mtimeMs, tags };
    }
    return publicTagIndex.tags.get(targetTag);
  };

  const server = http.createServer((req, res) =>
    runWithSqliteRequestTiming(async () => {
      let routeLabel = `${(req.method ?? "GET").toUpperCase()} /invalid`;
      telemetry.instrumentResponse(res, () => routeLabel);

      const cors = applyCorsHeaders(req, res, opts.allowedOrigins, serverOrigin());
      if (!cors.allowed) return jsonResponse(res, 403, { error: "origin_rejected" });

      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const { pathname } = url;
      routeLabel = normalizeAgentHostRoute(req.method, pathname);
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname.startsWith("/api/v1/agent/career-studio/public/")) {
        const publicMatch = /^\/api\/v1\/agent\/career-studio\/public\/([a-f0-9]{32})\//.exec(pathname);
        const targetTag = publicMatch?.[1];
        for (const owner of owners.values()) {
          const studio = targetTag && owner.publicOwnerTag === targetTag ? owner.getStudioHttp() : owner.peekStudioHttp();
          if (await studio?.handlePublic(req, res, pathname)) return;
        }
        if (targetTag) {
          const ownerId = await resolveOwnerByPublicTag(targetTag);
          if (ownerId) {
            let owner = owners.get(ownerId);
            if (!owner) {
              owner = createOwnerContext({ id: ownerId, username: ownerId, displayName: ownerId }, {
                opts,
                identityRoot,
                runtimeRegistry,
                understandingRegistry,
                ownerStreams,
                allowPricingNetwork,
                getPricing,
                peekPricingSync: () => pricingSync,
                serverOrigin,
                isFirstOwner: () => owners.size === 0,
              });
              owners.set(ownerId, owner);
            }
            if (await owner.getStudioHttp().handlePublic(req, res, pathname)) return;
          }
        }
        return jsonResponse(res, 404, { error: "public_capability_unavailable" });
      }
      if (await handlePublicOidcCallback(req, res, pathname, url, oidc, identities, invalidateCapabilitySession)) {
        return;
      }

      const authHeader = req.headers["authorization"];
      const bearerMatched = matchesBearerToken(authHeader, opts.authToken);
      if (req.method === "GET" && pathname === "/api/v1/agent/perf") {
        if (req.headers["sec-fetch-site"] === "cross-site") {
          return jsonResponse(res, 403, { error: "origin_rejected" });
        }
        if ((authHeader ?? "").length > 0) {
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
        if (req.method === "GET" && pathname === "/api/v1/agent/health") {
          return jsonResponse(res, 200, { status: "ok", service: "agent-host" });
        }
        const principal =
          (req.method === "GET" && pathname === "/api/v1/agent/identity/providers") ||
          (req.method === "POST" &&
            ["/api/v1/agent/identity/register", "/api/v1/agent/identity/sign-in"].includes(pathname))
            ? null
            : await identities.authenticate(req.headers.cookie);
        if (await handlePublicIdentityRoutes(req, res, pathname, url, cors.origin, opts.allowedOrigins, identities, oidc, principal ?? null, invalidateCapabilitySession, readBody, jsonResponse)) {
          return;
        }
        if (!principal) return jsonResponse(res, 401, { error: "identity_required" });
        if (req.headers["x-betterme-owner"] !== principal.id) {
          return jsonResponse(res, 409, { error: "identity_changed" });
        }
        if (await handleAuthenticatedIdentityRoutes(req, res, pathname, principal, identities, oidc, ownerStreams, invalidateCapabilitySession, jsonResponse)) {
          return;
        }

        const capturedCookie = req.headers.cookie;
        const capturedOwnerId = principal.id;
        const isCurrentOwner = async () => (await identities.authenticate(capturedCookie))?.id === capturedOwnerId;

        if (
          await handleJobSearchHttp(req, res, pathname, {
            ownerId: principal.id,
            activeOwners: jobSearchPreviewOwners,
            isCurrentOwner,
            readBody,
            sendJson: jsonResponse,
          })
        ) {
          return;
        }

        if (pathname === "/api/v1/agent/companion/network" && req.method === "GET") {
          res.setHeader("Cache-Control", "no-store");
          const network = await readCompanionNetwork();
          if (!await isCurrentOwner()) return jsonResponse(res, 409, { error: "identity_changed" });
          return jsonResponse(res, 200, network);
        }

        if (pathname === "/api/v1/agent/phone-use/search-preference" && (req.method === "GET" || req.method === "POST")) {
          res.setHeader("Cache-Control", "no-store");
          if (req.method === "GET") return jsonResponse(res, 200, readPhonePreference(phoneMemory.database(principal.id, false)));
          const change = phonePreferenceChange.parse(await readBody(req, 4096));
          if (!await isCurrentOwner()) return jsonResponse(res, 409, { error: "identity_changed" });
          return jsonResponse(res, 200, changePhonePreference(phoneMemory.database(principal.id, true)!, change));
        }

        if (
          await handleDeviceAndAutomationRoutes(req, res, pathname, url, {
            ownerId: principal.id,
            cookie: capturedCookie,
            verifyCurrentOwner: isCurrentOwner,
            ownerStreams,
            hardwareLeases,
            activeDeviceMirror,
            mirrorTicketStore,
            getActualPort,
            activePhoneUse,
            activeCuaDriver,
            sandboxBuildService,
          })
        ) {
          return;
        }

        let owner = owners.get(principal.id);
        if (!owner) {
          owner = createOwnerContext(principal, {
            opts,
            identityRoot,
            runtimeRegistry,
            understandingRegistry,
            ownerStreams,
            allowPricingNetwork,
            getPricing,
            peekPricingSync: () => pricingSync,
            serverOrigin,
            isFirstOwner: () => owners.size === 0,
          });
          owners.set(principal.id, owner);
        }

        if (
          await handleOwnerDomainRoutes(req, res, pathname, url, {
            opts,
            principal,
            owner,
            identityRoot,
            identities,
            runtimeRegistry,
            understandingRegistry,
            ensureRuntimeScan,
            getPricing,
            isCurrentOwner,
            codingLeases,
            codingOwners,
            capabilityOwners,
            ownerStreams,
            activeEvalRuns,
          })
        ) {
          return;
        }

        routeLabel = `${(req.method ?? "GET").toUpperCase()} /unmatched`;
        return jsonResponse(res, 404, { error: "not_found" });
      } catch (err) {
        return handleAgentServerError(res, err);
      }
    }),
  );

  mirrorWsRef.current = attachDeviceMirrorWsServer({
    server,
    allowedOrigins: opts.allowedOrigins,
    getServerOrigin: serverOrigin,
    ticketStore: mirrorTicketStore,
    onSession: async (conn, ticket) => {
      let lease: HostHardwareLeaseSnapshot;
      try {
        const current = hardwareLeases.snapshot();
        if (!current || current.ownerId !== ticket.ownerId || current.leaseId !== ticket.leaseId ||
            !(await hardwareLeases.verify(current))) {
          conn.close(1008, "hardware_lease_invalid");
          return;
        }
        lease = await hardwareLeases.acquire({
          ownerId: ticket.ownerId,
          sessionDigest: current.sessionDigest,
          channel: "device-mirror",
          pinHold: true,
        });
      } catch {
        conn.close(1008, "hardware_lease_held_by_another_owner");
        return;
      }
      conn.onClose(() => {
        hardwareLeases.releaseHold(ticket.ownerId, lease.leaseId);
      });
      if (conn.closed || hardwareLeases.snapshot()?.leaseId !== ticket.leaseId) {
        conn.close(1008, "hardware_lease_invalid");
        return;
      }
      await activeDeviceMirror.startStreamSession(
        guardMirrorControls(conn, lease, hardwareLeases, activePhoneUse.collector), ticket,
      );
    },
  });

  let warmupTimer: ReturnType<typeof setTimeout> | undefined;
  if (opts.trustedSingleUserRuntimeExecution !== undefined) {
    warmupTimer = setTimeout(() => {
      warmupTimer = undefined;
      void ensureRuntimeScan().catch(() => {});
    }, 350);
    warmupTimer.unref();
  }

  let draining: Promise<void> | undefined;
  const drain = () =>
    (draining ??= (async () => {
      if (warmupTimer !== undefined) {
        clearTimeout(warmupTimer);
        warmupTimer = undefined;
      }
      telemetry.close();
      hardwareLeases.clear();
      mirrorWsRef.current?.closeAll();
      await activePhoneUse.close().catch(() => {});
      phoneMemory.close();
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
      const work: Promise<unknown>[] = [];
      for (const owner of owners.values()) {
        owner.taskRuntime.close();
        owner.executionStreams.close();
        work.push(
          (async () => {
            try {
              await owner.closeGrowthJourneys();
            } finally {
              await owner.careerTasks.close();
            }
          })(),
          Promise.resolve(owner.peekStudioHttp()?.close()),
          Promise.resolve(owner.peekRunManager()?.close()),
          owner.routing.close(),
          owner.nativeTools.close(),
          owner.understanding.dispose(),
          owner.compositeBroker.dispose(),
          owner.chatGpt.dispose(),
          owner.antigravity.close(),
        );
      }
      for (const service of capabilityOwners.values()) work.push(service.close());
      for (const coding of codingOwners.values()) work.push(coding.auto.close().finally(() => coding.tasks.close()));
      const results = await Promise.allSettled([...work, ...pendingEvals]);
      for (const owner of owners.values()) owner.closeEvalStore();
      const flushed = await Promise.allSettled(
        [...owners.values()].map(async (owner) => {
          try {
            await owner.modelUsage.flush();
          } finally {
            await owner.accountBudget.close();
          }
        }),
      );
      pricingSync?.close();
      opts.careerOperator?.close();
      opts.careerFinalExportRenderer?.close();
      if ([...results, ...flushed].some((result) => result.status === "rejected")) {
        throw Error("agent_shutdown_failed");
      }
    })());

  const close = server.close.bind(server);
  server.close = (callback) =>
    close((error) => {
      void drain().then(
        () => callback?.(error),
        () => callback?.(error ?? Error("agent_shutdown_failed")),
      );
    });
  (server as typeof server & { gracefulShutdown?: (drainTimeoutMs?: number) => Promise<void> }).gracefulShutdown = async (drainTimeoutMs = 25_000) => {
    if (drainTimeoutMs > 0) {
      await Promise.allSettled([...owners.values()].map((owner) => owner.careerTasks.waitForIdle(drainTimeoutMs)));
    }
    for (const streams of ownerStreams.values()) {
      for (const stream of streams) {
        if (!stream.writableEnded) stream.end();
      }
    }
    ownerStreams.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  server.once("close", () => {
    void drain().catch(() => {});
  });
  server.listen(opts.port, opts.host, () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
      console.log(`[agent-host] listening on http://${host}:${address.port}`);
    }
  });

  return server;
}
