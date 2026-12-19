import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  CareerPublicToolInvocationSchema, careerRuntimeBinding, FreeChatTaskSchema, ProjectUnderstandingTaskSchema,
  type FreeChatTask, type ProjectUnderstandingTask,
} from "@better-me/agent-contracts";
import { openChatInvestigationSources } from "../src/kernel/chat-investigation-sources.js";
import type { Store } from "../src/kernel/kernel-helpers.js";
import { effectiveEgressPolicy } from "../src/sources/egress-policy.js";
import { EvidenceBroker } from "../src/understanding/evidence-broker.js";

async function fixture(t: TestContext) {
  const base = await mkdtemp(path.join(os.tmpdir(), "betterme-investigation-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const broker = new EvidenceBroker({ forbiddenRoots: [path.join(base, "alpha", "private")] });
  const local = careerRuntimeBinding({
    kind: "model", modelSettings: { model: "fixture", provider: "ollama", baseUrl: "http://127.0.0.1:11434" },
  });
  const at = new Date().toISOString();
  const common = {
    ownerId: "owner", workspaceKey: "session", objective: "investigate", createdAt: at, updatedAt: at,
    revision: 3, sourceFingerprint: "test", runtimeBinding: local, events: [],
    usage: { toolCalls: 0, modelCalls: 0, activeMs: 0 }, budget: { maxToolCalls: 30, maxModelCalls: 5, maxActiveMs: 60_000 },
  };
  const projects = new Map<string, Store<ProjectUnderstandingTask>>();
  for (const name of ["alpha", "beta"]) {
    const id = "ct_" + name[0]!.repeat(32);
    const dir = path.join(base, name);
    await mkdir(path.join(dir, "src"), { recursive: true });
    await writeFile(path.join(dir, "src", "logic.ts"), "function " + name + "() {\n  return 42;\n}\n");
    const grant = await broker.grant(dir);
    const project = ProjectUnderstandingTaskSchema.parse({
      ...common, id, kind: "project_understanding", status: "ready",
      project: {
        version: 1, id, workspaceKey: common.workspaceKey, projectKey: name, label: name, sourceText: "sample",
        phase: "idle", turnCount: 0, revision: common.revision, createdAt: at, updatedAt: at,
        grants: [grant], evidence: [], messages: [], events: [],
      },
    });
    projects.set(id, { schema: 1, task: project, grants: [grant], inputHash: "test", recent: [], runGeneration: 0 });
  }
  const refs = [...projects.values()].map(s => ({
    sessionId: s.task.id, revision: s.task.revision, grantIds: [s.grants[0]!.id],
  }));
  const chat: Store<FreeChatTask> = {
    schema: 1, inputHash: "test", recent: [], grants: [], runGeneration: 1,
    task: FreeChatTaskSchema.parse({
      ...common, id: "ct_" + "c".repeat(32), kind: "free_chat", turn: 1, status: "running",
      conversation: { messages: [{ role: "user", id: "u", content: "inspect" }],
        context: { investigation: { messageId: "u", projects: refs } } },
    }),
  };
  const controller = new AbortController();
  const host: Parameters<typeof openChatInvestigationSources>[0] = {
    broker, signal: controller.signal,
    checkedAny: async fn => { await fn(chat); return chat; },
    loadAny: async id => projects.get(id)!,
    checkRoot: async () => undefined,
    reserve: async (s, kind) => { assert.equal(kind, "tool"); s.task.usage.toolCalls++; },
    checkEgress: async grants => {
      assert.equal(effectiveEgressPolicy(grants).mode, "local_only");
      assert.deepEqual(grants.map(g => g.id), refs.flatMap(ref => ref.grantIds));
    },
  };
  return { base, host, chat, refs, alpha: projects.get(refs[0].sessionId)!, controller };
}

test("only the selected directories are addressed, paths stay relative and verification charges one read per file", async t => {
  const { base, host, refs, chat, alpha } = await fixture(t);
  const other = path.join(base, "other");
  await mkdir(other);
  alpha.grants.push(await host.broker.grant(other));
  const session = await openChatInvestigationSources(host, refs);
  assert.deepEqual(session.roots, [{ id: "R1", label: "alpha" }, { id: "R2", label: "beta" }]);
  const entries = await session.execute({ root: "R1", operation: "list", path: "src" });
  assert.deepEqual(entries.entries, [{ kind: "file", path: "src/logic.ts" }]);
  const first = await session.execute({ root: "R1", operation: "search", query: "function" });
  assert.equal(first.evidence[0].excerpt, "function alpha() {");
  const second = await session.execute({ root: "R2", operation: "read", path: "src/logic.ts", startLine: 1, endLine: 1 });
  assert.equal(second.evidence[0].excerpt, "function beta() {");
  assert.notEqual(first.evidence[0].id, second.evidence[0].id);
  assert.equal(JSON.stringify([session.roots, entries, first, second, chat.task.events]).includes(base), false);
  assert.doesNotMatch(JSON.stringify(chat.task.events), /logic.ts|alpha|beta|function/);
  assert.deepEqual(chat.task.events.filter(event => event.kind === "tool_call").map(event => event.trace?.publicTool),
    ["list", "search", "read"].map(operation => ({ name: "read_project_source", args: { operation } })));
  assert.equal(CareerPublicToolInvocationSchema.safeParse({
    name: "read_project_source", args: { operation: "search", query: "internal workspace text" },
  }).success, false, "native inputs cannot enter the public invocation schema");
  await session.verify([...first.evidence, ...second.evidence, ...first.evidence]);
  assert.equal(chat.task.usage.toolCalls, 5);
  await writeFile(path.join(base, "alpha", "src", "logic.ts"), "function alpha() {\n  return 43;\n}\n");
  await assert.rejects(session.verify(first.evidence), /project_context_changed/);
});

test("the broker rejects hidden, private, absolute, parent, symlink and credential paths without leaking native errors", async t => {
  const { base, host, refs, chat } = await fixture(t);
  const dir = path.join(base, "alpha");
  await mkdir(path.join(dir, "private"));
  await writeFile(path.join(dir, "private", "note.txt"), "private fixture");
  await writeFile(path.join(dir, "creds.txt"), "password='synthetic-test'");
  await writeFile(path.join(dir, ".hidden.txt"), "hidden fixture");
  await symlink(path.join(base, "beta", "src"), path.join(dir, "shortcut"));
  const session = await openChatInvestigationSources(host, refs);
  await assert.rejects(session.execute({ root: "R3", operation: "list" }), /investigation_source_denied/);
  assert.equal(chat.task.usage.toolCalls, 0);
  for (const file of ["private/note.txt", ".hidden.txt", "creds.txt", "shortcut/logic.ts", "../beta/src/logic.ts", base]) {
    const response = await session.execute({ operation: "read", root: "R1", path: file });
    assert.ok(response.error);
    assert.deepEqual(response.evidence, []);
    assert.ok(!JSON.stringify(response).includes(base));
  }
  const search = await session.execute({ operation: "search", root: "R1", query: "fixture" });
  assert.deepEqual(search.evidence, []);
  const listing = await session.execute({ operation: "list", root: "R1" });
  assert.deepEqual(listing.entries?.map(e => e.path), ["creds.txt", "src"]);
});

test("prior grants, metadata, a different user turn, owner or isolated scope never authorize a read", async t => {
  const { host, refs, chat, alpha } = await fixture(t);
  const open = () => openChatInvestigationSources(host, refs);
  const context = chat.task.conversation.context!;
  const binding = context.investigation!;
  delete context.investigation;
  await assert.rejects(open(), /investigation_selection_changed/);
  context.investigation = binding;
  binding.messageId = "prior";
  await assert.rejects(open(), /investigation_selection_changed/);
  binding.messageId = "u";
  await assert.rejects(openChatInvestigationSources(host, refs.slice(0, 1)), /investigation_selection_changed/);
  alpha.task.ownerId = "someone-else";
  await assert.rejects(open(), /project_context_changed/);
  alpha.task.ownerId = chat.task.ownerId;
  alpha.task.workspaceKey = "elsewhere";
  await assert.rejects(open(), /investigation_project_scope_changed/);
  alpha.task.rootScopeKey = chat.task.rootScopeKey = "shared-root";
  const session = await open();
  alpha.task.project.revision++;
  await assert.rejects(session.checkInStore(chat), /project_context_changed/);
  assert.equal(chat.task.usage.toolCalls, 0);
});

test("reject remote or stale grants, non-local bindings and missing or failed local execution proof", async t => {
  const { chat, host, refs, alpha } = await fixture(t);
  const open = () => openChatInvestigationSources(host, refs);
  const grant = alpha.grants[0];
  grant.sourceKind = "git_repo";
  await assert.rejects(open(), /grant_unavailable/);
  delete grant.sourceKind;
  grant.revokedAt = new Date().toISOString();
  await assert.rejects(open(), /grant_unavailable/);
  delete grant.revokedAt;
  chat.task.runtimeBinding.location = "cloud";
  await assert.rejects(open(), /private_source_egress_denied/);
  chat.task.runtimeBinding.location = "local";
  host.checkEgress = undefined;
  await assert.rejects(open(), /private_source_egress_denied/);
  host.checkEgress = async () => { throw Error("live_proof_denied"); };
  await assert.rejects(open(), /live_proof_denied/);
  assert.equal(chat.task.usage.toolCalls, 0);
});

test("a revocation after dispatch suppresses the receipt and all later reads", async t => {
  const { host, refs, alpha, chat } = await fixture(t);
  const session = await openChatInvestigationSources(host, refs);
  const read = host.broker.execute.bind(host.broker);
  host.broker.execute = async (...args) => {
    const result = await read(...args);
    alpha.grants[0].revokedAt = new Date().toISOString();
    return result;
  };
  await assert.rejects(session.execute({ root: "R1", operation: "read", path: "src/logic.ts" }), /grant_unavailable/);
  await assert.rejects(session.check(), /grant_unavailable/);
  assert.equal(chat.task.usage.toolCalls, 1);
  assert.deepEqual(chat.task.events.map(e => e.kind), ["tool_call"]);
});

test("coverage reports actual file limits and failed reservations or cancellation send no read", async t => {
  const { host, refs, base, chat, controller } = await fixture(t);
  const session = await openChatInvestigationSources(host, refs);
  const request = { root: "R1", operation: "read" as const, path: "src/logic.ts", startLine: 1, endLine: 42 };
  assert.equal((await session.execute(request)).truncated, false);
  assert.equal((await session.execute({ ...request, startLine: 2 })).truncated, true);
  await writeFile(path.join(base, "alpha", "src", "logic.ts"), "a".repeat(5000));
  const bounded = await session.execute(request);
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.evidence[0].excerpt.length, 4000);
  host.reserve = async () => { throw Error("tool_call_budget"); };
  await assert.rejects(session.execute(request), /tool_call_budget/);
  controller.abort();
  await assert.rejects(session.execute(request), { name: "AbortError" });
  assert.equal(chat.task.usage.toolCalls, 3);
  assert.equal(chat.task.events.filter(e => e.kind === "tool_call").length, 3);
});
