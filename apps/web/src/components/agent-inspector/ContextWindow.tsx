import { useMemo, useState } from "react";
import type { Trace } from "./trace-model";
import type { UiTranslator } from "../../lib/ui-preferences";
import { compactNumber, isEstimated, requestSeries, traceUsage, windowGauge, type PartKind } from "./context-model";
import { CompactionCard, MemoryRecallCard } from "./DigestPanel";
import "./context-window.css";

const color: Record<PartKind, string> = {
  rules: "#8b94a5", job: "#3d8bfd", resume: "#8e6cf0", evidence: "#2fb37a", memory: "#e8a33d", history: "#c47fd6", tools: "#4cc3d9", answers: "#6fcf97", other: "#b8bfcc",
};
const names = (t: UiTranslator): Record<PartKind, string> => ({
  rules: t("规则", "Rules"), job: t("岗位", "Job"), resume: t("简历", "Resume"), evidence: t("证据", "Evidence"), memory: t("记忆", "Memory"),
  history: t("历史", "History"), tools: t("工具", "Tools"), answers: t("输入", "Input"), other: t("其他", "Other"),
});

/** Token-first window view: what fills the window, how it grew across requests, and what was folded or recalled. */
export function ContextWindow({ trace, selected, t, onSelect }: {
  trace: Pick<Trace, "requests" | "byId">; selected: number; t: UiTranslator; onSelect: (sequence: number) => void;
}) {
  const [mode, setMode] = useState<"total" | "delta">("total");
  const usages = useMemo(() => traceUsage(trace), [trace]);
  const usage = usages.find(item => item.sequence === selected) ?? usages.at(-1);
  const bars = useMemo(() => requestSeries(usages, mode), [usages, mode]);
  if (!usage) return null;
  const gauge = windowGauge(usage);
  const label = names(t);
  const max = Math.max(1, ...bars.map(bar => mode === "total" ? bar.total : Math.max(...bar.parts.map(part => Math.abs(part.value)), 0)));
  const basis = { window: t("模型窗口", "model window"), limit: t("输入上限", "input limit"), used: t("本次输入", "this input") }[gauge.basis];
  const marker = (index: number) => bars[index]!;
  return <section className="ai-window" aria-label={t("上下文窗口", "Context window")}>
    <header>
      <b>{usage.tokens.toLocaleString()}{usage.window ? ` / ${usage.window.toLocaleString()}` : ""} tok</b>
      <span>{Math.round(gauge.percent)}% · {t(`相对${basis}`, `of ${basis}`)} · {isEstimated(usage.counting) ? t("估算", "estimated") : t("实测", "counted")}</span>
    </header>
    <div className="ai-gauge" role="img" aria-label={`${Math.round(gauge.percent)}%`}>
      {gauge.segments.map((segment, index) => <i key={index} style={{ width: `${segment.percent}%`, background: color[segment.kind] }} title={`${label[segment.kind]} ${segment.tokens.toLocaleString()} tok`}/>)}
      {gauge.reply > 0 && <i className="ai-gauge-reply" style={{ width: `${gauge.replyPercent}%` }} title={t("预留回复", "Reserved reply")}/>}
      {gauge.limitPercent !== undefined && <u style={{ left: `${gauge.limitPercent}%` }} title={t("输入上限", "Input limit")}/>}
    </div>
    <ul className="ai-legend">
      {usage.parts.filter(part => part.tokens > 0).map(part => <li key={part.kind}><i style={{ background: color[part.kind] }}/>{label[part.kind]} <b>{compactNumber(part.tokens)}</b></li>)}
      {gauge.reply > 0 && <li><i className="ai-gauge-reply"/>{t("预留回复", "Reply")} <b>{compactNumber(gauge.reply)}</b></li>}
    </ul>
    {gauge.overflow > 0 && <p className="ai-window-warn">{t(`超出输入上限 ${gauge.overflow.toLocaleString()} tok`, `${gauge.overflow.toLocaleString()} tok over the input limit`)}</p>}
    {bars.length > 1 && <>
      <div className="ai-between ai-window-head">
        <strong>{t("上下文时间线", "Input history")}</strong>
        <div className="ai-pair" role="group">
          <button type="button" aria-pressed={mode === "total"} onClick={() => setMode("total")}>{t("总量", "Total")}</button>
          <button type="button" aria-pressed={mode === "delta"} onClick={() => setMode("delta")}>{t("增量", "Delta")}</button>
        </div>
      </div>
      <div className="ai-series" role="list">
        {bars.map((bar, index) => {
          const flags = marker(index);
          return <button key={bar.sequence} type="button" role="listitem" className="ai-bar" aria-pressed={bar.sequence === usage.sequence}
            aria-label={`#${bar.sequence} ${bar.total} tok`} onClick={() => onSelect(bar.sequence)}>
            <span className="ai-bar-flags">{flags.compaction && <em title={t("上下文被压缩", "Compacted")}>⊟</em>}{flags.memory && <em title={t("唤起记忆", "Memory recalled")}>◎</em>}{flags.largest && <em title={t("最大增量", "Largest increase")}>★</em>}</span>
            <span className="ai-bar-stack">
              {bar.parts.map((part, i) => {
                const height = 100 * Math.abs(part.value) / max;
                return <i key={i} data-negative={part.value < 0} style={{ height: `${height}%`, background: color[part.kind] }}/>;
              })}
            </span>
            <small>#{bar.sequence}</small>
          </button>;
        })}
      </div>
    </>}
    <MemoryRecallCard memory={usage.memory} t={t}/>
    <CompactionCard compaction={usage.compaction ?? (usage.foldedReplies
      ? { beforeBytes: usage.beforeBytes, afterBytes: usage.bytes, dropped: [{ kind: "history", label: t(`折叠了 ${usage.foldedReplies} 条较早回复`, `Folded ${usage.foldedReplies} earlier replies`), bytes: Math.max(0, usage.beforeBytes - usage.bytes), reason: "history_window" }] }
      : undefined)} t={t}/>
  </section>;
}
