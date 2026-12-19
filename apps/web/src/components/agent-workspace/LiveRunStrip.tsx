import { useState } from "react";
import { Check, ChevronDown, CircleAlert, CornerDownRight, Layers, LoaderCircle, MessageCircleQuestion, RotateCcw, Sparkles } from "lucide-react";
import type { CareerTaskEvent } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { eventTitle } from "../agent-inspector/event-title";
import { formatTime } from "../agent-inspector/trace-model";
import { stripCells, stripSteps, summarizeRun, windowUsage, type StripStep } from "./live-run-model";
import "./live-run-strip.css";

type Props = {
  events: readonly CareerTaskEvent[];
  running: boolean;
  failedRun?: boolean;
  elapsedMs: number;
  modelCalls: number;
  maxModelCalls?: number;
  t: UiTranslator;
  onOpen: (sequence: number) => void;
  /** Rows shown while running. Finished runs show a one-line summary until expanded. */
  limit?: number;
  /** The host panel is already expanded, so finished runs list their steps too. */
  expanded?: boolean;
};

function StepIcon({ step }: { step: StripStep }) {
  if (step.state === "running") return <LoaderCircle size={12} className="lrs-spin"/>;
  if (step.state === "failed") return <CircleAlert size={12}/>;
  if (step.state === "waiting") return <MessageCircleQuestion size={12}/>;
  if (step.kind === "memory") return <Sparkles size={12}/>;
  if (step.kind === "compaction") return <Layers size={12}/>;
  if (step.kind === "retry") return <RotateCcw size={12}/>;
  return <Check size={11}/>;
}

export function LiveRunStrip({ events, running, failedRun, elapsedMs, modelCalls, maxModelCalls, t, onOpen, limit = 6, expanded = false }: Props) {
  const [open, setOpen] = useState(false);
  const cells = stripCells(events);
  const steps = stripSteps(events, running, !!failedRun);
  const current = [...steps].reverse().find(step => step.state === "running" || step.state === "waiting");
  const attention = steps.some(step => step.state === "failed" || step.state === "waiting");
  const summary = summarizeRun(events);
  const usage = windowUsage(events);
  // Finished runs fold to one line. Running, failed or waiting runs stay readable.
  const collapsed = !running && !attention && !open && !expanded;
  const shown = running || open || attention || expanded ? steps.slice(open ? 0 : -limit) : [];
  return <div className="lrs" data-running={running} data-collapsed={collapsed}>
    <button type="button" className="lrs-head" aria-expanded={!collapsed} onClick={() => setOpen(!open)}>
      <span className="lrs-dot" data-state={current?.state ?? (failedRun ? "failed" : "done")}/>
      <b>{running && current
        ? t(`正在${eventTitle(current.event, t)}`, `Working · ${eventTitle(current.event, t)}`)
        : failedRun ? t("执行未完成", "Run incomplete")
        : attention ? t("等待你处理", "Waiting for you")
        : t(`已完成 · ${summary.steps} 步${summary.changes ? ` · 改动 ${summary.changes} 处` : ""}`, `Done · ${summary.steps} steps${summary.changes ? ` · ${summary.changes} changes` : ""}`)}</b>
      <span className="lrs-meta">
        {formatTime(elapsedMs)}
        {maxModelCalls ? ` · ${t("模型", "Model")} ${modelCalls}/${maxModelCalls}` : ""}
        {usage ? ` · ${usage.used.toLocaleString()}/${usage.window.toLocaleString()} tok${usage.estimated ? "≈" : ""}` : ""}
      </span>
      <ChevronDown size={13} className="lrs-chevron"/>
    </button>
    <div className="lrs-cells" role="img" aria-label={t(`${cells.length} 个执行事件`, `${cells.length} events`)}>
      {cells.slice(-64).map(cell => <button key={cell.sequence} type="button" className="lrs-cell" tabIndex={-1}
        data-lane={cell.lane} data-failed={cell.failed} aria-label={`#${cell.sequence}`} onClick={() => onOpen(cell.sequence)}/>)}
    </div>
    {shown.length > 0 && <ol className="lrs-steps">
      {shown.map(step => {
        const title = eventTitle(step.event, t);
        const foldedTurns = step.event.trace?.context?.budget?.foldedTurns;
        const compaction = step.event.trace?.compaction;
        return <li key={`${step.sequence}-${step.kind}`} data-state={step.state} data-kind={step.kind}>
          <button type="button" onClick={() => onOpen(step.sequence)}>
            <span className="lrs-mark"><StepIcon step={step}/></span>
            <span className="lrs-body">
              <span className="lrs-title">{title}
                {step.attempt > 1 && <em>{t(`第 ${step.attempt} 次`, `Attempt ${step.attempt}`)}</em>}</span>
              {step.event.trace?.memory && <span className="lrs-sub">
                {t(`◎ 召回 ${step.event.trace.memory.recalled} 条记忆`, `◎ Recalled ${step.event.trace.memory.recalled} memories`)}
                {step.event.trace.memory.omitted > 0 && t(` · 溢出 ${step.event.trace.memory.omitted}`, ` · ${step.event.trace.memory.omitted} omitted`)}</span>}
              {!!foldedTurns && <span className="lrs-sub">{t(`⊟ 折叠 ${foldedTurns} 轮较早对话`, `⊟ Folded ${foldedTurns} earlier turns`)}</span>}
              {compaction && compaction.beforeBytes !== compaction.afterBytes && <span className="lrs-sub">
                {t(`⊟ 组装 ${compaction.beforeBytes.toLocaleString()} → ${compaction.afterBytes.toLocaleString()} B`, `⊟ Assembled ${compaction.beforeBytes.toLocaleString()} → ${compaction.afterBytes.toLocaleString()} B`)}</span>}
              {step.preview && <span className="lrs-sub lrs-preview"><CornerDownRight size={10}/>{step.preview}</span>}
            </span>
            <time>{step.elapsedMs !== undefined ? formatTime(step.elapsedMs) : ""}</time>
          </button>
        </li>;
      })}
    </ol>}
  </div>;
}
