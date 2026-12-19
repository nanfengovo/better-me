import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { request as rawHttpRequest } from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const project = `betterme-smoke-${randomUUID().slice(0, 8)}`;
const listener = createServer();
await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const base = `http://127.0.0.1:${port}`;
// The hosted contract is HTTPS at the reverse proxy, with the canonical Host
// preserved across the HTTP hop into Compose. Docker NAT does not preserve
// the original loopback peer, so a loopback Host is not a hosted origin.
const publicOrigin = "https://betterme-fixture.example";
const publicHost = new URL(publicOrigin).host;
const hostedSourceId = "reviewed-linear-official";
const env = { ...process.env, BETTERME_AUTH_MODE: "local", BETTER_ME_PUBLIC_ORIGIN: publicOrigin,
  BETTER_ME_HOSTED_SOURCE_IDS: hostedSourceId, BETTER_ME_PORT: String(port), BETTER_ME_IMAGE: process.env.BETTER_ME_IMAGE || `better-me:${project}` };
const skipBuild = process.argv.includes("--skip-build");
function docker(args, timeout = 180_000, environment = env) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", value => { output += value; });
    child.stderr.on("data", value => { output += value; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Docker command timed out: ${args.slice(0, 3).join(" ")}`)); }, timeout);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(output.trim());
      else reject(new Error(output));
    });
  });
}
const compose = (...args) => docker(["compose", "--project-name", project, ...args], 25 * 60_000);
const hostedConfig = (origin, volume) => docker(
  ["compose", "--project-name", project, "-f", "compose.yaml", "-f", "compose.hosted.yaml", "config", "--format", "json"],
  30_000,
  { ...env, BETTER_ME_PUBLIC_ORIGIN: origin, BETTER_ME_DATA_VOLUME: volume },
);
const persistentVolume = "synthetic-existing-external-volume";
await assert.rejects(hostedConfig("", persistentVolume), /Set the stable HTTPS site origin/);
await assert.rejects(hostedConfig(publicOrigin, ""), /Select the existing persistent BetterMe data volume/);
const publicConfig = JSON.parse(await hostedConfig(publicOrigin, persistentVolume));
assert.equal(publicConfig.volumes["better-me-data"].external, true);
assert.equal(publicConfig.volumes["better-me-data"].name, persistentVolume);
assert.equal(publicConfig.services.web.environment.BETTER_ME_PUBLIC_ORIGIN, publicOrigin);
assert.equal(publicConfig.services.web.ports[0].host_ip, "127.0.0.1");
assert.equal(publicConfig.services.web.restart, "unless-stopped");

const pause = () => new Promise(resolve => setTimeout(resolve, 1000));
function gatewayResponse(path, options = {}) {
  // Node fetch can replace a caller-supplied Host; make the HTTP hop match the
  // actual reverse proxy with node:http. No public DNS or TLS proxy needed.
  return new Promise((resolve, reject) => {
    const upstream = rawHttpRequest(base + path, {
      method: options.method,
      headers: { Host: publicHost, ...options.headers },
      signal: AbortSignal.timeout(10_000),
    }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.once("error", reject);
      response.once("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    upstream.once("error", reject);
    upstream.end(options.body);
  });
}
async function request(path, options = {}, expected = 200) {
  const { status, body } = await gatewayResponse(path, options);
  assert.equal(status, expected, `${path}: ${body.slice(0, 200)}`);
  return body;
}
async function bootstrap() {
  const text = await request("/__better-me/runtime.js");
  const config = JSON.parse(text.replace(/^window\.__BETTER_ME_RUNTIME__=/, "").replace(/;$/, ""));
  assert.equal(config.origin, publicOrigin);
  assert.deepEqual(config.hostedSourceIds, [hostedSourceId]);
  assert.equal(config.sessionAuth, true, "Use the same gateway login as a browser");
  assert.equal(config.agentToken, undefined, "Never send the internal Agent credential to the frontend");
  assert.equal(config.jobToken, undefined, "Never send the internal job credential to the frontend");
  return config;
}
const source = {
  sourceId: "synthetic-docker-smoke", name: "Synthetic Docker persistence fixture (disabled)", adapterId: "ashby", adapterVersion: "1",
  capabilities: ["list-jobs"], runtime: ["local-service"], entityType: "job-posting", enabled: false, status: "disabled", remoteFilters: [],
  entryUrl: "https://api.ashbyhq.com/posting-api/job-board/synthetic-smoke", options: { boardToken: "synthetic-smoke", companyName: "Synthetic fixture" },
  endpointPolicy: { allowedHosts: ["api.ashbyhq.com"], allowedPathPrefixes: ["/posting-api/job-board/synthetic-smoke"], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
  attribution: { label: "Synthetic disabled test fixture", homepageUrl: "https://example.test", usage: "metadata", requiresAttribution: true },
  refreshPolicy: { mode: "manual", minIntervalSeconds: 0, maxRecords: 10, maxPages: 1, requestsPerMinute: 20 },
};
let id;
try {
  console.log(`Starting isolated Compose project ${project}; this does not use your normal volume.`);
  await compose("up", "-d", ...(skipBuild ? [] : ["--build"]), "--wait", "--wait-timeout", "120");
  id = (await compose("ps", "-q", "web")).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  const inspect = async () => JSON.parse(await docker(["inspect", id]))[0];
  const state = await inspect();
  assert.equal(state.State.Health.Status, "healthy");
  assert.equal(state.HostConfig.ReadonlyRootfs, true);
  assert.ok(state.HostConfig.CapDrop.includes("ALL"));
  assert.equal(state.HostConfig.RestartPolicy.Name, "unless-stopped");
  assert.notEqual(state.Config.User, "root");
  assert.deepEqual(Object.keys(state.NetworkSettings.Ports), ["8080/tcp"]);
  assert.equal(state.NetworkSettings.Ports["8080/tcp"][0].HostIp, "127.0.0.1");
  assert.ok(state.Mounts.some(mount => mount.Type === "volume" && mount.Destination === "/data"));
  assert.ok(!state.Mounts.some(mount => mount.Type === "bind"), "No host profile, socket, source or secret mounts");
  assert.deepEqual(JSON.parse(await request("/healthz")), { mode: "full", status: "ok" });
  const identityCheck = JSON.parse(await docker(["exec", id, "node", "--import", "tsx", "apps/agent-host/scripts/check-identity.ts"]));
  assert.equal(identityCheck.status, "local_only", "The shipped diagnostic works without requiring Casdoor");
  assert.equal(identityCheck.localAccounts, true);
  assert.equal(identityCheck.existingDataChanged, false);
  assert.match(await request("/"), /__better-me\/runtime\.js/);
  await request("/assets/missing.js", {}, 404);
  await request("/healthz", { headers: { Host: "unexpected.example" } }, 403);
  await request("/__better-me/runtime.js", { headers: { Origin: "https://unrelated.example" } }, 403);
  await request("/api/v1/agent/health", {}, 401);
  const embedded = JSON.parse(await request("/api/jd/embedded-accounts", { method: "POST",
    headers: { Origin: publicOrigin, "Content-Type": "application/json" }, body: JSON.stringify({ action: "list" }),
  }, 501));
  assert.equal(embedded.error, "host_browser_required", "Docker cannot open desktop recruitment accounts");
  const config = await bootstrap();
  const transport = { Host: publicHost, Origin: publicOrigin, "Content-Type": "application/json" };
  const register = async username => {
    const response = await gatewayResponse("/api/v1/agent/identity/register", { method: "POST", headers: transport,
      body: JSON.stringify({ username, password: "synthetic-docker-only-password-2026" }) });
    assert.equal(response.status, 200, "Isolated synthetic account registration succeeds");
    const { principal } = JSON.parse(response.body);
    assert.equal(typeof principal?.id, "string");
    const cookie = response.headers["set-cookie"]?.find(value => value.startsWith("betterme_session="));
    assert.ok(cookie, "Synthetic registration issues an HttpOnly session");
    assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Secure/);
    return { principal, headers: { ...transport, Cookie: cookie.split(";")[0], "X-BetterMe-Owner": principal.id } };
  };
  const alice = await register("synthetic-docker-alice");
  const bob = await register("synthetic-docker-bob");
  assert.notEqual(alice.principal.id, bob.principal.id);
  const agentHeaders = alice.headers;
  const headers = { ...agentHeaders, "X-BetterMe-Expected-Owner": alice.principal.id };
  assert.equal(JSON.parse(await request("/api/v1/agent/health", { headers: agentHeaders })).status, "ok");
  const understanding = "/api/v1/agent/understanding";
  await request(`${understanding}/capabilities`, {}, 401);
  await request(`${understanding}/capabilities`, { headers: transport }, 401);
  // The public gateway derives the owner from the validated session, not from
  // the optional client owner header. Native CLI entries can be listed for
  // diagnostics, but the stock container must not expose any usable CLI.
  const capabilities = async headers => JSON.parse(await request(`${understanding}/capabilities`, { headers })).runtimes;
  const runtimes = await capabilities(alice.headers);
  assert.ok(Array.isArray(runtimes));
  for (const runtime of runtimes) {
    assert.equal(runtime.available, false, `${runtime.id} must not detect a stock container CLI`);
    assert.equal(runtime.supported, false, `${runtime.id} must not be runnable`);
    assert.notEqual(runtime.authorized, true, `${runtime.id} must not inherit host credentials`);
  }
  assert.deepEqual(await capabilities({ ...transport, Cookie: alice.headers.Cookie }), runtimes);
  const bobWithStaleOwner = { ...bob.headers, "X-BetterMe-Owner": alice.principal.id };
  assert.deepEqual(await capabilities(bobWithStaleOwner), await capabilities(bob.headers));
  const session = JSON.parse(await request(`${understanding}/sessions`, { method: "POST", headers: agentHeaders,
    body: JSON.stringify({ workspaceKey: "synthetic-docker-smoke", projectKey: "synthetic-project", label: "Synthetic project only", sourceText: "Fictional dispatch orchestration, not personal contribution." }),
  }, 201));
  assert.equal(session.phase, "idle");
  assert.equal(session.turnCount, 0, "Creating a session must not start a model or read source files");
  const sessionUrl = `${understanding}/sessions/${session.id}`;
  await request(sessionUrl, { headers: bob.headers }, 404);
  await request(sessionUrl, { headers: bobWithStaleOwner }, 404);
  // Exercise the hosted capability check, not host files. The path is a nonexistent fixture.
  const grantDenied = JSON.parse(await request(`${sessionUrl}/grants`, { method: "POST", headers: agentHeaders,
    body: JSON.stringify({ path: "/workspace/synthetic-unavailable-source.ts" }),
  }, 403));
  assert.equal(grantDenied.error, "host_filesystem_unavailable");
  const unchanged = JSON.parse(await request(sessionUrl, { headers: agentHeaders }));
  assert.deepEqual(unchanged.grants, [], "A denied grant must not persist");
  const savedSession = JSON.parse(await request(`${sessionUrl}/source`, { method: "POST", headers: agentHeaders,
    body: JSON.stringify({ expectedRevision: unchanged.revision, sourceText: "Fictional project clarification retained across container recreation." }),
  }));
  assert.equal(JSON.parse(await request("/api/v1/jobs/search", { method: "POST", headers, body: "{}" })).ok, true);
  const stalePage = JSON.parse(await request("/api/v1/jobs/search", {
    method: "POST", headers: { ...bob.headers, "X-BetterMe-Expected-Owner": alice.principal.id }, body: "{}",
  }, 409));
  assert.equal(stalePage.error, "identity_changed");
  const receipt = JSON.parse(await request("/api/v1/sources", { method: "POST", headers: { ...headers, "Idempotency-Key": "synthetic-docker-smoke" }, body: JSON.stringify({ source }) }, 403));
  assert.equal(receipt.error, "deployment_managed_sources");
  // Unlike a catalog presence check alone, the file identity also detects
  // replacement of the persisted job index by an accidentally fresh volume.
  const jobIndexIdentity = () => docker(["exec", id, "node", "-e",
    "const s=require('node:fs').statSync('/data/jobs/jobs.sqlite'); console.log(s.ino)"]);
  const jobIndexBefore = await jobIndexIdentity();
  assert.match(jobIndexBefore, /^\d+$/);
  const checkPersisted = async () => {
    assert.deepEqual(await bootstrap(), config, "The gateway's browser bootstrap stays stable after recovery and container recreation");
    const sources = JSON.parse(await request("/api/v1/sources", { headers }));
    assert.ok(sources.value.sources.some(item => item.sourceId === hostedSourceId), "Only the reviewed board is available");
    assert.ok(!sources.value.sources.some(item => item.sourceId === source.sourceId), "The forbidden source does not persist");
    assert.equal(await jobIndexIdentity(), jobIndexBefore, "The same job SQLite file survives restart and recreation");
    assert.equal(JSON.parse(await request("/api/v1/agent/identity/session", { headers: agentHeaders })).principal.id, alice.principal.id,
      "The same synthetic account session survives recovery and recreation");
    await request(sessionUrl, { headers: bob.headers }, 404);
    await request(sessionUrl, { headers: bobWithStaleOwner }, 404);
    assert.deepEqual(JSON.parse(await request(sessionUrl, { headers: agentHeaders })), savedSession, "Project history and source revision survive recovery without touching the job index");
  };
  await checkPersisted();
  // Kill only this test container's exact runtime process, not Docker Desktop or host services.
  await docker(["exec", id, "node", "-e", `const fs=require('node:fs'); const ids=fs.readdirSync('/proc').filter(x=>/^\\d+$/.test(x)).filter(x=>{try{const a=fs.readFileSync('/proc/'+x+'/cmdline','utf8').split('\\0');return a[1]==='--import'&&a[2]==='tsx'&&a[3]==='apps/web/server/runtime-server.ts'}catch{return false}});if(ids.length!==1)process.exit(2);process.kill(Number(ids[0]),'SIGKILL');`]);
  const deadline = Date.now() + 90_000;
  let recovered = false;
  while (Date.now() < deadline) {
    const current = await inspect();
    if (current.RestartCount > state.RestartCount && current.State.Health?.Status === "healthy") { recovered = true; break; }
    await pause();
  }
  assert.equal(recovered, true, "Crash must restart and become healthy");
  await checkPersisted();
  await compose("up", "-d", "--force-recreate", "--wait", "--wait-timeout", "120");
  id = (await compose("ps", "-q", "web")).trim();
  await checkPersisted();
  console.log("PASS: full Compose startup, auth/origin, synthetic account login and cross-account isolation, APIs, hosted file denial, project/session persistence, SQLite persistence, process crash recovery and container recreation. No model or host source access.");
} catch (error) {
  console.error(await compose("logs", "--tail", "80", "web").catch(() => "No test container logs available."));
  throw error;
} finally {
  // This random project was created above; never remove another project's data.
  await compose("down", "--volumes", "--remove-orphans").catch(error => console.error(`Test cleanup: ${error.message}`));
}
