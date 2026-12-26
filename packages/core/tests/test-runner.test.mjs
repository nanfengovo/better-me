import assert from "node:assert/strict";
import test from "node:test";
import { globSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedBrowserTests, discoverUnitTests, pdfParserTest, planUnitTests, runUnitTests, unitTestPatterns, windowsUnitFileBudgetMs } from "../../../scripts/run-unit-tests.mjs";

const studioService = "apps/agent-host/tests/career-studio-service.test.ts";
const studioBadges = "apps/agent-host/tests/career-studio-service-badge.test.ts";
const studioJournals = [
  studioService, studioBadges,
  "apps/agent-host/tests/studio-committee-task.test.ts",
];

test("unit plan isolates bounded PDF and Chromium workers without omitting or duplicating test files", () => {
  assert.deepEqual(unitTestPatterns, [
    "packages/core/tests/**/*.test.mjs",
    "packages/core/tests/**/*.test.ts",
    "packages/storage/tests/**/*.test.ts",
    "packages/opportunities/tests/**/*.test.ts",
    "packages/source-adapters/tests/**/*.test.ts",
    "apps/desktop/tests/**/*.test.ts",
    "apps/job-service/tests/**/*.test.ts",
    "apps/agent-host/tests/**/*.test.ts",
    "apps/web/tests/**/*.test.ts",
    "apps/web/tests/**/*.test.tsx",
  ]);
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files = discoverUnitTests(root), plan = planUnitTests(files);
  const discoveredByExt = [
    ...globSync("packages/*/tests/**/*.test.{mjs,ts,tsx}", { cwd: root }),
    ...globSync("apps/*/tests/**/*.test.{mjs,ts,tsx}", { cwd: root }),
  ].map(file => file.split(path.sep).join("/")).sort();
  assert.deepEqual(files, discoveredByExt, "every packages/*/tests and apps/*/tests *.test.{mjs,ts,tsx} file must be discovered");
  assert.equal(plan.length, 4);
  assert.deepEqual(plan[0].files, [pdfParserTest]);
  assert.equal(plan[0].concurrency, 1);
  assert.equal(plan[1].concurrency, 1);
  assert.deepEqual(plan[1].files, isolatedBrowserTests);
  assert.ok(plan[1].files.includes("apps/web/tests/jd-browser-session-edge.test.tsx"));
  assert.equal(plan[2].concurrency, 1);
  assert.ok(plan[2].files.includes("apps/web/tests/studio-committee-http.test.ts"));
  assert.ok(plan[2].files.includes("apps/agent-host/tests/studio-committee-http.test.ts"));
  for (const journal of studioJournals) assert.ok(plan[2].files.includes(journal));
  assert.equal(plan[3].concurrency, 4);
  const planned = plan.flatMap(group => group.files);
  assert.equal(new Set(planned).size, planned.length, "each file must execute exactly once");
  assert.deepEqual(planned.sort(), discoveredByExt, "the full unit suite must run");
});

test("unit plan fails closed when a required isolated regression file is absent", () => {
  assert.throws(() => planUnitTests(["packages/core/tests/core.test.mjs"]), /Missing bounded PDF parser regression/);
  assert.throws(() => planUnitTests([pdfParserTest, "packages/core/tests/core.test.mjs"]), /Missing isolated Chromium regression/);
  assert.throws(() => planUnitTests([pdfParserTest, ...isolatedBrowserTests, "packages/core/tests/core.test.mjs"]), /Missing isolated Studio Committee HTTP regression/);
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files = discoverUnitTests(root);
  for (const suffix of ["", "-lifecycle", "-recovery"]) {
    assert.throws(() => planUnitTests(files.filter(file => file !== `apps/agent-host/tests/career-studio-privacy-local${suffix}.test.ts`)), /Missing isolated Studio privacy regression/);
  }
  for (const journal of studioJournals) {
    assert.throws(() => planUnitTests(files.filter(file => file !== journal)), /Missing isolated Studio journal regression/);
  }
});

test("CI shards run every original test file exactly once, including the isolated PDF and Chromium cases", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files = discoverUnitTests(root);
  const groups = Array.from({ length: 5 }, (_, index) => planUnitTests(files, `${index + 1}/5`));
  const combined = groups.flatMap(plan => plan.flatMap(group => group.files));
  assert.equal(new Set(combined).size, combined.length);
  assert.deepEqual(combined.sort(), files);
  assert.deepEqual(groups[0][0].files, [pdfParserTest]);
  assert.equal(groups[0][0].concurrency, 1);
  assert.deepEqual(groups[0][1].files, isolatedBrowserTests);
  assert.equal(groups[0][1].concurrency, 1);
  const privacy = [
    "apps/agent-host/tests/career-studio-privacy-local.test.ts",
    "apps/agent-host/tests/career-studio-privacy-local-lifecycle.test.ts",
    "apps/agent-host/tests/career-studio-privacy-local-recovery.test.ts",
  ];
  for (const committee of ["apps/web/tests/studio-committee-http.test.ts", "apps/agent-host/tests/studio-committee-http.test.ts", ...privacy, ...studioJournals]) {
    const group = groups.flat().find(group => group.files.includes(committee));
    assert.ok(group);
    assert.equal(group.concurrency, 1);
    assert.equal(windowsUnitFileBudgetMs(committee), 600_000);
  }
  assert.equal(new Set(privacy.map(file => groups.findIndex(plan => plan.some(group => group.files.includes(file))))).size, 3);
  const shardOf = file => groups.findIndex(plan => plan.some(group => group.files.includes(file)));
  assert.equal(shardOf(studioBadges), (shardOf(studioService) + 1) % groups.length);
  // Extracted privacy and badge partitions must not reshuffle the existing regression matrix.
  const original = files.filter(file => !privacy.slice(1).includes(file) && ![pdfParserTest, ...isolatedBrowserTests, studioBadges].includes(file));
  for (const [offset, file] of original.entries()) {
    assert.ok(groups[offset % 5].some(group => group.files.includes(file)), file);
  }
  assert.ok(groups.every(plan => plan.at(-1).concurrency === 2));
  for (const shard of ["0/5", "6/5", "2/0", "2", "2.5/5", "1/9999999999999999999999"]) {
    assert.throws(() => planUnitTests(files, shard), /must be an index\/count pair/);
  }
});

test("unit runner propagates every group's failures and never masks child startup errors", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  for (const statuses of [[7], [0, 9], [0, 0, 9], [0, 0, 0, 13], [0, null], [0, 0, 0, 0]]) {
    let calls = 0;
    assert.equal(runUnitTests(root, (_exe, args, options) => {
      assert.equal(options.shell, undefined, "paths are passed directly, not through a shell");
      assert.equal(options.stdio, "inherit");
      assert.ok(args.includes("--test-reporter=tap"));
      assert.equal(args[args.indexOf("--tsconfig") + 1], path.resolve(root, "apps/web/tsconfig.json"),
        "nested workers must inherit an absolute TypeScript configuration path");
      assert.ok(!args.some(arg => arg.startsWith("--test-skip")));
      return { status: statuses[calls++] };
    }), statuses.at(-1) ?? 1);
    assert.equal(calls, statuses.length);
  }
  const failure = new Error("synthetic child startup denied");
  assert.throws(() => runUnitTests(root, () => ({ error: failure })), error => error === failure);
});

test("per-file watchdog reports a lingering worker as a failure and still executes the next file", async t => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { runBoundedUnitGroup } = await import("../../../scripts/run-bounded-unit-files.mjs");
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const tmp = await mkdtemp(path.join(tmpdir(), "betterme-unit-watchdog-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const leaks = path.join(tmp, "leaks.test.mjs"), healthy = path.join(tmp, "healthy.test.mjs");
  await writeFile(leaks, "import test from 'node:test'; test('assertion passes, handle leaks', () => { setInterval(() => {}, 1000); });");
  await writeFile(healthy, "import test from 'node:test'; test('the following file still runs', () => {});");
  const log = [];
  const result = await runBoundedUnitGroup({ concurrency: 1, files: [leaks, healthy] }, {
    root, tsconfig: path.join(root, "apps/web/tsconfig.json"), timeoutMs: 5000,
    log: text => log.push(text), write: text => log.push(text),
  });
  assert.deepEqual(result, [{ file: leaks, ok: false, expired: true }, { file: healthy, ok: true, expired: false }]);
  assert.ok(log.some(line => line.includes("TIMEOUT") && line.includes("leaks.test.mjs")));
  assert.ok(log.some(line => /ok \d+ - the following file still runs/.test(line)));
  assert.ok(log.some(line => line.includes(healthy) && /firstOutputMs=\d+ tapSummaryMs=\d+ exitMs=\d+ closeMs=\d+/.test(line)));
  assert.ok(log.some(line => line.includes(leaks) && /tapSummaryMs=-/.test(line)));
});


test("Windows gives a bounded extended allowance only to the observed slow suite files", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const files = discoverUnitTests(root);
  assert.equal(files.filter(file => windowsUnitFileBudgetMs(file) === 600_000).length, 14);
  assert.equal(windowsUnitFileBudgetMs("apps/web/tests/atlas-workspace.test.tsx"), 600_000);
  assert.equal(windowsUnitFileBudgetMs(pdfParserTest), 180_000);
  assert.equal(windowsUnitFileBudgetMs("apps/web/tests/agent-sidebar.test.tsx"), 180_000);
});
