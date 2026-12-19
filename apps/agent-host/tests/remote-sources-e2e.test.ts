import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  agentTaskSourceFingerprint,
  careerRuntimeBinding,
  ProjectUnderstandingTaskSchema,
  type CareerTaskCreate,
  type ProjectUnderstandingTask,
} from "@better-me/agent-contracts";
import { AgentTaskKernel, type CareerTaskAccess, type CareerTaskRuntime } from "../src/kernel/service.js";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { SourceCredentialVault } from "../src/sources/credential-vault.js";
import { TrustedIntranetRegistry } from "../src/sources/intranet-registry.js";
import { ControlledRemoteTransport } from "../src/sources/remote-transport.js";
import { SnapshotStore } from "../src/sources/snapshot-store.js";
import { EphemeralCloneManager } from "../src/sources/ephemeral-clone.js";
import { CompositeEvidenceBroker } from "../src/sources/composite-broker.js";
import { assertRuntimeAllowedForGrants } from "../src/sources/egress-policy.js";
import type { UnderstandingRuntime } from "../src/understanding/http.js";

const execFileAsync = promisify(execFile);
const access: CareerTaskAccess = { session: "session-e2e", valid: async () => true };

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    timeout: 20_000,
    env: {
      PATH: process.env["PATH"] ?? "/usr/bin:/bin:/usr/local/bin",
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Author",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  return stdout.trim();
}

async function createBareTestRepo(root: string, name: string): Promise<{
  bareDir: string;
  bareUrl: string;
  workDir: string;
  agentOsCommitS1: string;
}> {
  const bareDir = path.join(root, `${name}.git`);
  const workDir = path.join(root, `${name}-work`);
  await mkdir(bareDir, { recursive: true });
  await mkdir(workDir, { recursive: true });
  await git(bareDir, ["init", "--bare", "--initial-branch=main"]);
  await git(workDir, ["init", "--initial-branch=main"]);
  await git(workDir, ["remote", "add", "origin", bareDir]);
  await writeFile(path.join(workDir, "README.md"), "# BetterMe Main Branch\n");
  await git(workDir, ["add", "."]);
  await git(workDir, ["commit", "-m", "init main"]);
  await git(workDir, ["push", "origin", "main"]);

  // Create non-default branch `agent-os` with frontend + agent-host files!
  await git(workDir, ["checkout", "-b", "agent-os"]);
  await mkdir(path.join(workDir, "apps/web/src"), { recursive: true });
  await mkdir(path.join(workDir, "apps/agent-host/src"), { recursive: true });
  await writeFile(
    path.join(workDir, "apps/web/src/entry.ts"),
    "export function mountBetterMeWorkspace() {\n  return 'BETTERME_FRONTEND_ENTRY_S1';\n}\n",
  );
  await writeFile(
    path.join(workDir, "apps/agent-host/src/kernel.ts"),
    "export const KERNEL_VERSION = 'ONLY_IN_COMMIT_S1_KEYWORD';\nexport function runKernel() { return KERNEL_VERSION; }\n",
  );
  await git(workDir, ["add", "."]);
  await git(workDir, ["commit", "-m", "feat(agent-os): add frontend entry and host kernel"]);
  await git(workDir, ["push", "origin", "agent-os"]);
  const agentOsCommitS1 = await git(workDir, ["rev-parse", "HEAD"]);
  return { bareDir, bareUrl: pathToFileURL(bareDir).href, workDir, agentOsCommitS1 };
}

async function settled(kernel: AgentTaskKernel, id: string): Promise<ProjectUnderstandingTask> {
  for (let i = 0; i < 150; i++) {
    const task = await kernel.readTask(id);
    if (task.status !== "running") return ProjectUnderstandingTaskSchema.parse(task);
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error("task_did_not_settle");
}

function projectCommand(task: ProjectUnderstandingTask, key: string, answer = "", runtimeBinding = task.runtimeBinding) {
  return {
    expectedRevision: task.revision,
    sourceFingerprint: task.sourceFingerprint,
    runtimeBinding,
    consent: true as const,
    projectTurn: {
      expectedRevision: task.revision,
      idempotencyKey: key,
      answer,
      selectedOptionIds: [],
      consentToSend: true as const,
    },
  };
}

function buildVerifiedReply(prompt: string, evidenceIds: string[], summary: string, readyForConfirmation = true): string {
  return JSON.stringify({
    kind: "reply",
    message: summary,
    understanding: {
      summary,
      terms: [{ term: "Agent Kernel", meaning: "Core task orchestration kernel", evidenceIds }],
      boundaries: ["Code proves observed implementation only, not personal authorship."],
      claims: [{ id: "claim-impl", text: summary, kind: "source", evidenceIds }],
      unknowns: ["Production rollout scope"],
    },
    readyForConfirmation,
    ...(readyForConfirmation ? {} : {
      question: {
        id: "q1",
        text: "请确认你在其中的职责边界？",
        why: "区分项目实现与个人贡献",
        options: [{ id: "o1", label: "负责核心内核" }],
        allowMultiple: false,
      },
    }),
  });
}

async function createE2eHarness(t: test.TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "betterme-remote-e2e-"));
  const intranetRegistry = new TrustedIntranetRegistry({ ownerId: "owner-e2e", directory: path.join(root, "sources") });
  const credentialVault = new SourceCredentialVault({
    ownerId: "owner-e2e",
    directory: path.join(root, "sources"),
    encryption: createTestCredentialEncryption(),
  });
  const transport = new ControlledRemoteTransport({ intranetRegistry });
  const snapshotStore = new SnapshotStore({ directory: path.join(root, "remote-snapshots") });
  const ephemeralClones = new EphemeralCloneManager({
    directory: path.join(root, "ephemeral-sources"),
    transport,
    allowLocalTestRepos: true,
  });
  const broker = new CompositeEvidenceBroker({
    ownerId: "owner-e2e",
    transport,
    credentialVault,
    intranetRegistry,
    snapshotStore,
    ephemeralClones,
    forbiddenRoots: [path.join(root, "tasks")],
  });
  const kernel = new AgentTaskKernel({
    ownerId: "owner-e2e",
    directory: path.join(root, "tasks"),
    broker,
  });
  t.after(async () => {
    await kernel.close();
    await broker.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { root, broker, snapshotStore, ephemeralClones, kernel };
}

function makeRuntime(
  runtime: UnderstandingRuntime,
  reasoner: CareerTaskRuntime["reasoner"],
  verifiedOllamaModels: string[] = ["qwen2.5-coder:14b"],
): { runtime: CareerTaskRuntime; binding: ReturnType<typeof careerRuntimeBinding> } {
  const binding = careerRuntimeBinding(runtime);
  return {
    binding,
    runtime: {
      runtimeFingerprint: `fp:${binding.id}`,
      reasoner,
      checkEgress: async (grants, signal) => {
        await assertRuntimeAllowedForGrants({
          grants,
          runtime,
          runtimeBinding: binding,
          signal,
          verifyLocalOllama: async ({ model }) =>
            verifiedOllamaModels.includes(model)
              ? {
                  verifiedLocal: true,
                  backend: "ollama-verified-local",
                  model,
                  digest: "b".repeat(64),
                  fingerprint: `fp-${model}`,
                  cloudDisabledSource: "local_daemon_env",
                }
              : { verifiedLocal: false, reason: "ollama_remote_proxied_model" },
        });
      },
    },
  };
}

test("AC-1 & AC-6: Day 1 non-default branch `agent-os` read + 0 B ephemeral cleanup -> Day 2 offline experience_refine recheck + commit-pinned search prevents S2 drift", async t => {
  const { root, broker, ephemeralClones, kernel } = await createE2eHarness(t);
  const repo = await createBareTestRepo(root, "better-me");

  // Day 1: create project task & grant non-default branch `agent-os` pinned at S1.
  let project = ProjectUnderstandingTaskSchema.parse(await kernel.createTask({
    kind: "project_understanding",
    workspaceKey: "ws-ac1",
    objective: "理解 better-me agent-os 分支的前后端实现",
    project: { projectKey: "proj-betterme", label: "BetterMe", sourceText: "主导 BetterMe Agent OS 开发" },
    consent: true,
    idempotencyKey: "ac1-project-create-1",
  }, access));

  project = ProjectUnderstandingTaskSchema.parse(await kernel.grantProjectRemote(project.id, project.revision, {
    url: repo.bareUrl,
    branch: "agent-os",
    label: "nanfengovo/better-me (agent-os)",
    visibility: "public",
  }, access));

  const grant = project.project.grants[0]!;
  assert.equal(grant.scope?.branch, "agent-os");
  assert.equal(grant.scope?.pinnedCommitSha, repo.agentOsCommitS1);

  // Day 1: Agent reads frontend entry -> agent-host kernel -> confirms understanding.
  const localOllama: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "ollama", model: "qwen2.5-coder:14b", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "ollama-key" },
  };
  let callCount = 0;
  const { runtime, binding } = makeRuntime(localOllama, async prompt => {
    callCount++;
    if (callCount === 1) {
      return JSON.stringify({
        kind: "read",
        requests: [
          { grantId: grant.id, operation: "read", path: "apps/web/src/entry.ts" },
          { grantId: grant.id, operation: "read", path: "apps/agent-host/src/kernel.ts" },
        ],
      });
    }
    const evMatches = [...prompt.matchAll(/"id":"(ev_[a-f0-9]+)"/g)].map(m => m[1]!);
    return buildVerifiedReply(prompt, [...new Set(evMatches)], "已核对 agent-os 分支前端入口与宿主内核实现。", true);
  });

  await kernel.run(project.id, "start", projectCommand(project, "ac1-turn-1", "", binding), runtime, access);
  project = await settled(kernel, project.id);
  assert.equal(project.status, "awaiting_review", project.error);
  assert.ok(project.project.evidence.every(e => e.offlineVerifiable === true && e.pinnedCommitSha === repo.agentOsCommitS1));

  // Confirm project understanding (locks snapshots against eviction).
  project = ProjectUnderstandingTaskSchema.parse(await kernel.confirmProject(
    project.id,
    project.revision,
    project.project.summaryHash!,
    access,
  ));
  assert.equal(project.status, "completed");

  // Verify ephemeral-sources directory is strictly 0 B!
  assert.equal(await ephemeralClones.currentDiskUsageBytes(), 0);

  // AC-6 Part 1: Advance remote `agent-os` to commit S2 with a unique S2 keyword.
  await writeFile(
    path.join(repo.workDir, "apps/agent-host/src/kernel.ts"),
    "export const KERNEL_VERSION = 'ONLY_IN_COMMIT_S2_KEYWORD';\n",
  );
  await git(repo.workDir, ["add", "."]);
  await git(repo.workDir, ["commit", "-m", "advance agent-os to S2"]);
  await git(repo.workDir, ["push", "origin", "agent-os"]);

  // Search on the S1-pinned grant MUST ONLY search S1, NEVER leak S2!
  const searchS1 = await broker.execute(grant, { operation: "search", path: "", query: "ONLY_IN_COMMIT_S1_KEYWORD" });
  assert.equal(searchS1.evidence.length, 1);
  const searchS2 = await broker.execute(grant, { operation: "search", path: "", query: "ONLY_IN_COMMIT_S2_KEYWORD" });
  assert.equal(searchS2.evidence.length, 0, "pinned S1 search must never see S2 code");
  assert.equal(await ephemeralClones.currentDiskUsageBytes(), 0);

  // AC-6 Part 2: Force-push & prune S1 from remote so S1 cannot be obtained -> MUST throw pinned_commit_unavailable!
  await git(repo.workDir, ["checkout", "--orphan", "rewritten-agent-os"]);
  await writeFile(path.join(repo.workDir, "apps/agent-host/src/kernel.ts"), "export const KERNEL_VERSION = 'ORPHAN_S3';\n");
  await git(repo.workDir, ["add", "."]);
  await git(repo.workDir, ["commit", "-m", "orphan S3"]);
  await git(repo.workDir, ["push", "--force", "origin", "rewritten-agent-os:agent-os"]);
  await git(repo.bareDir, ["gc", "--prune=now", "--aggressive"]);

  await assert.rejects(
    broker.execute(grant, { operation: "search", path: "", query: "ORPHAN_S3" }),
    (err: { code?: string }) => err.code === "pinned_commit_unavailable",
  );
  assert.equal(await ephemeralClones.currentDiskUsageBytes(), 0);

  // AC-1 Day 2 COMPLETELY OFFLINE: delete remote bare repo entirely!
  await rm(repo.bareDir, { recursive: true, force: true });

  // Open experience_refine referencing Day 1's confirmed project -> offline recheckRefinementProject MUST PASS!
  const refineTask = await kernel.createTask({
    kind: "experience_refine",
    workspaceKey: "ws-ac1",
    objective: "基于昨日项目共识精修简历表达",
    refinement: {
      source: {
        targetRef: { locale: "zh", kind: "claim_text", experienceId: "exp-1", claimId: "c-1" },
        text: "主导 BetterMe Agent OS 开发",
        label: "BetterMe",
      },
      projectContext: {
        sessionId: project.id,
        revision: project.revision,
        summaryHash: project.project.summaryHash!,
        understanding: project.project.understanding!,
      },
    },
    conversation: {
      messages: [{ id: "m-user-1", role: "user", content: "我负责设计和实现了前端入口与内核模块", createdAt: new Date().toISOString() }],
    },
    runtimeBinding: binding,
    consent: true,
    supplementConfirmed: true,
    idempotencyKey: "ac1-refine-day2-offline",
  }, access);

  const refineRuntime = makeRuntime(localOllama, async () => JSON.stringify({
    kind: "reply",
    message: "已基于离线快照复核并整理简历建议。",
    candidates: [],
    questions: [],
  }));
  await kernel.run(refineTask.id, "start", {
    expectedRevision: refineTask.revision,
    sourceFingerprint: refineTask.sourceFingerprint,
    runtimeBinding: binding,
    consent: true,
  }, refineRuntime.runtime, access);

  for (let i = 0; i < 100; i++) {
    const cur = await kernel.readTask(refineTask.id);
    if (cur.status !== "running") {
      assert.notEqual(cur.error, "project_context_changed", "Day 2 offline snapshot recheck must pass!");
      break;
    }
    await new Promise(r => setTimeout(r, 15));
  }
});

test("AC-2, AC-3, AC-4, AC-5: Private egress interception (0 cloud calls), public-only context rebuild, multi-source intersection, and dual-path revocation", async t => {
  const { root, snapshotStore, kernel } = await createE2eHarness(t);
  const rcsRepo = await createBareTestRepo(root, "rcs-private");
  const publicRepo = await createBareTestRepo(root, "better-me-public");

  // Put a distinctive private marker inside rcs-private!
  await writeFile(
    path.join(rcsRepo.workDir, "apps/agent-host/src/kernel.ts"),
    "export const RCS_PROPRIETARY_SECRET = 'RCS_SECRET_SCHEDULER_TOKEN';\n",
  );
  await git(rcsRepo.workDir, ["add", "."]);
  await git(rcsRepo.workDir, ["commit", "-m", "add proprietary rcs marker"]);
  await git(rcsRepo.workDir, ["push", "origin", "agent-os"]);
  const rcsSha = await git(rcsRepo.workDir, ["rev-parse", "HEAD"]);

  const localOllama: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "ollama", model: "qwen2.5-coder:14b", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "ollama-key" },
  };
  const cloudDeepSeek: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "openai-compatible", model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1", apiKey: "sk-test" },
  };
  const cloudGemini: UnderstandingRuntime = {
    kind: "model",
    modelSettings: { provider: "gemini", model: "gemini-2.5-pro", baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "sk-gem" },
  };

  // Create mixed session: Private RCS (local_only) + Public BetterMe
  let task = ProjectUnderstandingTaskSchema.parse(await kernel.createTask({
    kind: "project_understanding",
    workspaceKey: "ws-mixed",
    objective: "梳理系统架构",
    project: { projectKey: "proj-mixed", label: "Mixed Sources", sourceText: "参与调度与职业系统开发" },
    consent: true,
    idempotencyKey: "ac2345-mixed-create",
  }, access));

  task = ProjectUnderstandingTaskSchema.parse(await kernel.grantProjectRemote(task.id, task.revision, {
    url: rcsRepo.bareUrl,
    branch: "agent-os",
    pinnedCommitSha: rcsSha,
    label: "RCS Private",
    visibility: "private",
    contentEgressPolicy: { mode: "local_only" },
  }, access));
  const rcsGrantId = task.project.grants[0]!.id;

  task = ProjectUnderstandingTaskSchema.parse(await kernel.grantProjectRemote(task.id, task.revision, {
    url: publicRepo.bareUrl,
    branch: "agent-os",
    label: "BetterMe Public",
    visibility: "public",
  }, access));
  const publicGrantId = task.project.grants[1]!.id;

  // AC-2: Attempt to start with cloud model -> blocked BEFORE dispatch, cloud receives 0 requests!
  let cloudCalls = 0;
  const ds = makeRuntime(cloudDeepSeek, async () => { cloudCalls++; return "{}"; });
  await assert.rejects(
    kernel.run(task.id, "start", projectCommand(task, "ac2-cloud-blocked", "", ds.binding), ds.runtime, access),
    (err: { code?: string; status?: number }) => err.code === "private_source_egress_denied" && err.status === 403,
  );
  assert.equal(cloudCalls, 0, "cloud model must receive 0 requests when private local_only source is mounted");

  // Run Turn 1 with verified local Ollama, reading the private RCS file so private content enters evidence + agent prose.
  let localCalls = 0;
  const ollama = makeRuntime(localOllama, async prompt => {
    localCalls++;
    if (localCalls === 1) {
      return JSON.stringify({
        kind: "read",
        requests: [{ grantId: rcsGrantId, operation: "read", path: "apps/agent-host/src/kernel.ts" }],
      });
    }
    const evIds = [...prompt.matchAll(/"id":"(ev_[a-f0-9]+)"/g)].map(m => m[1]!);
    return buildVerifiedReply(prompt, evIds, "发现 RCS_SECRET_SCHEDULER_TOKEN 调度实现。", false);
  });
  await kernel.run(task.id, "start", projectCommand(task, "ac2-local-ok", "", ollama.binding), ollama.runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_answer", task.error);
  assert.ok(task.project.evidence.some(e => e.excerpt.includes("RCS_SECRET_SCHEDULER_TOKEN")));

  // AC-3: Rebuild public-only context -> switch to cloud DeepSeek -> analyze BetterMe Public with ZERO bytes of RCS!
  task = ProjectUnderstandingTaskSchema.parse(await kernel.rebuildProjectPublicContext(task.id, task.revision, access));
  assert.equal(task.status, "ready");
  assert.ok(task.project.grants.find(g => g.id === rcsGrantId)?.revokedAt);
  assert.ok(!task.project.grants.find(g => g.id === publicGrantId)?.revokedAt);

  let publicCloudCalls = 0;
  const capturedCloudPrompts: string[] = [];
  const dsPublic = makeRuntime(cloudDeepSeek, async prompt => {
    publicCloudCalls++;
    capturedCloudPrompts.push(prompt);
    if (publicCloudCalls === 1) {
      return JSON.stringify({
        kind: "read",
        requests: [{ grantId: publicGrantId, operation: "read", path: "apps/web/src/entry.ts" }],
      });
    }
    const evIds = [...prompt.matchAll(/"id":"(ev_[a-f0-9]+)"/g)].map(m => m[1]!);
    return buildVerifiedReply(prompt, evIds, "已通过云模型分析公开 BetterMe 前端入口。", true);
  });
  await kernel.run(task.id, "start", projectCommand(task, "ac3-public-cloud-run", "只分析公开仓库 BetterMe", dsPublic.binding), dsPublic.runtime, access);
  task = await settled(kernel, task.id);
  assert.equal(task.status, "awaiting_review", task.error);
  assert.equal(publicCloudCalls, 2);
  for (const sentPrompt of capturedCloudPrompts) {
    assert.ok(!sentPrompt.includes("RCS_SECRET_SCHEDULER_TOKEN"), "rebuilt public context must contain 0 bytes of private RCS content!");
  }

  // AC-5 Path A: Revoke public grant with purgeExcerpts=false ("保留历史摘录"):
  // local read-only excerpt stays on disk, revokedSource=true, and resumed turn sends 0 revoked excerpts to model!
  task = ProjectUnderstandingTaskSchema.parse(await kernel.revokeProjectGrant(task.id, task.revision, publicGrantId, access, { purgeExcerpts: false }));
  const retainedEv = task.project.evidence.find(e => e.grantId === publicGrantId);
  assert.equal(retainedEv?.revokedSource, true);
  assert.ok(retainedEv?.excerpt.includes("BETTERME_FRONTEND_ENTRY_S1"), "retained local read-only excerpt must remain viewable");
  assert.ok((await snapshotStore.inspectGrant(publicGrantId)).files.length > 0);

  let resumePrompt = "";
  const dsResume = makeRuntime(cloudDeepSeek, async prompt => {
    resumePrompt = prompt;
    return JSON.stringify({
      kind: "reply",
      message: "已按当前说明整理。",
      understanding: {
        summary: "仅基于本人说明整理。",
        terms: [],
        boundaries: ["无有效代码授权"],
        claims: [],
        unknowns: ["代码来源已移除"],
      },
      readyForConfirmation: true,
    });
  });
  await kernel.run(task.id, "start", projectCommand(task, "ac5-resume-after-revoke", "请仅基于我自己的文字继续", dsResume.binding), dsResume.runtime, access);
  task = await settled(kernel, task.id);
  assert.ok(!resumePrompt.includes("BETTERME_FRONTEND_ENTRY_S1"), "resumed model call must never receive revoked historical excerpts");

  // AC-5 Path B: Revoke with purgeExcerpts=true physically erases SnapshotStore and clears stored excerpts!
  task = ProjectUnderstandingTaskSchema.parse(await kernel.revokeProjectGrant(task.id, task.revision, publicGrantId, access, { purgeExcerpts: true }));
  assert.equal(task.project.evidence.find(e => e.grantId === publicGrantId)?.excerpt, "");
  assert.equal((await snapshotStore.inspectGrant(publicGrantId)).files.length, 0);

  // AC-4 + resume_tailor unified recheckFiles: Private A (allow DeepSeek) + Private B (allow Gemini) -> intersection blocks both!
  const dsBinding = careerRuntimeBinding(cloudDeepSeek);
  const gemBinding = careerRuntimeBinding(cloudGemini);
  const careerCreate: CareerTaskCreate = {
    workspaceKey: "ws-ac4",
    objective: "基于双私有仓库撰写定制简历",
    job: { title: "AI Engineer", company: "TestCo", description: "Build deterministic agent systems." },
    resume: {
      id: "res-1",
      name: "My Resume",
      sourceFingerprint: "fp-res-1",
      fields: [{ id: "f1", targetRef: { locale: "zh", kind: "profile_headline" }, originalText: "后端与 AI 工程师" }],
    },
    materials: [],
    directories: [],
    remoteSources: [
      { url: rcsRepo.bareUrl, branch: "agent-os", pinnedCommitSha: rcsSha, visibility: "private", contentEgressPolicy: { mode: "allow_specific_cloud", allowedRuntimeIds: [dsBinding.id] } },
      { url: publicRepo.bareUrl, branch: "agent-os", visibility: "private", contentEgressPolicy: { mode: "allow_specific_cloud", allowedRuntimeIds: [gemBinding.id] } },
    ],
    runtimeBinding: dsBinding,
    consent: true,
    idempotencyKey: "ac4-career-task-intersection",
  };
  const careerTask = await kernel.create(careerCreate, access);
  let ac4CloudCalls = 0;
  const dsCareer = makeRuntime(cloudDeepSeek, async () => { ac4CloudCalls++; return "{}"; });
  await assert.rejects(
    kernel.run(careerTask.id, "start", {
      expectedRevision: careerTask.revision,
      sourceFingerprint: agentTaskSourceFingerprint(careerTask),
      runtimeBinding: dsBinding,
      consent: true,
    }, dsCareer.runtime, access),
    (err: { code?: string; status?: number }) => err.code === "private_source_egress_denied" && err.status === 403,
  );
  assert.equal(ac4CloudCalls, 0);

  // Also verify resume_tailor with a remote source uses unified `dir:` sourceId so `recheckFiles` verifies it offline!
  const careerPublic = await kernel.create({
    ...careerCreate,
    idempotencyKey: "ac1-career-recheck-remote",
    remoteSources: [{ url: publicRepo.bareUrl, branch: "agent-os", visibility: "public" }],
    runtimeBinding: dsBinding,
  }, access);
  const remoteDirId = careerPublic.directories[0]!.id;
  let tailorCalls = 0;
  const dsTailor = makeRuntime(cloudDeepSeek, async () => {
    tailorCalls++;
    if (tailorCalls === 1) {
      return JSON.stringify({ kind: "tool", tool: "read_file", id: remoteDirId, path: "apps/web/src/entry.ts" });
    }
    if (tailorCalls === 2) {
      // Simulate offline Day 2 before the second model turn: delete remote bare repo!
      await rm(publicRepo.bareDir, { recursive: true, force: true });
      return JSON.stringify({ kind: "tool", tool: "read_job" });
    }
    return JSON.stringify({ kind: "draft", patches: [], unknowns: ["需补充个人职责"] });
  });
  await kernel.run(careerPublic.id, "start", {
    expectedRevision: careerPublic.revision,
    sourceFingerprint: agentTaskSourceFingerprint(careerPublic),
    runtimeBinding: dsBinding,
    consent: true,
  }, dsTailor.runtime, access);
  for (let i = 0; i < 120; i++) {
    const cur = await kernel.readTask(careerPublic.id);
    if (cur.status !== "running") {
      assert.equal(cur.kind, "resume_tailor");
      assert.ok(cur.evidence.some(e => e.sourceId === `dir:${remoteDirId}` && e.offlineVerifiable === true));
      break;
    }
    await new Promise(r => setTimeout(r, 15));
  }
});

test("P2 & AC-1/AC-6/AC-8: Real Smart-HTTP authenticated private Git server (git-http-backend + Basic Auth) exercises 0o700 GIT_ASKPASS, SourceCredentialVault, and commit-pinned search with allowLocalTestRepos=false", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "betterme-git-smart-http-"));

  // Create bare repository under `<gitRoot>/nanfengovo/rcs-private.git`
  const gitRoot = path.join(root, "git-srv");
  const namespaceDir = path.join(gitRoot, "nanfengovo");
  await mkdir(namespaceDir, { recursive: true });
  const repo = await createBareTestRepo(namespaceDir, "rcs-private");
  await git(repo.bareDir, ["config", "http.uploadpack", "true"]);

  const gitExecPath = (await execFileAsync("git", ["--exec-path"], { timeout: 20_000 })).stdout.trim();
  const gitHttpBackend = path.join(gitExecPath, process.platform === "win32" ? "git-http-backend.exe" : "git-http-backend");
  const expectedSecretPat = "glpat_real_smart_http_secret_2026";
  const expectedBasic = `Basic ${Buffer.from(`nanfengovo:${expectedSecretPat}`).toString("base64")}`;

  const observedRequests: Array<{ method: string; url: string; authenticated: boolean; status: number }> = [];

  const gitServer = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const authHeader = req.headers["authorization"];
    if (authHeader !== expectedBasic) {
      observedRequests.push({
        method: req.method ?? "GET",
        url: reqUrl.pathname + reqUrl.search,
        authenticated: false,
        status: 401,
      });
      res.writeHead(401, {
        "WWW-Authenticate": 'Basic realm="Enterprise Git"',
        "Content-Type": "text/plain",
      });
      res.end("Authentication required\n");
      return;
    }

    const cgi = spawn(gitHttpBackend, [], {
      timeout: 15_000,
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        GIT_PROJECT_ROOT: gitRoot,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: reqUrl.pathname,
        QUERY_STRING: reqUrl.search.replace(/^\?/, ""),
        REQUEST_METHOD: req.method ?? "GET",
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        CONTENT_LENGTH: req.headers["content-length"] ?? "",
        REMOTE_USER: "nanfengovo",
        REMOTE_ADDR: "127.0.0.1",
      },
    });
    const failure = () => {
      if (!res.headersSent) res.writeHead(502);
      if (!res.writableEnded) res.end("Synthetic Git backend failed");
    };
    cgi.once("error", failure);
    cgi.stdin.once("error", failure);
    req.pipe(cgi.stdin);

    const outChunks: Buffer[] = [];
    cgi.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    cgi.on("close", code => {
      if (res.writableEnded) return;
      if (code !== 0) { failure(); return; }
      const full = Buffer.concat(outChunks);
      const crlfSep = full.indexOf("\r\n\r\n");
      const lfSep = full.indexOf("\n\n");
      const sepIndex = crlfSep !== -1 && (lfSep === -1 || crlfSep < lfSep) ? crlfSep : lfSep;
      const sepLen = sepIndex === crlfSep ? 4 : 2;
      let status = 200;
      const headers: Record<string, string> = {};
      const body = sepIndex >= 0 ? full.subarray(sepIndex + sepLen) : full;
      if (sepIndex >= 0) {
        const headerText = full.subarray(0, sepIndex).toString("utf8");
        for (const line of headerText.split(/\r?\n/)) {
          const idx = line.indexOf(":");
          if (idx <= 0) continue;
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim();
          if (k.toLowerCase() === "status") {
            status = Number.parseInt(v, 10) || 200;
          } else {
            headers[k] = v;
          }
        }
      }
      observedRequests.push({
        method: req.method ?? "GET",
        url: reqUrl.pathname + reqUrl.search,
        authenticated: true,
        status,
      });
      res.writeHead(status, headers);
      res.end(body);
    });
  });

  gitServer.listen(0, "127.0.0.1");
  await once(gitServer, "listening");
  const addr = gitServer.address();
  assert.ok(addr && typeof addr !== "string");
  const instanceOrigin = `http://127.0.0.1:${addr.port}`;
  const repoHttpUrl = `${instanceOrigin}/nanfengovo/rcs-private.git`;

  // Production-grade setup: allowLocalTestRepos = FALSE (only loopback intranet opt-in for local Smart-HTTP fixture)!
  const intranetRegistry = new TrustedIntranetRegistry({
    ownerId: "owner-http-git",
    directory: path.join(root, "sources"),
    allowLoopbackForTests: true,
  });
  const credentialVault = new SourceCredentialVault({
    ownerId: "owner-http-git",
    directory: path.join(root, "sources"),
    encryption: createTestCredentialEncryption(),
  });
  const transport = new ControlledRemoteTransport({ intranetRegistry, allowLoopbackIntranetForTests: true });
  const snapshotStore = new SnapshotStore({ directory: path.join(root, "snapshots") });
  const ephemeralDir = path.join(root, "ephemeral-sources");
  const ephemeralClones = new EphemeralCloneManager({
    directory: ephemeralDir,
    transport,
    allowLocalTestRepos: false,
  });
  const broker = new CompositeEvidenceBroker({
    ownerId: "owner-http-git",
    transport,
    credentialVault,
    intranetRegistry,
    snapshotStore,
    ephemeralClones,
    forbiddenRoots: [path.join(root, "tasks")],
  });
  const kernel = new AgentTaskKernel({
    ownerId: "owner-http-git",
    directory: path.join(root, "tasks"),
    broker,
  });
  t.after(async () => {
    await kernel.close();
    await broker.dispose();
    gitServer.closeAllConnections();
    await new Promise<void>((resolve, reject) => gitServer.close(error => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  });

  // 1. Register exact intranet HTTP Git instance and save OS-encrypted PAT in vault.
  const trustedInst = await intranetRegistry.register({
    label: "Internal Smart-HTTP Git",
    provider: "git_generic",
    origin: instanceOrigin,
  });
  const savedCred = await credentialVault.save({
    label: "Internal Git Read-Only PAT",
    platform: "git_generic",
    instanceOrigin,
    platformAccountLogin: "nanfengovo",
    token: expectedSecretPat,
  });

  // 2. Without credentialRefId, git fails closed on 401 Basic Auth challenge (GIT_TERMINAL_PROMPT=0)!
  await assert.rejects(
    broker.inspectRemote({ url: repoHttpUrl, branch: "agent-os", instanceId: trustedInst.id }),
    (err: { code?: string }) => err.code === "git_ephemeral_failed",
  );

  // 3. With credentialRefId, GIT_ASKPASS (0o700) supplies username + PAT over Smart-HTTP!
  const inspected = await broker.inspectRemote({
    url: repoHttpUrl,
    branch: "agent-os",
    instanceId: trustedInst.id,
    credentialRefId: savedCred.id,
  });
  assert.equal(inspected.pinnedCommitSha, repo.agentOsCommitS1);
  assert.equal(inspected.visibility, "intranet");

  let project = ProjectUnderstandingTaskSchema.parse(await kernel.createTask({
    kind: "project_understanding",
    workspaceKey: "ws-smart-http",
    objective: "核验真实 HTTP Basic Auth 私仓拉取与提交锁定",
    project: { projectKey: "proj-smart-http", label: "RCS Smart HTTP", sourceText: "负责内部核心引擎开发" },
    consent: true,
    idempotencyKey: "p2-smart-http-create",
  }, access));

  project = ProjectUnderstandingTaskSchema.parse(await kernel.grantProjectRemote(project.id, project.revision, {
    url: repoHttpUrl,
    branch: "agent-os",
    instanceId: trustedInst.id,
    credentialRefId: savedCred.id,
  }, access));
  const grant = project.project.grants[0]!;
  assert.equal(grant.scope?.pinnedCommitSha, repo.agentOsCommitS1);
  assert.equal(grant.contentEgressPolicy?.mode, "local_only");

  // Advance remote `agent-os` to S2 BEFORE reading/searching to prove S1 commit pinning over Smart-HTTP!
  await writeFile(
    path.join(repo.workDir, "apps/agent-host/src/kernel.ts"),
    "export const KERNEL_VERSION = 'SMART_HTTP_S2_DRIFT';\n",
  );
  await git(repo.workDir, ["add", "."]);
  await git(repo.workDir, ["commit", "-m", "advance smart-http repo to S2"]);
  await git(repo.workDir, ["push", "origin", "agent-os"]);

  const listed = await broker.execute(grant, { operation: "list", path: "apps/agent-host/src" });
  assert.ok(listed.entries?.some(e => e.path === "apps/agent-host/src/kernel.ts"));

  const readRes = await broker.execute(grant, { operation: "read", path: "apps/agent-host/src/kernel.ts" });
  assert.equal(readRes.evidence.length, 1);
  assert.ok(readRes.evidence[0]!.excerpt.includes("ONLY_IN_COMMIT_S1_KEYWORD"));

  const searchS1 = await broker.execute(grant, { operation: "search", path: "", query: "ONLY_IN_COMMIT_S1_KEYWORD" });
  assert.equal(searchS1.evidence.length, 1);
  const searchS2 = await broker.execute(grant, { operation: "search", path: "", query: "SMART_HTTP_S2_DRIFT" });
  assert.equal(searchS2.evidence.length, 0);

  // Verify real 401 -> 200 Basic Auth handshake occurred via GIT_ASKPASS!
  assert.ok(observedRequests.some(r => !r.authenticated && r.status === 401), "git must hit 401 challenge first");
  assert.ok(
    observedRequests.some(r => r.authenticated && r.status === 200 && r.url.includes("git-upload-pack")),
    "git must authenticate via 0o700 GIT_ASKPASS and complete smart-HTTP git-upload-pack",
  );

  // Verify 0 B residual checkout & zero plaintext PAT anywhere in tasks/ or ephemeral-sources/!
  assert.equal(await ephemeralClones.currentDiskUsageBytes(), 0);
  const residualEphemeral = await readdir(ephemeralDir).catch(() => []);
  assert.equal(residualEphemeral.length, 0);

  const taskFiles = await readdir(path.join(root, "tasks"));
  for (const name of taskFiles) {
    if (!name.endsWith(".json")) continue;
    const text = await readFile(path.join(root, "tasks", name), "utf8");
    assert.ok(!text.includes(expectedSecretPat), "PAT must never leak into persisted task JSON");
  }
});
