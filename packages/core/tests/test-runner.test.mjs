import assert from "node:assert/strict";
import test from "node:test";
import { globSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedBrowserTests, discoverUnitTests, pdfParserTest, planUnitTests, runUnitTests, unitTestPatterns } from "../../../scripts/run-unit-tests.mjs";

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
  assert.deepEqual(plan[2].files, ["apps/web/tests/studio-committee-http.test.ts"]);
  assert.equal(plan[3].concurrency, 4);
  const planned = plan.flatMap(group => group.files);
  assert.equal(new Set(planned).size, planned.length, "each file must execute exactly once");
  assert.deepEqual(planned.sort(), discoveredByExt, "the full unit suite must run");
});

test("unit plan fails closed when a required isolated regression file is absent", () => {
  assert.throws(() => planUnitTests(["packages/core/tests/core.test.mjs"]), /Missing bounded PDF parser regression/);
  assert.throws(() => planUnitTests([pdfParserTest, "packages/core/tests/core.test.mjs"]), /Missing isolated Chromium regression/);
  assert.throws(() => planUnitTests([pdfParserTest, ...isolatedBrowserTests, "packages/core/tests/core.test.mjs"]), /Missing isolated Studio Committee HTTP regression/);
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
  const committee = "apps/web/tests/studio-committee-http.test.ts";
  const owner = groups.find(plan => plan.some(group => group.files.includes(committee)));
  assert.ok(owner);
  assert.deepEqual(owner.at(-2).files, [committee]);
  assert.equal(owner.at(-2).concurrency, 1);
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
