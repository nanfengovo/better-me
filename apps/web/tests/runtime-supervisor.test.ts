import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const moduleUrl = new URL("../server/runtime-supervisor.mjs", import.meta.url).href;

const signalTest = { timeout: 8_000, skip: process.platform === "win32" && "requires POSIX child signal handling" };

test("the launcher cannot be repurposed to start a caller-provided command", () => {
  const result = spawnSync(process.execPath, [fileURLToPath(moduleUrl), "--different-entry"], { encoding: "utf8", timeout: 4_000 });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /configure runtime via environment/);
});

const childSource = [
  'import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";',
  'import { join } from "node:path";',
  'const root = process.env.BETTER_ME_DATA_DIR;',
  'const state = join(root, "state");',
  'const count = existsSync(state) ? Number(readFileSync(state, "utf8")) + 1 : 1;',
  'const event = (type, extra) => appendFileSync(join(root, "events"), JSON.stringify({ type, pid: process.pid, count, ...extra }) + "\\n");',
  'writeFileSync(state, String(count));',
  'for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {',
  '  event("stop", { signal });',
  '  if (process.env.FIXTURE_MODE !== "ignore") process.exit(0);',
  '});',
  'event("ready", { cwd: process.cwd(), marker: process.env.FIXTURE_MARKER });',
  'if (process.env.FIXTURE_MODE === "exit") process.exit(1);',
  'const supervisorPid = process.ppid;',
  'setInterval(() => { if (process.ppid !== supervisorPid) process.exit(1); }, 100);',
].join("\n");

type FixtureEvent = {
  type: "ready" | "stop";
  pid: number;
  count: number;
  cwd?: string;
  marker?: string;
  signal?: NodeJS.Signals;
};

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
}

async function fixture(t: TestContext, mode: "normal" | "exit" | "ignore") {
  const directory = await mkdtemp(join(tmpdir(), "betterme-supervisor-test-"));
  const fixturePath = join(directory, "child.mjs");
  const dataPath = join(directory, "events");
  await writeFile(fixturePath, childSource);
  const options = {
    args: [fixturePath], cwd: directory, initialDelayMs: 40, maxDelayMs: 120, stableAfterMs: 30_000, shutdownGraceMs: 150,
  };
  const source = [
    "import { superviseRuntime } from " + JSON.stringify(moduleUrl) + ";",
    "await superviseRuntime(" + JSON.stringify(options) + ");",
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "--eval", source], {
    cwd: directory,
    env: { BETTER_ME_DATA_DIR: directory, FIXTURE_MODE: mode, FIXTURE_MARKER: "untouched" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let diagnostics = "";
  child.stderr.on("data", (chunk: Buffer) => { diagnostics = (diagnostics + String(chunk)).slice(-4096); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  async function events() {
    const text = await readFile(dataPath, "utf8").catch(() => "");
    // Ignore the final partial record when a live process is writing it.
    return text.split("\n").slice(0, -1).map(line => JSON.parse(line) as FixtureEvent);
  }
  async function waitFor(predicate: () => Promise<boolean> | boolean, reason: string) {
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      if (await predicate()) return;
      await delay(10);
    }
    throw new Error(reason + "\n" + diagnostics);
  }
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 1_000);
      try { await exited; } finally { clearTimeout(force); }
    }
    await rm(directory, { recursive: true, force: true });
  });
  return { child, directory, events, exited, waitFor, diagnostics: () => diagnostics };
}

test("restarts a crashed child with the same working directory and durable state; SIGTERM stops both", signalTest, async t => {
  const { child, directory, events, exited, waitFor } = await fixture(t, "normal");
  await waitFor(async () => (await events()).length === 1, "first child did not start");
  const [first] = await events();
  process.kill(first.pid, "SIGKILL");
  await waitFor(async () => (await events()).length === 2, "child did not recover");
  const [, second] = await events();
  assert.equal(isAlive(first.pid), false, "first child must exit before replacement");
  assert.notEqual(first.pid, second.pid);
  assert.equal(second.count, 2, "replacement reads the same data volume");
  assert.equal(second.cwd, first.cwd);
  assert.equal(second.marker, "untouched");
  assert.equal(await readFile(join(directory, "state"), "utf8"), "2");
  child.kill("SIGTERM");
  assert.deepEqual(await exited, { code: 0, signal: null });
  assert.equal(isAlive(second.pid), false);
  assert.deepEqual((await events()).map(({ type, signal }) => [type, signal]), [["ready", undefined], ["ready", undefined], ["stop", "SIGTERM"]]);
});

test("startup crash loops back off to a bounded delay; stop during backoff cancels restart", signalTest, async t => {
  const { child, events, exited, waitFor, diagnostics } = await fixture(t, "exit");
  const retryDelays = () => [...diagnostics().matchAll(/retrying in (\d+)ms/g)].map(match => Number(match[1]));
  await waitFor(() => {
    if (retryDelays().length < 4) return false;
    child.kill("SIGTERM");
    return true;
  }, "crash loop did not reach capped backoff");
  assert.deepEqual(retryDelays(), [40, 80, 120, 120]);
  assert.deepEqual(await exited, { code: 0, signal: null });
  assert.equal((await events()).length, 4, "explicit stop does not launch another child");
});

test("SIGINT allows bounded graceful shutdown, then kills only the unresponsive child without restarting", signalTest, async t => {
  const { child, events, exited, waitFor, diagnostics } = await fixture(t, "ignore");
  await waitFor(async () => (await events()).length === 1, "child did not start");
  child.kill("SIGINT");
  assert.deepEqual(await exited, { code: 0, signal: null });
  const [start, stop, ...rest] = await events();
  assert.equal(stop.signal, "SIGINT");
  assert.equal(stop.pid, start.pid);
  assert.equal(isAlive(start.pid), false);
  assert.deepEqual(rest, []);
  assert.match(diagnostics(), /grace period expired/);
});
