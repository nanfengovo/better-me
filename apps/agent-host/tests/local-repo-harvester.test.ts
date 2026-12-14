import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkPublicResumeLinks,
  isPrivateOrReservedIp,
  LocalRepoHarvesterError,
  scanLocalProjectDirectory,
} from "../src/local-repo-harvester/service.js";

test("scanLocalProjectDirectory extracts read-only .NET/Avalonia and TS metadata, scrubs NDA terms & PII, and never reads source files", async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "bm-harvester-home-"));
  try {
    const codeDir = path.join(tempHome, "Code");
    const ismDir = path.join(codeDir, "Industrial Storage Manager");
    await fs.mkdir(path.join(ismDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(ismDir, "src", "ISM.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
        <ItemGroup>
          <PackageReference Include="Avalonia" Version="11.2.0" />
          <PackageReference Include="CommunityToolkit.Mvvm" Version="8.4.0" />
          <PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="8.0.8" />
        </ItemGroup>
      </Project>`,
      "utf8",
    );
    await fs.writeFile(
      path.join(ismDir, "README.md"),
      `# Industrial Storage Manager\n\n面向恩智浦与产线的跨平台清理工具，联系作者 secret@example.com 或 13800138000。\n`,
      "utf8",
    );
    await fs.writeFile(path.join(ismDir, "SecretSource.cs"), `public class SecretKey { const string KEY = "DO_NOT_READ"; }`, "utf8");

    const scanned = await scanLocalProjectDirectory({
      directoryPath: codeDir,
      redactTerms: ["恩智浦"],
      allowedRootOverride: tempHome,
    });

    assert.equal(scanned.projects.length, 1);
    const proj = scanned.projects[0]!;
    assert.equal(proj.name, "Industrial Storage Manager");
    assert.ok(proj.detectedStack.includes("Avalonia UI"));
    assert.ok(proj.detectedStack.includes("CommunityToolkit.Mvvm"));
    assert.ok(proj.detectedStack.includes("EF Core SQLite"));
    assert.ok(proj.readmeSummary?.includes("[客户已脱敏]"));
    assert.ok(!proj.readmeSummary?.includes("恩智浦"));
    assert.ok(!proj.readmeSummary?.includes("secret@example.com"));
    assert.ok(!proj.readmeSummary?.includes("13800138000"));
    assert.ok(!JSON.stringify(scanned).includes("DO_NOT_READ"));
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test("scanLocalProjectDirectory blocks paths outside allowed home root and sensitive dot-directories", async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "bm-harvester-guard-"));
  try {
    const sshDir = path.join(tempHome, ".ssh");
    await fs.mkdir(sshDir, { recursive: true });
    await assert.rejects(
      () => scanLocalProjectDirectory({ directoryPath: sshDir, allowedRootOverride: tempHome }),
      (err: unknown) => err instanceof LocalRepoHarvesterError && err.code === "sensitive_directory_blocked",
    );
    await assert.rejects(
      () => scanLocalProjectDirectory({ directoryPath: "/etc", allowedRootOverride: tempHome }),
      (err: unknown) => err instanceof LocalRepoHarvesterError && err.code === "outside_home_directory",
    );
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test("checkPublicResumeLinks blocks SSRF private/loopback targets and flags 404 private repos", async () => {
  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("192.168.1.10"), true);
  assert.equal(isPrivateOrReservedIp("::1"), true);
  assert.equal(isPrivateOrReservedIp("140.82.121.4"), false);

  const results = await checkPublicResumeLinks(
    [
      "http://localhost:5179/internal",
      "https://intranet.corp/repo",
      "https://github.com/nanfengovo/Industrial-Storage-Manager",
      "https://github.com/nanfengovo/private-repo",
    ],
    {
      resolveDns: async (hostname) =>
        hostname === "intranet.corp" ? [{ address: "10.0.0.8" }] : [{ address: "140.82.121.4" }],
      fetchFn: (async (url: string | URL) => {
        const str = String(url);
        return new Response(null, { status: str.includes("private-repo") ? 404 : 200 });
      }) as typeof fetch,
    },
  );

  assert.equal(results.length, 4);
  assert.equal(results[0]!.ok, false);
  assert.equal(results[1]!.ok, false);
  assert.match(results[1]!.reason ?? "", /保留\/私有网段/);
    assert.equal( results[2]!.ok, true);
    assert.equal(results[3]!.ok, false);
    assert.equal(results[3]!.status, 404);
});

test("scanLocalProjectDirectory v2 extracts languageBreakdown, Git timeline & dirty worktree, simulation benchmarks, and 8-class engineering signals without leaking code literals", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);

  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "bm-harvester-v2-"));
  try {
    const workspace = path.join(tempHome, "Projects");

    // 1. FMS simulation repo (.NET 10 + PixiJS + SignalR + A*/Kuhn-Munkres/Deadlock + P95 25-vehicle test)
    const fmsDir = path.join(workspace, "FMS");
    await fs.mkdir(path.join(fmsDir, "src", "Routing"), { recursive: true });
    await fs.mkdir(path.join(fmsDir, "tests"), { recursive: true });
    await fs.writeFile(
      path.join(fmsDir, "FMS.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup>
        <ItemGroup>
          <PackageReference Include="Microsoft.AspNetCore.SignalR" Version="10.0.0" />
          <PackageReference Include="xunit" Version="2.9.0" />
        </ItemGroup>
      </Project>`,
      "utf8",
    );
    await fs.writeFile(
      path.join(fmsDir, "src", "Routing", "AStarTrafficScheduler.cs"),
      `public class AStarTrafficScheduler {
        public void RunKuhnMunkres() {}
        public void DetectDeadlockAndConflictZone() {}
        public void HandleHeartbeatTimeoutAndReplan() {}
      }`,
      "utf8",
    );
    await fs.writeFile(
      path.join(fmsDir, "tests", "FleetSimulationTests.cs"),
      `using Xunit;
      public class FleetSimulationTests {
        [Fact] public void Test25VehiclesStepP95() { /* 25 vehicles p95 < 50 ms narrow corridor deadlock */ }
        [Theory] public void TestDynamicBlockedRoad() {}
      }`,
      "utf8",
    );

    // 2. InvestBrain repo (declares typescript in devDependencies, but 10 JS + 5 JSX vs 1 TS file, OPFS + SQLite WASM, git history + dirty worktree)
    const investDir = path.join(workspace, "InvestBrain");
    await fs.mkdir(path.join(investDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(investDir, "package.json"),
      JSON.stringify({
        name: "InvestBrain",
        dependencies: { react: "^19.0.0", "@sqlite.org/sqlite-wasm": "^3.46.0" },
        devDependencies: { typescript: "^5.7.0", vite: "^6.0.0" },
      }),
      "utf8",
    );
    await fs.writeFile(path.join(investDir, "vite.config.ts"), "export default {};", "utf8");
    await fs.writeFile(path.join(investDir, ".env.local"), "OPENAI_API_KEY=sk-top-secret-never-read", "utf8");
    for (let i = 0; i < 10; i++) {
      await fs.writeFile(
        path.join(investDir, "src", `module-${i}.js`),
        i === 0 ? "export async function initOpfs() { return navigator.storage.getDirectory(); }" : `export const m${i} = ${i};`,
        "utf8",
      );
    }
    for (let i = 0; i < 5; i++) {
      await fs.writeFile(path.join(investDir, "src", `View-${i}.jsx`), `export function View${i}() { return null; }`, "utf8");
    }
    await fs.writeFile(path.join(investDir, "src", "counter.ts"), "export const demo = 1;", "utf8");

    await execFileAsync("git", ["init"], { cwd: investDir });
    await execFileAsync("git", ["config", "user.email", "test@example.invalid"], { cwd: investDir });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: investDir });
    await execFileAsync("git", ["add", "package.json", "src/counter.ts"], { cwd: investDir });
    await execFileAsync("git", ["commit", "-m", "init", "--date", "2026-06-18T10:00:00Z"], {
      cwd: investDir,
      env: { ...process.env, GIT_COMMITTER_DATE: "2026-06-18T10:00:00Z" },
    });
    // Modify tracked file to trigger dirty worktree detection
    await fs.writeFile(path.join(investDir, "src", "counter.ts"), "export const demo = 2;", "utf8");

    // 3. ERack industrial repo (MES idempotency, step retry/forbidSkip, cross-log timeline + ruleFallback)
    const erackDir = path.join(workspace, "RCS", "ERack");
    await fs.mkdir(path.join(erackDir, "Services"), { recursive: true });
    await fs.writeFile(path.join(erackDir, "ERack.sln"), "", "utf8");
    await fs.writeFile(
      path.join(erackDir, "Services", "MesDispatchAndRetryService.cs"),
      `public class MesDispatchAndRetryService {
        // 幂等防重与参数冲突拒绝
        public bool CheckDuplicateAndConflict() { var isDuplicate = true; var batchValidate = true; return isDuplicate && batchValidate; }
        // 失败步骤可恢复判定与关键派车步骤禁止跳过
        public void RecoverStep() { int retryCount = 3; bool forbidSkip = true; string skipReason = "PRIVATE_LITERAL_999"; }
      }`,
      "utf8",
    );
    await fs.writeFile(
      path.join(erackDir, "Services", "LogTimelineDiagnosisService.cs"),
      `public class LogTimelineDiagnosisService {
        // 事件时间线与规则诊断回退
        public void Diagnose() { var eventTimeline = 1; var ruleFallback = true; }
      }`,
      "utf8",
    );

    const scanned = await scanLocalProjectDirectory({
      directoryPath: workspace,
      allowedRootOverride: tempHome,
    });

    assert.equal(scanned.projects.length, 3);
    const serialized = JSON.stringify(scanned);
    assert.ok(!serialized.includes("sk-top-secret-never-read"), ".env secrets must never be read");
    assert.ok(!serialized.includes("PRIVATE_LITERAL_999"), "source string literals must never be copied into evidence");

    const fms = scanned.projects.find((p) => p.name === "FMS")!;
    assert.ok(fms);
    assert.equal(fms.sourceVerified, true);
    assert.ok(fms.detectedStack.includes(".NET 10"));
    assert.ok(fms.detectedStack.includes("SignalR"));
    assert.equal(fms.testEvidence?.testCaseCount, 2);
    assert.ok(fms.testEvidence?.frameworks.includes("xUnit"));
    assert.ok(fms.testEvidence?.benchmarkSignals.some((s) => s.includes("P95")));
    assert.ok(fms.engineeringSignals?.some((s) => s.category === "scheduling_pathfinding"));

    const invest = scanned.projects.find((p) => p.name === "InvestBrain")!;
    assert.ok(invest);
    assert.equal(invest.languageBreakdown?.["JavaScript"], 10);
    assert.equal(invest.languageBreakdown?.["JSX"], 5);
    assert.equal(invest.languageBreakdown?.["TypeScript"], 1, "vite.config.ts must be excluded from languageBreakdown");
    assert.ok(!invest.detectedStack.includes("TypeScript"), "<10% TS files must not label project as TypeScript");
    assert.ok(invest.detectedStack.includes("OPFS"));
    assert.ok(invest.detectedStack.includes("SQLite WASM"));
    assert.equal(invest.gitActivity?.lastCommitDate, "2026-06-18");
    assert.equal(invest.gitActivity?.hasUncommittedChanges, true);

    const erack = scanned.projects.find((p) => p.name === "ERack")!;
    assert.ok(erack, "depth-2 nested solution repo should be discovered");
    const erackCats = new Set(erack.engineeringSignals?.map((s) => s.category));
    assert.ok(erackCats.has("idempotency_conflict"));
    assert.ok(erackCats.has("retry_recovery"));
    assert.ok(erackCats.has("ai_diagnostic_fallback"));
  } finally {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test("Host freeChatActions and readCardDraft allow newAddition only when sourceProjectId is explicitly granted in harvestedProjects", async () => {
  const { freeChatActions } = await import("../src/kernel/free-chat.js");
  const { readCardDraft } = await import("../src/kernel/chat-decision.js");
  const { readDeliveryPlan } = await import("../src/kernel/chat-delivery.js");
  const typeTask = {
    id: "ct_" + "c".repeat(32),
    kind: "free_chat" as const,
    ownerId: "owner-1",
    workspaceKey: "companion:test",
    rootScopeKey: "test",
    rootTaskId: "ct_" + "c".repeat(32),
    objective: "test",
    status: "running" as const,
    revision: 1,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    sourceFingerprint: "fp",
    turn: 1,
    events: [],
    budget: { maxModelCalls: 4, maxActiveMs: 30_000, maxToolCalls: 0 },
    usage: { modelCalls: 1, toolCalls: 0, activeMs: 10 },
    runtimeBinding: { id: "synthetic", label: "Synthetic", location: "local" as const },
    conversation: {
      messages: [{ id: "u1", role: "user" as const, content: "重构简历", requestedAction: "resume_refactor_plan" as const }],
      context: {
        resumeEditContext: {
          locale: "zh" as const,
          profile: { skills: ["C#"] },
          experiences: [
            {
              id: "exp-1",
              type: "work" as const,
              organization: "Robotics Co",
              title: "Engineer",
              claims: [
                {
                  targetRef: { kind: "claim_text" as const, experienceId: "exp-1", claimId: "c-1", locale: "zh" as const },
                  kind: "action",
                  text: "原始描述",
                  tags: [],
                },
              ],
            },
          ],
        },
        harvestedProjects: [
          {
            id: "repo-fms-granted",
            name: "FMS",
            relativePath: "FMS",
            detectedStack: [".NET 10"],
            sourceVerified: true,
          },
        ],
      },
    },
  };

  const plan = readDeliveryPlan({ kind: "plan_delivery", action: "resume_refactor_plan", count: 1 })!;

  const authorizedCard = {
    type: "resume_refactor_plan" as const,
    title: "包含授权仓库增补的重构方案",
    targetPageBudget: 2,
    modules: [
      {
        id: "m-add-fms",
        sectionLabel: "新增 FMS 调度仿真平台",
        newAddition: {
          kind: "new_project" as const,
          sourceProjectId: "repo-fms-granted",
          projectTitleZh: "FMS 车队调度仿真平台",
        },
        proposedZh: "在合成地图场景中通过自动化测试验证多车调度与避让机制。",
        rationale: "增补高价值遗漏项目。",
      },
    ],
  };

  const drafted = readCardDraft(typeTask, plan, authorizedCard);
  assert.equal(drafted.proposedReply.actions?.[0]?.type, "resume_refactor_plan");

  const unauthorizedCard = {
    ...authorizedCard,
    modules: [
      {
        ...authorizedCard.modules[0]!,
        newAddition: {
          kind: "new_project" as const,
          sourceProjectId: "repo-NOT-granted",
        },
      },
    ],
  };

  const sanitizedActions = freeChatActions(typeTask, { kind: "reply", content: "ok", actions: [unauthorizedCard] });
  const modAfterHost = sanitizedActions?.[0]?.type === "resume_refactor_plan" ? sanitizedActions[0].modules[0] : undefined;
  assert.equal(modAfterHost?.newAddition, undefined, "Host must strip ungranted newAddition");
  assert.throws(
    () => readCardDraft(typeTask, plan, unauthorizedCard),
    /unverified_delivery_evidence/,
  );
});
