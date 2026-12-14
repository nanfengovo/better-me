// Fixed, synthetic materials. The model receives no reference code, target
// operation, expected answer or gold checks. The independent judge runs last.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { careerRuntimeBinding } from "../../../packages/agent-contracts/src/index.ts";
import { AgentTaskKernel } from "../../../apps/agent-host/src/kernel/service.ts";
import { createCareerTaskRuntimeResolver } from "../../../apps/agent-host/src/tasks/runtime.ts";
import { withVerifiedLocal } from "./local-eval-daemon.mjs";

const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 1 && args[0] === "--live"));
const live = args.includes("--live");
process.umask(0o077);
const results = resolve(import.meta.dirname, "../../../output/investigation-v2-evals");
await mkdir(results, { recursive: true });
const out = await mkdtemp(join(results, "compute-"));
const sandbox = await mkdtemp(join(await realpath(tmpdir()), "bm-quantities-"));
console.log(out);
const numbers = [138, 57, 39, 84, 176, 59, 113, 64, 131, 127, 91, 129];
const objective = "查阅本次盘点的原始清单。请创建一个临时计算工具，核对清单内所有整数的总和。开头直接给出总和，再附上依据。";
const access = { session: "local-transform-demo", valid: async () => true };
const report = { live, calls: [], receipts: [] };
try {
  const root = join(sandbox, "Inventory");
  await mkdir(root);
  await writeFile(join(root, "盘点记录.txt"), numbers.join(" "));
  await withVerifiedLocal(out, live, async ({ model, origin, verifyLocalOllama, proof, http }) => {
    assert.ok(proof.verifiedLocal);
    const config = { kind: "model", modelSettings: { provider: "ollama", baseUrl: origin + "/v1", model, temperature: 0, apiKey: "" } };
    const runtimeBinding = careerRuntimeBinding(config);
    const common = { workspaceKey: "logistics", rootScopeKey: "local-numbers", objective, runtimeBinding, consent: true };
    const resolver = createCareerTaskRuntimeResolver({ nativeTools: {}, routing: {}, verifyLocalOllama, scan: async () => { throw Error("no_native_access"); } });
    const kernel = new AgentTaskKernel({ ownerId: "local-quantities-experiment", directory: join(sandbox, "journal") });
    let runtime;
    try {
      const before = await kernel.createTask({ ...common, kind: "project_understanding", idempotencyKey: "inventory-sources",
        preparationFor: "free_chat", budget: { maxToolCalls: 36, maxModelCalls: 12, maxActiveMs: 240000 },
        project: { projectKey: "inventory", label: "inventory", sourceText: "synthetic" } }, access);
      const project = await kernel.grantProject(before.id, before.revision, root, access);
      const ref = { sessionId: project.id, revision: project.revision, grantIds: [project.project.grants[0].id] };
      const task = await kernel.createTask({ ...common, kind: "free_chat", idempotencyKey: "inventory-task",
        conversation: { messages: [{ role: "user", id: "ask", content: objective }],
          context: { investigation: { messageId: "ask", projects: [ref], allowComputation: true } } } }, access);
      runtime = await resolver(config, access, task, async () => {});
      await runtime.checkEgress(project.project.grants.map(g => ({ ...g, visibility: "private", contentEgressPolicy: { mode: "local_only" } })), AbortSignal.timeout(10000));
      if (!live) { assert.equal(http.length, 0); report.status = "preflight"; return; }
      const measured = { ...runtime, reasoner: async (...input) => {
        const params = input[5];
        const result = await runtime.reasoner(...input);
        const data = JSON.parse(typeof result === "string" ? result : result.text);
        const record = { mode: params.investigationBuild ? "build" : params.investigationExamples ? "examples" : params.investigation, data };
        console.log(JSON.stringify(record));
        if (!params.investigationBuild) {
          const { calculations, feedback } = JSON.parse(input[0]);
          if (calculations) report.receipts.push(...calculations);
          record.feedback = feedback;
        }
        report.calls.push(record);
        return result;
      } };
      await kernel.run(task.id, "start", { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding, consent: true }, measured, access);
      const deadline = Date.now() + 270000;
      let final;
      do {
        await wait(200);
        final = await kernel.readTask(task.id);
      } while (final.status === "running" && Date.now() < deadline);
      const sum = numbers.reduce((a,b) => a+b, 0);
      Object.assign(report, { status: final.status, error: final.error, usage: final.usage, answer: final.reply?.content, sum,
        passed: final.reply?.meta?.localInvestigation === true && final.reply.content.includes(String(sum)) &&
          report.receipts.some(r => r.value === String(sum)) && final.reply.content.includes("盘点记录.txt") });
      console.log(JSON.stringify({ status: report.status, usage: report.usage, passed: report.passed }));
      if (!report.passed) process.exitCode = 1;
    } finally {
      report.requests = http.map(({ status, reply, window, errorBody }) => ({ status, reply, window, errorBody }));
      await kernel.close();
      runtime?.release?.();
      resolver.close();
    }
  });
} finally {
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await rm(sandbox, { recursive: true, force: true });
}
