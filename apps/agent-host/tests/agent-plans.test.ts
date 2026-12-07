import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { AgentPlanError, AgentPlansService } from "../src/plans/service.js";
import { evaluatePlanDrift } from "../src/plans/compiler.js";

const tmpRoots: string[] = [];

async function makeService(ownerId = "owner_test_plans") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-agent-plans-"));
  tmpRoots.push(dir);
  const service = new AgentPlansService({ ownerId, directory: dir });
  const lease = { session: "sess_1", valid: async () => true };
  return { service, lease, dir };
}

after(async () => {
  await Promise.all(tmpRoots.map((d) => fs.rm(d, { recursive: true, force: true })));
});

test("presets cover multiple generic domains without personal/resume hardcoding", async () => {
  const { service, lease } = await makeService();
  const presets = await service.listPresets(lease);
  const domains = new Set(presets.map((p) => p.domain));
  assert.ok(domains.has("general"));
  assert.ok(domains.has("learning"));
  assert.ok(domains.has("project"));
  assert.ok(domains.has("career"));
});

test("creates multi-domain plan, compiles 80% capacity sprint with <=3 today actions, and advances milestones on evidence", async () => {
  const { service, lease } = await makeService();
  const created = await service.create(
    {
      requestId: "req_create_learning",
      presetId: "preset_learning",
      domain: "rust-systems",
      title: "12 周 Rust 异步与系统编程进阶",
      northStar: "独立实现异步网络库并通过基准与并发压力测试",
      targetDate: "2027-03-01",
      constraints: {
        weeklyHours: 10,
        bufferRatio: 0.2,
        maxTodayActions: 3,
      },
    },
    lease,
  );

  assert.equal(created.plan.domain, "rust-systems");
  assert.equal(created.plan.revision, 1);
  assert.equal(created.sprint.capacityMinutes, 480);
  assert.ok(created.sprint.plannedMinutes <= 480);
  assert.ok(created.sprint.todayFocusIds.length >= 1 && created.sprint.todayFocusIds.length <= 3);
  assert.equal(created.plan.milestones[0]!.status, "active");
  assert.equal(created.plan.milestones[1]!.status, "locked");

  // Idempotent create with same requestId
  const replayed = await service.create(
    {
      requestId: "req_create_learning",
      presetId: "preset_learning",
      domain: "rust-systems",
      title: "12 周 Rust 异步与系统编程进阶",
      northStar: "独立实现异步网络库并通过基准与并发压力测试",
      targetDate: "2027-03-01",
      constraints: {
        weeklyHours: 10,
        bufferRatio: 0.2,
        maxTodayActions: 3,
      },
    },
    lease,
  );
  assert.equal(replayed.plan.id, created.plan.id);

  const m1 = created.plan.milestones[0]!;
  const g1 = m1.exitGates[0]!;
  const g2 = m1.exitGates[1]!;

  // Record evidence for boolean gate 1
  const afterG1 = await service.command(
    created.plan.id,
    {
      expectedRevision: created.plan.revision,
      requestId: "req_ev_1",
      kind: "record_evidence",
      milestoneId: m1.id,
      exitGateId: g1.id,
      sourceKind: "diagnostic_report",
      label: "完成 Tokio 调度摸底清单",
    },
    lease,
  );
  assert.equal(afterG1.plan.revision, 2);
  assert.equal(afterG1.plan.milestones[0]!.exitGates[0]!.currentValue, 1);
  assert.equal(afterG1.plan.milestones[0]!.status, "active");

  // Record evidence for count gate 2 (target 5 -> pass 5 at once)
  const afterG2 = await service.command(
    created.plan.id,
    {
      expectedRevision: afterG1.plan.revision,
      requestId: "req_ev_2",
      kind: "record_evidence",
      milestoneId: m1.id,
      exitGateId: g2.id,
      sourceKind: "code_practice",
      label: "完成 5 组 async trait & Pin 练习",
      valueDelta: 5,
    },
    lease,
  );
  assert.equal(afterG2.plan.milestones[0]!.status, "achieved");
  assert.equal(afterG2.plan.milestones[1]!.status, "active", "achieving M1 automatically unlocks M2");

  // Optimistic concurrency rejection
  await assert.rejects(
    () =>
      service.command(
        created.plan.id,
        {
          expectedRevision: 1,
          requestId: "req_stale",
          kind: "compile_sprint",
          preserveDone: true,
        },
        lease,
      ),
    (err) => err instanceof AgentPlanError && err.code === "plan_revision_conflict",
  );
});

test("detects capacity overflow, deadline drift, rollover splits, and applies replan", async () => {
  const { service, lease } = await makeService();
  const created = await service.create(
    {
      requestId: "req_create_proj",
      domain: "custom-ops",
      title: "季度自动化发布流",
      northStar: "上线全自动化灰度与回滚流水线",
      targetDate: "2020-01-01",
      constraints: {
        weeklyHours: 2,
        bufferRatio: 0.2,
        maxTodayActions: 2,
      },
      milestones: [
        {
          title: "M1 · 核心脚本验证",
          horizonWindow: "W1",
          targetDate: "2020-01-01",
          pillars: ["验证"],
          exitGates: [
            { label: "完成基准验证", metricKind: "boolean", metricKey: "bench_ok", targetValue: 1 },
          ],
        },
      ],
    },
    lease,
  );

  // Add heavy action exceeding 2h * 0.8 = 96m capacity
  const overloaded = await service.command(
    created.plan.id,
    {
      expectedRevision: created.plan.revision,
      requestId: "req_overload",
      kind: "add_action",
      milestoneId: created.plan.milestones[0]!.id,
      priority: "P2_GAP_FIX",
      title: "重构整个部署集群配置",
      estimatedMinutes: 180,
      doneCriteria: "灰度测试全部通过",
      promoteToToday: true,
    },
    lease,
  );

  const drift = evaluatePlanDrift(overloaded.plan, overloaded.sprint, "2026-12-05T08:00:00Z");
  assert.equal(drift.status, "deadline_passed");
  assert.ok(drift.findings.some((f) => f.code === "deadline_passed"));
  assert.ok(drift.findings.some((f) => f.code === "over_capacity"));

  // Rollover with split_smaller halves estimated minutes and removes from today focus
  const heavyAction = overloaded.sprint.actions.find((a) => a.estimatedMinutes === 180)!;
  const split = await service.command(
    created.plan.id,
    {
      expectedRevision: overloaded.plan.revision,
      requestId: "req_split",
      kind: "rollover_action",
      actionId: heavyAction.id,
      mode: "split_smaller",
    },
    lease,
  );
  const afterHeavy = split.sprint.actions.find((a) => a.id === heavyAction.id)!;
  assert.equal(afterHeavy.estimatedMinutes, 90);
  assert.equal(afterHeavy.status, "rolled_over");
  assert.ok(!split.sprint.todayFocusIds.includes(heavyAction.id));

  // Explicit apply_replan updates targetDate, weeklyHours, logs entry & recompiles
  const replanned = await service.command(
    created.plan.id,
    {
      expectedRevision: split.plan.revision,
      requestId: "req_replan",
      kind: "apply_replan",
      trigger: "deadline_missed",
      summary: "扩容至 8h/周 并重设目标日期到 2027-02-01",
      targetDate: "2027-02-01",
      weeklyHours: 8,
      recompileSprint: true,
    },
    lease,
  );
  assert.equal(replanned.plan.targetDate, "2027-02-01");
  assert.equal(replanned.plan.constraints.weeklyHours, 8);
  assert.equal(replanned.plan.replanLog.at(-1)?.trigger, "deadline_missed");
  assert.equal(replanned.sprint.capacityMinutes, 384);
});

test("upsert_milestone preserves omitted optional fields and rejects ninth milestone", async () => {
  const { service, lease } = await makeService();
  const created = await service.create(
    {
      requestId: "req_create_8_milestones",
      domain: "project",
      title: "八阶段封板",
      northStar: "保持 8 个里程碑上限且可安全更新",
      milestones: Array.from({ length: 8 }, (_, idx) => ({
        title: `M${idx + 1}`,
        description: `描述 ${idx + 1}`,
        horizonWindow: `W${idx + 1}`,
        targetDate: `2027-01-${String(idx + 1).padStart(2, "0")}`,
        pillars: [`支柱-${idx + 1}`],
        exitGates: [
          {
            label: `Gate-${idx + 1}`,
            metricKind: "count" as const,
            metricKey: `gate_${idx + 1}`,
            targetValue: 1,
          },
        ],
      })),
    },
    lease,
  );

  const first = created.plan.milestones[0]!;
  const updated = await service.command(
    created.plan.id,
    {
      expectedRevision: created.plan.revision,
      requestId: "req_update_m1_preserve",
      kind: "upsert_milestone",
      milestone: {
        id: first.id,
        title: `${first.title} · 更新`,
        horizonWindow: first.horizonWindow,
        status: first.status,
        exitGates: first.exitGates.map((g) => ({
          id: g.id,
          label: g.label,
          metricKind: g.metricKind,
          metricKey: g.metricKey,
          targetValue: g.targetValue,
          currentValue: g.currentValue,
          ...(g.unit ? { unit: g.unit } : {}),
        })),
      },
    },
    lease,
  );

  const updatedFirst = updated.plan.milestones.find((m) => m.id === first.id)!;
  assert.equal(updatedFirst.targetDate, first.targetDate, "targetDate should be preserved when omitted");
  assert.deepEqual(updatedFirst.pillars, first.pillars, "pillars should be preserved when omitted");
  assert.equal(updatedFirst.description, first.description, "description should be preserved when omitted");

  await assert.rejects(
    () =>
      service.command(
        created.plan.id,
        {
          expectedRevision: updated.plan.revision,
          requestId: "req_insert_ninth_milestone",
          kind: "upsert_milestone",
          milestone: {
            title: "M9",
            horizonWindow: "W9",
            status: "locked",
            exitGates: [
              {
                label: "Gate-9",
                metricKind: "boolean",
                metricKey: "gate_9",
                targetValue: 1,
              },
            ],
          },
        },
        lease,
      ),
    (err) => err instanceof AgentPlanError && err.code === "plan_milestone_limit_reached" && err.status === 409,
  );

  const readable = await service.get(created.plan.id, lease);
  assert.equal(readable.plan.milestones.length, 8);
});

test("add_action rejects when sprint action limit is already reached", async () => {
  const { service, lease } = await makeService();
  let bundle = await service.create(
    {
      requestId: "req_create_action_cap",
      domain: "general",
      title: "动作上限验证",
      northStar: "动作池达到 24 后应明确报错",
      milestones: [
        {
          title: "M1",
          horizonWindow: "W1",
          exitGates: [{ label: "Gate", metricKind: "boolean", metricKey: "gate", targetValue: 1 }],
        },
      ],
    },
    lease,
  );

  const milestoneId = bundle.plan.milestones[0]!.id;
  let index = 0;
  while (bundle.sprint.actions.length < 24) {
    bundle = await service.command(
      bundle.plan.id,
      {
        expectedRevision: bundle.plan.revision,
        requestId: `req_fill_action_${index++}`,
        kind: "add_action",
        milestoneId,
        priority: "P2_GAP_FIX",
        title: `动作 ${index}`,
        estimatedMinutes: 25,
        doneCriteria: "有可验证输出",
        promoteToToday: false,
      },
      lease,
    );
  }

  await assert.rejects(
    () =>
      service.command(
        bundle.plan.id,
        {
          expectedRevision: bundle.plan.revision,
          requestId: "req_overflow_action",
          kind: "add_action",
          milestoneId,
          priority: "P2_GAP_FIX",
          title: "第 25 个动作",
          estimatedMinutes: 20,
          doneCriteria: "不应被写入",
          promoteToToday: false,
        },
        lease,
      ),
    (err) => err instanceof AgentPlanError && err.code === "plan_sprint_action_limit_reached" && err.status === 409,
  );

  const readable = await service.get(bundle.plan.id, lease);
  assert.equal(readable.sprint.actions.length, 24);
});

test("rollover split_smaller keeps total effort by creating follow-up action", async () => {
  const { service, lease } = await makeService();
  let bundle = await service.create(
    {
      requestId: "req_create_split_effort",
      domain: "learning",
      title: "拆分动作保总工时",
      northStar: "split_smaller 不丢失剩余工时",
      milestones: [
        {
          title: "M1",
          horizonWindow: "W1",
          exitGates: [{ label: "Gate", metricKind: "boolean", metricKey: "gate", targetValue: 1 }],
        },
      ],
    },
    lease,
  );

  bundle = await service.command(
    bundle.plan.id,
    {
      expectedRevision: bundle.plan.revision,
      requestId: "req_add_split_target",
      kind: "add_action",
      milestoneId: bundle.plan.milestones[0]!.id,
      priority: "P1_CRITICAL_PATH",
      title: "大任务拆分验证",
      estimatedMinutes: 75,
      doneCriteria: "总工时应保留",
      promoteToToday: true,
    },
    lease,
  );

  const target = bundle.sprint.actions.find((a) => a.title === "大任务拆分验证");
  assert.ok(target);

  const split = await service.command(
    bundle.plan.id,
    {
      expectedRevision: bundle.plan.revision,
      requestId: "req_split_preserve_effort",
      kind: "rollover_action",
      actionId: target!.id,
      mode: "split_smaller",
    },
    lease,
  );

  const firstHalf = split.sprint.actions.find((a) => a.id === target!.id)!;
  const secondHalf = split.sprint.actions.find((a) => a.title === "大任务拆分验证 (2/2)");
  assert.ok(secondHalf, "should create follow-up action");
  assert.equal(firstHalf.status, "rolled_over");
  assert.equal(secondHalf!.status, "queued");
  assert.equal(firstHalf.estimatedMinutes + secondHalf!.estimatedMinutes, target!.estimatedMinutes);

  // 300-char title split must stay within 300-char schema limit without triggering 500
  const maxLenTitle = "长".repeat(300);
  const withLong = await service.command(
    split.plan.id,
    {
      expectedRevision: split.plan.revision,
      requestId: "req_add_max_title",
      kind: "add_action",
      milestoneId: split.plan.milestones[0]!.id,
      priority: "P2_GAP_FIX",
      title: maxLenTitle,
      estimatedMinutes: 40,
      doneCriteria: "验证标题截断不超 300 字",
      promoteToToday: false,
    },
    lease,
  );
  const longAct = withLong.sprint.actions.find((a) => a.title === maxLenTitle)!;
  const splitLong = await service.command(
    split.plan.id,
    {
      expectedRevision: withLong.plan.revision,
      requestId: "req_split_max_title",
      kind: "rollover_action",
      actionId: longAct.id,
      mode: "split_smaller",
    },
    lease,
  );
  const followUpLong = splitLong.sprint.actions.find((a) => a.title.endsWith(" (2/2)") && a.id !== secondHalf!.id);
  assert.ok(followUpLong && followUpLong.title.length <= 300);
});

test("apply_replan shifts overdue active milestone targetDate so milestone deadline_passed resolves", async () => {
  const { service, lease } = await makeService();
  const created = await service.create(
    {
      requestId: "req_ms_deadline_seed",
      domain: "project",
      title: "里程碑超期重排验证",
      northStar: "重排后解除里程碑级超期",
      targetDate: "2099-12-31",
      milestones: [
        {
          title: "M1 · 超期阶段",
          horizonWindow: "W1",
          targetDate: "2020-01-01",
          exitGates: [{ label: "核心验收", metricKind: "boolean", metricKey: "core_ok", targetValue: 1 }],
        },
      ],
    },
    lease,
  );
  assert.equal(created.drift.status, "deadline_passed");

  const replanned = await service.command(
    created.plan.id,
    {
      expectedRevision: created.plan.revision,
      requestId: "req_ms_deadline_replan",
      kind: "apply_replan",
      trigger: "deadline_missed",
      summary: "顺延超期里程碑至未来窗口",
      targetDate: "2099-06-30",
      recompileSprint: true,
    },
    lease,
  );
  assert.equal(replanned.plan.milestones[0]!.targetDate, "2099-06-30");
  assert.notEqual(replanned.drift.status, "deadline_passed");
});
