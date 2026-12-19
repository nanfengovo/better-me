import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configuredCareerBrowser } from "../src/isolated-career-browser.js";

test("the offline browser receives only a public document and bounded isolated container settings", async t => {
  const directory = await mkdtemp(join(tmpdir(), "betterme-offline-render-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const binary = join(directory, "docker-fixture");
  const trace = join(directory, "trace.json");
  const html = "<html><body><main>Public synthetic reading</main></body></html>";
  const image = "sha256:" + "a".repeat(64);
  // Re-exec Node directly: Windows can't execute a Unix shebang fixture.
  const script = join(directory, "docker-fixture.cjs");
  await writeFile(script, `const fs = require("node:fs");
fs.writeFileSync(process.argv[2], JSON.stringify({ args: process.argv.slice(3), env: process.env }));
process.stdout.write(fs.readFileSync(0));
`);
  const env = {
    BETTERME_CAREER_BROWSER_IMAGE: image,
    BETTERME_CAREER_BROWSER_DOCKER_SOCKET: join(directory, "fixture.sock"),
    BETTERME_CAREER_BROWSER_DOCKER_BINARY: binary,
    BETTERME_TEST_CREDENTIAL: "SYNTHETIC_DO_NOT_PASS",
  };
  assert.equal(configuredCareerBrowser({ ...env, BETTERME_CAREER_BROWSER_IMAGE: "latest" }), undefined);
  const render = configuredCareerBrowser(env, (command, args, options) => {
    assert.equal(command, binary);
    return spawn(process.execPath, [script, trace, ...args], { ...options, shell: false });
  });
  assert.ok(render);
  assert.equal(await render({ html, signal: AbortSignal.abort() }), undefined);
  await assert.rejects(readFile(trace), { code: "ENOENT" });
  assert.equal(await render({ html, signal: new AbortController().signal }), html);
  const observed = JSON.parse(await readFile(trace, "utf8"));
  const args: string[] = observed.args;
  const argument = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(argument("--network"), "none");
  assert.equal(argument("--pull"), "never");
  assert.equal(argument("--user"), "65532:65532");
  assert.equal(argument("--cap-drop"), "ALL");
  assert.equal(argument("--security-opt"), "no-new-privileges");
  assert.ok(args.includes("--read-only"));
  assert.ok(args.includes(image));
  assert.ok(!args.some(arg => ["--mount", "--volume", "--privileged", "--env-file"].includes(arg)));
  assert.equal(observed.env.BETTERME_TEST_CREDENTIAL, undefined);
});
