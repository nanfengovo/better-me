// Spawned only by verify-agent-os-p0. A real gateway, agent and job service,
// each scoped to this process, disposable storage and ephemeral loopback ports.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentServer } from "../../apps/agent-host/dist/server.js";
import { createCheckpointer } from "../../apps/agent-host/dist/checkpointer.js";
import { createTestCredentialEncryption } from "../../apps/agent-host/dist/chatgpt/credential-encryption.js";
import { startLocalJobService } from "../../apps/job-service/dist/lifecycle.js";
import { createRuntimeGateway } from "../../apps/web/server/runtime-gateway.ts";

const home = process.env.HOME;
assert.ok(process.send && process.env.NODE_ENV === "test" && home && path.isAbsolute(home));
assert.match(path.basename(home), /^betterme-agent-os-p0-[A-Za-z0-9]+$/);
const host = "127.0.0.1";
const reserve = net.createServer().listen(0, host);
await once(reserve, "listening");
const port = reserve.address().port;
const origin = "http://" + host + ":" + port;
const agentToken = randomBytes(32).toString("base64url");
const checkpointer = createCheckpointer(path.join(home, "checkpoints.sqlite"));
assert.ok(checkpointer.db, "P0 verification requires persistent checkpoints");
const encryption = createTestCredentialEncryption();
const server = createAgentServer({
  host, port: 0, allowedOrigins: [origin], authToken: agentToken,
  identityDirectory: path.join(home, "accounts"), runsDirectory: path.join(home, "runs"),
  understandingDirectory: path.join(home, "understanding"), checkpointer,
  chatGptCredentialEncryption: encryption, sourceCredentialEncryption: encryption,
  runtimeDefinitions: [], pricingSyncEnabled: false,
});
if (!server.listening) await once(server, "listening");
const job = await startLocalJobService({
  host, port: 0, allowedOrigins: [origin], dataDirectory: path.join(home, "jobs"), hostedSourceIds: [],
}, { lockDirectory: path.join(home, "locks") });
const gateway = createRuntimeGateway({
  mode: "docker", root: fileURLToPath(new URL("../../apps/web/dist", import.meta.url)),
  origins: [origin], agentEndpoint: "http://" + host + ":" + server.address().port, agentToken,
  jobEndpoint: job.url, jobToken: (await fs.readFile(job.tokenPath, "utf8")).trim(),
  health: async () => server.listening, hostedSourceIds: [],
  networkSettingsFile: path.join(home, "network-settings.json"),
  mapCacheDir: path.join(home, "map-cache"),
});
function closeHttp(listener) {
  return new Promise((resolve, reject) => {
    listener.close(error => error ? reject(error) : resolve());
    listener.closeAllConnections?.();
  });
}
let stopping = false;
async function close() {
  if (stopping) return;
  stopping = true;
  const results = await Promise.allSettled([closeHttp(gateway), closeHttp(server), job.close()]);
  checkpointer.db.close();
  process.exit(results.some(result => result.status === "rejected") ? 1 : 0);
}
process.once("SIGTERM", close);
process.once("disconnect", close);
process.once("SIGINT", close);
await closeHttp(reserve);
gateway.listen(port, host);
await once(gateway, "listening");
if (process.connected) process.send({ origin });
else await close();
