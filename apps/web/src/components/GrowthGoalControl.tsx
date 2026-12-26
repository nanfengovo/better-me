/** @jsxRuntime automatic */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CalendarPlus, Check, NotebookPen, RefreshCw, Sprout } from "lucide-react";
import {
  AdaptiveBlockSchema, GROWTH_GOAL_DOMAIN as domain, GROWTH_GOAL_METRIC as metric, isGrowthGoalRevision,
  type AdaptiveBlock, type AgentPlanBundle, type AgentPlanCreate, type LongTermPlanSummary,
} from "@better-me/agent-contracts";
import { captureIdentityLease, identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { useUiPreferences } from "../lib/ui-preferences";
import { defaultAgentPlanClient as plans, subscribePlanRevisions } from "../services/agent-plan-client";
import { sha256Json } from "../services/agent-task-transport";
import { GrowthGoalAdjustment } from "./GrowthGoalAdjustment";
import { feedbackSource, goalDraft, localDay as today, openReview } from "./GrowthRecommendation";
import "./GrowthGoalControl.css";

type Goal = Omit<Extract<AdaptiveBlock, { type: "goal" }>, "type">;
type Draft = { onStageDraft?: (text: string) => boolean };
type Suggestion = Goal & { attemptKey: string; sourceRequest?: string };
type DirectoryEntry = Pick<LongTermPlanSummary, "id" | "title" | "northStar" | "reviewDate">;

// Keep model-provided fields separate from authority, owner, request IDs and actions.
function createGoal(goal: Goal, requestId: string, hours: string): AgentPlanCreate {
  return {
    requestId, domain, title: goal.title, northStar: goal.objective,
    ...(hours ? { constraints: { weeklyHours: Number(hours) } } : {}),
    milestones: [{
      title: goal.title, description: goal.next, horizonWindow: "按进度", pillars: [],
      exitGates: [{ metricKind: "count", metricKey: metric, label: goal.next, targetValue: goal.target, unit: "次" }],
    }],
  };
}

export function GrowthGoalControl({ onStageDraft, title, objective, next, target, attemptKey, sourceRequest }: Suggestion & Draft) {
  const goal = AdaptiveBlockSchema.safeParse({ type: "goal", title, objective, next, target });
  if (!goal.success || goal.data.type !== "goal" || typeof attemptKey !== "string" || !attemptKey.trim()) return null;
  return <Goals suggestion={{ ...goal.data, attemptKey, sourceRequest }} onStageDraft={onStageDraft} />;
}

export function GrowthGoalPicker({ onStageDraft }: Draft) {
  return <Goals onStageDraft={onStageDraft} />;
}

type GoalProps = Draft & { suggestion?: Suggestion };
function Goals(props: GoalProps) {
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const { t } = useUiPreferences();
  const [original] = useState(captureIdentityLease);
  if (!original.ownerId || original.signal.aborted) return null;
  const goal = props.suggestion;
  const source = feedbackSource(goal?.sourceRequest);
  if (source === null || (source && (source.title !== goal?.title || source.objective !== goal.objective))) {
    return <span role="alert">{t("无法核对原目标，请从「继续成长」重新选择。", "Could not match the original goal. Select it again in Continue a goal.")}</span>;
  }
  return <Directory key={JSON.stringify([generation, goal?.title, goal?.objective, goal?.next, goal?.target, goal?.attemptKey,
    source])} {...props} source={source} />;
}

function Directory({ suggestion, onStageDraft, source }: GoalProps & { source?: NonNullable<ReturnType<typeof feedbackSource>> }) {
  const { t } = useUiPreferences();
  const [lease] = useState(captureIdentityLease);
  const [open, setOpen] = useState(Boolean(suggestion));
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [selected, setSelected] = useState<string>();
  const [bundle, setBundle] = useState<AgentPlanBundle>();
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState(false);
  const [reload, setReload] = useState(0);
  const [hash, setHash] = useState("");
  const [notice, setNotice] = useState("");
  const [hours, setHours] = useState("");
  const [scheduling, setScheduling] = useState(false);
  const [date, setDate] = useState("");
  const [minutes, setMinutes] = useState("");
  const [editing, setEditing] = useState(false);
  const saving = useRef(false);

  const title = suggestion?.title, objective = suggestion?.objective, attempt = suggestion?.attemptKey;
  const bound = source !== undefined;
  const inspect = useCallback(async () => {
    if (!bundle || saving.current || lease.signal.aborted) return;
    setBusy(true);
    try {
      const current = await plans.get(bundle.plan.id, lease.signal);
      lease.assert();
      if (current.plan.ownerId !== lease.ownerId || current.plan.domain !== domain || current.plan.id !== bundle.plan.id) return;
      setBundle(previous => previous?.plan.id === current.plan.id && previous.plan.revision <= current.plan.revision ? current : previous);
      return current;
    } catch {
      setNotice(t("无法核对最新计划，请稍后再试。", "Could not check the latest plan. Try again later."));
    } finally {
      setBusy(false);
    }
  }, [bundle, lease, t]);
  useEffect(() => subscribePlanRevisions((ownerId, id, revision) => {
    if (lease.signal.aborted || ownerId !== lease.ownerId || saving.current) return;
    if (bundle && (bundle.plan.id !== id || bundle.plan.revision >= revision)) return;
    if (bundle) void inspect();
    else setReload(n => n + 1);
  }), [bundle, lease, inspect]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setFailure(false);
    setNotice("");
    setScheduling(false);
    setBundle(undefined);
    void (async () => {
      const rows = (await plans.list(signal)).filter(row => row.ownerId === lease.ownerId && row.domain === domain);
      const due = (row: DirectoryEntry) => row.reviewDate && row.reviewDate <= today() ? row.reviewDate : "";
      rows.sort((a, b) => (due(a) || "z").localeCompare(due(b) || "z"));
      lease.assert();
      signal.throwIfAborted();
      setEntries(rows);
      if (!open) return;
      const matches = rows.filter(row => row.title === title && row.northStar === objective);
      if (bound && matches.length !== 1) return;
      const match = selected ? rows.find(row => row.id === selected) : attempt ? matches[0] : rows[0];
      if (selected && !match) throw new Error("goal_not_found");
      if (!match) return;
      const [current, id] = await Promise.all([
        plans.get(match.id, signal),
        attempt ? sha256Json([lease.ownerId, match.id, attempt]) : "",
      ]);
      lease.assert();
      signal.throwIfAborted();
      if (current.plan.ownerId !== lease.ownerId || current.plan.domain !== domain) throw new Error("goal_changed");
      setHash(id);
      setBundle(current);
    })().catch(() => {
      if (!signal.aborted) setFailure(true);
    }).finally(() => {
      if (!signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [attempt, title, objective, bound, lease, open, selected, reload]);

  const milestone = bundle?.plan.milestones.find(ms => ms.exitGates.some(g => g.metricKey === metric));
  const gate = milestone?.exitGates.find(g => g.metricKey === metric && g.metricKind === "count");
  const next = milestone?.description ?? gate?.label;
  const saved = gate?.evidenceRefs.some(ref => ref.sourceKind === metric && ref.hash === hash);
  const review = bundle && openReview(bundle);
  const progress = gate && gate.currentValue + "/" + gate.targetValue;
  const complete = gate && gate.currentValue >= gate.targetValue;
  const applied = Boolean(hash && bundle?.plan.replanLog.some(entry => entry.growth?.proposalHash === hash));
  const stale = !applied && source && bundle && (source.revision !== bundle.plan.revision || source.next !== next ||
    source.title !== bundle.plan.title || source.objective !== bundle.plan.northStar ||
    source.target !== gate?.targetValue || source.progress !== progress);
  const proposal = suggestion && bundle && hash && !stale && !applied && !saved &&
    gate && next && progress && isGrowthGoalRevision(source ?? {
      title: bundle.plan.title, objective: bundle.plan.northStar, next, target: gate.targetValue, progress,
    }, suggestion)
    ? { next: suggestion.next, target: suggestion.target, hash } : undefined;

  async function write(run: () => Promise<AgentPlanBundle>, retainEditor = false) {
    if (saving.current || busy || failure || stale) return false;
    saving.current = true;
    setBusy(true);
    setNotice("");
    try {
      lease.assert();
      const nextBundle = await run();
      lease.assert();
      if (nextBundle.plan.ownerId !== lease.ownerId || nextBundle.plan.domain !== domain) throw new Error("goal_changed");
      if (!bundle) {
        setSelected(nextBundle.plan.id);
        setReload(n => n + 1);
      } else {
        setBundle(nextBundle);
        setScheduling(false);
      }
      return true;
    } catch {
      if (!retainEditor) setFailure(true);
      return false;
    } finally {
      setBusy(false);
      saving.current = false;
    }
  }

  function join() {
    if (!suggestion || bundle || bound) return;
    void write(async () => {
      const requestId = await sha256Json([domain, lease.ownerId, suggestion.title, suggestion.objective]);
      lease.assert();
      return plans.create(createGoal(suggestion, requestId, hours));
    });
  }

  function record() {
    if (!attempt || !hash || !bundle || !milestone || !gate || saved || complete) return;
    const action = bundle.sprint.actions.find(a => a.exitGateId === gate.id && a.target?.params?.goal !== bundle.plan.id &&
      (a.status === "in_progress" || a.status === "today" || a.status === "queued"));
    void write(() => plans.command(bundle.plan.id, {
      kind: "record_evidence", expectedRevision: bundle.plan.revision, requestId: "done-" + hash,
      milestoneId: milestone.id, exitGateId: gate.id, hash, valueDelta: 1,
      sourceKind: metric, label: "本人确认完成一次",
      ...(action && gate.currentValue + 1 >= gate.targetValue ? { completeActionId: action.id } : {}),
    }));
  }

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today();
  const canSchedule = validDate && Number.isInteger(+minutes) && +minutes >= 5 && +minutes <= 240;
  function schedule() {
    if (!bundle || !milestone || !next || !canSchedule || review) return;
    void write(() => plans.command(bundle.plan.id, {
      kind: "add_action", expectedRevision: bundle.plan.revision, requestId: "review-" + date + "-" + bundle.plan.revision,
      milestoneId: milestone.id, title: "复习 · " + bundle.plan.title, doneCriteria: next,
      estimatedMinutes: +minutes, dueDate: date, priority: "P2_GAP_FIX", promoteToToday: false,
      target: { kind: "workspace", route: "/growth", label: "查看成长计划", params: { tab: "planner", goal: bundle.plan.id } },
    }));
  }

  function stage() {
    if (!bundle || !gate || !next || lease.signal.aborted) return;
    const prompt = goalDraft(bundle, gate, next, t);
    if (!prompt) {
      setNotice(t("计划内容过长，请先精简下一步。", "Shorten the next step before drafting."));
      return;
    }
    setNotice(onStageDraft?.(prompt) ? t("已放入草稿，检查后再发送。", "Draft ready for your review.")
      : t("未写入，请先检查输入框。", "Check the composer before adding a draft."));
  }

  if (!suggestion && !entries.length) return null;
  if (bound && !editing && !busy && !failure && (!bundle || bundle.plan.title !== title || bundle.plan.northStar !== objective)) {
    return <span role="alert">{t("无法核对原目标，请从「继续成长」重新选择。", "Could not match the original goal. Select it again in Continue a goal.")}</span>;
  }
  const capacityValid = !hours || (Number.isInteger(+hours) && +hours >= 1 && +hours <= 80);
  return <section className="bm-growth-goal" aria-label={t("成长计划", "Growth goal")} aria-busy={busy}>
    {!suggestion && <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} disabled={busy || editing}>
      <Sprout size={14} />{t("继续成长", "Continue a goal")}
      {entries[0]?.reviewDate && entries[0].reviewDate <= today() && <> · {t("复习到期", "Review due")} · {entries[0].title}</>}
    </button>}
    {open && <>
      {!bound && entries.length > 0 && <select aria-label={t("选择成长目标", "Select a goal")} value={bundle?.plan.id ?? selected ?? ""}
        disabled={busy || editing} onChange={e => { setSelected(e.currentTarget.value || undefined); setBundle(undefined); setBusy(true); }}>
        {suggestion && !entries.some(row => row.title === title && row.northStar === objective)
          && <option value="">{t("本次建议", "Suggested goal")}</option>}
        {entries.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
      </select>}
      {failure || (bundle && !gate) ? <>
        <span role="alert">{t("成长进度未确认，请刷新后核对。", "Progress unconfirmed. Refresh to check.")}</span>
        <button type="button" onClick={() => setReload(n => n + 1)} disabled={busy}>
          <RefreshCw size={13} />{t("刷新进度", "Refresh progress")}
        </button>
      </> : bundle && gate ? <>
        <strong><Sprout size={15} />{bundle.plan.title} · {progress}</strong>
        <span className="bm-goal-row">{bundle.plan.northStar}</span>
        <span className="bm-goal-row">{t("下一步", "Next")} · {next}</span>
        {stale && <span role="status">{t("计划已变化，请按最新进度重新起草。", "This plan has changed. Draft from the latest progress.")}</span>}
        {applied && <span role="status"><Check size={13}/>{t("已采纳本次调整", "This proposal was applied")}</span>}
        {saved && <span><Check size={13} />{t("本次已记录", "Already logged")}</span>}
        {attempt && !saved && !complete && !stale && !editing && <button type="button" disabled={busy} onClick={record}>
          <Check size={13} />{t("记录完成一次", "Log one completion")}
        </button>}
        {complete && <span>{t("已达到计划次数", "Target count reached")}</span>}
        {review ? <span>{t("已安排", "Scheduled")} · {review.dueDate} · {review.estimatedMinutes} min</span>
          : !scheduling && !stale && !editing && <button type="button" disabled={busy} onClick={() => setScheduling(true)}>
            <CalendarPlus size={13} />{t("安排复习", "Schedule review")}
          </button>}
        {scheduling && <div className="bm-goal-row">
          <label>{t("复习日", "Review date")}<input type="date" min={today()} value={date} onChange={e => setDate(e.target.value)} /></label>
          <label>{t("分钟", "Minutes")}<input type="number" min={5} max={240} value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
          <button type="button" disabled={busy || !canSchedule} onClick={schedule}>{t("确认安排", "Confirm")}</button>
          <button type="button" disabled={busy} onClick={() => setScheduling(false)}>{t("取消", "Cancel")}</button>
        </div>}
        {!scheduling && (!stale || editing) && milestone && next && <GrowthGoalAdjustment key={bundle.plan.id}
          bundle={bundle} gate={gate} milestoneId={milestone.id} next={next} busy={busy} proposal={proposal}
          onEditing={setEditing} onInspect={inspect} onApply={cmd => write(() => plans.command(bundle.plan.id, cmd), true)} />}
        {!editing && onStageDraft && <button type="button" disabled={busy} onClick={stage}>
          <NotebookPen size={13} />{t("起草继续请求", "Draft next step")}
        </button>}
        {notice && <span role="status">{notice}</span>}
      </> : busy ? <span role="status">{t("读取目标…", "Loading…")}</span> : suggestion && <>
        <strong><Sprout size={15} />{suggestion.title} · {suggestion.target} {t("次", "times")}</strong>
        <span className="bm-goal-row">{suggestion.objective}</span>
        <span className="bm-goal-row">{t("下一步", "Next")} · {suggestion.next}</span>
        <label>{t("每周小时", "Hours/week")}<input type="number" min={1} max={80} value={hours}
          placeholder={t("默认", "Default")} onChange={e => setHours(e.target.value)} /></label>
        <button type="button" disabled={busy || !capacityValid} onClick={join}>{t("加入成长计划", "Add to Growth")}</button>
        <span>{t("只保存上面的计划和确认的进度。", "Only the plan and confirmed progress are saved.")}</span>
      </>}
    </>}
  </section>;
}
