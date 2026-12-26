/** @jsxRuntime automatic */
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpDown,
  BarChart3,
  Calculator,
  CalendarClock,
  PlayCircle,
  LayoutGrid,
  Download,
  Edit3,
  Info,
  RotateCcw,
  Table2,
} from "lucide-react";
import {
  deriveReplyDonut,
  resolveReplyChartPoint,
  resolveReplyInputValues,
  resolveReplyCalculatorOutput,
  formatReplyNumber,
  replyFormulaVariables,
  deriveReplyBlockId,
  REPLY_DOCUMENT_VERSION,
  TextReviewBlockSchema,
  type TextReviewBlock,
  parseReplyUiBlock,
  type CalculatorBlock,
  type ChartBlock,
  type ComparisonBlock,
  type ReplyBlockInteractionState,
  type ReplyUiBlock,
  type TimelineBlock,
  type ProgramUiBlock,
} from "@better-me/agent-contracts";
import { ReplySimulationView } from "./ReplySimulationView";
import { ReplyCompositionView } from "./ReplyCompositionView";
import { TextReviewView } from "./TextReviewView";
import { ProgramUiHostView } from "./ProgramUiHostView";
import type { ProgramUiBinding } from "../../services/program-ui-client";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { useReplyBlockState } from "../../lib/reply-block-state";
import { exportSvgElementToPng } from "../../lib/svg-export";

const SERIES_PALETTE = ["#0f766e", "#3b82f6", "#6366f1", "#f59e0b", "#ec4899", "#14b8a6"];

function blockKindLabel(kind?: ReplyUiBlock["kind"]): string {
  switch (kind) {
    case "comparison":
      return "对比矩阵";
    case "chart":
      return "交互图表";
    case "timeline":
      return "时间轴";
    case "calculator":
      return "参数推演";
    case "simulation":
      return "交互模拟";
    case "composition":
      return "动态工作台";
    case "program":
      return "程序界面";
    case "textReview":
      return "文本审阅";
    default:
      return "交互组件";
  }
}

// A program can supply its own visible title. Remove only an exact match
// with the leading, accepted projection heading; never rewrite the artifact
// or infer a title from arbitrary body content further down the view.
export function programRepeatsLeadingTitle(block: ProgramUiBlock): boolean {
  if (!block.title) return false;
  const { root, nodes } = block.snapshot.output.view;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const visited = new Set<string>();
  let cursor = byId.get(root);
  const normalize = (text: string) => text.normalize("NFC").trim().replace(/\s+/gu, " ");
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.kind === "text") {
      return cursor.variant === "heading" && normalize(cursor.text) === normalize(block.title);
    }
    if (cursor.kind !== "stack" && cursor.kind !== "grid") return false;
    cursor = byId.get(cursor.children[0] ?? "");
  }
  return false;
}

function formatNumber(value: number, precision = 1): string {
  return formatReplyNumber(value, precision);
}

function ComparisonBlockView({
  data,
  state,
  onState,
  onQuickPrompt,
  interactiveDisabled,
}: {
  data: ComparisonBlock;
  state: ReplyBlockInteractionState;
  onState: (patch: ReplyBlockInteractionState) => void;
  onQuickPrompt?: (prompt: string) => void;
  interactiveDisabled?: boolean;
}) {
  const sortKey = state.sort?.key ?? data.defaultSort?.key;
  const sortDir = state.sort?.dir ?? data.defaultSort?.dir ?? "desc";
  const filterText = state.filter ?? "";

  const rows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const filtered = q
      ? data.rows.filter((row) => {
          if (row.label.toLowerCase().includes(q) || row.badge?.toLowerCase().includes(q)) return true;
          return Object.values(row.values).some((val) => String(val).toLowerCase().includes(q));
        })
      : data.rows;
    if (!sortKey) return filtered;
    const dir = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const va = a.values[sortKey];
      const vb = b.values[sortKey];
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
      return String(va ?? "").localeCompare(String(vb ?? ""), undefined, { numeric: true }) * dir;
    });
  }, [data.rows, filterText, sortKey, sortDir]);

  const hasPrompts = Boolean(onQuickPrompt && data.rows.some((row) => row.prompt));

  return (
    <div className="bm-rui-body">
      {data.rows.length > 4 && (
        <input
          type="search"
          className="bm-rui-filter-input"
          aria-label="筛选对比项"
          placeholder="筛选方案或关键词…"
          value={filterText}
          onChange={(e) => onState({ filter: e.currentTarget.value })}
        />
      )}
      <div className="bm-rui-table-wrap">
        <table className="bm-rui-table">
          <thead>
            <tr>
              <th style={{ textAlign: "left" }}>项目</th>
              {data.columns.map((col) => {
                const sortable = col.sortable !== false;
                const active = sortKey === col.key;
                return (
                  <th key={col.key} style={{ textAlign: col.align ?? "left" }}>
                    {sortable ? (
                      <button
                        type="button"
                        className="bm-rui-sort-btn"
                        aria-label={`按${col.label}排序`}
                        onClick={() =>
                          onState({
                            sort: {
                              key: col.key,
                              dir: active && sortDir === "desc" ? "asc" : "desc",
                            },
                          })
                        }
                      >
                        <span>{col.label}</span>
                        <ArrowUpDown size={11} aria-hidden="true" opacity={active ? 1 : 0.45} />
                      </button>
                    ) : (
                      col.label
                    )}
                  </th>
                );
              })}
              {hasPrompts && <th style={{ textAlign: "right" }}>操作</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => (
              <tr key={row.id ?? `${row.label}-${idx}`} className={row.highlight ? "is-highlight" : undefined}>
                <td>
                  <span className="bm-rui-row-label">
                    <span>{row.label}</span>
                    {row.badge && <span className="bm-rui-row-badge">{row.badge}</span>}
                  </span>
                </td>
                {data.columns.map((col) => {
                  const raw = row.values[col.key];
                  return (
                    <td key={col.key} style={{ textAlign: col.align ?? "left" }}>
                      {typeof raw === "number" ? formatReplyNumber(raw) : (raw ?? "缺失")}
                    </td>
                  );
                })}
                {hasPrompts && (
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    {row.prompt && (
                      <button
                        type="button"
                        className="bm-rui-chip-btn"
                        disabled={interactiveDisabled}
                        onClick={() => onQuickPrompt?.(row.prompt!)}
                      >
                        <span>深入此项</span>
                        <ArrowRight size={11} aria-hidden="true" />
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type ResolvedChartPoint =
  | { kind: "value"; value: number; note?: string }
  | { kind: "na"; note?: string }
  | { kind: "missing"; note?: string };

function resolveChartPoint(series: ChartBlock["series"][number], label: string): ResolvedChartPoint {
  const pt = series.data.find((d) => d.label === label);
  if (!pt) return { kind: "missing" };
  if (pt.value === null) {
    return { kind: pt.status === "na" ? "na" : "missing", note: pt.note };
  }
  return { kind: "value", value: pt.value, note: pt.note };
}

function ChartBlockView({
  data,
  isDark,
  state,
  onState,
  svgRef,
}: {
  data: ChartBlock;
  isDark: boolean;
  state: ReplyBlockInteractionState;
  onState: (patch: ReplyBlockInteractionState) => void;
  svgRef: React.RefObject<SVGSVGElement | null>;
}) {
  const hiddenSet = useMemo(() => new Set(state.hiddenSeries ?? []), [state.hiddenSeries]);
  const visibleSeries = useMemo(
    () =>
      data.series
        .map((s, idx) => ({ ...s, color: s.color ?? SERIES_PALETTE[idx % SERIES_PALETTE.length]! }))
        .filter((s) => !hiddenSet.has(s.name)),
    [data.series, hiddenSet],
  );
  const categories = useMemo(() => {
    const labels: string[] = [];
    const seen = new Set<string>();
    for (const s of data.series) {
      for (const point of s.data) {
        if (!seen.has(point.label)) {
          seen.add(point.label);
          labels.push(point.label);
        }
      }
    }
    return labels;
  }, [data.series]);

  const selectedLabel = state.selectedKey && categories.includes(state.selectedKey)
    ? state.selectedKey
    : categories[0];

  const { minVal, maxVal, domainMin, domainMax, span, hasNumericData, hasMissingPoints } = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    let missing = false;
    for (const s of visibleSeries) {
      for (const label of categories) {
        const pt = resolveChartPoint(s, label);
        if (pt.kind !== "value") {
          missing = true;
          continue;
        }
        if (pt.value < min) min = pt.value;
        if (pt.value > max) max = pt.value;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return {
        minVal: 0,
        maxVal: 1,
        domainMin: 0,
        domainMax: 1,
        span: 1,
        hasNumericData: false,
        hasMissingPoints: missing,
      };
    }
    let dMin = Math.min(0, min);
    let dMax = Math.max(0, max);
    if (dMax === dMin) {
      dMin -= 1;
      dMax += 1;
    }
    return {
      minVal: min,
      maxVal: max,
      domainMin: dMin,
      domainMax: dMax,
      span: dMax - dMin,
      hasNumericData: true,
      hasMissingPoints: missing,
    };
  }, [visibleSeries, categories]);

  const hasNegative = hasNumericData && minVal < 0;

  const toggleSeries = (name: string) => {
    const next = new Set(hiddenSet);
    if (next.has(name)) next.delete(name);
    else if (next.size < data.series.length - 1) next.add(name);
    onState({ hiddenSeries: [...next] });
  };

  const detailItems = visibleSeries.map((s) => {
    const pt = selectedLabel ? resolveChartPoint(s, selectedLabel) : { kind: "missing" as const };
    return { name: s.name, color: s.color, point: pt };
  });

  const renderSignedBarChart = (notice?: string) => {
    const padL = 48;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const w = 520;
    const h = 216;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const yAt = (val: number) => padT + plotH * (1 - (val - domainMin) / span);
    const yZero = yAt(0);
    const groupW = plotW / Math.max(1, categories.length);
    const barW = Math.min(28, Math.max(8, (groupW * 0.66) / Math.max(1, visibleSeries.length)));
    const ticks = hasNegative ? [domainMin, 0, domainMax] : [0, domainMax / 2, domainMax];
    return (
      <>
        {notice && <p className="bm-rui-footnote" style={{ marginTop: 0, marginBottom: 6 }}>{notice}</p>}
        <svg ref={svgRef} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={data.title ?? "柱状图"} className="bm-rui-chart-svg">
          {ticks.map((tick, tIdx) => {
            const y = yAt(tick);
            const isZero = Math.abs(tick) < 1e-9;
            return (
              <g key={`${tick}-${tIdx}`}>
                <line
                  x1={padL}
                  y1={y}
                  x2={w - padR}
                  y2={y}
                  stroke="currentColor"
                  strokeOpacity={isZero ? "0.38" : "0.14"}
                  strokeDasharray={isZero ? undefined : "3 3"}
                  data-zero-line={isZero ? "true" : undefined}
                />
                <text x={padL - 8} y={y + 4} textAnchor="end" fill="currentColor" opacity="0.65" fontSize="10.5">
                  {formatNumber(tick, hasNegative ? 1 : 0)}
                </text>
              </g>
            );
          })}
          {categories.map((label, cIdx) => {
            const groupStart = padL + cIdx * groupW + (groupW - barW * visibleSeries.length) / 2;
            const active = label === selectedLabel;
            return (
              <g key={label} style={{ cursor: "pointer" }} onClick={() => onState({ selectedKey: label })}>
                {visibleSeries.map((s, sIdx) => {
                  const pt = resolveChartPoint(s, label);
                  const x = groupStart + sIdx * barW;
                  const slotW = Math.max(4, barW - 2);
                  if (pt.kind !== "value") {
                    return (
                      <g key={s.name} data-missing-bar={pt.kind} data-category={label}>
                        <line
                          x1={x + 1}
                          y1={yZero}
                          x2={x + slotW - 1}
                          y2={yZero}
                          stroke="currentColor"
                          strokeOpacity="0.38"
                          strokeDasharray="2 2"
                          strokeWidth="1.5"
                        />
                        <text
                          x={x + slotW / 2}
                          y={yZero - 5}
                          textAnchor="middle"
                          fill="currentColor"
                          opacity="0.55"
                          fontSize="8.5"
                        >
                          {pt.kind === "na" ? "N/A" : "—"}
                        </text>
                      </g>
                    );
                  }
                  const value = pt.value;
                  const sign = value < 0 ? "negative" : value > 0 ? "positive" : "zero";
                  const yTop = value > 0 ? yAt(value) : value < 0 ? yZero : yZero - 1;
                  const bh = value > 0 ? Math.max(2, yZero - yTop) : value < 0 ? Math.max(2, yAt(value) - yZero) : 2;
                  return (
                    <rect
                      key={s.name}
                      x={x}
                      y={yTop}
                      width={slotW}
                      height={bh}
                      rx={value === 0 ? 1 : 4}
                      fill={value < 0 ? "#e11d48" : s.color}
                      stroke={value < 0 ? "#be123c" : undefined}
                      strokeWidth={value < 0 ? "0.75" : undefined}
                      opacity={active ? 1 : 0.78}
                      data-sign={sign}
                      data-value={String(value)}
                    />
                  );
                })}
                <text
                  x={padL + cIdx * groupW + groupW / 2}
                  y={h - 10}
                  textAnchor="middle"
                  fill="currentColor"
                  fontSize="11"
                  fontWeight={active ? 700 : 400}
                  opacity={active ? 1 : 0.68}
                >
                  {label.length > 9 ? `${label.slice(0, 8)}…` : label}
                </text>
              </g>
            );
          })}
        </svg>
      </>
    );
  };

  const renderChartSvg = () => {
    if (!Number.isFinite(span)) return <p className="bm-rui-footnote">数值范围超出可表示范围，无法可靠绘制。</p>;
    if (!hasNumericData) {
      return <p className="bm-rui-footnote" data-empty-chart="true">当前可见系列暂无有效数值（缺失/不适用项不会被按 0 绘制）。</p>;
    }

    if (data.chartType === "donut") {
      if (hasNegative) {
        return renderSignedBarChart("含负值，已切换为有符号柱状图展示以避免丢失负向数据。");
      }
      if (data.series.length > 1) {
        return renderSignedBarChart("环形图仅用于单一系列的构成占比。多系列数据已改为分组柱状图，避免遗漏其他系列。");
      }
      const s = visibleSeries[0];
      if (!s) return null;
      const entries = s.data.map((point, index) => ({ point, index, color: SERIES_PALETTE[index % SERIES_PALETTE.length]! }));
      const derived = deriveReplyDonut(data);
      if (!derived) return renderSignedBarChart("合计超出可表示范围，已改为柱状图。");
      const total=derived.total;
      const totalLabel = total > 0 && total < 0.0001 ? total.toPrecision(3) : formatNumber(total, 4);
      let offset = 0;
      const radius = 70;
      const cx = 140;
      const cy = 100;
      const circumference = 2 * Math.PI * radius;
      return (
        <svg ref={svgRef} viewBox={`0 0 460 ${Math.max(200, 36 + entries.length * 36)}`} role="img" aria-label={data.title ?? "环形图"} className="bm-rui-chart-svg">
          <circle cx={cx} cy={cy} r={radius} fill="none" stroke="currentColor" strokeOpacity="0.10" strokeWidth="22" />
          {entries.map(({ point: pt, color, index }) => {
            if (pt.value === null || pt.value <= 0 || total === 0) return null;
            const ratio = pt.value / total;
            const dash = ratio * circumference;
            const strokeDasharray = `${dash} ${circumference - dash}`;
            const strokeDashoffset = -offset;
            offset += dash;
            const active = pt.label === selectedLabel;
            return (
              <circle
                key={pt.label}
                data-donut-slice={pt.label}
                cx={cx}
                cy={cy}
                r={radius}
                fill="none"
                stroke={color}
                strokeWidth={active ? 28 : 22}
                strokeDasharray={strokeDasharray}
                strokeDashoffset={strokeDashoffset}
                transform={`rotate(-90 ${cx} ${cy})`}
                style={{ cursor: "pointer" }}
                onClick={() => onState({ selectedKey: pt.label })}
              >
                <title>{`${pt.label}: ${resolveReplyChartPoint(data,0,index).display} · ${resolveReplyChartPoint(data,0,index,"share").display}`}</title>
              </circle>
            );
          })}
          <text data-donut-total x={cx} y={cy - 4} textAnchor="middle" fill="currentColor" fontSize="14" fontWeight="700">
            {totalLabel}{data.unit ?? ""}
          </text>
          <text x={cx} y={cy + 14} textAnchor="middle" fill="currentColor" opacity="0.65" fontSize="11">
            {derived.partial ? "已知合计" : "总计"}
          </text>
          {entries.map(({ point: pt, color, index }, idx) => (
            <g
              key={pt.label}
              data-donut-legend={pt.label}
              transform={`translate(245, ${32 + idx * 36})`}
              style={{ cursor: "pointer" }}
              onClick={() => onState({ selectedKey: pt.label })}
            >
              <circle
                cx={0}
                cy={-4}
                r={4.5}
                fill={pt.value === null ? "currentColor" : color}
                opacity={pt.value === null ? 0.35 : 1}
              />
              <text x={12} y={0} fill="currentColor" fontSize="12" fontWeight={pt.label === selectedLabel ? 700 : 400}>
                {pt.label.length>16?pt.label.slice(0,15)+"…":pt.label}
              </text>
              <text x={12} y={15} fill="currentColor" opacity="0.75" fontSize="10.5">
                {resolveReplyChartPoint(data,0,index).display}
                {pt.value!==null && total>0 && " · "+resolveReplyChartPoint(data,0,index,"share").display.replace("（已知合计）","")}
              </text>
            </g>
          ))}
        </svg>
      );
    }

    if (data.chartType === "radar") {
      const cx = 240;
      const cy = 128;
      const radius = 84;
      const axesCount = Math.max(3, categories.length);
      const ptAt = (idx: number, ratio: number) => {
        const angle = (idx / axesCount) * Math.PI * 2 - Math.PI / 2;
        return { x: cx + Math.cos(angle) * radius * ratio, y: cy + Math.sin(angle) * radius * ratio };
      };
      return (
        <>
          {hasMissingPoints && (
            <p className="bm-rui-footnote" style={{ marginTop: 0, marginBottom: 6 }}>
              部分维度缺失/不适用，已跳过缺口绘制（未补 0）。
            </p>
          )}
          <svg ref={svgRef} viewBox="0 0 480 256" role="img" aria-label={data.title ?? "雷达图"} className="bm-rui-chart-svg">
            {[0.25, 0.5, 0.75, 1].map((step) => (
              <polygon
                key={step}
                points={categories.map((_, i) => {
                  const p = ptAt(i, step);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                }).join(" ")}
                fill={step === 1 ? (isDark ? "rgba(148,163,184,0.06)" : "rgba(15,23,42,0.03)") : "none"}
                stroke="currentColor"
                strokeOpacity="0.16"
              />
            ))}
            {categories.map((label, i) => {
              const p = ptAt(i, 1);
              const lp = ptAt(i, 1.24);
              return (
                <g key={label} style={{ cursor: "pointer" }} onClick={() => onState({ selectedKey: label })}>
                  <line x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="currentColor" strokeOpacity="0.16" />
                  <text
                    x={lp.x}
                    y={lp.y}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fill="currentColor"
                    fontSize="11.5"
                    fontWeight={label === selectedLabel ? 700 : 500}
                  >
                    {label.length > 10 ? `${label.slice(0, 9)}…` : label}
                  </text>
                </g>
              );
            })}
            {visibleSeries.map((s) => {
              const rBase = hasNegative ? minVal : 0;
              const rSpan = Math.max(1e-9, maxVal - rBase);
              const resolved = categories.map((label, i) => {
                const pt = resolveChartPoint(s, label);
                if (pt.kind !== "value") return { label, missing: true as const };
                const coord = ptAt(i, Math.max(0, Math.min(1, (pt.value - rBase) / rSpan)));
                return { label, missing: false as const, value: pt.value, x: coord.x, y: coord.y };
              });
              const present = resolved.filter((r): r is Extract<typeof r, { missing: false }> => !r.missing);
              const complete = present.length === categories.length && present.length >= 3;
              const segments: Array<typeof present> = [];
              if (!complete) {
                let current: typeof present = [];
                for (const item of resolved) {
                  if (item.missing) {
                    if (current.length >= 2) segments.push(current);
                    current = [];
                  } else {
                    current.push(item);
                  }
                }
                if (current.length >= 2) segments.push(current);
                // Connect last axis to first axis when both are present.
                const first = resolved[0];
                const last = resolved.at(-1);
                if (first && last && !first.missing && !last.missing && resolved.length >= 3) {
                  segments.push([last, first]);
                }
              }
              return (
                <g key={s.name} data-missing-points={String(categories.length - present.length)}>
                  {complete ? (
                    <polygon
                      points={present.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                      fill={s.color}
                      fillOpacity="0.2"
                      stroke={s.color}
                      strokeWidth="2"
                    />
                  ) : (
                    segments.map((seg, segIdx) => (
                      <polyline
                        key={segIdx}
                        points={seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                        fill="none"
                        stroke={s.color}
                        strokeWidth="2"
                      />
                    ))
                  )}
                  {present.map((p) => (
                    <circle
                      key={p.label}
                      cx={p.x}
                      cy={p.y}
                      r={p.label === selectedLabel ? 5 : 3.2}
                      fill={s.color}
                      data-value={String(p.value)}
                      style={{ cursor: "pointer" }}
                      onClick={() => onState({ selectedKey: p.label })}
                    />
                  ))}
                </g>
              );
            })}
          </svg>
        </>
      );
    }

    if (data.chartType === "line") {
      const padL = 48;
      const padR = 20;
      const padT = 20;
      const padB = 34;
      const w = 520;
      const h = 210;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      const xAt = (i: number) => padL + (categories.length <= 1 ? plotW / 2 : (i / (categories.length - 1)) * plotW);
      const yAt = (val: number) => padT + plotH * (1 - (val - domainMin) / span);
      const ticks = hasNegative ? [domainMin, 0, domainMax] : [0, domainMax / 2, domainMax];
      return (
        <svg ref={svgRef} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={data.title ?? "折线图"} className="bm-rui-chart-svg">
          {ticks.map((tick, tIdx) => {
            const y = yAt(tick);
            const isZero = Math.abs(tick) < 1e-9;
            return (
              <g key={`${tick}-${tIdx}`}>
                <line
                  x1={padL}
                  y1={y}
                  x2={w - padR}
                  y2={y}
                  stroke="currentColor"
                  strokeOpacity={isZero ? "0.38" : "0.14"}
                  strokeDasharray={isZero ? undefined : "3 3"}
                  data-zero-line={isZero ? "true" : undefined}
                />
                <text x={padL - 8} y={y + 4} textAnchor="end" fill="currentColor" opacity="0.65" fontSize="10.5">
                  {formatNumber(tick, hasNegative ? 1 : 0)}
                </text>
              </g>
            );
          })}
          {visibleSeries.map((s) => {
            type PlottedPoint = { label: string; value: number; x: number; y: number };
            const segments: PlottedPoint[][] = [];
            const presentPts: PlottedPoint[] = [];
            let currentSeg: PlottedPoint[] = [];
            let missingCount = 0;

            categories.forEach((label, i) => {
              const pt = resolveChartPoint(s, label);
              if (pt.kind !== "value") {
                missingCount++;
                if (currentSeg.length >= 2) segments.push(currentSeg);
                currentSeg = [];
                return;
              }
              const plotted = { label, value: pt.value, x: xAt(i), y: yAt(pt.value) };
              presentPts.push(plotted);
              currentSeg.push(plotted);
            });
            if (currentSeg.length >= 2) segments.push(currentSeg);

            return (
              <g key={s.name} data-series-name={s.name} data-missing-points={missingCount > 0 ? String(missingCount) : undefined}>
                {segments.map((seg, segIdx) => (
                  <polyline
                    key={segIdx}
                    points={seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="2.2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ))}
                {presentPts.map((p) => (
                  <circle
                    key={p.label}
                    cx={p.x}
                    cy={p.y}
                    r={p.label === selectedLabel ? 5.2 : 3.5}
                    fill={p.value < 0 ? "#e11d48" : s.color}
                    data-value={String(p.value)}
                    style={{ cursor: "pointer" }}
                    onClick={() => onState({ selectedKey: p.label })}
                  />
                ))}
              </g>
            );
          })}
          {categories.map((label, i) => (
            <text
              key={label}
              x={xAt(i)}
              y={h - 10}
              textAnchor="middle"
              fill="currentColor"
              opacity={label === selectedLabel ? 1 : 0.65}
              fontSize="11"
              fontWeight={label === selectedLabel ? 700 : 400}
              style={{ cursor: "pointer" }}
              onClick={() => onState({ selectedKey: label })}
            >
              {label.length > 9 ? `${label.slice(0, 8)}…` : label}
            </text>
          ))}
        </svg>
      );
    }

    // Default: signed grouped bar chart
    return renderSignedBarChart(
      hasMissingPoints ? "缺失或不适用项已留空标注（未按 0 绘制）。" : undefined,
    );
  };

  return (
    <div className="bm-rui-body">
      {data.series.length > 1 && (
        <div className="bm-rui-legend" role="group" aria-label="图例切换">
          {data.series.map((s, idx) => {
            const color = s.color ?? SERIES_PALETTE[idx % SERIES_PALETTE.length]!;
            const hidden = hiddenSet.has(s.name);
            return (
              <button
                key={s.name}
                type="button"
                className={`bm-rui-legend-btn ${hidden ? "is-hidden" : ""}`}
                aria-pressed={!hidden}
                onClick={() => toggleSeries(s.name)}
              >
                <span className="bm-rui-legend-dot" style={{ background: color }} />
                <span>{s.name}</span>
              </button>
            );
          })}
        </div>
      )}
      {renderChartSvg()}
      {selectedLabel && (
        <div className="bm-rui-chart-detail" aria-live="polite">
          <strong>{selectedLabel}</strong>
          <span>
            {detailItems.map((item) => (
              <span key={item.name} style={{ marginInlineStart: 10 }}>
                <span style={{ color: item.color, fontWeight: 700 }}>●</span> {item.name}:{" "}
                {item.point.kind === "value" ? (
                  <strong data-value-state="value">
                    {resolveReplyChartPoint(data,data.series.findIndex(series=>series.name===item.name),
                      data.series.find(series=>series.name===item.name)?.data.findIndex(point=>point.label===selectedLabel)??-1).display}
                    {data.chartType==="donut" && deriveReplyDonut(data) && <span className="bm-rui-share"> · {resolveReplyChartPoint(data,0,data.series[0]!.data.findIndex(point=>point.label===selectedLabel),"share").display}</span>}
                  </strong>
                ) : item.point.kind === "na" ? (
                  <strong data-value-state="na">不适用</strong>
                ) : (
                  <strong data-value-state="missing">缺失</strong>
                )}
                {item.point.note && !(data.chartType==="donut" && /^\s*-?\d+(?:\.\d+)?\s*%\s*$/.test(item.point.note)) ? ` (${item.point.note})` : ""}
              </span>
            ))}
          </span>
        </div>
      )}
      {data.footnote && <p className="bm-rui-footnote">{data.footnote}</p>}
    </div>
  );
}

function TimelineBlockView({
  data,
  state,
  onState,
}: {
  data: TimelineBlock;
  state: ReplyBlockInteractionState;
  onState: (patch: ReplyBlockInteractionState) => void;
}) {
  const statusFilter = state.statusFilter ?? "all";
  const expanded = useMemo(() => new Set(state.expandedIds ?? []), [state.expandedIds]);
  const statuses = useMemo(
    () => [...new Set(data.items.map((item) => item.status).filter((s): s is NonNullable<typeof s> => Boolean(s)))],
    [data.items],
  );
  const visible = useMemo(
    () => (statusFilter === "all" ? data.items : data.items.filter((item) => item.status === statusFilter)),
    [data.items, statusFilter],
  );

  const toggleItem = (itemId: string) => {
    const next = new Set(expanded);
    if (next.has(itemId)) next.delete(itemId);
    else next.add(itemId);
    onState({ expandedIds: [...next] });
  };

  return (
    <div className="bm-rui-body">
      {statuses.length >= 2 && (
        <div className="bm-rui-header-actions" style={{ marginBottom: 10 }} role="group" aria-label="状态筛选">
          {(["all", ...statuses] as const).map((status) => (
            <button
              key={status}
              type="button"
              className={`bm-rui-chip-btn ${statusFilter === status ? "is-active" : ""}`}
              aria-pressed={statusFilter === status}
              onClick={() => onState({ statusFilter: status })}
            >
              {status === "all"
                ? "全部"
                : status === "done"
                  ? "已完成"
                  : status === "active"
                    ? "进行中"
                    : status === "next"
                      ? "下一步"
                      : "风险"}
            </button>
          ))}
        </div>
      )}
      <ol className="bm-rui-timeline-list">
        {visible.map((item, idx) => {
          const itemId = item.id ?? `item-${idx}`;
          const isOpen = expanded.has(itemId) || (!item.detail ? false : data.items.length <= 2);
          return (
            <li key={itemId} className={`bm-rui-timeline-item status-${item.status ?? "next"}`}>
              <span className="bm-rui-timeline-dot" aria-hidden="true" />
              <button
                type="button"
                className="bm-rui-timeline-trigger"
                aria-expanded={Boolean(item.detail && isOpen)}
                onClick={() => item.detail && toggleItem(itemId)}
              >
                <span className="bm-rui-timeline-top">
                  <span className="bm-rui-timeline-title">{item.title}</span>
                  <span className="bm-rui-timeline-period">{item.period}</span>
                </span>
                {item.subtitle && <span className="bm-rui-subtitle">{item.subtitle}</span>}
                {item.tags?.length ? (
                  <span className="bm-rui-tags">
                    {item.tags.map((tag) => (
                      <span key={tag} className="bm-rui-tag">{tag}</span>
                    ))}
                  </span>
                ) : null}
                {item.detail && isOpen && <span className="bm-rui-timeline-detail">{item.detail}</span>}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function CalculatorBlockView({
  data,
  state,
  onState,
  onReset,
  onQuickPrompt,
  interactiveDisabled,
}: {
  data: CalculatorBlock;
  state: ReplyBlockInteractionState;
  onState: (patch: ReplyBlockInteractionState) => void;
  onReset: () => void;
  onQuickPrompt?: (prompt: string) => void;
  interactiveDisabled?: boolean;
}) {
  const vars = useMemo(() => resolveReplyInputValues(data.inputs,state), [data.inputs,state]);
  const usedInputs=new Set(data.outputs.flatMap(output=>replyFormulaVariables(output.formula)));
  for(const input of data.inputs)if(data.actionPromptTemplate?.includes("{{"+input.id+"}}"))usedInputs.add(input.id);
  const results = data.outputs.map((output,index)=>({ ...output, resolved:resolveReplyCalculatorOutput(data,index,state) }));

  const buildPrompt = () => {
    const template = data.actionPromptTemplate;
    if (!template) return "";
    return template.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/gu, (match, key: string, offset: number) => {
      const input = data.inputs.find((item) => item.id === key);
      const val = vars[key];
      if (val === undefined) return key;
      const unit = input?.unit ?? "";
      const after = template.slice(offset + match.length).trimStart();
      if (!unit || after.startsWith(unit)) return String(val);
      return `${val}${unit}`;
    });
  };

  return (
    <div className="bm-rui-body">
      <div className="bm-rui-calc-inputs">
        {data.inputs.filter(input=>usedInputs.has(input.id)).map((input) => (
          <label key={input.id} className="bm-rui-slider-group">
            <span className="bm-rui-slider-head">
              <span>{input.label}</span>
              <span className="bm-rui-slider-value">
                {formatReplyNumber(vars[input.id] ?? input.defaultValue)}
                {input.unit ?? ""}
              </span>
            </span>
            <input
              type="range"
              className="bm-rui-slider"
              min={input.min}
              max={input.max}
              step={input.step ?? (input.max - input.min > 20 ? 1 : 0.1)}
              value={vars[input.id] ?? input.defaultValue}
              onChange={(e) => {
                const next = e.currentTarget.valueAsNumber;
                onState({ inputs: { ...vars, [input.id]: next } });
              }}
            />
          </label>
        ))}
      </div>
      <div className="bm-rui-calc-outputs">
        {results.map((res, idx) => (
          <div key={`${res.label}-${idx}`} className={`bm-rui-output-tile ${res.highlight ? "is-highlight" : ""}`}>
            <span className="bm-rui-output-label">{res.label}</span>
            <span className="bm-rui-output-value">
              {res.resolved.display}
            </span>
            {res.note && <span className="bm-rui-subtitle">{res.note}</span>}
          </div>
        ))}
      </div>
      <div className="bm-rui-calc-footer">
        <button type="button" className="bm-rui-chip-btn" onClick={onReset}>
          <RotateCcw size={11} aria-hidden="true" />
          <span>重置参数</span>
        </button>
        {data.actionPromptTemplate && onQuickPrompt && (
          <button
            type="button"
            className="bm-rui-primary-btn"
            disabled={interactiveDisabled}
            onClick={() => onQuickPrompt(buildPrompt())}
          >
            <span>按当前参数继续分析</span>
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

export interface ReplyDocumentBlockProps {
  blockId: string;
  code: string;
  closed: boolean;
  isDark: boolean;
  scopeKey?: string;
  principalId?: string;
  onQuickPrompt?: (prompt: string) => void;
  onStageDraft?: (text:string)=>boolean;
  committedEditorReply?: {taskId:string;replyId:string};
  committedTextReview?: TextReviewBlock;
  interactiveDisabled?: boolean;
  localPreview?: boolean;
  programBinding?: ProgramUiBinding;
  programInteractive?: boolean;
  verificationState?: "provisional" | "verified" | "failed" | "local_failed";
}

export function ReplyDocumentBlock({
  blockId,
  code,
  closed,
  isDark,
  scopeKey,
  principalId,
  onQuickPrompt,
  onStageDraft,
  committedEditorReply,
  committedTextReview,
  interactiveDisabled = false,
  verificationState = "verified",
  localPreview = false,
  programBinding,
  programInteractive = false,
}: ReplyDocumentBlockProps) {
  const identityGeneration=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const initialPrincipal=useRef(currentPrincipal()?.id);
  const boundPrincipal=principalId??initialPrincipal.current;
  const principalChanged=boundPrincipal!==currentPrincipal()?.id;
  const parsed = useMemo<ReturnType<typeof parseReplyUiBlock>>(() => {
    // The raw parser deliberately rejects source-bound review artifacts. Only
    // the separately typed committed structured Host reply may supply one.
    if(committedTextReview&&committedEditorReply&&closed&&!localPreview&&verificationState==="verified"){
      const review=TextReviewBlockSchema.safeParse(committedTextReview);
      if(review.success)return {status:"ready",blockId,version:REPLY_DOCUMENT_VERSION,riskTier:"continue_turn",data:review.data};
    }
    return parseReplyUiBlock(code,closed,blockId);
  },[code,closed,blockId,committedTextReview,committedEditorReply,localPreview,verificationState]);
  const localPreviewAllowed=!localPreview||(Boolean(boundPrincipal&&scopeKey)&&parsed.status==="ready"&&parsed.riskTier==="local_only"&&["calculator","simulation"].includes(parsed.data.kind));
  const isVerifiedReady = localPreviewAllowed && verificationState === "verified" && parsed.status === "ready" && !principalChanged;
  const [blockState, updateBlockState, resetBlockState] = useReplyBlockState(
    scopeKey,
    parsed.blockId,
    isVerifiedReady,
    boundPrincipal,
  );
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [exporting, setExporting] = useState(false);

  if (principalChanged) return <section className="bm-rui-card" data-block-status="unavailable" aria-label="会话身份已变化">此组件不属于当前会话，请重新打开对话。</section>;

  if (verificationState === "failed" || verificationState === "local_failed") {
    return (
      <section
        className={`bm-rui-card ${isDark ? "is-dark" : ""}`}
        data-testid="reply-ui-block"
        data-block-id={parsed.blockId}
        data-block-status="failed"
        aria-label="组件校验失败"
      >
        <div className="bm-rui-degraded">
          <div className="bm-rui-title-row">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{verificationState==="local_failed"?"此组件未通过局部校验，其他内容不受影响。":"本条回复未通过校验，交互组件已停用。"}</span>
          </div>
        </div>
      </section>
    );
  }

  if (!localPreviewAllowed || verificationState === "provisional" || parsed.status === "placeholder") {
    const labelTitle = parsed.status === "ready"
      ? parsed.data.title
      : parsed.status === "placeholder"
        ? parsed.title
        : undefined;
    const labelKind = parsed.status === "ready"
      ? parsed.data.kind
      : parsed.status === "placeholder"
        ? parsed.kind
        : undefined;
    const statusAttr = verificationState === "provisional" ? "provisional" : "streaming";
    const statusText = verificationState === "provisional" ? "预览中 · 待 Host 校验" : "生成中 · 待校验";
    return (
      <section
        className={`bm-rui-card ${isDark ? "is-dark" : ""}`}
        data-testid="reply-ui-block"
        data-block-id={parsed.blockId}
        data-block-status={statusAttr}
        aria-busy="true"
        aria-label={labelTitle ?? blockKindLabel(labelKind)}
      >
        <header className="bm-rui-header">
          <div className="bm-rui-heading">
            <h4 className="bm-rui-title">{labelTitle ?? `正在构建${blockKindLabel(labelKind)}…`}</h4>
          </div>
          <span className="bm-rui-status-badge">{statusText}</span>
        </header>
        <div className="bm-rui-skeleton-body" aria-hidden="true">
          <div className="bm-rui-skeleton-bar is-wide" />
          <div className="bm-rui-skeleton-bar is-chart" />
          <div className="bm-rui-skeleton-bar is-mid" />
        </div>
      </section>
    );
  }

  if (parsed.status === "degraded") {
    return (
      <section
        className={`bm-rui-card ${isDark ? "is-dark" : ""}`}
        data-testid="reply-ui-block"
        data-block-id={parsed.blockId}
        data-block-status="degraded"
        aria-label="组件降级提示"
      >
        <div className="bm-rui-degraded">
          <div className="bm-rui-title-row">
            <AlertCircle size={14} aria-hidden="true" />
            <span>该交互组件未通过校验，已单独降级（不影响正文阅读）。</span>
          </div>
          <details>
            <summary>查看原始声明数据</summary>
            <pre>{parsed.raw}</pre>
          </details>
        </div>
      </section>
    );
  }

  const { data } = parsed;
  const ownsHeading = data.kind === "program" && Boolean(programBinding && boundPrincipal && !localPreview) && programRepeatsLeadingTitle(data);
  const Icon =
    data.kind === "comparison"
      ? Table2
      : data.kind === "chart"
        ? BarChart3
        : data.kind === "timeline"
          ? CalendarClock
          : data.kind === "simulation" ? PlayCircle : data.kind === "textReview" ? Edit3 : (data.kind === "composition" || data.kind === "program") ? LayoutGrid : Calculator;

  const handleExport = async () => {
    if (!svgRef.current || exporting) return;
    setExporting(true);
    try {
      await exportSvgElementToPng(svgRef.current, data.title || "betterme-chart", { isDark });
    } finally {
      setExporting(false);
    }
  };

  return (
    <section
      className={`bm-rui-card ${isDark ? "is-dark" : ""}`}
      data-testid="reply-ui-block"
      data-block-id={parsed.blockId}
      data-block-kind={data.kind}
      data-block-status={localPreview?"local-ready":"ready"}
      data-risk-tier={parsed.riskTier}
      aria-label={data.title ?? blockKindLabel(data.kind)}
    >
      {!ownsHeading && <header className="bm-rui-header">
        <div className="bm-rui-heading">
          <div className="bm-rui-title-row">
            <span className="bm-rui-icon" aria-hidden="true">
              <Icon size={13} />
            </span>
            <h4 className="bm-rui-title">{data.title ?? blockKindLabel(data.kind)}</h4>
          </div>
          {"subtitle" in data && data.subtitle && <p className="bm-rui-subtitle">{data.subtitle}</p>}
        </div>
        <div className="bm-rui-header-actions">
          {localPreview?<span className="bm-rui-status-badge">局部已校验 · 回复生成中</span>
            :<details className="bm-rui-type-details"><summary aria-label="组件详情"><Info size={14} aria-hidden="true"/></summary><span>{blockKindLabel(data.kind)}</span></details>}
          {data.kind === "chart" && (
            <button
              type="button"
              className="bm-rui-chip-btn"
              disabled={exporting}
              onClick={() => void handleExport()}
            >
              <Download size={11} aria-hidden="true" />
              <span>{exporting ? "导出中…" : "导出高清图"}</span>
            </button>
          )}
        </div>
      </header>}
      {ownsHeading && "subtitle" in data && data.subtitle && <p className="bm-rui-artifact-subtitle">{data.subtitle}</p>}
      {data.kind === "comparison" && (
        <ComparisonBlockView
          data={data}
          state={blockState}
          onState={updateBlockState}
          onQuickPrompt={onQuickPrompt}
          interactiveDisabled={interactiveDisabled}
        />
      )}
      {data.kind === "chart" && (
        <ChartBlockView
          data={data}
          isDark={isDark}
          state={blockState}
          onState={updateBlockState}
          svgRef={svgRef}
        />
      )}
      {data.kind === "timeline" && (
        <TimelineBlockView data={data} state={blockState} onState={updateBlockState} />
      )}
      {data.kind === "program" && (programBinding && !localPreview
        ? <ProgramUiHostView block={data} binding={programBinding} isDark={isDark} scopeKey={scopeKey}
            interactive={programInteractive} interactiveDisabled={interactiveDisabled}/>
        : <div className="bm-rui-degraded" role="status">程序界面未绑定已提交的 Host 回复，不能运行或交互。</div>)}
      {data.kind === "textReview" && (committedEditorReply&&boundPrincipal&&scopeKey&&!localPreview&&verificationState==="verified"
        ? <TextReviewView key={JSON.stringify([boundPrincipal,identityGeneration,scopeKey,committedEditorReply.taskId,committedEditorReply.replyId,parsed.blockId,parsed.version,data.source.sha256])}
            block={data} binding={{owner:boundPrincipal,generation:identityGeneration,scopeKey,taskId:committedEditorReply.taskId,replyId:committedEditorReply.replyId,blockId:parsed.blockId,revision:parsed.version}}
            active={!interactiveDisabled} onStageDraft={programInteractive?onStageDraft:undefined}/>
        : <div className="bm-rui-degraded" role="status">文本审阅未绑定已提交的 Host 原稿，不能应用建议。</div>)}
      {data.kind === "simulation" && <ReplySimulationView key={JSON.stringify([boundPrincipal,identityGeneration,scopeKey,parsed.blockId])} data={data} state={blockState} onState={updateBlockState} interactiveDisabled={interactiveDisabled} />}
      {data.kind === "composition" && (
        <ReplyCompositionView key={JSON.stringify([boundPrincipal,identityGeneration,scopeKey,committedEditorReply?.taskId,committedEditorReply?.replyId,parsed.blockId,data.version])} data={data} state={blockState} onState={updateBlockState}
          editorBinding={committedEditorReply&&boundPrincipal&&scopeKey&&!localPreview&&verificationState==="verified"?{owner:boundPrincipal,generation:identityGeneration,scopeKey,taskId:committedEditorReply.taskId,replyId:committedEditorReply.replyId,blockId:parsed.blockId,revision:data.version??REPLY_DOCUMENT_VERSION}:undefined}
          onStageDraft={committedEditorReply&&!localPreview?onStageDraft:undefined} onQuickPrompt={onQuickPrompt} interactiveDisabled={interactiveDisabled}
          renderBlock={(block, index) => <ReplyDocumentBlock
            blockId={deriveReplyBlockId(parsed.blockId.slice(0,40) + ":" + parsed.blockId.slice(-32), index, "child")}
            code={JSON.stringify(block)} closed isDark={isDark} scopeKey={scopeKey} principalId={boundPrincipal}
            onQuickPrompt={onQuickPrompt} interactiveDisabled={interactiveDisabled} verificationState={verificationState} />}
        />
      )}
      {ownsHeading && <footer className="bm-rui-artifact-details"><details className="bm-rui-type-details"><summary aria-label="组件详情"><Info size={14} aria-hidden="true"/></summary><span>{blockKindLabel(data.kind)}</span></details></footer>}
      {data.kind === "calculator" && (
        <CalculatorBlockView
          data={data}
          state={blockState}
          onState={updateBlockState}
          onReset={resetBlockState}
          onQuickPrompt={onQuickPrompt}
          interactiveDisabled={interactiveDisabled}
        />
      )}
    </section>
  );
}
