// Run at repository root with node --import tsx docs/planning/agent-investigation-lab-2026-12-12/compare.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentChatContextSchema, compileLocalChatContext } from "../../../packages/agent-contracts/src/index.ts";
import { scanLocalProjectDirectory } from "../../../apps/agent-host/src/local-repo-harvester/service.ts";
import { buildProactiveStrategyPrompt } from "../../../apps/web/src/lib/proactive-resume-intake.ts";
import { EvidenceBroker } from "../../../apps/agent-host/src/understanding/evidence-broker.ts";
import { ProjectUnderstandingService } from "../../../apps/agent-host/src/understanding/service.ts";
import { executeTaskTool } from "../../../apps/agent-host/src/kernel/tools.ts";

const root = await mkdtemp(join(await realpath(tmpdir()), "betterme-investigation-"));
const project = join(root, "OrderDesk");
const sibling = join(root, "OrderDeskArchive");
const storageDir = join(root, "sessions");
const broker = new EvidenceBroker({ forbiddenRoots: [storageDir] });
const sessions = new ProjectUnderstandingService({ storageDir, broker });
const file = "Routing.cs";
const readme = "# OrderDesk\n\n示例订单接入服务，接收外部系统传入的订单。";
const sourceA = `static class Routing {
    public static string Decide(string? stored, string incoming) => "create";
}`;
const sourceB = `static class Routing {
    public static string Decide(string? stored, string incoming) =>
        stored is null ? "create" : stored == incoming ? "skip" : "conflict";
}`;

async function prepare(folder, source) {
  await mkdir(folder);
  await writeFile(join(folder, "OrderDesk.csproj"),
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  await writeFile(join(folder, "README.md"), readme);
  await writeFile(join(folder, file), source);
}

async function intake() {
  const scan = await scanLocalProjectDirectory({ directoryPath: project, allowedRootOverride: root });
  assert.equal(scan.projects.length, 1);
  assert.ok(scan.projects[0].detectedStack.includes("C# / .NET"));
  const prompt = buildProactiveStrategyPrompt(
    { findings: [], strengths: [] }, "", zh => zh, { harvestedProjects: scan.projects },
  );
  // The persistent user message only counts the summaries. The selected
  // summaries enter this turn separately via the chat context.
  assert.ok(prompt.includes("1 个本机项目摘要"));
  assert.ok(!prompt.includes("OrderDesk"));
  const messages = [{ id: "intake-1", role: "user", content: prompt }];
  function projectTurn(projects) {
    const context = projects ? AgentChatContextSchema.parse({ harvestedProjects: projects }) : undefined;
    const turn = compileLocalChatContext({ messages, context, referenceDate: "2026-12-12", windowTokens: 16384 });
    assert.ok(turn.budget.fits);
    return turn.prompt;
  }
  const selected = projectTurn(scan.projects);
  const omitted = projectTurn();
  assert.ok(selected.includes("OrderDesk") && !omitted.includes("OrderDesk"));
  return { scan, prompt, selected, omitted };
}

try {
  await prepare(project, sourceA);
  await prepare(sibling, sourceB.replace("conflict", "archiveOnly"));
  const { id } = await sessions.create({
    workspaceKey: "lab", projectKey: "fixture", label: "OrderDesk", sourceText: "核对示例订单接入项目。",
  });
  // Minimal task inputs for the real career tools. Re-fetch authority even with an old handle.
  const signal = AbortSignal.timeout(30_000);
  async function read(request, evidence = []) {
    const { grants } = await sessions.get(id);
    const task = { materials: [], directories: grants.map(({ id, label }) => ({ id, label })), evidence };
    const result = await executeTaskTool(task, grants, broker, { kind: "tool", ...request }, signal);
    assert.equal(result.evidence.length, 1);
    return result.evidence[0];
  }
  const reopen = item => read({ tool: "read_evidence", id: item.id }, [item]);
  const first = await intake();
  await assert.rejects(read({ tool: "read_file", id: first.scan.projects[0].id, path: file }), {
    code: "tool_not_granted",
  });
  const { grants: [grant] } = await sessions.grant(id, project);
  const request = { tool: "read_file", id: grant.id, path: file };
  const a = await read(request);
  assert.equal(a.excerpt, sourceA);
  assert.equal((await reopen(a)).hash, a.hash);
  console.log("✓ 扫描结果不能代替目录授权，授权后才可读取与复查原文。");

  await writeFile(join(project, file), sourceB);
  const second = await intake();
  assert.deepEqual(first.scan, second.scan);
  assert.equal(first.prompt, second.prompt);
  assert.equal(first.selected, second.selected);
  console.log("✓ 仅替换 C# 实现，扫描结果、策略请求正文和附有摘要的本轮输入均未变化。");

  await assert.rejects(reopen(a), { code: "source_changed_new_comparison_required" });
  const b = await read(request);
  assert.equal(b.excerpt, sourceB);
  assert.notEqual(a.hash, b.hash);
  assert.notEqual(a.id, b.id);
  console.log("✓ 授权读取返回两份不同的原文，旧引用因源文件变化失效。");

  const change = "已调整重复请求的处理规则。";
  await writeFile(join(project, "README.md"), readme + change);
  const third = await intake();
  assert.notEqual(second.scan.projects[0].readmeSummary, third.scan.projects[0].readmeSummary);
  assert.equal(second.prompt, third.prompt);
  assert.equal(second.omitted, third.omitted);
  assert.ok(!second.selected.includes(change) && third.selected.includes(change));
  assert.ok(!third.omitted.includes(change));
  assert.equal((await reopen(b)).hash, b.hash);
  console.log("✓ 只改 README 首段，差异仅随摘要进入当轮输入，策略请求正文不变，C# 引用仍可用。");

  await assert.rejects(read({ ...request, path: "../OrderDeskArchive/" + file }), { code: "path_denied" });
  const search = await broker.execute(grant, { operation: "search", query: "Decide(" });
  assert.equal(search.truncated, false);
  assert.deepEqual(search.evidence.map(item => item.hash), [b.hash]);
  console.log("✓ 相似的未授权项目未进入检索结果，跨目录读取被拒绝。");

  await sessions.revoke(id, grant.id);
  await assert.rejects(reopen(b), { code: "directory_not_granted" });
  const renewed = await sessions.grant(id, project);
  const latest = renewed.grants.find(item => !item.revokedAt);
  assert.notEqual(latest.id, grant.id);
  await assert.rejects(reopen(b), { code: "directory_not_granted" });
  const renewedEvidence = await read({ ...request, id: latest.id });
  assert.equal(renewedEvidence.hash, b.hash);
  assert.notEqual(renewedEvidence.id, b.id);
  console.log("✓ 撤权后旧引用失效，重新授权同一目录需生成新引用。");
} finally {
  try { await sessions.close(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
