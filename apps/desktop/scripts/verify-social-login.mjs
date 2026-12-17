/** Opt-in Electron + real Host/gateway, disposable users and a signed loopback-only IdP.
 * Run from the repository root with node --import tsx apps/desktop/scripts/verify-social-login.mjs.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import electron from "electron";

const temp = await mkdtemp(path.join(tmpdir(), "betterme-identity-smoke-"));
const root = path.join(temp, "web");
const here = fileURLToPath(new URL("../", import.meta.url));
const env = { HOME: temp, AGENT_CHECKPOINT_DIR: path.join(temp, "agent"), BETTERME_JOB_DATA_DIR: path.join(temp, "jobs"), NODE_ENV: "test" };
Object.assign(process.env, env);
const close = async server => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
};
const loopback = async server => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
};
const cleanup = [];
try {
  const { createAgentServer } = await import("../../agent-host/src/server.ts");
  const { socialIdp } = await import("../../agent-host/tests/fixtures/social-idp.ts");
  const { createRuntimeGateway } = await import("../../web/server/runtime-gateway.ts");
  const { MemorySaver } = createRequire(new URL("../../agent-host/package.json", import.meta.url))("@langchain/langgraph");
  let escaped = 0;
  const sink = createServer((_req, res) => { escaped++; res.writeHead(400); res.end(); });
  const registered = await loopback(sink);
  cleanup.push(() => close(sink));
  const token = randomBytes(32).toString("base64url");
  const probe = createServer();
  const origin = await loopback(probe);
  await close(probe);
  const webOrigin = origin.replace("127.0.0.1", "localhost");
  const idp = await socialIdp(webOrigin + "/api/v1/agent/identity/oidc/callback");
  cleanup.push(idp.close);
  const host = createAgentServer({ port: 0, host: "127.0.0.1", allowedOrigins: [origin, webOrigin], authToken: token,
    identityDirectory: path.join(temp, "accounts"), runsDirectory: path.join(temp, "runs"),
    checkpointer: new MemorySaver(), runtimeDefinitions: [], oidc: idp.options });
  await once(host, "listening");
  cleanup.push(() => close(host));
  await mkdir(root);
  await writeFile(path.join(root, "index.html"), "<title>BetterMe · isolated identity test</title>");
  const gateway = createRuntimeGateway({ mode: "desktop", oidcEnabled: true, root, origins: [origin, webOrigin],
    agentEndpoint: "http://127.0.0.1:" + host.address().port, agentToken: token,
    jobEndpoint: registered, jobToken: randomBytes(32).toString("base64url"),
    networkSettingsFile: path.join(temp, "network.json"), health: async () => true });
  let webCallbacks = 0, cancellations = 0;
  gateway.on("request", (req, res) => {
    if (req.headers["sec-fetch-site"] === "cross-site" && req.url === "/") {
      res.once("finish", () => console.log("Cross-site landing", req.headers["sec-fetch-mode"], req.headers["sec-fetch-dest"], res.statusCode));
    }
    if (!req.url.startsWith("/api/v1/agent/identity/oidc/callback?")) return;
    if (req.headers.host === new URL(webOrigin).host) webCallbacks++;
    if (new URL(req.url, origin).searchParams.get("error") === "access_denied") cancellations++;
  });
  gateway.listen(Number(new URL(origin).port), "127.0.0.1");
  await once(gateway, "listening");
  cleanup.push(() => close(gateway));
  await build({ entryPoints: { main: path.join(here, "tests/social-login-electron.cjs"), preload: path.join(here, "src/preload/index.ts") },
    bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron"], outdir: temp, outExtension: { ".js": ".cjs" } });
  const child = spawn(electron, ["--user-data-dir=" + path.join(temp, "profile"), "--disable-background-networking", path.join(temp, "main.cjs"), origin],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, cwd: temp, stdio: ["ignore", "inherit", "ignore"], timeout: 60_000 });
  const [code] = await once(child, "close");
  if (code !== 0 || escaped || webCallbacks !== 1 || cancellations !== 2) throw new Error("isolated_desktop_login_failed");
  console.log("Electron authorization and cross-site Web callback passed. Only Web used the registered browser address.");
} finally {
  for (const release of cleanup.reverse()) await release();
  await rm(temp, { recursive: true, force: true });
}
