import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { eventTitle } from "./event-title";
import type { ViewProps } from "./NodeDetails";
import { activityGroups, offsetOf, recovered, representative, traceOutcome } from "./trace-layout";
import { formatTime, type Trace, type TraceRow } from "./trace-model";

export function timeLabel(ms: number) {
  if (!ms) return "0s";
  return formatTime(ms).replace(/\.0 s$/, "s").replace(" ", "");
}

export function tickStep(span: number) {
  if (!span) return 0;
  const scale = 10 ** Math.floor(Math.log10(span / 4));
  const unit = span / (4 * scale);
  return Math.max(1, (unit < 1.5 ? 1 : unit < 3.5 ? 2 : unit < 7.5 ? 5 : 10) * scale);
}

export function Axis({ trace }: { trace: Trace }) {
  const ticks = [{ left: 0, label: trace.span ? "0s" : `#${trace.rows[0]!.event.sequence}` }];
  const step = tickStep(trace.span);
  if (step) {
    for (let ms = step; ms < trace.span * .90; ms += step) ticks.push({ left: ms / trace.span, label: timeLabel(ms) });
  }
  if (trace.span || trace.rows.length > 1) ticks.push({ left: 1,
    label: trace.span ? timeLabel(trace.span) : `#${trace.rows.at(-1)!.event.sequence}` });
  return <span className="ai-ruler">{ticks.map(({ left, label }) =>
    <span key={left} style={{ left: `${left * 100}%` }}>{label}</span>)}</span>;
}

export function intervalLabel(row: TraceRow, trace: Trace) {
  if (!trace.span || row.at === undefined) return `#${row.event.sequence}`;
  const start = row.at - trace.start;
  if (row.duration && trace.span < 120_000) {
    const end = start + row.duration;
    if (end < 1000) return `${start}–${end}ms`;
    const precision = row.duration < 100 ? 3 : 1;
    return `${(start / 1000).toFixed(precision)}–${(end / 1000).toFixed(precision)}s`;
  }
  return row.duration ? `${timeLabel(start)} – ${timeLabel(start + row.duration)}` : timeLabel(start);
}

export function TimeBar({ row, trace, wait }: { row: TraceRow; trace: Trace; wait?: number }) {
  const width = trace.span ? (row.duration ?? 0) / trace.span : 0;
  const waitWidth = trace.span && wait ? Math.min(wait, trace.span) / trace.span : 0;
  return <span className="ai-timebar" aria-hidden="true">
    {waitWidth > 0 && <i data-wait="true" style={{ left: `${offsetOf(row, trace) * 100}%`, width: `${waitWidth * 100}%` }}/>}
    <i data-point={!width} style={{ left: `${offsetOf(row, trace) * 100}%`, width: `${width * 100}%` }}>
      {width > 0 && <span>{intervalLabel(row, trace)}</span>}
    </i>
  </span>;
}

export function ActivityMap({ trace, complete, current, onPick, preview, onPreview, t }: Pick<ViewProps, "trace" | "complete" | "current" | "t"> & {
  onPick: (id: number, events: TraceRow[]) => void;
  preview?: number;
  onPreview: (id?: number) => void;
}) {
  const probe = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(36);
  useLayoutEffect(() => {
    const node = probe.current;
    if (!node) return;
    const size = () => {
      if (node.clientWidth) setColumns(Math.max(8, Math.min(120, Math.floor(node.clientWidth / 13))));
    };
    size();
    const observer = window.ResizeObserver && new window.ResizeObserver(size);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);
  const groups = useMemo(() => activityGroups(trace, complete, columns), [trace, complete, columns]);
  const labels = { model: t("模型调用", "Model calls"), tool: t("工具调用", "Tool calls"), other: t("其他", "Other") };
  return <div className="ai-waves" role="group" aria-label={t("事件泳道", "Event lanes")}
    style={{ "--ai-columns": columns } as CSSProperties}>
    {groups.map(({ track, groups: runs }, index) => <div className="ai-wave-row" key={track}>
      <span className="ai-wave-label">{labels[track]}</span>
      <div className="ai-cells" ref={index === 0 ? probe : undefined}>
        {runs.map(({ first, count, events }) => {
          const row = representative(events, current);
          const title = eventTitle(row.event, t);
          const range = intervalLabel(row, complete);
          const id = row.event.sequence;
          const edge = first < columns / 3 ? "start" : first + count > columns * 2 / 3 ? "end" : "middle";
          return <button key={first} type="button" className="ai-cell-run"
            style={{ gridColumn: `${first + 1} / span ${count}` }}
            aria-label={`${labels[track]} · #${id} ${title} · ${range}`} aria-pressed={row === current}
            data-event={id} data-lane={row.lane} data-outcome={traceOutcome(row)} data-recovered={recovered(row)}
            data-edge={edge} data-preview={events.some(item => item.event.sequence === preview)}
            onFocus={() => onPreview(id)} onBlur={() => onPreview()}
            onPointerEnter={() => onPreview(id)} onPointerLeave={() => onPreview()} onClick={() => onPick(id, events)}>
            {Array.from({ length: count }, (_, i) => <i key={i} aria-hidden="true"/>)}
            <span className="ai-cell-tip" aria-hidden="true"><b>#{id} {title}</b><small>{range}
              {events.length > 1 && ` · ${t(`${events.length} 个事件`, `${events.length} events`)}`}</small></span>
          </button>;
        })}
      </div>
    </div>)}
    <div className="ai-wave-row ai-wave-axis"><Axis trace={complete}/></div>
  </div>;
}
