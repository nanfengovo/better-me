import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDemoFactBase, type PersonalStatement } from "@better-me/core";
import { createLocalCareerMcpServer } from "../src/career-mcp/local-stdio-server.js";

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  assert.equal(first?.type, "text");
  return JSON.parse(first!.text!) as Record<string, unknown>;
}

test("the local MCP launcher resolves dependencies from the repository even when a client starts elsewhere", async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "betterme-client-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, "示例 backup.json");
  await writeFile(file, JSON.stringify({ factBase: createDemoFactBase() }));
  const entry = path.resolve(import.meta.dirname, "../scripts/local-mcp.mjs");
  const jobs = path.join(cwd, "jobs.json");
  await writeFile(jobs, JSON.stringify([{ id: "j1", title: "Demo", company: "Example" }]));
  for (const withJobs of [false, true]) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry, "--resume", file, ...(withJobs ? ["--opportunities", jobs] : [])],
      env: {
        BETTERME_RESUME_FILE: path.join(cwd, "missing.json"),
        BETTERME_OPPORTUNITIES_FILE: jobs,
        BETTERME_DRAFTS_DIR: cwd,
        BETTERME_MCP_INCLUDE_CONTACT: "true",
      },
      cwd,
    });
    const client = new Client({ name: "synthetic-client", version: "1" });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      assert.ok(tools.tools.some(tool => tool.name === "search_available_tools"));
      const result = await client.callTool({ name: "get_fact_base_summary", arguments: {} });
      assert.ok(!result.isError);
      assert.match(JSON.stringify(parseToolJson(result)), /\[redacted\]/);
      assert.equal(parseToolJson(await client.callTool({ name: "list_opportunities", arguments: {} })).total, withJobs ? 1 : 0);
      const draft = await client.callTool({
        name: "save_tailored_draft",
        arguments: { targetCompany: "Example", targetRole: "Test", bullets: [{ sourceText: "demo", proposedText: "demo" }] },
      });
      assert.equal(draft.isError, true);
      assert.match(JSON.stringify(draft.content), /Draft saving is disabled/);
    } finally {
      await client.close();
    }
  }
});

test("BetterMe local MCP server redacts PII by default, withholds unconfirmed metrics, audits rewrites, and saves isolated drafts", async () => {
  const demo = createDemoFactBase();
  demo.profile.email = "private.candidate@example.invalid";
  demo.profile.phone = "13900001234";

  const draftsDir = await mkdtemp(path.join(os.tmpdir(), "betterme-mcp-drafts-"));
  const server = createLocalCareerMcpServer({
    draftsDir,
    loadFactBase: async () => demo,
    loadOpportunities: async () => [
      {
        id: "opp-1",
        company: "Northstar Systems",
        title: "Senior Full-Stack Engineer",
        market: "overseas",
        workMode: "remote",
        status: "open",
        salaryText: "$160k - $190k",
        sourceUrl: "https://example.invalid/jobs/1",
        description: "TypeScript, React, PostgreSQL, Kubernetes.",
        location: { country: "US", city: "Remote" },
        application: { stage: "evaluating", nextAction: "Review architecture portfolio" },
      },
    ],
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "betterme-mcp-test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    const tools = await client.listTools();
    const toolNames = tools.tools.map((t) => t.name);
    assert.ok(toolNames.includes("get_fact_base_summary"));
    assert.ok(toolNames.includes("list_verified_claims"));
    assert.ok(toolNames.includes("list_opportunities"));
    assert.ok(toolNames.includes("check_rewrite_grounding"));
    assert.ok(toolNames.includes("score_resume_against_jd"));
    assert.ok(toolNames.includes("save_tailored_draft"));

    // 1. FactBase summary redacts email/phone/name by default
    const summaryRes = await client.callTool({ name: "get_fact_base_summary", arguments: { locale: "zh" } });
    const summaryText = JSON.stringify(summaryRes);
    assert.equal(summaryText.includes("private.candidate@example.invalid"), false);
    assert.equal(summaryText.includes("13900001234"), false);
    const summary = parseToolJson(summaryRes);
    assert.equal((summary.profile as Record<string, unknown>).displayName, "[redacted]");
    assert.equal(summary.personalStatementCount, 0);
    assert.deepEqual(summary.personalStatements, []);

    // 2. list_verified_claims withholds unconfirmed metric numbers
    const claimsRes = await client.callTool({ name: "list_verified_claims", arguments: { locale: "zh" } });
    const claimsPayload = parseToolJson(claimsRes);
    const claims = claimsPayload.claims as Array<{ metric?: { confirmed: boolean; value?: number } }>;
    assert.ok(claims.length > 0);
    for (const claim of claims) {
      if (claim.metric && !claim.metric.confirmed) {
        assert.equal(claim.metric.value, undefined);
      }
    }

    // 3. list_opportunities filters cleanly
    const oppsRes = await client.callTool({ name: "list_opportunities", arguments: { market: "overseas" } });
    const opps = parseToolJson(oppsRes);
    assert.equal(opps.total, 1);

    // 4. check_rewrite_grounding flags fabricated numbers
    const guardRes = await client.callTool({
      name: "check_rewrite_grounding",
      arguments: {
        sourceText: "优化查询性能并降低接口延迟。",
        candidateText: "优化查询性能，将接口延迟降低 75% 并支撑 10万 QPS。",
      },
    });
    const guard = parseToolJson(guardRes);
    assert.equal(guard.ok, false);
    assert.ok((guard.novelNumbers as string[]).includes("75%"));
    assert.ok((guard.novelNumbers as string[]).some((item) => item.includes("10万")));

    // 5. score_resume_against_jd runs deterministic alignment
    const jdRes = await client.callTool({
      name: "score_resume_against_jd",
      arguments: {
        title: "Senior Full-Stack Engineer",
        company: "Northstar Systems",
        jdText: "Requirements: TypeScript, React, PostgreSQL, Kubernetes production clusters, distributed tracing.",
      },
    });
    assert.equal(jdRes.isError, undefined);
    const jdPayload = parseToolJson(jdRes);
    assert.ok(jdPayload.alignment);

    // 6. save_tailored_draft grounds bullets against actual FactBase entries (never caller-supplied arbitrary sourceText)
    const draftRes = await client.callTool({
      name: "save_tailored_draft",
      arguments: {
        targetCompany: "Northstar Systems",
        targetRole: "Senior Full-Stack Engineer",
        bullets: [
          {
            sourceClaimId: "claim-sample-2",
            sourceText: demo.experiences[0]!.claims[1]!.text.zh,
            proposedText: "通过二级缓存与慢查询治理，将高峰期 P99 响应延迟降低 60%。",
          },
          {
            sourceClaimId: "claim-sample-1",
            sourceText: demo.experiences[0]!.claims[0]!.text.zh,
            proposedText: "主导中台核心通信重构，开发效率提升 300%。",
          },
        ],
        gaps: ["Kubernetes production ops"],
      },
    });
    const draftPayload = parseToolJson(draftRes);
    assert.equal(draftPayload.saved, true);
    assert.equal(draftPayload.allGrounded, false);
    assert.equal(draftPayload.flaggedBulletCount, 1);

    // D-8 bypass attempt: caller fabricates identical sourceText & proposedText absent from FactBase -> must be flagged
    const forgedRes = await client.callTool({
      name: "save_tailored_draft",
      arguments: {
        targetCompany: "Northstar Systems",
        targetRole: "Staff Engineer",
        bullets: [
          {
            sourceText: "独立完成百万 QPS 集群架构，延迟降低 99%。",
            proposedText: "独立完成百万 QPS 集群架构，延迟降低 99%。",
          },
        ],
      },
    });
    const forgedPayload = parseToolJson(forgedRes);
    assert.equal(forgedPayload.allGrounded, false);
    assert.equal(forgedPayload.flaggedBulletCount, 1);

    const files = await readdir(draftsDir);
    assert.equal(files.length, 2);
    const savedRaw = JSON.parse(await readFile(path.join(draftsDir, files[0]!), "utf8")) as {
      status: string;
      factPreservation: { flaggedBulletCount: number };
    };
    assert.equal(savedRaw.status, "pending_human_review");
    assert.equal(savedRaw.factPreservation.flaggedBulletCount, 1);

    // 7. Resources work cleanly
    const resources = await client.listResources();
    assert.ok(resources.resources.some((r) => r.uri === "betterme://factbase/summary"));
    const factResource = await client.readResource({ uri: "betterme://factbase/summary" });
    assert.ok(factResource.contents[0]);
  } finally {
    await client.close();
    await server.close();
    await rm(draftsDir, { recursive: true, force: true });
  }
});

test("local MCP returns only active reviewed statements and preserves claim filters", async t => {
  const demo = createDemoFactBase();
  const earlier: PersonalStatement = {
    id: "old-statement", text: "Test replay with obsolete scope", kind: "user_statement", taskId: "synthetic-task", approvedAt: "2026-11-24T00:00:00.000Z",
    evidence: [{ id: "original-answer", hash: "synthetic-hash", label: "Synthetic answer", kind: "user_statement", excerpt: "Test replay with obsolete scope" }],
  };
  const updated = { ...earlier, id: "new-statement", text: "Test replayed the staging import 17 times", supersedes: earlier.id, approvedAt: "2026-11-25T00:00:00.000Z" };
  const independent = { ...earlier, id: "independent", text: "Test replay documented the retry trigger" };
  demo.personalStatements = [earlier, updated, independent];
  const server = createLocalCareerMcpServer({ loadFactBase: async () => demo });
  const client = new Client({ name: "betterme-mcp-statement-test", version: "1.0.0" });
  t.after(async () => { await client.close(); await server.close(); });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const summary = parseToolJson(await client.callTool({ name: "get_fact_base_summary", arguments: {} }));
  assert.equal(summary.personalStatementCount, 2);
  assert.deepEqual(summary.personalStatements, [updated, independent].map(({ id, text, approvedAt }) => ({ id, text, approvedAt, evidenceCount: 1 })));

  const list = async (args: Record<string, unknown>) => parseToolJson(await client.callTool({ name: "list_verified_claims", arguments: args }));
  const statementRow = ({ id, text }: PersonalStatement) => ({ claimId: id, text, kind: "user_statement", reviewedByUser: true, evidenceCount: 1 });
  assert.deepEqual(await list({ query: "  TEST REPLAY  " }), { total: 2, returned: 2, claims: [statementRow(updated), statementRow(independent)] });
  assert.deepEqual(await list({ query: "test replay", limit: 1 }), { total: 2, returned: 1, claims: [statementRow(updated)] });
  for (const args of [
    { query: "obsolete scope" },
    { query: "test replay", includePersonalStatements: false },
    { query: "test replay", verifiedMetricsOnly: true },
    { query: "test replay", experienceId: demo.experiences[0]!.id },
  ]) assert.deepEqual(await list(args), { total: 0, returned: 0, claims: [] });
});
