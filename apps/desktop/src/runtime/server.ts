import { jobServiceRuntimeDefaults, localEmployerSignals } from "../../../job-service/src/runtime-defaults.js";
import { loadOptionalCareerOperatorConfig } from "../../../agent-host/src/career-studio/operator-config.js";
import { createLoopbackVerifiedJobResolver } from "../../../agent-host/src/career-studio/verified-jobs.js";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import type { Server as HttpServer } from "node:http";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startLocalJobService } from "../../../job-service/src/lifecycle.js";
import { createAgentServer } from "../../../agent-host/src/server.js";
import { BUILTIN_RUNTIME_DEFINITIONS } from "../../../agent-host/src/runtime/registry.js";
import { createIpcCredentialEncryption, createTestCredentialEncryption } from "../../../agent-host/src/chatgpt/credential-encryption.js";
import { createCheckpointer } from "../../../agent-host/src/checkpointer.js";
import { loadIdentityDeployment } from "../../../agent-host/src/identity/deployment.js";
import {
  createRuntimeGateway,
  negotiateStaticEncoding,
  staticEtagMatches,
  type GatewayMiddleware,
  type GatewayOptions,
} from "../../../web/server/runtime-gateway.js";
import { configureDesktopJdBridge, handleDesktopJdRequest, stopDesktopJdBrowser } from "../../../web/server/jd-desktop-bridge.js";
import { acquireRuntimeVolume } from "../../../web/server/runtime-volume.js";
import { createRecruitmentIpcClient } from "./recruitment-ipc.js";
import { desktopRuntimePorts } from "../main/launch-policy.js";

export { createRuntimeGateway, negotiateStaticEncoding, staticEtagMatches };

export type DesktopRuntimeServerOptions = {
  root: string;
  oidcEnabled?: boolean;
  origins?: string[];
  agentEndpoint?: string;
  jobEndpoint?: string;
  agentToken?: string;
  jobToken?: string;
  networkSettingsFile?: string;
  mapCacheDir?: string;
  jdMiddleware?: GatewayMiddleware;
  onClose?: () => Promise<void> | void;
  health?: () => Promise<boolean>;
};

/**
 * Creates the packaged BetterMe desktop HTTP server (static web assets with
 * Brotli/Gzip >=1KB + byte-bounded immutable LRU cache + ETag/304 + no-cache
 * index.html + loopback API proxy preserving upstream Server-Timing headers).
 */
export function createDesktopRuntimeServer(options: DesktopRuntimeServerOptions): HttpServer {
  const origins = options.origins ?? [];
  const gatewayOptions: GatewayOptions = {
    mode: "desktop",
    ...(options.oidcEnabled !== undefined ? { oidcEnabled: options.oidcEnabled } : {}),
    root: options.root,
    origins,
    agentEndpoint: options.agentEndpoint ?? "http://127.0.0.1:32742",
    jobEndpoint: options.jobEndpoint ?? "http://127.0.0.1:32743",
    agentToken: options.agentToken ?? "d".repeat(43),
    jobToken: options.jobToken ?? "j".repeat(43),
    ...(options.networkSettingsFile ? { networkSettingsFile: options.networkSettingsFile } : {}),
    ...(options.mapCacheDir ? { mapCacheDir: options.mapCacheDir } : {}),
    ...(options.jdMiddleware ? { jdMiddleware: options.jdMiddleware } : {}),
    ...(options.onClose ? { onClose: options.onClose } : {}),
    health: options.health ?? (async () => true),
  };
  return createRuntimeGateway(gatewayOptions);
}

async function freePort(): Promise<number> {
  const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((accept, reject) => server.close(error => error ? reject(error) : accept()));
  return port;
}

function closeHttp(server: HttpServer): Promise<void> {
  return new Promise((accept, reject) => {
    server.close(error => error ? reject(error) : accept());
    server.closeAllConnections();
  });
}

async function startPackagedDesktopRuntime() {
  if (!process.send || !process.env.BETTERME_DESKTOP_DATA) throw new Error("Desktop runtime requires its owning application and a private data directory.");
  const data = resolve(process.env.BETTERME_DESKTOP_DATA);
  const smoke = process.env.BETTERME_DESKTOP_SMOKE === "1";
  const interactiveSmoke = smoke && process.env.BETTERME_DESKTOP_INTERACTIVE_SMOKE === "1";
  const recruitmentWindowToken = process.env.BETTERME_RECRUITMENT_WINDOW_TOKEN;
  delete process.env.BETTERME_RECRUITMENT_WINDOW_TOKEN;
  // The production origin must remain stable across restarts: browser storage is
  // origin-bound. Never adopt another listener or silently move a user's storage.
  const [port, agentPort, jobPort] = smoke ? await Promise.all([freePort(), freePort(), freePort()])
    : desktopRuntimePorts(process.env.BETTERME_DESKTOP_PRODUCT);
  const origin = `http://127.0.0.1:${port}`;
  const volume = await acquireRuntimeVolume(data);
  const jobDirectory = resolve(data, "jobs");
  const agentEndpoint = `http://127.0.0.1:${agentPort}`;
  const jdBridgeOptions = recruitmentWindowToken && /^[a-f0-9]{64}$/.test(recruitmentWindowToken)
    ? { request: createRecruitmentIpcClient(), windowToken: recruitmentWindowToken }
    : undefined;

  let startedJob: Awaited<ReturnType<typeof startLocalJobService>> | undefined;
  let openedCheckpointer: ReturnType<typeof createCheckpointer> | undefined;
  let startedAgent: ReturnType<typeof createAgentServer> | undefined;
  let startedGateway: HttpServer | undefined;
  let stopping = false;

  async function cleanupResources(): Promise<boolean> {
    let ok = true;
    const servers: Promise<void>[] = [];
    if (startedGateway) servers.push(closeHttp(startedGateway));
    if (startedAgent) servers.push(closeHttp(startedAgent));
    if (startedJob) servers.push(startedJob.close());
    const closed = await Promise.allSettled(servers);
    if (closed.some(result => result.status === "rejected")) ok = false;
    try { openedCheckpointer?.db?.close(); }
    catch { ok = false; }
    try { volume.close(); }
    catch { ok = false; }
    return ok;
  }

  async function close(code = 0) {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 15_000); deadline.unref();
    const ok = await cleanupResources();
    if (!ok) code = 1;
    clearTimeout(deadline);
    process.exit(code);
  }

  process.on("message", message => { if ((message as { type?: string })?.type === "shutdown") void close(); });
  process.once("disconnect", () => { void close(); });
  process.once("SIGTERM", () => { void close(); });
  process.once("SIGINT", () => { void close(); });

  try {
    const [agentPrep, jobPrep] = await Promise.all([
      (async () => {
        await mkdir(resolve(data, "agent"), { recursive: true, mode: 0o700 });
        const tokenFile = resolve(data, "agent.token");
        try { await writeFile(tokenFile, randomBytes(32).toString("base64url"), { flag: "wx", mode: 0o600 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
        const [rawToken, loadedIdentity] = await Promise.all([
          readFile(tokenFile, "utf8"),
          loadIdentityDeployment({ defaultConfigPath: resolve(data, "agent", "oidc.json") }),
        ]);
        const parsedAgentToken = rawToken.trim();
        if (!/^[A-Za-z0-9_-]{43,128}$/.test(parsedAgentToken)) throw new Error("Invalid desktop token; data preserved.");
        const cp = createCheckpointer(resolve(data, "agent", "checkpoints.sqlite"));
        if (stopping) {
          try { cp.db?.close(); } catch { /* ignore cleanup error */ }
          throw new Error("Desktop runtime shutdown during startup.");
        }
        openedCheckpointer = cp;
        // A portable release must not silently lose checkpoints if a native dependency
        // was omitted or built for the wrong Electron ABI.
        if (!cp.db) throw new Error("Persistent checkpoint storage is unavailable; data preserved.");
        cp.db.prepare("SELECT 1").get();
        return { agentToken: parsedAgentToken, identity: loadedIdentity, checkpointer: cp };
      })(),
      (async () => {
        const svc = await startLocalJobService({ ...jobServiceRuntimeDefaults(jobDirectory), employerSignals: localEmployerSignals(),
          dataDirectory: jobDirectory, host: "127.0.0.1", port: jobPort!, allowedOrigins: [origin] });
        if (stopping) {
          await svc.close().catch(() => {});
          throw new Error("Desktop runtime shutdown during startup.");
        }
        startedJob = svc;
        const token = (await readFile(svc.tokenPath, "utf8")).trim();
        return { job: svc, jobToken: token };
      })(),
      configureDesktopJdBridge(data, jdBridgeOptions),
    ]);
    const { agentToken, identity, job, jobToken } = { ...agentPrep, ...jobPrep };
    if (stopping) throw new Error("Desktop runtime shutdown during startup.");
    const careerOperator = smoke ? undefined : await loadOptionalCareerOperatorConfig();
    if (stopping) throw new Error("Desktop runtime shutdown during startup.");
    const agent = createAgentServer({ careerOperator, careerVerifiedJobResolver: createLoopbackVerifiedJobResolver({ endpoint: job.url, token: jobToken }), host: "127.0.0.1", port: agentPort!, allowedOrigins: [origin], authToken: agentToken,
      checkpointer: agentPrep.checkpointer, runsDirectory: resolve(data, "agent", "runs"), runtimeDefinitions: BUILTIN_RUNTIME_DEFINITIONS.filter((def) => def.id !== "echo"), sandboxMode: "auto", oidc: identity.oidc,
      // Disposable synthetic accounts in a new validated smoke profile must
      // never prompt for or modify the user's OS credential store.
      chatGptCredentialEncryption: interactiveSmoke ? createTestCredentialEncryption() : createIpcCredentialEncryption(),
      ...(!smoke ? { localEmployerOpenAI: "desktop" as const } : {}),
      pricingDbPath: resolve(data, "agent", "model-pricing.sqlite"),
      pricingNetworkSettingsPath: resolve(data, "network-settings.json"),
      pricingSyncEnabled: !smoke,
      ...(smoke ? {} : { careerSemanticVerifier: "environment" }),
    });
    startedAgent = agent;
    if (!agent.listening) await once(agent, "listening");
    if (stopping) throw new Error("Desktop runtime shutdown during startup.");
    async function healthy() {
      try {
        const responses = await Promise.all([
          fetch(job.url + "/healthz", { headers: { Authorization: "Bearer " + jobToken }, signal: AbortSignal.timeout(2000) }),
          fetch(agentEndpoint + "/api/v1/agent/health", { headers: { Authorization: "Bearer " + agentToken }, signal: AbortSignal.timeout(2000) }),
        ]);
        for (const response of responses) await response.body?.cancel();
        return !stopping && responses.every(response => response.ok);
      } catch { return false; }
    }
    const webRoot = smoke && !interactiveSmoke && process.env.BETTERME_DESKTOP_WEB_ROOT
      ? resolve(process.env.BETTERME_DESKTOP_WEB_ROOT)
      : resolve("web");
    const gateway = createDesktopRuntimeServer({
      root: webRoot,
      oidcEnabled: Boolean(identity.oidc),
      origins: [origin],
      jobEndpoint: job.url,
      agentEndpoint,
      jobToken,
      agentToken,
      networkSettingsFile: resolve(data, "network-settings.json"),
      mapCacheDir: resolve(data, "map-tile-cache"),
      jdMiddleware: handleDesktopJdRequest,
      onClose: stopDesktopJdBrowser,
      health: healthy,
    });
    startedGateway = gateway;
    gateway.listen(port, "127.0.0.1"); await once(gateway, "listening");
    if (stopping) throw new Error("Desktop runtime shutdown during startup.");
    if (!await healthy()) throw new Error("Bundled services failed their startup health checks.");
    process.send({ type: "betterme:ready", origin, agentEndpoint, agentToken, port: agentPort, runtimePid: process.pid, node: process.versions.node });
  } catch (error) {
    if (!stopping) {
      stopping = true;
      await cleanupResources();
    }
    throw error;
  }
}

const isDirectRuntimeExecution = (() => {
  if (process.send && process.env.BETTERME_DESKTOP_DATA) return true;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(resolve(entry)).href;
  } catch {
    return false;
  }
})();

if (isDirectRuntimeExecution) {
  await startPackagedDesktopRuntime();
}
