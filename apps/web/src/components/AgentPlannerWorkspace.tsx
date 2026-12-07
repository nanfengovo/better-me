import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, Compass, Plus, RefreshCw, Sparkles, Split } from "lucide-react";
import type {
  AgentPlanBundle,
  LongTermPlanSummary,
  PlanMilestone,
  PlanPreset,
  ShortTermAction,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { defaultAgentPlanClient, type AgentPlanClient } from "../services/agent-plan-client";
import "./agent-planner.css";

const makeRequestId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const MILESTONE_STATUS_LABELS: Record<PlanMilestone["status"], [string, string]> = {
  locked: ["待解锁", "Locked"],
  active: ["进行中", "Active"],
  at_risk: ["风险预警", "At risk"],
  achieved: ["已达标", "Achieved"],
  superseded: ["已替代", "Superseded"],
};

const DRIFT_LABELS: Record<AgentPlanBundle["drift"]["status"], [string, string]> = {
  on_track: ["进度正常", "On track"],
  over_capacity: ["本周超载", "Over capacity"],
  behind_schedule: ["顺延偏多", "Behind schedule"],
  stalled: ["缺少实证", "Stalled"],
  deadline_passed: ["节点已超期", "Deadline passed"],
};

const ACTION_STATUS_LABELS: Record<ShortTermAction["status"], [string, string]> = {
  queued: ["待处理", "Queued"],
  today: ["今日", "Today"],
  in_progress: ["进行中", "In progress"],
  done: ["已完成", "Done"],
  rolled_over: ["顺延", "Rolled over"],
  dropped: ["已移除", "Dropped"],
};

function localIsoDayPlus(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function AgentPlannerWorkspace({
  client = defaultAgentPlanClient,
  onNavigateRoute,
}: {
  client?: AgentPlanClient;
  onNavigateRoute?: (route: string, params?: Record<string, string>) => void;
} = {}) {
  const { t } = useUiPreferences();
  const [presets, setPresets] = useState<PlanPreset[]>([]);
  const [summaries, setSummaries] = useState<LongTermPlanSummary[]>([]);
  const [bundle, setBundle] = useState<AgentPlanBundle | null>(null);
  const [view, setView] = useState<"long" | "short">("short");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const refreshAbortRef = useRef<AbortController | null>(null);

  // Create modal / inline creator
  const [creating, setCreating] = useState(false);
  const [presetId, setPresetId] = useState("preset_general");
  const [customDomain, setCustomDomain] = useState("general");
  const [newTitle, setNewTitle] = useState("");
  const [newNorthStar, setNewNorthStar] = useState("");
  const [newTargetDate, setNewTargetDate] = useState("");
  const [newWeeklyHours, setNewWeeklyHours] = useState(10);

  // Add action inline form
  const [addingAction, setAddingAction] = useState(false);
  const [actTitle, setActTitle] = useState("");
  const [actMinutes, setActMinutes] = useState(30);
  const [actCriteria, setActCriteria] = useState("");
  const [actPromoteToday, setActPromoteToday] = useState(true);
  const [scoreDrafts, setScoreDrafts] = useState<Record<string, string>>({});
  const [replanTargetDate, setReplanTargetDate] = useState("");

  const lastReplanPlanIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadAbortRef.current?.abort();
      refreshAbortRef.current?.abort();
    };
  }, []);

  const loadPlan = useCallback(
    async (id: string) => {
      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const seq = ++requestSeqRef.current;
      setBusy(true);
      setError(null);
      try {
        const next = await client.get(id, controller.signal);
        if (!mountedRef.current || controller.signal.aborted || seq !== requestSeqRef.current) return;
        setBundle(next);
      } catch (err) {
        if (isAbortError(err)) return;
        if (!mountedRef.current || seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : t("加载规划失败", "Failed to load plan"));
      } finally {
        if (loadAbortRef.current === controller) {
          loadAbortRef.current = null;
        }
        if (mountedRef.current && seq === requestSeqRef.current) {
          setBusy(false);
        }
      }
    },
    [client, t],
  );

  const refreshAll = useCallback(async () => {
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [presetRows, listRows] = await Promise.all([client.presets(controller.signal), client.list(controller.signal)]);
      if (!mountedRef.current || controller.signal.aborted || seq !== requestSeqRef.current) return;
      setPresets(presetRows);
      setSummaries(listRows);
      if (presetRows.length) {
        setPresetId((cur) => (presetRows.some((p) => p.id === cur) ? cur : presetRows[0]!.id));
        const firstPreset = presetRows[0]!;
        setCustomDomain((cur) => (cur === "general" && firstPreset.domain !== "general" ? firstPreset.domain : cur));
      }
      if (listRows.length > 0) {
        const nextBundle = await client.get(listRows[0]!.id, controller.signal);
        if (!mountedRef.current || controller.signal.aborted || seq !== requestSeqRef.current) return;
        setBundle(nextBundle);
      } else {
        setBundle(null);
        setCreating(true);
      }
    } catch (err) {
      if (isAbortError(err)) return;
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Unable to reach plan service");
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
      }
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [client]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const clampScoreValue = (raw: string | undefined, fallback: number) => {
    const parsed = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
    const base = Number.isFinite(parsed) ? parsed : fallback;
    return Math.max(0, Math.min(1_000_000, base));
  };

  useEffect(() => {
    if (!bundle) {
      lastReplanPlanIdRef.current = null;
      setScoreDrafts({});
      return;
    }
    const switchedPlan = lastReplanPlanIdRef.current !== bundle.plan.id;
    if (switchedPlan) {
      setScoreDrafts({});
    }
    const needTargetDate =
      bundle.drift.status === "deadline_passed"
      || bundle.drift.recommendedTrigger === "deadline_missed";
    if (!needTargetDate) {
      lastReplanPlanIdRef.current = bundle.plan.id;
      setReplanTargetDate("");
      return;
    }
    lastReplanPlanIdRef.current = bundle.plan.id;
    setReplanTargetDate((current) => (switchedPlan || !current ? localIsoDayPlus(14) : current));
  }, [bundle]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newTitle.trim() || !newNorthStar.trim()) return;
    const seq = ++requestSeqRef.current;
    setBusy(true);
    setError(null);
    try {
      const created = await client.create({
        requestId: makeRequestId("create"),
        presetId,
        domain: customDomain.trim() || "general",
        title: newTitle.trim(),
        northStar: newNorthStar.trim(),
        ...(newTargetDate ? { targetDate: newTargetDate } : {}),
        constraints: {
          weeklyHours: newWeeklyHours,
          bufferRatio: 0.2,
          maxTodayActions: 3,
        },
      });
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setBundle(created);
      const nextSummaries = await client.list();
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setSummaries(nextSummaries);
      setCreating(false);
      setNewTitle("");
      setNewNorthStar("");
      setView("short");
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : t("创建规划失败", "Failed to create plan"));
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setBusy(false);
      }
    }
  };

  const runCommand = async (cmd: Parameters<AgentPlanClient["command"]>[1]): Promise<boolean> => {
    if (!bundle) return false;
    const planId = bundle.plan.id;
    const seq = ++requestSeqRef.current;
    setBusy(true);
    setError(null);
    try {
      const next = await client.command(planId, cmd);
      if (!mountedRef.current || seq !== requestSeqRef.current) return false;
      setBundle(next);
      const nextSummaries = await client.list();
      if (!mountedRef.current || seq !== requestSeqRef.current) return false;
      setSummaries(nextSummaries);
      return true;
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return false;
      setError(err instanceof Error ? err.message : t("操作执行失败", "Command failed"));
      return false;
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setBusy(false);
      }
    }
  };

  const handleAddAction = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!bundle || !actTitle.trim()) return;
    const activeMs =
      bundle.plan.milestones.find((m) => m.status === "active" || m.status === "at_risk")
      ?? bundle.plan.milestones[0]!;
    const success = await runCommand({
      expectedRevision: bundle.plan.revision,
      requestId: makeRequestId("act"),
      kind: "add_action",
      milestoneId: activeMs.id,
      priority: "P1_CRITICAL_PATH",
      title: actTitle.trim(),
      estimatedMinutes: Math.max(5, Math.min(240, Number(actMinutes) || 30)),
      doneCriteria: actCriteria.trim() || t("完成并记录客观输出", "Complete with verifiable output"),
      promoteToToday: actPromoteToday,
    });
    if (success) {
      setAddingAction(false);
      setActTitle("");
      setActCriteria("");
    }
  };

  if (loading) {
    return (
      <div className="ap-planner">
        <p className="ap-muted" role="status">{t("正在读取双层规划引擎…", "Loading Dual-Horizon Planner…")}</p>
      </div>
    );
  }

  const todayActions: ShortTermAction[] = bundle
    ? bundle.sprint.actions.filter((a) => bundle.sprint.todayFocusIds.includes(a.id) && a.status !== "done")
    : [];
  const otherOpenActions: ShortTermAction[] = bundle
    ? bundle.sprint.actions.filter((a) => !bundle.sprint.todayFocusIds.includes(a.id) && a.status !== "dropped")
    : [];
  const capacityPct = bundle
    ? Math.min(140, Math.round((bundle.sprint.plannedMinutes / Math.max(1, bundle.sprint.capacityMinutes)) * 100))
    : 0;
  const needsDeadlineDate =
    bundle?.drift.status === "deadline_passed"
    || bundle?.drift.recommendedTrigger === "deadline_missed";

  return (
    <div className="ap-planner">
      <div className="ap-planner-bar">
        <div className="ap-planner-controls">
          <Compass size={16} aria-hidden="true" />
          <strong>{t("双层规划引擎", "Dual-Horizon Planner")}</strong>
          {summaries.length > 0 && (
            <select
              className="ap-planner-select"
              aria-label={t("选择规划项目", "Select plan")}
              value={bundle?.plan.id ?? ""}
              onChange={(e) => void loadPlan(e.target.value)}
            >
              {summaries.map((item) => (
                <option key={item.id} value={item.id}>
                  [{item.domain}] {item.title}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="ap-planner-btn"
            onClick={() => setCreating((v) => !v)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{creating ? t("收起新建", "Close") : t("新建规划", "New Plan")}</span>
          </button>
        </div>

        {bundle && (
          <div className="ap-planner-controls">
            <span className="ap-drift-pill" data-status={bundle.drift.status}>
              {bundle.drift.status === "on_track" ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
              <span>{t(...DRIFT_LABELS[bundle.drift.status])}</span>
            </span>
            <div className="ap-subtabs" role="tablist" aria-label={t("规划视界", "Planning horizon")}>
              <button
                type="button"
                role="tab"
                className="ap-subtab"
                aria-selected={view === "short"}
                onClick={() => setView("short")}
              >
                {t("本周冲刺 & 今日", "Sprint & Today")}
              </button>
              <button
                type="button"
                role="tab"
                className="ap-subtab"
                aria-selected={view === "long"}
                onClick={() => setView("long")}
              >
                {t("长期路线图", "Long-Term Roadmap")}
              </button>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="ap-card" role="alert">
          <p className="ap-muted">{error}</p>
        </div>
      )}

      {creating && (
        <form className="ap-card" onSubmit={(e) => void handleCreate(e)}>
          <div className="ap-card-head">
            <h3>{t("创建双层规划", "New Plan")}</h3>
          </div>
          <div className="ap-form-grid">
            <label className="ap-field">
              <span>{t("模板预设", "Starter Preset")}</span>
              <select
                className="ap-planner-select"
                value={presetId}
                onChange={(e) => {
                  const id = e.target.value;
                  setPresetId(id);
                  const found = presets.find((p) => p.id === id);
                  if (found) {
                    setCustomDomain(found.domain);
                    setNewWeeklyHours(found.defaultWeeklyHours);
                  }
                }}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {t(p.name, p.nameEn)}
                  </option>
                ))}
              </select>
            </label>
            <label className="ap-field">
              <span>{t("领域标签（可自由填写）", "Domain Tag")}</span>
              <input
                className="ap-planner-input"
                value={customDomain}
                onChange={(e) => setCustomDomain(e.target.value)}
                placeholder="general / learning / project / fitness..."
              />
            </label>
            <label className="ap-field">
              <span>{t("每周投入工时 (h)", "Weekly Hours")}</span>
              <input
                type="number"
                min={1}
                max={80}
                className="ap-planner-input"
                value={newWeeklyHours}
                onChange={(e) => setNewWeeklyHours(Number(e.target.value) || 10)}
              />
            </label>
            <label className="ap-field">
              <span>{t("目标日期（可选）", "Target Date (optional)")}</span>
              <input
                type="date"
                className="ap-planner-input"
                value={newTargetDate}
                onChange={(e) => setNewTargetDate(e.target.value)}
              />
            </label>
          </div>
          <label className="ap-field">
            <span>{t("规划标题", "Plan Title")}</span>
            <input
              className="ap-planner-input"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder={t("例：8 周 Rust 系统能力跃迁 / Q1 核心产品交付", "e.g. 8-Week Systems Mastery / Q1 Release")}
            />
          </label>
          <label className="ap-field">
            <span>{t("北极星目标", "North Star")}</span>
            <textarea
              className="ap-planner-textarea"
              required
              value={newNorthStar}
              onChange={(e) => setNewNorthStar(e.target.value)}
              placeholder={t("写清可衡量的结果、硬红线或关键交付物…", "Measurable end goal & constraints...")}
            />
          </label>
          <div className="ap-planner-controls">
            <button type="submit" className="ap-planner-btn is-primary" disabled={busy}>
              <Sparkles size={14} aria-hidden="true" />
              <span>{t("生成长期里程碑 + 本周 Sprint", "Generate Roadmap & Sprint")}</span>
            </button>
          </div>
        </form>
      )}

      {bundle && view === "short" && (
        <>
          {bundle.drift.findings.length > 0 && (
            <div className="ap-card">
              <div className="ap-card-head">
                <h4>{t("偏差检测与重排建议", "Drift Findings & Re-plan")}</h4>
                {bundle.drift.recommendedTrigger && (
                  <div className="ap-planner-controls">
                    {needsDeadlineDate && (
                      <input
                        type="date"
                        className="ap-planner-input"
                        aria-label={t("重排后目标日期", "Re-plan target date")}
                        value={replanTargetDate}
                        onChange={(e) => setReplanTargetDate(e.target.value)}
                      />
                    )}
                    <button
                      type="button"
                      className="ap-planner-btn is-sm is-primary"
                      disabled={busy}
                      onClick={() =>
                        void runCommand({
                          expectedRevision: bundle.plan.revision,
                          requestId: makeRequestId("replan"),
                          kind: "apply_replan",
                          trigger: bundle.drift.recommendedTrigger!,
                          summary: bundle.drift.findings[0]?.suggestedAction ?? t("重编本周冲刺", "Recompile sprint"),
                          ...(needsDeadlineDate ? { targetDate: replanTargetDate || localIsoDayPlus(14) } : {}),
                          recompileSprint: true,
                        })
                      }
                    >
                      <RefreshCw size={12} />
                      <span>{t("采纳建议重排", "Apply Re-plan")}</span>
                    </button>
                  </div>
                )}
              </div>
              {bundle.drift.findings.map((f, idx) => (
                <p key={`${f.code}-${idx}`} className="ap-muted">
                  • {f.message} — <strong>{f.suggestedAction}</strong>
                </p>
              ))}
            </div>
          )}

          <div className="ap-card">
            <div className="ap-card-head">
              <div>
                <h3>{t("本周冲刺容量", "Weekly Sprint Capacity")}</h3>
                <p className="ap-muted">
                  {bundle.sprint.weekStart} ~ {bundle.sprint.weekEnd} ·{" "}
                  {t(
                    `已排 ${bundle.sprint.plannedMinutes}m / 安全上限 ${bundle.sprint.capacityMinutes}m（保留 ${Math.round(bundle.plan.constraints.bufferRatio * 100)}% 缓冲）· 已完成 ${bundle.sprint.completedMinutes}m`,
                    `Planned ${bundle.sprint.plannedMinutes}m / Cap ${bundle.sprint.capacityMinutes}m (${Math.round(bundle.plan.constraints.bufferRatio * 100)}% buffer) · Done ${bundle.sprint.completedMinutes}m`,
                  )}
                </p>
              </div>
              <div className="ap-planner-controls">
                <button type="button" className="ap-planner-btn is-sm" disabled={busy} onClick={() => setAddingAction((v) => !v)}>
                  <Plus size={12} />
                  <span>{t("新增动作", "Add Action")}</span>
                </button>
                <button
                  type="button"
                  className="ap-planner-btn is-sm"
                  disabled={busy}
                  onClick={() =>
                    void runCommand({
                      expectedRevision: bundle.plan.revision,
                      requestId: makeRequestId("compile"),
                      kind: "compile_sprint",
                      preserveDone: true,
                    })
                  }
                >
                  <RefreshCw size={12} />
                  <span>{t("重编本周 Sprint", "Recompile Sprint")}</span>
                </button>
              </div>
            </div>
            <div className="ap-progress-track" aria-hidden="true">
              <div
                className={`ap-progress-fill ${capacityPct > 100 ? "is-over" : ""}`}
                style={{ width: `${Math.min(100, capacityPct)}%` }}
              />
            </div>

            {addingAction && (
              <form className="ap-ms-card" onSubmit={(e) => void handleAddAction(e)}>
                <div className="ap-form-grid">
                  <label className="ap-field">
                    <span>{t("动作标题", "Action Title")}</span>
                    <input
                      className="ap-planner-input"
                      required
                      value={actTitle}
                      onChange={(e) => setActTitle(e.target.value)}
                      placeholder={t("例：完成核心模块单元测试并记录报告", "Action title...")}
                    />
                  </label>
                  <label className="ap-field">
                    <span>{t("预估耗时 (分钟)", "Est. Minutes")}</span>
                    <input
                      type="number"
                      min={5}
                      max={240}
                      className="ap-planner-input"
                      value={actMinutes}
                      onChange={(e) => setActMinutes(Number(e.target.value) || 30)}
                    />
                  </label>
                  <label className="ap-field">
                    <span>{t("完成定义", "Done Criteria")}</span>
                    <input
                      className="ap-planner-input"
                      value={actCriteria}
                      onChange={(e) => setActCriteria(e.target.value)}
                      placeholder={t("可验证交付结果", "Verifiable criteria")}
                    />
                  </label>
                </div>
                <div className="ap-planner-controls">
                  <label className="ap-muted">
                    <input
                      type="checkbox"
                      checked={actPromoteToday}
                      onChange={(e) => setActPromoteToday(e.target.checked)}
                    />{" "}
                    {t("优先加入今日聚焦（限 3 项）", "Promote to Today Focus (max 3)")}
                  </label>
                  <button type="submit" className="ap-planner-btn is-sm is-primary" disabled={busy}>
                    {t("写入 Sprint", "Add to Sprint")}
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="ap-card">
            <div className="ap-card-head">
              <h4>
                <CalendarClock size={14} style={{ verticalAlign: "text-bottom", marginRight: 5 }} />
                {t(`今日聚焦（最多 ${bundle.plan.constraints.maxTodayActions} 项）`, `Today Focus (Max ${bundle.plan.constraints.maxTodayActions})`)}
              </h4>
            </div>
            {todayActions.length ? (
              <ul className="ap-action-list">
                {todayActions.map((act) => {
                  const linkedGate = act.exitGateId
                    ? bundle.plan.milestones
                        .find((m) => m.id === act.milestoneId)
                        ?.exitGates.find((g) => g.id === act.exitGateId)
                    : undefined;
                  const isScoreAction = linkedGate?.metricKind === "score";
                  return (
                  <li key={act.id} className="ap-action-item">
                    <div className="ap-action-main">
                      <div className="ap-action-title">
                        <span className="ap-priority-tag" data-p={act.priority}>{act.priority.split("_")[0]}</span>
                        <span>{act.title}</span>
                      </div>
                      <span className="ap-action-meta">
                        {act.estimatedMinutes}m · {act.doneCriteria}
                      </span>
                    </div>
                    <div className="ap-planner-controls">
                      {act.target && onNavigateRoute && (
                        <button
                          type="button"
                          className="ap-planner-btn is-sm"
                          onClick={() => onNavigateRoute(act.target!.route, act.target!.params)}
                        >
                          {act.target.label ?? t("直达执行", "Open")}
                        </button>
                      )}
                      {isScoreAction && linkedGate && (
                        <input
                          type="number"
                          min={0}
                          max={1000000}
                          className="ap-planner-input"
                          aria-label={t("记录得分", "Score value")}
                          style={{ width: 84 }}
                          value={scoreDrafts[linkedGate.id] ?? String(linkedGate.targetValue)}
                          onChange={(e) =>
                            setScoreDrafts((current) => ({
                              ...current,
                              [linkedGate.id]: e.target.value,
                            }))
                          }
                        />
                      )}
                      <button
                        type="button"
                        className="ap-planner-btn is-sm is-primary"
                        disabled={busy}
                        onClick={() => {
                          if (act.exitGateId) {
                            const scoreValue = isScoreAction && linkedGate
                              ? clampScoreValue(scoreDrafts[linkedGate.id], linkedGate.targetValue)
                              : undefined;
                            void runCommand({
                              expectedRevision: bundle.plan.revision,
                              requestId: makeRequestId("done_ev"),
                              kind: "record_evidence",
                              milestoneId: act.milestoneId,
                              exitGateId: act.exitGateId,
                              sourceKind: "sprint_action",
                              label: scoreValue !== undefined ? `${act.title} → ${scoreValue}` : act.title,
                              ...(scoreValue !== undefined ? { scoreValue } : { valueDelta: 1 }),
                              completeActionId: act.id,
                            });
                          } else {
                            void runCommand({
                              expectedRevision: bundle.plan.revision,
                              requestId: makeRequestId("done"),
                              kind: "update_action_status",
                              actionId: act.id,
                              status: "done",
                            });
                          }
                        }}
                      >
                        <CheckCircle2 size={12} />
                        <span>{act.exitGateId ? t("完成并留证", "Complete & Log") : t("标记完成", "Mark Done")}</span>
                      </button>
                      <button
                        type="button"
                        className="ap-planner-btn is-sm"
                        disabled={busy}
                        onClick={() =>
                          void runCommand({
                            expectedRevision: bundle.plan.revision,
                            requestId: makeRequestId("split"),
                            kind: "rollover_action",
                            actionId: act.id,
                            mode: "split_smaller",
                          })
                        }
                      >
                        <Split size={12} />
                        <span>{t("拆半/顺延", "Split")}</span>
                      </button>
                    </div>
                  </li>
                  );
                })}
              </ul>
            ) : (
              <p className="ap-muted">{t("今日聚焦槽位已清空，可从下方本周池置顶或重编 Sprint。", "Today slots clear.")}</p>
            )}
          </div>

          <div className="ap-card">
            <div className="ap-card-head">
              <h4>{t("本周动作池", "Sprint Queue")}</h4>
            </div>
            {otherOpenActions.length ? (
              <ul className="ap-action-list">
                {otherOpenActions.map((act) => (
                  <li key={act.id} className="ap-action-item">
                    <div className="ap-action-main">
                      <div className="ap-action-title">
                        <span className="ap-priority-tag" data-p={act.priority}>{act.priority.split("_")[0]}</span>
                        <span>{act.title}</span>
                      </div>
                      <span className="ap-action-meta">
                        {act.estimatedMinutes}m · {t(...ACTION_STATUS_LABELS[act.status])} · {act.doneCriteria}
                      </span>
                    </div>
                    <div className="ap-planner-controls">
                      {act.status !== "done" && (
                        <button
                          type="button"
                          className="ap-planner-btn is-sm"
                          disabled={busy || bundle.sprint.todayFocusIds.length >= bundle.plan.constraints.maxTodayActions}
                          onClick={() =>
                            void runCommand({
                              expectedRevision: bundle.plan.revision,
                              requestId: makeRequestId("promote"),
                              kind: "update_action_status",
                              actionId: act.id,
                              status: "today",
                            })
                          }
                        >
                          {t("置顶今日", "Pin Today")}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ap-muted">{t("暂无更多本周队列动作。", "No remaining queued actions.")}</p>
            )}
          </div>
        </>
      )}

      {bundle && view === "long" && (
        <div className="ap-card">
          <div className="ap-card-head">
            <div>
              <h3>{bundle.plan.title} · v{bundle.plan.revision}</h3>
              <p className="ap-muted">
                {t("北极星：", "North Star: ")} {bundle.plan.northStar}
                {bundle.plan.targetDate ? ` · ${t("目标日", "Target")}: ${bundle.plan.targetDate}` : ""}
              </p>
            </div>
          </div>

          <div className="ap-grid-milestones">
            {bundle.plan.milestones.map((ms) => (
              <div key={ms.id} className="ap-ms-card" data-status={ms.status}>
                <div className="ap-card-head">
                  <strong>{ms.title}</strong>
                  <span className="ap-priority-tag">{ms.horizonWindow} · {t(...MILESTONE_STATUS_LABELS[ms.status])}</span>
                </div>
                {ms.description && <p className="ap-muted">{ms.description}</p>}
                {ms.exitGates.map((gate) => {
                  const pct = Math.min(100, Math.round((gate.currentValue / Math.max(1, gate.targetValue)) * 100));
                  const done = gate.currentValue >= gate.targetValue;
                  return (
                    <div key={gate.id} className="ap-gate-row">
                      <div className="ap-gate-top">
                        <span>{gate.label}</span>
                        <strong>
                          {gate.currentValue}/{gate.targetValue}
                          {gate.unit ?? ""}
                        </strong>
                      </div>
                      <div className="ap-progress-track" aria-hidden="true">
                        <div className={`ap-progress-fill ${done ? "is-done" : ""}`} style={{ width: `${pct}%` }} />
                      </div>
                      <div className="ap-planner-controls">
                        <span className="ap-muted">{t(`已绑实证 ${gate.evidenceRefs.length} 条`, `${gate.evidenceRefs.length} evidence`)}</span>
                        {!done && (
                          gate.metricKind === "score" ? (
                            <>
                              <input
                                type="number"
                                min={0}
                                max={1000000}
                                className="ap-planner-input"
                                style={{ width: 92 }}
                                value={scoreDrafts[gate.id] ?? String(gate.targetValue)}
                                onChange={(e) =>
                                  setScoreDrafts((current) => ({
                                    ...current,
                                    [gate.id]: e.target.value,
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="ap-planner-btn is-sm"
                                disabled={busy}
                                onClick={() => {
                                  const scoreValue = clampScoreValue(scoreDrafts[gate.id], gate.targetValue);
                                  void runCommand({
                                    expectedRevision: bundle.plan.revision,
                                    requestId: makeRequestId("ev_score"),
                                    kind: "record_evidence",
                                    milestoneId: ms.id,
                                    exitGateId: gate.id,
                                    sourceKind: "manual_verified",
                                    label: `${gate.label} → ${scoreValue}`,
                                    scoreValue,
                                  });
                                }}
                              >
                                {t("记录分数", "Log Score")}
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="ap-planner-btn is-sm"
                              disabled={busy}
                              onClick={() =>
                                void runCommand({
                                  expectedRevision: bundle.plan.revision,
                                  requestId: makeRequestId("ev"),
                                  kind: "record_evidence",
                                  milestoneId: ms.id,
                                  exitGateId: gate.id,
                                  sourceKind: "manual_verified",
                                  label: `${gate.label} +1`,
                                  valueDelta: 1,
                                })
                              }
                            >
                              +1 {t("记录实证", "Log Evidence")}
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
