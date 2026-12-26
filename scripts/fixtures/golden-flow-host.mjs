// Golden Flow uses the real profile vault without an OS keychain prompt.
// Only the private child for this run owns the key and disposable account.
import assert from "node:assert/strict";
import path from "node:path";
import { realpathSync } from "node:fs";
import { createAgentServer } from "../../apps/agent-host/src/server.ts";
import { createCheckpointer } from "../../apps/agent-host/src/checkpointer.ts";
import { createTestCredentialEncryption } from "../../apps/agent-host/src/chatgpt/credential-encryption.ts";

assert.ok(process.send && process.env.NODE_ENV === "test" && process.env.HOME);
const home = realpathSync(process.env.HOME);
assert.match(path.basename(home), /^betterme-golden-e2e-[a-zA-Z0-9]+$/);
const [port, origin, authToken] = process.argv.slice(2);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(authToken && Number.isInteger(Number(port)) && Number(port) > 0);
const encryption = createTestCredentialEncryption();
const checkpointer = createCheckpointer(path.join(home, "checkpoints.sqlite"));
assert.ok(checkpointer.db);
const server = createAgentServer({
  host: "127.0.0.1", port: Number(port), allowedOrigins: [origin], authToken, checkpointer,
  identityDirectory: path.join(home, "accounts"), runsDirectory: path.join(home, "runs"),
  understandingDirectory: path.join(home, "understanding"), pricingSyncEnabled: false,
  chatGptCredentialEncryption: encryption, sourceCredentialEncryption: encryption, runtimeDefinitions: [],
});
function close() {
  if (!server.listening) return;
  server.close(() => { checkpointer.db.close(); process.exit(0); });
  server.closeAllConnections();
}
process.once("SIGTERM", close);
process.once("disconnect", close);
