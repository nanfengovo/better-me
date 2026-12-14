import { useLayoutEffect, useRef, useState } from "react";
import { Play, Timer } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { AUTO_START_SECONDS, nextCountdown, readAutoStartPref, writeAutoStartPref, type AutoStartDecision } from "./auto-start-model";
import "./plan-card.css";

export type PlanSummary = {
  goal: string;
  expected: string;
  steps: string[];
  materials: string;
  outbound: string;
};

const reasons = (t: UiTranslator) => ({
  cloud: t("将使用云端模型，需要你确认", "A cloud model will receive the material, so you confirm"),
  questions: t("还有待补充的个人事实，需要你确认", "Some personal facts still need your answer"),
  edited: t("请手动确认选材和补充内容", "Confirm your selection and answers manually"),
  invalid: t("选材或补充还不完整", "The selection or answers are incomplete"),
  empty: t("还没有选材", "Nothing is selected"),
  blocked: t("授权或额度需要先核对", "Check permissions and budget first"),
});

function canCancel(button: HTMLButtonElement | null) {
  if (!button?.isConnected || document.hidden || !document.hasFocus() ||
      button.closest('[hidden], [inert], [aria-hidden="true"]') ||
      button.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) return false;
  // Intersection notifications are asynchronous. Check the live hit target
  // as well, including occlusion by dialogs or a sticky footer on the last tick.
  const { x, y, width, height } = button.getBoundingClientRect();
  return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
}

/** Shows what is about to run. When the plan is low risk it starts by itself after a visible countdown. */
export function PlanCard({ plan, decision, disabled, storage, t, onStart, seconds = AUTO_START_SECONDS }: {
  plan: PlanSummary; decision: AutoStartDecision; disabled: boolean; storage?: Storage;
  t: UiTranslator; onStart: () => void; seconds?: number;
}) {
  const [enabled, setEnabled] = useState(() => readAutoStartPref(storage));
  const [remaining, setRemaining] = useState(seconds);
  const [cancelled, setCancelled] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const [expanded, setExpanded] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const started = useRef(false);
  const start = useRef(onStart);
  useLayoutEffect(() => { start.current = onStart; }, [onStart]);
  const armed = decision.eligible && enabled && !cancelled && !disabled;
  useLayoutEffect(() => {
    if (!armed) { setRemaining(seconds); return; }
    const element = cancelButton.current;
    if (!element || !window.IntersectionObserver) { setCancelled(true); return; }
    let active = true;
    let inView = false;
    const cancel = () => { if (active) { active = false; setCancelled(true); } };
    const checkVisibility = () => { if (!canCancel(element)) cancel(); };
    const viewport = new window.IntersectionObserver(entries => {
      for (const entry of entries) {
        inView = entry.isIntersecting && entry.intersectionRatio >= 0.99;
        if (!inView) cancel();
      }
    }, { threshold: 0.99 });
    viewport.observe(element);
    checkVisibility();
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", checkVisibility);
    const observer = new window.MutationObserver(checkVisibility);
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      observer.observe(node, { attributes: true, attributeFilter: ["hidden", "inert", "aria-hidden", "style", "class"] });
    }
    const timer = window.setInterval(() => {
      if (!active || !inView || paused || started.current) return;
      if (!canCancel(element)) { cancel(); return; }
      setRemaining(value => nextCountdown(value, false));
    }, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
      observer.disconnect();
      viewport.disconnect();
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", checkVisibility);
    };
  }, [armed, paused, seconds]);
  useLayoutEffect(() => {
    if (!armed || paused || remaining !== 0 || started.current) return;
    if (!canCancel(cancelButton.current)) {
      setCancelled(true);
      return;
    }
    started.current = true;
    start.current();
  }, [armed, paused, remaining]);
  const steps = expanded ? plan.steps : plan.steps.slice(0, 3);
  return <section className="plan-card" aria-label={t("本次计划", "Plan")}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={() => setFocused(false)}>
    <header><b>{t("计划", "Plan")}</b><span>{plan.goal}</span></header>
    <p className="plan-expected">{plan.expected}</p>
    <ol>{steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
    {plan.steps.length > 3 && <button type="button" className="plan-link" onClick={() => setExpanded(!expanded)}>
      {expanded ? t("收起", "Show less") : t(`还有 ${plan.steps.length - 3} 步`, `${plan.steps.length - 3} more`)}</button>}
    <dl><div><dt>{t("材料", "Material")}</dt><dd>{plan.materials}</dd></div><div><dt>{t("外发", "Sent out")}</dt><dd>{plan.outbound}</dd></div></dl>
    <footer>
      {decision.eligible
        ? enabled && !cancelled
          ? <span className="plan-count" data-paused={paused}><Timer size={12}/>{paused ? t("已暂停倒计时", "Countdown paused") : t(`${remaining} 秒后自动开始`, `Starts in ${remaining}s`)}
            <button ref={cancelButton} type="button" className="plan-link" onClick={() => setCancelled(true)}>{t("取消", "Cancel")}</button></span>
          : <span className="plan-count">{t("已取消自动开始", "Auto-start is off")}
            {enabled && <button type="button" className="plan-link" onClick={() => { started.current = false; setRemaining(seconds); setCancelled(false); }}>{t("恢复", "Resume")}</button>}</span>
        : <span className="plan-count plan-manual">{reasons(t)[decision.reason]}</span>}
      <label className="plan-pref"><input type="checkbox" checked={enabled}
        onChange={event => { setEnabled(event.target.checked); writeAutoStartPref(storage, event.target.checked); }}/>{t("低风险计划自动开始", "Auto-start low-risk plans")}</label>
      <button type="button" className="plan-start" disabled={disabled} onClick={() => { started.current = true; onStart(); }}><Play size={12}/>{t("开始", "Start")}</button>
    </footer>
  </section>;
}
