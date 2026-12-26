import { globSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runBoundedUnitGroup } from "./run-bounded-unit-files.mjs";

export const unitTestPatterns = [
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
];
export const pdfParserTest = "apps/agent-host/tests/learning-pdf.test.ts";
const studioPrivacyTests = [
  "apps/agent-host/tests/career-studio-privacy-local.test.ts",
  "apps/agent-host/tests/career-studio-privacy-local-lifecycle.test.ts",
  "apps/agent-host/tests/career-studio-privacy-local-recovery.test.ts",
];
const studioCommitteeHttpTests = [
  "apps/agent-host/tests/studio-committee-http.test.ts",
  "apps/web/tests/studio-committee-http.test.ts",
];
const studioService = "apps/agent-host/tests/career-studio-service.test.ts";
const studioBadges = "apps/agent-host/tests/career-studio-service-badge.test.ts";
const studioCommitteeJournalTests = [
  studioService, studioBadges,
  "apps/agent-host/tests/studio-committee-task.test.ts",
];
export const isolatedBrowserTests = Object.freeze([
  "apps/web/tests/resume-responsive.test.ts",
  "apps/web/tests/resume-workspace-height.test.ts",
  "apps/web/tests/jd-browser-session-edge.test.tsx",
  "apps/web/tests/mobile-shell-layout.test.ts",
]);

export function discoverUnitTests(root) {
  const files = unitTestPatterns.flatMap(pattern => {
    const matches = [...globSync(pattern, { cwd: root })];
    if (!matches.length) throw new Error(`No test files matched ${pattern}`);
    return matches.map(file => file.split(path.sep).join("/"));
  });
  return [...new Set(files)].sort();
}

function parseShard(value) {
  if (value === undefined) return { index: 1, count: 1 };
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index > count) {
    throw new Error("BETTER_ME_UNIT_TEST_SHARD must be an index/count pair within range");
  }
  return { index, count };
}

export function planUnitTests(files, shard) {
  if (!files.includes(pdfParserTest)) throw new Error("Missing bounded PDF parser regression");
  if (isolatedBrowserTests.some(file => !files.includes(file))) throw new Error("Missing isolated Chromium regression");
  if (studioCommitteeHttpTests.some(file => !files.includes(file))) throw new Error("Missing isolated Studio Committee HTTP regression");
  if (studioPrivacyTests.some(file => !files.includes(file))) throw new Error("Missing isolated Studio privacy regression");
  if (studioCommitteeJournalTests.some(file => !files.includes(file))) throw new Error("Missing isolated Studio journal regression");
  const { index, count } = parseShard(shard);
  const isolated = new Set([pdfParserTest, ...isolatedBrowserTests]);
  // Keep every original shard assignment. Each extracted suite occupies
  // the next shard after the parent, without shifting later files.
  const remaining = files.filter(file => !isolated.has(file) && !studioPrivacyTests.slice(1).includes(file) && file !== studioBadges);
  const privacyOffset = remaining.indexOf(studioPrivacyTests[0]);
  const selected = remaining.filter((_, offset) => offset % count === index - 1);
  selected.push(...studioPrivacyTests.slice(1).filter((_, offset) => (privacyOffset + offset + 1) % count === index - 1));
  if ((remaining.indexOf(studioService) + 1) % count === index - 1) selected.push(studioBadges);
  const studioTest = file => studioCommitteeHttpTests.includes(file) || studioPrivacyTests.includes(file) || studioCommitteeJournalTests.includes(file);
  const selectedStudio = selected.filter(studioTest);
  if (!selected.some(file => !studioTest(file))) throw new Error("Selected unit-test shard has no files");
  // Exercise the real parser with its unchanged 20-second production limit,
  // before parallel UI/HTTP fixtures can starve worker startup on Windows.
  return [
    ...(index === 1 ? [
      { name: "bounded PDF parser (isolated)", concurrency: 1, files: [pdfParserTest] },
      // Preserve original timeouts and avoid contending with parallel fixtures for Vite and Chromium startup.
      { name: "Chromium layout and browser continuation (isolated)", concurrency: 1, files: [...isolatedBrowserTests] },
    ] : []),
    // Real loopback HTTP, task polling, and durable evidence IO keep the production
    // deadlines. Run without a competing worker; keep original files in their original shards.
    ...(selectedStudio.length ? [
      { name: "Studio Committee HTTP, journals and privacy (isolated)", concurrency: 1, files: selectedStudio },
    ] : []),
    { name: shard ? `unit suite shard ${shard}` : "remaining complete unit suite", concurrency: count > 1 ? 2 : 4,
      files: selected.filter(file => !studioTest(file)) },
  ];
}

export function runUnitTests(root, spawn = spawnSync, shard) {
  const require = createRequire(import.meta.url);
  // tsx propagates this path to child processes that may change their cwd.
  const tsconfig = path.resolve(root, "apps/web/tsconfig.json");
  for (const group of planUnitTests(discoverUnitTests(root), shard)) {
    console.log(`[unit-tests] ${group.name}: ${group.files.length} files, concurrency ${group.concurrency}`);
    const result = spawn(process.execPath, [require.resolve("tsx/cli"),
      "--tsconfig", tsconfig, "--test", "--test-reporter=tap",
      `--test-concurrency=${group.concurrency}`, ...group.files], { cwd: root, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

// These files reached the old wrapper deadline with passing TAP subtests but
// without a complete TAP report on GitHub's Windows runner. Give only those
// suites time to finish; keep each product/test-level timeout unchanged.
const slowWindowsFiles = new Set([
  "apps/agent-host/tests/agent-task-kernel.test.ts",
  "apps/agent-host/tests/career-studio-architecture-publication.test.ts",
  ...studioPrivacyTests,
  ...studioCommitteeJournalTests,
  "apps/agent-host/tests/chat-investigation-kernel.test.ts",
  "apps/agent-host/tests/free-chat-task.test.ts",
  "apps/agent-host/tests/project-understanding-task.test.ts",
  "apps/agent-host/tests/studio-committee-http.test.ts",
  "apps/web/tests/atlas-workspace.test.tsx",
  "apps/web/tests/studio-committee-http.test.ts",
]);
export const windowsUnitFileBudgetMs = (file) => slowWindowsFiles.has(file) ? 600_000 : 180_000;

async function runWindowsShard(root, shard) {
  const tsconfig = path.resolve(root, "apps/web/tsconfig.json");
  let failures = 0;
  for (const group of planUnitTests(discoverUnitTests(root), shard)) {
    console.log(`[unit-tests] ${group.name}: ${group.files.length} files, concurrency ${group.concurrency}`);
    // A test can finish its assertions yet leak a live handle. Never report
    // green via force-exit: mark that file failed and let the rest of the shard run.
    const results = await runBoundedUnitGroup(group, { root, tsconfig, timeoutMs: windowsUnitFileBudgetMs });
    for (const file of results.filter(result => !result.ok)) {
      failures++;
      console.error(`[unit-tests] Shard failure: ${file.file}${file.expired ? " (worker deadline)" : ""}`);
    }
  }
  return failures > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url)), shard = process.env.BETTER_ME_UNIT_TEST_SHARD;
  process.exitCode = process.platform === "win32" && shard
    ? await runWindowsShard(root, shard)
    : runUnitTests(root, spawnSync, shard);
}
