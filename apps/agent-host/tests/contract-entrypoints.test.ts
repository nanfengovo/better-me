import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// A shared module cache hides barrel cycles. Each entry must evaluate first.
test("task contract modules can initialize independently of the public barrel", () => {
  for (const name of ["agent-task", "career-task", "task-memory", "task-ag-ui", "task-plugin-registry"]) {
    const url = new URL(`../../../packages/agent-contracts/src/${name}.ts`, import.meta.url);
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `import ${JSON.stringify(url.href)}`],
      { encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, `${name}: ${result.error?.message ?? result.stderr}`);
  }
});
