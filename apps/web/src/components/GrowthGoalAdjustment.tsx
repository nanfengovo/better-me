/** @jsxRuntime automatic */
import { useRef, useState } from "react";
import { Check, SlidersHorizontal } from "lucide-react";
import {
  AdaptiveBlockSchema, type AgentPlanBundle, type AgentPlanCommand, type GrowthFeedback, type PlanGate,
} from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { localDay, openReview, recommendGrowth } from "./GrowthRecommendation";

type Adjustment = Extract<AgentPlanCommand, { kind: "adjust_growth" }>;
type Props = {
  bundle: AgentPlanBundle;
  gate: PlanGate;
  milestoneId: string;
  next: string;
  busy: boolean;
  proposal?: { next: string; target: number; hash: string };
  onEditing: (editing: boolean) => void;
  onInspect: () => Promise<AgentPlanBundle | undefined>;
  onApply: (cmd: Adjustment) => Promise<boolean>;
};
type Snapshot = Pick<Props, "bundle" | "gate" | "milestoneId" | "next" | "proposal">;

export function GrowthGoalAdjustment(props: Props) {
  const { t } = useUiPreferences();
  const { bundle, gate, next, proposal, busy } = props;
  const [editing, setEditing] = useState<Snapshot>();
  function edit(open: boolean) {
    props.onEditing(open);
    setEditing(open ? { bundle, gate, next, proposal, milestoneId: props.milestoneId } : undefined);
  }
  const advice = recommendGrowth(bundle, gate, next, t);
  const entries = bundle.plan.replanLog.filter(entry => entry.growth);
  return <div className="bm-goal-row bm-goal-advice">
    {!editing ? <>
      <div className="bm-goal-row">
        <strong>{t("建议", "Suggested")} · {advice.reviewDate} · {advice.reviewMinutes} min</strong>
        <span>{advice.reason}</span>
      </div>
      <span className="bm-goal-row">{proposal?.next ?? advice.strategy}</span>
      <button type="button" disabled={busy} onClick={() => edit(true)}>
        <SlidersHorizontal size={13} />{proposal ? t("查看 Agent 建议", "Review Agent proposal") : t("调整下一步", "Adjust next step")}
      </button>
      {entries.length > 0 && <details className="bm-goal-history">
        <summary>{t("调整历史", "Adjustment history")} · {entries.length}</summary>
        {[...entries].reverse().map(entry => <div key={entry.revision}>
          <strong>{localDay(new Date(entry.at))} · {entry.summary}</strong>
          {entry.changes.map((change, i) => <div key={i}>{change}</div>)}
        </div>)}
      </details>}
    </> : <Editor {...props} {...editing} current={bundle} onCancel={() => edit(false)} />}
  </div>;
}

function Editor({ bundle, gate, milestoneId, next, busy, proposal, onApply, onInspect, onCancel, current }:
  Props & { onCancel: () => void; current: AgentPlanBundle }) {
  const { t } = useUiPreferences();
  const [feedback, setFeedback] = useState<GrowthFeedback>();
  const [time, setTime] = useState<string>();
  const [customStep, setCustomStep] = useState<string>();
  const [date, setDate] = useState<string>();
  const [minutes, setMinutes] = useState<string>();
  const [target, setTarget] = useState(String(Math.max(gate.targetValue, proposal?.target ?? 0)));
  const [pending, setPending] = useState<Adjustment>();
  const [checked, setChecked] = useState(false);
  const submitting = useRef(false);
  const changed = current.plan.revision !== bundle.plan.revision;
  const advice = recommendGrowth(bundle, gate, next, t, feedback, time ? +time : undefined);
  const review = openReview(bundle);
  const step = customStep ?? proposal?.next ?? advice.next;
  const reviewDate = date ?? advice.reviewDate;
  const reviewMinutes = minutes ?? String(advice.reviewMinutes);
  const preferred = time ?? String(advice.preferredMinutes);
  const validMinutes = (text: string) => Number.isInteger(+text) && +text >= 5 && +text <= 240;
  const valid = validMinutes(preferred) && validMinutes(reviewMinutes) && reviewDate >= localDay()
    && +target >= gate.targetValue && AdaptiveBlockSchema.safeParse({
      type: "goal", title: bundle.plan.title, objective: bundle.plan.northStar, next: step, target: +target,
    }).success;

  async function apply() {
    if (!valid || busy || changed || submitting.current || (pending && !checked)) return;
    const command: Adjustment = {
      kind: "adjust_growth", milestoneId, exitGateId: gate.id, expectedRevision: bundle.plan.revision,
      requestId: pending?.requestId ?? "adjust-" + crypto.randomUUID(), next: step.trim(), target: +target, reviewDate,
      preferredMinutes: +preferred, reviewMinutes: +reviewMinutes, feedback: advice.feedback,
      source: customStep !== undefined ? "custom" : proposal ? "agent" : "local",
      ...(proposal ? { proposalHash: proposal.hash } : {}),
    };
    if (pending && JSON.stringify(command) !== JSON.stringify(pending)) command.requestId = "adjust-" + crypto.randomUUID();
    setPending(command);
    setChecked(false);
    submitting.current = true;
    try {
      if (await onApply(command)) onCancel();
    } finally {
      submitting.current = false;
    }
  }

  async function inspect() {
    if (!pending || busy) return;
    const latest = await onInspect();
    if (!latest) return;
    if (latest.plan.replanLog.some(entry => entry.growth?.requestId === pending.requestId)) onCancel();
    else setChecked(latest.plan.revision === pending.expectedRevision);
  }

  const locked = !!pending && !checked;
  return <fieldset disabled={busy} className="bm-goal-row bm-goal-editor">
    <legend>{proposal ? t("核对 Agent 建议", "Review Agent proposal") : t("调整下一步", "Adjust next step")}</legend>
    <label>{t("这次感受", "Difficulty")}
      <select disabled={locked} aria-label={t("这次感受", "Difficulty")} value={advice.feedback}
        onChange={e => setFeedback(e.currentTarget.value as GrowthFeedback)}>
        <option value="unspecified">{t("暂不评价", "Skip")}</option>
        <option value="hard">{t("有点难", "Hard")}</option>
        <option value="steady">{t("刚刚好", "Just right")}</option>
        <option value="easy">{t("很轻松", "Easy")}</option>
      </select>
    </label>
    <label>{t("单次可用分钟", "Minutes available")}
      <input disabled={locked} aria-label={t("单次可用分钟", "Minutes available")} type="number" min={5} max={240} value={preferred}
        onChange={e => setTime(e.currentTarget.value)} />
    </label>
    <label>{t("累计目标", "Total target")}
      <input disabled={locked} aria-label={t("累计目标", "Total target")} type="number" min={gate.targetValue} max={365}
        value={target} onChange={e => setTarget(e.currentTarget.value)} />
    </label>
    <label className="bm-goal-row">{t("调整后的下一步", "Proposed next step")}
      <textarea disabled={locked} aria-label={t("调整后的下一步", "Proposed next step")} rows={3} maxLength={240} value={step}
        onChange={e => setCustomStep(e.currentTarget.value)} />
    </label>
    <span className="bm-goal-row">{advice.reason}</span>
    <label>{t("建议复习日", "Review on")}
      <input disabled={locked} aria-label={t("建议复习日", "Review on")} type="date" min={localDay()} value={reviewDate}
        onChange={e => setDate(e.currentTarget.value)} />
    </label>
    <label>{t("复习分钟", "Review minutes")}
      <input disabled={locked} aria-label={t("复习分钟", "Review minutes")} type="number" min={5} max={240} value={reviewMinutes}
        onChange={e => setMinutes(e.currentTarget.value)} />
    </label>
    <span className="bm-goal-row">{review
      ? t("替换原复习安排", "Replace existing review") + " · " + review.dueDate + " · " + review.estimatedMinutes + " min"
      : t("在此目标下新增一次复习。", "Add one review under this goal.")}</span>
    {+reviewMinutes + (+target > gate.currentValue ? +preferred : 0) > advice.available &&
      <span className="bm-goal-row" role="status">{t("超过本周可用时间", "Over this week’s allowance")} · {advice.available} min</span>}
    {!valid && <span role="status">{t("请检查步骤、日期、分钟数和累计目标。", "Check the step, date, durations and total target.")}</span>}
    {changed ? <span className="bm-goal-row" role="alert">
      {t("计划已变化，请核对上方最新进度与本次编辑内容。未覆盖新版本。", "The plan changed. Compare your edits with the current goal above. No changes were overwritten.")}
    </span> : pending && !checked ? <>
      <span role="alert">{t("调整结果未确认，编辑内容已保留。", "Update unconfirmed. Your edits are preserved.")}</span>
      <button type="button" disabled={busy} onClick={inspect}>{t("核对调整", "Check update")}</button>
    </> : <>
      {checked && <span role="status">{t("版本未变，可以再次确认。", "The version is unchanged. You can confirm again.")}</span>}
      <button type="button" disabled={!valid || busy} onClick={apply}><Check size={13}/>{t("确认调整", "Confirm adjustment")}</button>
    </>}
    <button type="button" disabled={busy} onClick={onCancel}>{t("取消", "Cancel")}</button>
  </fieldset>;
}
