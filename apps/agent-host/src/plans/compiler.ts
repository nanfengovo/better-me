import type {
  LongTermPlan,
  LongTermPlanSummary,
  PlanDriftFinding,
  PlanDriftReport,
  PlanEvidenceRef,
  PlanGate,
  PlanMilestone,
  PlanPreset,
  ShortTermAction,
  ShortTermActionPriority,
  ShortTermSprint,
} from "@better-me/agent-contracts";

const PRIORITY_RANK: Record<ShortTermActionPriority, number> = {
  P0_DEADLINE: 0,
  P1_CRITICAL_PATH: 1,
  P2_GAP_FIX: 2,
  P3_COMPOUND: 3,
};

export const PLAN_PRESETS: PlanPreset[] = [
  {
    id: "preset_general",
    domain: "general",
    name: "通用双层目标模板",
    nameEn: "General Dual-Horizon Goal",
    description: "适用于任何长期目标：从基线盘点到关键成果验证，周缓冲 20%，每日限 3 项核心聚焦。",
    descriptionEn: "Domain-agnostic blueprint from baseline calibration to milestone exit verification with a 20% weekly buffer.",
    defaultWeeklyHours: 10,
    defaultHardRules: [
      "本周预估总工时不超过可用容量的 80%，保留 20% 缓冲",
      "每日聚焦行动最多 3 项，单次可在 15–60 分钟内推进",
      "所有阶段进展仅由真实产出或客观实证推进",
    ],
    defaultMilestones: [
      {
        title: "M1 · 基线盘点与标准对齐",
        description: "明确核心约束、验收指标与最小启动资源，避免无方向消耗精力。",
        horizonWindow: "W1–W2",
        pillars: ["目标定义", "现状基线"],
        exitGates: [
          {
            label: "完成基线评估与关键资料整理",
            metricKind: "count",
            metricKey: "baseline_artifacts",
            targetValue: 2,
            unit: "份",
          },
          {
            label: "启动核心动作并留存首次执行实证",
            metricKind: "count",
            metricKey: "initial_executions",
            targetValue: 3,
            unit: "次",
          },
        ],
      },
      {
        title: "M2 · 关键路径突破与复盘",
        description: "集中攻克高价值瓶颈，用高频短周期实证持续校准偏差。",
        horizonWindow: "W3–W6",
        pillars: ["关键交付", "高频复盘"],
        exitGates: [
          {
            label: "完成核心交付物或阶段测试",
            metricKind: "count",
            metricKey: "core_deliverables",
            targetValue: 4,
            unit: "项",
          },
        ],
      },
      {
        title: "M3 · 终验达标与长期稳态",
        description: "达成北极星验收标准并沉淀可复用的日常节律。",
        horizonWindow: "W7–W8",
        pillars: ["终验达标", "长期节律"],
        exitGates: [
          {
            label: "通过最终验收门槛",
            metricKind: "boolean",
            metricKey: "final_acceptance",
            targetValue: 1,
          },
        ],
      },
    ],
  },
  {
    id: "preset_learning",
    domain: "learning",
    name: "技能 / 语言与认证进阶",
    nameEn: "Skill, Language & Exam Mastery",
    description: "适合语言特训、系统架构精读或资格认证备考，强调隔时复测与输出实证。",
    descriptionEn: "Built for language fluency, technical deep dives, or certifications driven by spaced retrieval and real output.",
    defaultWeeklyHours: 8,
    defaultHardRules: [
      "被动阅读不直接计为掌握，必须有口头/书面/代码输出实证",
      "薄弱项自动进入本周 P2 补强队列",
    ],
    defaultMilestones: [
      {
        title: "M1 · 诊断短板与建立高频材料库",
        horizonWindow: "W1–W2",
        pillars: ["摸底测试", "材料切片"],
        exitGates: [
          {
            label: "完成诊断摸底并梳理薄弱清单",
            metricKind: "boolean",
            metricKey: "diagnostic_baseline",
            targetValue: 1,
          },
          {
            label: "完成核心高频模块刻意练习",
            metricKind: "count",
            metricKey: "drill_sessions",
            targetValue: 5,
            unit: "次",
          },
        ],
      },
      {
        title: "M2 · 限时实战仿真与隔时复测",
        horizonWindow: "W3–W5",
        pillars: ["实战模拟", "隔时复测"],
        exitGates: [
          {
            label: "限时模拟输出达标",
            metricKind: "count",
            metricKey: "timed_simulations",
            targetValue: 3,
            unit: "轮",
          },
        ],
      },
      {
        title: "M3 · 目标能力达线收口",
        horizonWindow: "W6",
        pillars: ["综合评估"],
        exitGates: [
          {
            label: "正式考核或综合复测达到目标分",
            metricKind: "score",
            metricKey: "final_score",
            targetValue: 80,
            unit: "分",
          },
        ],
      },
    ],
  },
  {
    id: "preset_project",
    domain: "project",
    name: "工程 / 产品交付冲刺",
    nameEn: "Engineering & Product Delivery",
    description: "适合软件上线、科研项目或开源里程碑管理，严格对齐可验证交付门禁。",
    descriptionEn: "Designed for shipping software, research artifacts, or releases with strict gate verification.",
    defaultWeeklyHours: 20,
    defaultHardRules: [
      "未经过测试或真实构建验证的功能不得标为完成",
      "阻塞主干的关键路径优先级高于锦上添花优化",
    ],
    defaultMilestones: [
      {
        title: "M1 · 架构设计、契约定型与原型验证",
        horizonWindow: "W1–W2",
        pillars: ["边界契约", "核心原型"],
        exitGates: [
          {
            label: "核心契约与关键路径原型通过测试",
            metricKind: "boolean",
            metricKey: "prototype_verified",
            targetValue: 1,
          },
        ],
      },
      {
        title: "M2 · 全链路实现与集成验证",
        horizonWindow: "W3–W4",
        pillars: ["集成测试", "性能优化"],
        exitGates: [
          {
            label: "关键模块测试与性能预算通过",
            metricKind: "count",
            metricKey: "verified_modules",
            targetValue: 3,
            unit: "模块",
          },
        ],
      },
      {
        title: "M3 · 发布就绪与上线验收",
        horizonWindow: "W5",
        pillars: ["上线验收", "文档收口"],
        exitGates: [
          {
            label: "生产构建与冒烟测试全绿",
            metricKind: "boolean",
            metricKey: "release_smoke_passed",
            targetValue: 1,
          },
        ],
      },
    ],
  },
  {
    id: "preset_career",
    domain: "career",
    name: "职业跃迁与求职双线推进",
    nameEn: "Career Transition & Offer Search",
    description: "通用职业规划模板（不绑定具体岗位/个人背景）：简历证据准备 → 渠道与面试转化 → 复盘定档。",
    descriptionEn: "Clean generic career search structure from profile readiness through interview conversion without hardcoded specifics.",
    defaultWeeklyHours: 20,
    defaultHardRules: [
      "严禁编造经历与指标，全部叙述基于真实材料",
      "所有沟通前核对硬性红线（城市 / 薪资范围 / 合规边界）",
    ],
    defaultMilestones: [
      {
        title: "M1 · 履历证据封板与目标渠道铺开",
        horizonWindow: "W1",
        pillars: ["履历封装", "渠道投递"],
        exitGates: [
          {
            label: "简历与核心述职脚本封板",
            metricKind: "boolean",
            metricKey: "resume_ready",
            targetValue: 1,
          },
          {
            label: "完成首批目标渠道有效投递/沟通",
            metricKind: "count",
            metricKey: "outreach_count",
            targetValue: 15,
            unit: "家",
          },
        ],
      },
      {
        title: "M2 · 面试推进、复盘与短板闭环",
        horizonWindow: "W2–W4",
        pillars: ["模拟演练", "真实面试"],
        exitGates: [
          {
            label: "完成多轮面试并留存每次复盘记录",
            metricKind: "count",
            metricKey: "interview_rounds",
            targetValue: 4,
            unit: "轮",
          },
        ],
      },
      {
        title: "M3 · 评估与择优定档",
        horizonWindow: "W5–W8",
        pillars: ["背景核验", "标准打分"],
        exitGates: [
          {
            label: "完成至少 1 项达标机会的综合评估确认",
            metricKind: "boolean",
            metricKey: "decision_confirmed",
            targetValue: 1,
          },
        ],
      },
    ],
  },
];

function formatLocalDay(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function formatUtcDay(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
}

export function isoDay(now: Date = new Date()): string {
  return formatLocalDay(now);
}

export function addUtcDays(day: string, delta: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const d = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    : new Date();
  d.setUTCDate(d.getUTCDate() + delta);
  return formatUtcDay(d);
}

export function summarizePlan(plan: LongTermPlan): LongTermPlanSummary {
  const active = plan.milestones.find((m) => m.status === "active" || m.status === "at_risk");
  const achievedMilestones = plan.milestones.filter((m) => m.status === "achieved").length;
  return {
    id: plan.id,
    ownerId: plan.ownerId,
    revision: plan.revision,
    domain: plan.domain,
    title: plan.title,
    northStar: plan.northStar,
    targetDate: plan.targetDate,
    updatedAt: plan.updatedAt,
    activeMilestoneTitle: active?.title,
    achievedMilestones,
    totalMilestones: plan.milestones.length,
  };
}

export function isGateSatisfied(gate: PlanGate): boolean {
  return gate.currentValue >= gate.targetValue;
}

export function isMilestoneSatisfied(milestone: PlanMilestone): boolean {
  return milestone.exitGates.every(isGateSatisfied);
}

export function applyEvidenceToPlan(
  plan: LongTermPlan,
  milestoneId: string,
  exitGateId: string,
  evidence: PlanEvidenceRef,
  options: { nowIso: string; scoreValue?: number },
): { plan: LongTermPlan; achievedNow: boolean } {
  let foundGate = false;
  let achievedNow = false;
  let shouldUnlockNext = false;

  const updatedMilestones = plan.milestones.map((ms) => {
    if (ms.id !== milestoneId) return ms;
    const nextGates = ms.exitGates.map((gate) => {
      if (gate.id !== exitGateId) return gate;
      foundGate = true;
      const nextVal = gate.metricKind === "boolean"
        ? gate.targetValue
        : gate.metricKind === "score"
          ? Math.max(gate.currentValue, options.scoreValue ?? evidence.valueDelta ?? 1)
          : gate.currentValue + (evidence.valueDelta ?? 1);
      return {
        ...gate,
        currentValue: nextVal,
        evidenceRefs: [...gate.evidenceRefs, evidence].slice(-40),
      };
    });

    const candidate: PlanMilestone = { ...ms, exitGates: nextGates };
    if (isMilestoneSatisfied(candidate) && ms.status !== "achieved") {
      achievedNow = true;
      shouldUnlockNext = true;
      return { ...candidate, status: "achieved" as const };
    }
    return candidate;
  });

  if (!foundGate) {
    throw new Error("plan_gate_not_found");
  }

  let unlocked = false;
  const finalMilestones = shouldUnlockNext
    ? updatedMilestones.map((ms) => {
        if (!unlocked && ms.status === "locked") {
          unlocked = true;
          return { ...ms, status: "active" as const };
        }
        return ms;
      })
    : updatedMilestones;

  return {
    achievedNow,
    plan: {
      ...plan,
      revision: plan.revision + 1,
      milestones: finalMilestones,
      updatedAt: options.nowIso,
    },
  };
}

function defaultActionTarget(domain: string): ShortTermAction["target"] | undefined {
  if (domain === "learning") {
    return { kind: "workspace", route: "/growth", params: { tab: "materials" }, label: "进入学习工作台" };
  }
  if (domain === "career") {
    return { kind: "workspace", route: "/resume", label: "前往工作台" };
  }
  return undefined;
}

export function compileShortTermSprint(
  plan: LongTermPlan,
  previousSprint: ShortTermSprint | undefined,
  options: { weekStart?: string; preserveDone?: boolean; nowIso: string; makeId: (prefix: string) => string },
): ShortTermSprint {
  const today = isoDay(new Date(options.nowIso));
  const previousEnd = previousSprint?.weekStart ? addUtcDays(previousSprint.weekStart, 6) : undefined;
  const weekStart = options.weekStart ?? (previousSprint?.weekStart && previousEnd && today <= previousEnd ? previousSprint.weekStart : today);
  const weekEnd = addUtcDays(weekStart, 6);
  const capacityMinutes = Math.max(
    30,
    Math.round(plan.constraints.weeklyHours * 60 * (1 - plan.constraints.bufferRatio)),
  );

  const activeMilestones = plan.milestones.filter(
    (ms) => ms.status === "active" || ms.status === "at_risk",
  );
  const fallbackMilestone = activeMilestones[0] ?? plan.milestones[0]!;
  const targetMilestones = activeMilestones.length ? activeMilestones : [fallbackMilestone];
  const preserveDone = options.preserveDone ?? true;

  const retained: ShortTermAction[] = (previousSprint?.actions ?? []).filter((a) => {
    if (a.status === "dropped") return false;
    if (a.status === "done") return preserveDone;
    return targetMilestones.some((ms) => ms.id === a.milestoneId);
  });

  const existingOpenGateIds = new Set(
    retained.filter((a) => a.status !== "done" && a.exitGateId).map((a) => a.exitGateId!),
  );

  const synthesized: ShortTermAction[] = [];
  for (let mIdx = 0; mIdx < targetMilestones.length; mIdx++) {
    const ms = targetMilestones[mIdx]!;
    for (let gIdx = 0; gIdx < ms.exitGates.length; gIdx++) {
      const gate = ms.exitGates[gIdx]!;
      if (isGateSatisfied(gate) || existingOpenGateIds.has(gate.id)) continue;
      const priority: ShortTermActionPriority = ms.status === "at_risk"
        ? "P0_DEADLINE"
        : gIdx === 0
          ? "P1_CRITICAL_PATH"
          : "P2_GAP_FIX";
      const remaining = Math.max(1, Math.ceil(gate.targetValue - gate.currentValue));
      const estimatedMinutes = gate.metricKind === "boolean"
        ? 45
        : Math.min(90, Math.max(25, remaining * 15));
      synthesized.push({
        id: options.makeId("act"),
        milestoneId: ms.id,
        exitGateId: gate.id,
        priority,
        title: `推进「${gate.label}」`,
        notes: `${ms.title} · 当前进度 ${gate.currentValue}/${gate.targetValue}${gate.unit ?? ""}`,
        estimatedMinutes,
        status: "queued",
        dueDate: ms.targetDate ?? weekEnd,
        target: defaultActionTarget(plan.domain),
        doneCriteria: `达成或追加「${gate.label}」有效实证并记录回执`,
      });
    }
  }

  const combined = [...retained, ...synthesized];
  const doneActions = combined.filter((a) => a.status === "done");
  const openActions = combined
    .filter((a) => a.status !== "done")
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);

  // Fit within 80% weekly capacity; if open work exceeds capacity, keep P0/P1/P2 ahead and trim overflowing P3 items first.
  const fittedOpen: ShortTermAction[] = [];
  let runningMinutes = 0;
  for (const act of openActions) {
    if (runningMinutes + act.estimatedMinutes <= capacityMinutes || fittedOpen.length === 0) {
      fittedOpen.push(act);
      runningMinutes += act.estimatedMinutes;
    } else if (act.priority !== "P3_COMPOUND" && fittedOpen.length < 2) {
      fittedOpen.push(act);
      runningMinutes += act.estimatedMinutes;
    }
  }

  // Promote up to constraints.maxTodayActions into Today Focus
  const maxToday = plan.constraints.maxTodayActions;
  const todayIds: string[] = [];
  const normalizedOpen = fittedOpen.map((act) => {
    if (act.status === "today" || act.status === "in_progress") {
      if (todayIds.length < maxToday) {
        todayIds.push(act.id);
        return act;
      }
      return { ...act, status: "queued" as const };
    }
    return act;
  });

  const finalOpen = normalizedOpen.map((act) => {
    if (todayIds.length < maxToday && act.status === "queued") {
      todayIds.push(act.id);
      return { ...act, status: "today" as const };
    }
    return act;
  });

  const allActions = [...finalOpen, ...doneActions].slice(0, 24);
  const completedMinutes = allActions
    .filter((a) => a.status === "done")
    .reduce((sum, a) => sum + a.estimatedMinutes, 0);
  const plannedMinutes = allActions
    .filter((a) => a.status !== "done" && a.status !== "dropped")
    .reduce((sum, a) => sum + a.estimatedMinutes, 0);

  return {
    id: previousSprint?.id ?? options.makeId("spr"),
    planId: plan.id,
    planRevision: plan.revision,
    weekStart,
    weekEnd,
    capacityMinutes,
    plannedMinutes,
    completedMinutes,
    todayFocusIds: todayIds,
    actions: allActions,
    updatedAt: options.nowIso,
  };
}

export function recomputeSprintMetrics(
  sprint: ShortTermSprint,
  maxTodayActions: number,
  nowIso: string,
): ShortTermSprint {
  const validIds = new Set(
    sprint.actions.filter((a) => a.status !== "done" && a.status !== "dropped").map((a) => a.id),
  );
  const todayFocusIds = sprint.todayFocusIds.filter((id) => validIds.has(id)).slice(0, maxTodayActions);
  const completedMinutes = sprint.actions
    .filter((a) => a.status === "done")
    .reduce((sum, a) => sum + a.estimatedMinutes, 0);
  const plannedMinutes = sprint.actions
    .filter((a) => a.status !== "done" && a.status !== "dropped")
    .reduce((sum, a) => sum + a.estimatedMinutes, 0);
  return {
    ...sprint,
    todayFocusIds,
    completedMinutes,
    plannedMinutes,
    updatedAt: nowIso,
  };
}

export function evaluatePlanDrift(
  plan: LongTermPlan,
  sprint: ShortTermSprint,
  nowIso: string,
): PlanDriftReport {
  const today = isoDay(new Date(nowIso));
  const findings: PlanDriftFinding[] = [];
  let status: PlanDriftReport["status"] = "on_track";
  let recommendedTrigger: PlanDriftReport["recommendedTrigger"];

  const allAchieved = plan.milestones.every((m) => m.status === "achieved" || m.status === "superseded");
  if (allAchieved) {
    findings.push({
      code: "all_milestones_achieved",
      severity: "info",
      message: "全部阶段里程碑已完成并具备核验实证。",
      suggestedAction: "可归档本次规划或追加下一阶段北极星目标。",
    });
    return { status: "on_track", evaluatedAt: nowIso, findings };
  }

  for (const ms of plan.milestones) {
    if ((ms.status === "active" || ms.status === "at_risk") && ms.targetDate && ms.targetDate < today && !isMilestoneSatisfied(ms)) {
      status = "deadline_passed";
      recommendedTrigger = "deadline_missed";
      findings.push({
        code: "deadline_passed",
        severity: "critical",
        milestoneId: ms.id,
        message: `里程碑「${ms.title}」原定截止日（${ms.targetDate}）已过，但退出门槛尚未全部达标。`,
        suggestedAction: "建议执行偏差校准（Re-plan）：顺延窗口或收缩次要范围。",
      });
    }
  }

  if (plan.targetDate && plan.targetDate < today && !allAchieved && status !== "deadline_passed") {
    status = "deadline_passed";
    recommendedTrigger = "deadline_missed";
    findings.push({
      code: "deadline_passed",
      severity: "critical",
      message: `总目标截止日（${plan.targetDate}）已过，尚有未达成里程碑。`,
      suggestedAction: "重设总目标时间窗或拆分保留最核心交付。",
    });
  }

  if (sprint.plannedMinutes > sprint.capacityMinutes) {
    if (status === "on_track") {
      status = "over_capacity";
      recommendedTrigger = "capacity_drift";
    }
    findings.push({
      code: "over_capacity",
      severity: "warn",
      message: `本周待办 ${sprint.plannedMinutes} 分钟超出 80% 安全容量（${sprint.capacityMinutes} 分钟），易触发拖延与过载。`,
      suggestedAction: "重编本周 Sprint 自动降级低优先级项，或上调每周可用工时。",
    });
  }

  const rolledCount = sprint.actions.filter((a) => a.status === "rolled_over").length;
  if (rolledCount >= 2) {
    if (status === "on_track") {
      status = "behind_schedule";
      recommendedTrigger = "weekly_review";
    }
    findings.push({
      code: "high_rollover_rate",
      severity: "warn",
      message: `本周已有 ${rolledCount} 项任务顺延，说明单卡颗粒度可能偏大或优先级失衡。`,
      suggestedAction: "将滞留任务拆小为 ≤ 30 分钟切块，或淘汰低价值动作。",
    });
  }

  const activeMs = plan.milestones.find((m) => m.status === "active" || m.status === "at_risk");
  if (activeMs) {
    const activeEvidenceCount = activeMs.exitGates.reduce((s, g) => s + g.evidenceRefs.length, 0);
    if ((activeMs.status === "at_risk" || rolledCount >= 1) && activeEvidenceCount === 0 && sprint.completedMinutes === 0) {
      if (status === "on_track") {
        status = "stalled";
        recommendedTrigger = "weekly_review";
      }
      findings.push({
        code: "stalled_milestone",
        severity: "warn",
        milestoneId: activeMs.id,
        message: `当前激活阶段「${activeMs.title}」尚无任何真实实证写入。`,
        suggestedAction: "今天优先推进今日聚焦的第 1 张小卡并提交一次实证记录。",
      });
    }
  }

  return {
    status,
    evaluatedAt: nowIso,
    findings,
    ...(recommendedTrigger ? { recommendedTrigger } : {}),
  };
}
