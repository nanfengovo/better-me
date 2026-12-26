/** @jsxRuntime automatic */
import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ChevronDown, Info, Pause, Play } from "lucide-react";
import { resolveMetricNumericPresentation } from "@better-me/agent-contracts";
import { AnimatedMetric } from "@better-me/ui/animated-metric";
import "@better-me/ui/animated-metric.css";
import type {
  InteractiveUiCallbackRef,
  InteractiveUiElementNode,
  InteractiveUiNode,
  InteractiveUiPropValue,
} from "@better-me/agent-contracts";
import {
  InteractiveUiReplyController,
  type InteractiveUiActionReceipt,
  type InteractiveUiBlockDraft,
  type InteractiveUiBlockViewState,
} from "../../services/interactive-ui-session";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import { TrustedRadioItem } from "./TrustedRadioItem";
import "./interactive-ui-catalog.css";

// ── Reply-Scoped Context (Shares `useValue` across all `bm-ui` blocks) ──

const InteractiveUiControllerContext = createContext<InteractiveUiReplyController | null>(null);

export interface InteractiveUiReplyProviderProps {
  /** In-memory lifetime only, never a persistence fallback. */
  replyKey?: string;
  storageKey?: string;
  blocks: readonly InteractiveUiBlockDraft[];
  isDark: boolean;
  children: ReactNode;
}

export function InteractiveUiReplyProvider({
  replyKey,
  storageKey,
  blocks,
  isDark,
  children,
}: InteractiveUiReplyProviderProps) {
  const { locale } = useUiPreferences();
  const reducedMotion = useReducedMotion();
  const hasBlocks = blocks.length > 0;
  const [controller, setController] = useState<InteractiveUiReplyController | null>(null);

  // An attachment to a different message or declaration always gets a
  // fresh controller. Without a confirmed owner/scope/reply there is no disk
  // access. Persist only a digest of the declaration, never its source.
  const declaration = useMemo(() => storageKey && blocks.length && blocks.every(block => block.closed)
    ? JSON.stringify(blocks) : undefined, [storageKey, blocks]);
  useEffect(() => {
    if (!hasBlocks) return;
    let live = true;
    let instance: InteractiveUiReplyController | undefined;
    const start = (key?: string) => {
      if (!live) return;
      instance = new InteractiveUiReplyController({ storageKey: key });
      setController(instance);
    };
    if (declaration && storageKey && globalThis.crypto?.subtle) {
      void globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(declaration)).then(bytes => {
        const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
        start(storageKey + ":" + digest);
      }, () => start());
    } else start();
    return () => {
      live = false;
      instance?.dispose();
    };
  }, [replyKey, storageKey, declaration, hasBlocks]);

  useEffect(() => {
    if (!controller || !hasBlocks) return;
    controller.sync(blocks, {
      locale: locale === "en" ? "en" : "zh",
      theme: isDark ? "dark" : "light",
      reducedMotion,
    });
  }, [controller, hasBlocks, blocks, locale, isDark, reducedMotion]);

  return (
    <InteractiveUiControllerContext.Provider value={controller}>
      {children}
    </InteractiveUiControllerContext.Provider>
  );
}

// ── Prop Helpers ────────────────────────────────────────────────────────

function asString(v: InteractiveUiPropValue | undefined, fallback = ""): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return fallback;
}

function asNumber(v: InteractiveUiPropValue | undefined, fallback: number): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function asBool(v: InteractiveUiPropValue | undefined, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback;
}

function asCb(v: InteractiveUiPropValue | undefined): string | undefined {
  if (v && typeof v === "object" && !Array.isArray(v) && "__bmCb" in v && typeof (v as InteractiveUiCallbackRef).__bmCb === "string") {
    return (v as InteractiveUiCallbackRef).__bmCb;
  }
  return undefined;
}

function normalizeTone(raw: InteractiveUiPropValue | undefined): "neutral" | "accent" | "good" | "warn" | "bad" {
  const s = asString(raw).toLowerCase();
  if (s === "accent" || s === "info" || s === "primary") return "accent";
  if (s === "good" || s === "success" || s === "positive") return "good";
  if (s === "warn" || s === "warning") return "warn";
  if (s === "bad" || s === "danger" || s === "error") return "bad";
  return "neutral";
}

const PREFIX_UNITS = new Set(["¥", "$", "€", "£"]);

function formatChartValue(value: number, unit: string): string {
  const num = value.toLocaleString();
  if (!unit) return num;
  if (PREFIX_UNITS.has(unit)) return `${unit}${num}`;
  return `${num} ${unit}`;
}

function renderHighlightedText(text: string, highlight: string, key?: number): ReactNode {
  const needle = highlight.trim();
  if (!needle) return text;
  const idx = text.indexOf(needle);
  const matchIdx = idx >= 0 ? idx : text.toLowerCase().indexOf(needle.toLowerCase());
  if (matchIdx < 0) return text;
  const before = text.slice(0, matchIdx);
  const hit = text.slice(matchIdx, matchIdx + needle.length);
  const after = text.slice(matchIdx + needle.length);
  return (
    <Fragment key={key}>
      {before}
      <mark className="bm-iui-evidence-mark">{hit}</mark>
      {after}
    </Fragment>
  );
}

interface NormalizedOption {
  value: InteractiveUiPropValue;
  label: string;
  description?: string;
  tone?: "good" | "bad" | "neutral";
}

function normalizeOptions(raw: InteractiveUiPropValue | undefined): NormalizedOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, index): NormalizedOption => {
    if (typeof item === "string" || typeof item === "number") {
      return { value: typeof item === "string" ? item : item, label: String(item) };
    }
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const obj = item as Record<string, InteractiveUiPropValue>;
      const label = asString(obj.label ?? obj.text ?? obj.value, `Option ${index + 1}`);
      const value = obj.value !== undefined ? obj.value : index;
      const description = obj.description !== undefined ? asString(obj.description) : undefined;
      const rawTone = asString(obj.tone).toLowerCase();
      const tone = rawTone === "good" || rawTone === "success" ? "good" : rawTone === "bad" || rawTone === "danger" ? "bad" : undefined;
      return { value, label, description, tone };
    }
    return { value: index, label: `Option ${index + 1}` };
  });
}

function optionsEqual(a: InteractiveUiPropValue | undefined, b: InteractiveUiPropValue): boolean {
  if (a === b) return true;
  if (a === undefined || a === null) return false;
  return String(a) === String(b);
}

const CHART_COLORS = ["var(--ui-action, #1364c8)", "#0ea5e9", "#10b981", "#6366f1", "#f59e0b", "#ec4899"];

// ── Specialized Sub-Components ──────────────────────────────────────────

const InteractiveChart = memo(function InteractiveChart({
  props,
  onDispatch,
  disabled,
}: {
  props: Record<string, InteractiveUiPropValue>;
  onDispatch: (cbId: string, payload?: unknown) => void;
  disabled: boolean;
}) {
  const kind = asString(props.kind, "bar").toLowerCase() === "line" ? "line" : "bar";
  const labels = Array.isArray(props.labels) ? props.labels.map((l) => asString(l)) : [];
  const unit = asString(props.unit);
  const activeIndex = props.activeIndex !== undefined ? asNumber(props.activeIndex, -1) : -1;
  const onSelectCb = asCb(props.onSelect ?? props.onChange);
  const [hovered, setHovered] = useState<number | null>(null);

  const series = useMemo(() => {
    if (Array.isArray(props.series) && props.series.length > 0) {
      return props.series.map((s, idx) => {
        const obj = s && typeof s === "object" && !Array.isArray(s) ? (s as Record<string, InteractiveUiPropValue>) : {};
        const data = Array.isArray(obj.data) ? obj.data.map((d) => asNumber(d, 0)) : [];
        return { label: asString(obj.label ?? obj.name, `Series ${idx + 1}`), data, color: CHART_COLORS[idx % CHART_COLORS.length]! };
      });
    }
    if (Array.isArray(props.data)) {
      return [{ label: asString(props.label, ""), data: props.data.map((d) => asNumber(d, 0)), color: CHART_COLORS[0]! }];
    }
    return [];
  }, [props.series, props.data, props.label]);

  const pointCount = Math.max(labels.length, ...series.map((s) => s.data.length), 0);
  if (pointCount === 0 || series.length === 0) return null;

  const allValues = series.flatMap((s) => s.data);
  const minVal = Math.min(0, ...allValues);
  const maxVal = Math.max(1, ...allValues);
  const span = Math.max(1e-6, maxVal - minVal);
  const focusIdx = hovered ?? (activeIndex >= 0 ? activeIndex : null);

  if (kind === "bar" && series.length === 1 && pointCount <= 6) {
    const s = series[0]!;
    const rowH = 30;
    const svgH = pointCount * rowH + 8;
    const barMaxW = 220;
    return (
      <div className="bm-iui-chart">
        <svg viewBox={`0 0 420 ${svgH}`} role="img" aria-label={asString(props.label, "Chart")}>
          {Array.from({ length: pointCount }).map((_, i) => {
            const val = s.data[i] ?? 0;
            const y = 4 + i * rowH;
            const w = Math.max(4, Math.round((Math.max(0, val) / Math.max(1e-6, maxVal)) * barMaxW));
            const isActive = focusIdx === i;
            return (
              <g
                key={i}
                style={{ cursor: onSelectCb && !disabled ? "pointer" : "default" }}
                onMouseEnter={() => setHovered(i)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => { if (onSelectCb && !disabled) onDispatch(onSelectCb, i); }}
              >
                <text x={0} y={y + 15} fill="var(--ui-text-secondary, #334155)" fontSize={12}>
                  {(labels[i] ?? `#${i + 1}`).slice(0, 14)}
                </text>
                <rect x={108} y={y + 2} width={barMaxW} height={18} rx={5} fill="var(--ui-surface-soft, #e5ecf6)" />
                <rect
                  x={108}
                  y={y + 2}
                  width={w}
                  height={18}
                  rx={5}
                  fill={s.color}
                  opacity={focusIdx !== null && !isActive ? 0.62 : 1}
                />
                <text x={338} y={y + 15} fill="var(--ui-text, #0f172a)" fontSize={12} fontWeight={600}>
                  {formatChartValue(val, unit)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  // Multi-series bar or line chart
  const W = 420;
  const H = 160;
  const padL = 38;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const yOf = (v: number) => padT + innerH - ((v - minVal) / span) * innerH;
  const xOf = (i: number) => pointCount === 1 ? padL + innerW / 2 : padL + (i / (pointCount - 1)) * innerW;

  return (
    <div className="bm-iui-chart">
      {series.some((s) => s.label) && (
        <div className="bm-iui-chart-legend">
          {series.map((s, idx) => (
            <span key={idx} className="bm-iui-chart-legend-item">
              <span className="bm-iui-chart-dot" style={{ background: s.color }} />
              <span>{s.label}</span>
              {focusIdx !== null && s.data[focusIdx] !== undefined && (
                <strong>{formatChartValue(s.data[focusIdx]!, unit)}</strong>
              )}
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={asString(props.label, "Chart")}>
        {[0, 0.5, 1].map((t, idx) => {
          const val = minVal + span * (1 - t);
          const y = padT + innerH * t;
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--ui-border, #d5dfec)" strokeDasharray="3 3" />
              <text x={padL - 6} y={y + 4} textAnchor="end" fill="var(--ui-text-muted, #52627a)" fontSize={10.5}>
                {Math.round(val)}
              </text>
            </g>
          );
        })}
        {kind === "line" ? (
          series.map((s, sIdx) => {
            const pts = s.data.map((v, i) => `${xOf(i)},${yOf(v)}`).join(" ");
            return (
              <g key={sIdx}>
                <polyline fill="none" stroke={s.color} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" points={pts} />
                {s.data.map((v, i) => (
                  <circle
                    key={i}
                    cx={xOf(i)}
                    cy={yOf(v)}
                    r={focusIdx === i ? 5 : 3.2}
                    fill={s.color}
                    style={{ cursor: onSelectCb && !disabled ? "pointer" : "default" }}
                    onMouseEnter={() => setHovered(i)}
                    onMouseLeave={() => setHovered(null)}
                    onClick={() => { if (onSelectCb && !disabled) onDispatch(onSelectCb, i); }}
                  />
                ))}
              </g>
            );
          })
        ) : (
          Array.from({ length: pointCount }).map((_, i) => {
            const slotW = innerW / pointCount;
            const barW = Math.max(6, Math.min(28, (slotW * 0.72) / series.length));
            const groupStart = padL + i * slotW + (slotW - barW * series.length) / 2;
            const baseZero = yOf(0);
            return series.map((s, sIdx) => {
              const v = s.data[i] ?? 0;
              const y = v >= 0 ? yOf(v) : baseZero;
              const h = Math.max(2, Math.abs(yOf(v) - baseZero));
              return (
                <rect
                  key={`${i}-${sIdx}`}
                  x={groupStart + sIdx * barW}
                  y={y}
                  width={Math.max(4, barW - 2)}
                  height={h}
                  rx={3}
                  fill={s.color}
                  opacity={focusIdx !== null && focusIdx !== i ? 0.6 : 1}
                  style={{ cursor: onSelectCb && !disabled ? "pointer" : "default" }}
                  onMouseEnter={() => setHovered(i)}
                  onMouseLeave={() => setHovered(null)}
                  onClick={() => { if (onSelectCb && !disabled) onDispatch(onSelectCb, i); }}
                />
              );
            });
          })
        )}
        {labels.map((lbl, i) => {
          const step = Math.max(1, Math.ceil(pointCount / 6));
          if (i % step !== 0 && i !== pointCount - 1) return null;
          const x = kind === "line" ? xOf(i) : padL + (i + 0.5) * (innerW / pointCount);
          return (
            <text key={i} x={x} y={H - 6} textAnchor="middle" fill="var(--ui-text-muted, #52627a)" fontSize={10.5}>
              {lbl.slice(0, 10)}
            </text>
          );
        })}
      </svg>
    </div>
  );
});

const InteractiveTimeline = memo(function InteractiveTimeline({
  props,
  onDispatch,
  disabled,
  reducedMotion,
}: {
  props: Record<string, InteractiveUiPropValue>;
  onDispatch: (cbId: string, payload?: unknown) => void;
  disabled: boolean;
  reducedMotion: boolean;
}) {
  const { t } = useUiPreferences();
  const durationMs = Math.max(100, Math.min(60_000, Math.round(asNumber(props.durationMs, 3000))));
  const positionMs = Math.max(0, Math.min(durationMs, Math.round(asNumber(props.positionMs, 0))));
  const onSeekCb = asCb(props.onSeek ?? props.onChange);
  const onTogglePlayCb = asCb(props.onTogglePlay);
  const controlledPlaying = props.playing !== undefined ? asBool(props.playing) : undefined;
  const [localPlaying, setLocalPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const playing = controlledPlaying ?? localPlaying;

  const posRef = useRef(positionMs);
  posRef.current = positionMs;

  useEffect(() => {
    if (!playing || disabled || !onSeekCb || reducedMotion) return;
    const tickMs = 80;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      const next = posRef.current + Math.round(tickMs * speed);
      if (next >= durationMs) {
        onDispatch(onSeekCb, durationMs);
        if (controlledPlaying === undefined) setLocalPlaying(false);
        else if (onTogglePlayCb) onDispatch(onTogglePlayCb, false);
      } else {
        onDispatch(onSeekCb, next);
      }
    }, tickMs);
    return () => clearInterval(timer);
  }, [playing, disabled, onSeekCb, onTogglePlayCb, controlledPlaying, durationMs, speed, reducedMotion, onDispatch]);

  const togglePlay = () => {
    if (disabled) return;
    if (positionMs >= durationMs && onSeekCb) onDispatch(onSeekCb, 0);
    if (onTogglePlayCb) onDispatch(onTogglePlayCb, !playing);
    else setLocalPlaying((prev) => !prev);
  };

  return (
    <div className="bm-iui-timeline">
      <div className="bm-iui-timeline-head">
        <strong>{asString(props.label, t("时间轴", "Timeline"))}</strong>
        <span>{(positionMs / 1000).toFixed(2)}s / {(durationMs / 1000).toFixed(2)}s</span>
      </div>
      <div className="bm-iui-timeline-row">
        <button type="button" className="bm-iui-btn" data-variant="primary" data-size="sm" disabled={disabled || !onSeekCb} onClick={togglePlay}>
          {playing ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
          <span>{playing ? t("暂停", "Pause") : t("播放", "Play")}</span>
        </button>
        <input
          type="range"
          min={0}
          max={durationMs}
          step={Math.max(10, Math.round(durationMs / 120))}
          value={positionMs}
          disabled={disabled || !onSeekCb}
          aria-label={asString(props.label, t("时间进度", "Time position"))}
          onChange={(e) => {
            if (onSeekCb) onDispatch(onSeekCb, Number(e.currentTarget.value));
          }}
        />
        <select
          className="bm-iui-select"
          aria-label={t("倍速", "Playback speed")}
          value={speed}
          disabled={disabled}
          onChange={(e) => setSpeed(Number(e.currentTarget.value))}
        >
          <option value={0.5}>0.5×</option>
          <option value={1}>1.0×</option>
          <option value={2}>2.0×</option>
        </select>
      </div>
    </div>
  );
});

const SAFE_SVG_ATTRS = new Set([
  "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height",
  "d", "points", "fill", "stroke", "strokeWidth", "stroke-width", "strokeDasharray",
  "stroke-dasharray", "strokeLinecap", "strokeLinejoin", "opacity", "fillOpacity",
  "strokeOpacity", "transform", "fontSize", "font-size", "fontWeight", "textAnchor",
  "text-anchor", "dominantBaseline",
]);

function renderSvgChild(node: InteractiveUiNode, key: number): ReactNode {
  if (typeof node === "string") return node;
  if (node.tag === "Fragment") return <Fragment key={key}>{node.children.map((c, i) => renderSvgChild(c, i))}</Fragment>;
  const safeProps: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(node.props)) {
    if (!SAFE_SVG_ATTRS.has(k)) continue;
    if (typeof v === "string" || typeof v === "number") {
      const camelKey = k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      safeProps[camelKey] = v;
    }
  }
  const kids = node.children.map((c, i) => renderSvgChild(c, i));
  switch (node.tag) {
    case "g": return <g key={key} {...safeProps}>{kids}</g>;
    case "rect": return <rect key={key} {...safeProps} />;
    case "circle": return <circle key={key} {...safeProps} />;
    case "ellipse": return <ellipse key={key} {...safeProps} />;
    case "line": return <line key={key} {...safeProps} />;
    case "polyline": return <polyline key={key} {...safeProps} />;
    case "polygon": return <polygon key={key} {...safeProps} />;
    case "path": return <path key={key} {...safeProps} />;
    case "text": return <text key={key} {...safeProps}>{kids}</text>;
    case "tspan": return <tspan key={key} {...safeProps}>{kids}</tspan>;
    default: return null;
  }
}

function InteractiveStageButton({
  label,
  variant,
  size,
  disabled,
  cbId,
  stageDraft,
  onDispatch,
  onStageDraft,
  fallbackChildren,
}: {
  label: string;
  variant: "primary" | "secondary" | "ghost" | "danger";
  size: "sm" | "md";
  disabled: boolean;
  cbId?: string;
  stageDraft: string;
  onDispatch: (cbId: string, payload?: unknown) => void;
  onStageDraft?: (text: string) => boolean;
  fallbackChildren: ReactNode;
}) {
  const { t } = useUiPreferences();
  const [staged, setStaged] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const oversized = stageDraft.length > 4000;
  const canAct = !disabled && !oversized && Boolean(cbId || (stageDraft && onStageDraft));
  return (
    <button
      type="button"
      className="bm-iui-btn"
      data-variant={variant}
      data-size={size}
      data-staged={staged ? "true" : undefined}
      title={oversized ? t("草稿超出 4000 字符，请缩短后重试", "Draft exceeds 4,000 characters; shorten it before staging") : undefined}
      disabled={!canAct}
      onClick={() => {
        if (!canAct) return;
        // Stage the accepted view before any same-click local mutation; the
        // guarded handler refuses stale or rejected drafts.
        if (stageDraft && onStageDraft) {
          const ok = onStageDraft(stageDraft);
          if (ok === false) return;
          setStaged(true);
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => setStaged(false), 1800);
        }
        if (cbId) onDispatch(cbId);
      }}
    >
      {staged ? t("✓ 已填入输入框", "✓ Added to composer") : label || fallbackChildren}
    </button>
  );
}

/** Keep user's keystrokes and caret in the host control while QuickJS is
 * applying changes. The worker output remains authoritative for the staged
 * draft; the optimistic buffer is only displayed until the queue settles. */
function InteractiveTextEditor({
  label, value, placeholder, rows, disabled, stageBlocked, onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  rows?: number;
  disabled: boolean;
  stageBlocked: boolean;
  onChange: (text: string) => void;
}) {
  const [optimistic, setOptimistic] = useState<string | null>(null);
  useEffect(() => {
    if (!stageBlocked) setOptimistic(null);
  }, [stageBlocked, value]);
  const visibleValue = optimistic ?? value;
  const change = (text: string) => {
    if (disabled) return;
    setOptimistic(text);
    onChange(text);
  };
  return (
    <label className="bm-iui-field">
      {label && <span className="bm-iui-field-label">{label}</span>}
      {rows === undefined ? (
        <input type="text" className="bm-iui-input" value={visibleValue} placeholder={placeholder}
          disabled={disabled} onChange={e => change(e.currentTarget.value)} />
      ) : (
        <textarea rows={rows} className="bm-iui-textarea" value={visibleValue} placeholder={placeholder}
          disabled={disabled} onChange={e => change(e.currentTarget.value)} />
      )}
    </label>
  );
}

/** Draft follows native pointer/keyboard immediately; no callback is skipped,
 * and no computed value is guessed. An exact receipt clears only its own
 * latest draft. The fixed accepted tree remains the source of derived results. */
function InteractiveNativeSlider({label, min, max, step, value, unit, disabled, callbackId, sliderOrigin, acceptedSourceRevision, onDispatch}: {
  label: string; min: number; max: number; step: number; value: number; unit: string;
  disabled: boolean; callbackId?: string; sliderOrigin: string; acceptedSourceRevision?: number;
  onDispatch: (cbId: string, payload?: unknown, expectedSourceRevision?: number, sliderOrigin?: string) => Promise<InteractiveUiActionReceipt> | undefined;
}) {
  const controller = useContext(InteractiveUiControllerContext);
  const {t} = useUiPreferences();
  const revision = useSyncExternalStore(
    useCallback(cb => controller ? controller.subscribe(cb) : () => {}, [controller]),
    () => controller?.getSourceRevision() ?? -1,
    () => -1,
  );
  const unavailable = disabled || acceptedSourceRevision !== revision;
  const identity = JSON.stringify([revision, callbackId, sliderOrigin, min, max, step]);
  const serial = useRef(0);
  const [draft, setDraft] = useState<{identity: string; controller: InteractiveUiReplyController; serial: number; value: number} | null>(null);
  const [failure, setFailure] = useState<{identity: string; controller: InteractiveUiReplyController} | null>(null);
  const currentDraft = !unavailable && draft?.identity === identity && draft.controller === controller ? draft : null;
  const visible = currentDraft?.value ?? value;
  const rejected = !unavailable && !currentDraft && failure?.identity === identity && failure.controller === controller;
  const change = (next: number) => {
    if (unavailable || !callbackId || !controller || !Number.isFinite(next)) return;
    const receipt = onDispatch(callbackId, next, revision, sliderOrigin);
    if (!receipt) return;
    const issued = ++serial.current;
    setFailure(null);
    setDraft({identity, controller, serial: issued, value: next});
    void receipt.then(outcome => {
      if (serial.current !== issued) return;
      setDraft(current => current?.serial === issued ? null : current);
      if (outcome === "rejected") setFailure({identity, controller});
    });
  };
  return (
    <label className="bm-iui-slider">
      <span className="bm-iui-slider-head">
        <span>{label}</span>
        <strong>{visible}{unit ? ` ${unit}` : ""}{currentDraft ? <small> · {t("更新中", "Updating")}</small> : rejected ? <small role="status"> · {t("更新未接受", "Update not accepted")}</small> : null}</strong>
      </span>
      <input type="range" min={min} max={max} step={step} value={visible}
        aria-label={label || t("滑块", "Slider")} aria-busy={Boolean(currentDraft)} disabled={unavailable}
        onChange={e => change(Number(e.currentTarget.value))} />
    </label>
  );
}

// ── Core Recursive 24-Component Tree Renderer ───────────────────────────

function NativeNumericMetric({ props, size, tone, allowMotion }: { props: Record<string, InteractiveUiPropValue>; size: string; tone?: string; allowMotion: boolean }) {
  const { locale } = useUiPreferences();
  const numeric = resolveMetricNumericPresentation(props);
  if (!numeric) return null;
  return <div className="bm-iui-metric" data-size={size} data-tone={tone}>
    <AnimatedMetric {...numeric} locale={locale === "zh" ? "zh-CN" : "en-US"} motion={allowMotion ? numeric.motion : "none"} />
  </div>;
}

function renderInteractiveNode(
  node: InteractiveUiNode,
  key: number,
  onDispatch: (cbId: string, payload?: unknown, expectedSourceRevision?: number, sliderOrigin?: string, interaction?: CatalogInteraction) => Promise<InteractiveUiActionReceipt> | undefined,
  disabled: boolean,
  reducedMotion: boolean,
  highlightNeedle?: string,
  onStageDraft?: (text: string) => boolean,
  stageBlocked = false,
  metricMotionAllowed = false,
  acceptedSourceRevision?: number,
): ReactNode {
  if (typeof node === "string") {
    return highlightNeedle ? renderHighlightedText(node, highlightNeedle, key) : node;
  }

  const p = node.props;
  const renderKids = (needle?: string) =>
    node.children.map((child, idx) => renderInteractiveNode(child, idx, onDispatch, disabled, reducedMotion, needle, onStageDraft, stageBlocked, metricMotionAllowed, acceptedSourceRevision));

  switch (node.tag) {
    case "Fragment":
      return <Fragment key={key}>{renderKids(highlightNeedle)}</Fragment>;

    // ── Layout (5) ──
    case "Stack": {
      const gapRaw = asString(p.gap, "md").toLowerCase();
      const gap = gapRaw === "sm" || gapRaw === "compact" ? "sm" : gapRaw === "lg" || gapRaw === "spacious" ? "lg" : "md";
      const surface = asString(p.surface, "none") === "subtle" ? "subtle" : "none";
      const align = asString(p.align);
      return (
        <div key={key} className="bm-iui-stack" data-gap={gap} data-surface={surface} data-align={align || undefined}>
          {renderKids(highlightNeedle)}
        </div>
      );
    }

    case "Row": {
      const gapRaw = asString(p.gap, "md").toLowerCase();
      const gap = gapRaw === "sm" || gapRaw === "compact" ? "sm" : gapRaw === "lg" || gapRaw === "spacious" ? "lg" : "md";
      const justify = asString(p.justify, "start");
      const wrap = p.wrap === false ? "false" : "true";
      return (
        <div key={key} className="bm-iui-row" data-gap={gap} data-justify={justify} data-wrap={wrap}>
          {renderKids(highlightNeedle)}
        </div>
      );
    }

    case "Grid": {
      const cols = p.cols !== undefined || p.columns !== undefined
        ? Math.max(1, Math.min(4, Math.round(asNumber(p.cols ?? p.columns, 2))))
        : undefined;
      const minPx = Math.max(96, Math.min(320, Math.round(asNumber(p.min, 140))));
      const elementKids = node.children.filter((c): c is InteractiveUiElementNode => typeof c !== "string");
      const isMetricBand = elementKids.length >= 2 && elementKids.every((c) => c.tag === "Metric");
      const style = {
        "--iui-grid-min": `${minPx}px`,
        ...(cols ? { "--iui-grid-cols": String(cols) } : {}),
      } as CSSProperties;
      return (
        <div key={key} className="bm-iui-grid" data-cols={cols} data-metric-band={isMetricBand ? "true" : undefined} style={style}>
          {renderKids(highlightNeedle)}
        </div>
      );
    }

    case "Divider": {
      const label = asString(p.label);
      return <div key={key} className="bm-iui-divider" role="separator">{label || null}</div>;
    }

    case "Callout": {
      const title = asString(p.title);
      const tone = normalizeTone(p.tone ?? "accent");
      const needle = asString(p.highlightText);
      const bodyText = asString(p.text);
      return (
        <aside key={key} className="bm-iui-callout" data-tone={tone}>
          {title && <div className="bm-iui-callout-title">{title}</div>}
          <div className="bm-iui-callout-content">
            {bodyText ? renderHighlightedText(bodyText, needle) : renderKids(needle || undefined)}
          </div>
        </aside>
      );
    }

    // ── Display & Data (8) ──
    case "Heading": {
      const level = Math.max(1, Math.min(3, Math.round(asNumber(p.level, 2))));
      const text = asString(p.text);
      const content = text || renderKids(highlightNeedle);
      if (level === 1) return <h3 key={key} className="bm-iui-heading" data-level="1">{content}</h3>;
      if (level === 3) return <h5 key={key} className="bm-iui-heading" data-level="3">{content}</h5>;
      return <h4 key={key} className="bm-iui-heading" data-level="2">{content}</h4>;
    }

    case "Text": {
      const variant = asString(p.variant, "body").toLowerCase();
      const tone = p.tone ? normalizeTone(p.tone) : undefined;
      const lang = asString(p.lang ?? p.language) || undefined;
      const text = asString(p.text);
      return (
        <p key={key} className="bm-iui-text" data-variant={variant} data-tone={tone} lang={lang}>
          {text ? (highlightNeedle ? renderHighlightedText(text, highlightNeedle) : text) : renderKids(highlightNeedle)}
        </p>
      );
    }

    case "Badge": {
      const label = asString(p.label ?? p.text);
      const tone = normalizeTone(p.tone ?? "neutral");
      return <span key={key} className="bm-iui-badge" data-tone={tone}>{label || renderKids()}</span>;
    }

    case "Metric": {
      const label = asString(p.label);
      const value = asString(p.value);
      const unit = asString(p.unit);
      const delta = asString(p.delta);
      const size = asString(p.size, p.large === true ? "lg" : "md").toLowerCase();
      const tone = p.tone ? normalizeTone(p.tone) : undefined;
      if (resolveMetricNumericPresentation(p)) {
        return <NativeNumericMetric key={key} props={p} size={size} tone={tone} allowMotion={metricMotionAllowed && !reducedMotion && !disabled} />;
      }
      return (
        <dl key={key} className="bm-iui-metric" data-size={size} data-tone={tone}>
          <dt>{label}</dt>
          <dd>
            <span>{value}</span>
            {unit && <span className="bm-iui-metric-unit">{unit}</span>}
            {delta && <span className="bm-iui-metric-delta">{delta}</span>}
          </dd>
        </dl>
      );
    }

    case "Progress": {
      const max = Math.max(1e-6, asNumber(p.max, 100));
      const val = Math.max(0, Math.min(max, asNumber(p.value, 0)));
      const pct = Math.round((val / max) * 1000) / 10;
      const label = asString(p.label);
      const unit = asString(p.unit);
      const tone = p.tone ? normalizeTone(p.tone) : undefined;
      return (
        <div key={key} className="bm-iui-progress" data-tone={tone} role="progressbar" aria-valuenow={val} aria-valuemin={0} aria-valuemax={max} aria-label={label || "Progress"}>
          <div className="bm-iui-progress-head">
            <span>{label}</span>
            <strong>{val} / {max}{unit ? ` ${unit}` : ""}</strong>
          </div>
          <div className="bm-iui-progress-track">
            <div className="bm-iui-progress-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>
      );
    }

    case "Chart":
      return <InteractiveChart key={key} props={p} onDispatch={onDispatch} disabled={disabled} />;

    case "Table": {
      const columns = Array.isArray(p.columns) ? p.columns.map((c) => asString(c)) : [];
      const rows = Array.isArray(p.rows) ? p.rows : [];
      const isNumericCell = (val: string) => /^[$¥€£+-]?\d[\d,.]*(?:\s?[%a-zA-Z]+)?$/.test(val.trim());
      const numericCols = columns.map((_, cIdx) => {
        if (cIdx === 0 || rows.length === 0) return false;
        return rows.every((row) => Array.isArray(row) && isNumericCell(asString(row[cIdx])));
      });
      return (
        <div key={key} className="bm-iui-table-wrap">
          <table className="bm-iui-table">
            {columns.length > 0 && (
              <thead>
                <tr>
                  {columns.map((col, idx) => (
                    <th key={idx} className={numericCols[idx] ? "is-num" : undefined}>{col}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {rows.map((row, rIdx) => {
                const cells = Array.isArray(row) ? row : [];
                return (
                  <tr key={rIdx}>
                    {cells.map((cell, cIdx) => {
                      const str = asString(cell);
                      const isNumeric = numericCols[cIdx] || (cIdx > 0 && isNumericCell(str));
                      return <td key={cIdx} className={isNumeric ? "is-num" : undefined}>{str}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }

    case "Accordion": {
      const title = asString(p.title ?? p.label, "Details");
      const badge = asString(p.badge);
      const defaultOpen = asBool(p.defaultOpen, false);
      return (
        <details key={key} className="bm-iui-accordion" open={defaultOpen || undefined}>
          <summary>
            <span>{title}</span>
            <span className="bm-iui-row" data-gap="sm">
              {badge && <span className="bm-iui-badge">{badge}</span>}
              <ChevronDown size={15} className="bm-iui-accordion-chevron" aria-hidden="true" />
            </span>
          </summary>
          <div className="bm-iui-accordion-body">{renderKids(highlightNeedle)}</div>
        </details>
      );
    }

    // ── Input & Controls (9) ──
    case "Button": {
      const label = asString(p.label);
      const variantRaw = asString(p.variant, "secondary").toLowerCase();
      const variant = variantRaw === "primary" || variantRaw === "ghost" || variantRaw === "danger" ? variantRaw : "secondary";
      const size = asString(p.size, "md").toLowerCase() === "sm" ? "sm" : "md";
      const cbId = asCb(p.onClick ?? p.onPress);
      const stageDraft = asString(p.stageDraft);
      const isDisabled = disabled || asBool(p.disabled);
      if (stageDraft.trim()) {
        return (
          <InteractiveStageButton
            key={key}
            label={label}
            variant={variant}
            size={size}
            disabled={isDisabled || stageBlocked}
            cbId={cbId}
            stageDraft={stageDraft}
            onDispatch={onDispatch}
            onStageDraft={onStageDraft}
            fallbackChildren={renderKids()}
          />
        );
      }
      const btnDisabled = isDisabled || !cbId;
      return (
        <button
          key={key}
          type="button"
          className="bm-iui-btn"
          data-variant={variant}
          data-size={size}
          disabled={btnDisabled}
          onClick={() => { if (cbId && !btnDisabled) onDispatch(cbId, undefined, undefined, undefined, { button: label }); }}
        >
          {label || renderKids()}
        </button>
      );
    }

    case "Radio": {
      const label = asString(p.label);
      const options = normalizeOptions(p.options);
      const currentVal = p.value;
      const layout = asString(p.layout, "column") === "grid" ? "grid" : "column";
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      const restingIndex = Math.max(0, options.findIndex((opt) => optionsEqual(currentVal, opt.value)));
      return (
        <div key={key} className="bm-iui-radio-group" data-slot="radio-group" role="radiogroup" aria-label={label || "Options"} aria-disabled={isDisabled}>
          {label && <div className="bm-iui-radio-label">{label}</div>}
          <div className="bm-iui-radio-list" data-layout={layout}>
            {options.map((opt, idx) => (
              <TrustedRadioItem
                key={idx}
                className="bm-iui-radio-card"
                indicatorClassName="bm-iui-radio-dot"
                tone={opt.tone}
                selected={optionsEqual(currentVal, opt.value)}
                tabStop={restingIndex === idx}
                disabled={isDisabled}
                onSelect={() => { if (cbId && !isDisabled) onDispatch(cbId, opt.value); }}
              >
                <span className="bm-iui-radio-copy">
                  <span>{opt.label}</span>
                  {opt.description && <span className="bm-iui-radio-desc">{opt.description}</span>}
                </span>
              </TrustedRadioItem>
            ))}
          </div>
        </div>
      );
    }

    case "Tabs": {
      const options = normalizeOptions(p.options);
      const currentVal = p.value;
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      return (
        <div key={key} className="bm-iui-tabs" role="tablist">
          {options.map((opt, idx) => {
            const selected = optionsEqual(currentVal, opt.value);
            return (
              <button
                key={idx}
                type="button"
                role="tab"
                aria-selected={selected}
                className="bm-iui-tab"
                disabled={isDisabled}
                onClick={() => { if (cbId && !isDisabled) onDispatch(cbId, opt.value); }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      );
    }

    case "Checkbox": {
      const label = asString(p.label);
      const description = asString(p.description);
      const checked = asBool(p.checked);
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      return (
        <label key={key} className="bm-iui-checkbox" data-checked={checked ? "true" : "false"}>
          <input
            type="checkbox"
            checked={checked}
            disabled={isDisabled}
            onChange={(e) => { if (cbId && !isDisabled) onDispatch(cbId, e.currentTarget.checked); }}
          />
          <span className="bm-iui-checkbox-text">
            <span className="bm-iui-checkbox-label">{label || renderKids()}</span>
            {description && <span className="bm-iui-checkbox-desc">{description}</span>}
          </span>
        </label>
      );
    }

    case "Switch": {
      const label = asString(p.label);
      const checked = asBool(p.checked);
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      return (
        <label key={key} className="bm-iui-switch-row">
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label || "Toggle"}
            className="bm-iui-switch"
            disabled={isDisabled}
            onClick={() => { if (cbId && !isDisabled) onDispatch(cbId, !checked); }}
          />
          <span>{label}</span>
        </label>
      );
    }

    case "Slider": {
      const label = asString(p.label);
      const min = asNumber(p.min, 0);
      const max = asNumber(p.max, 100);
      const step = Math.max(1e-6, asNumber(p.step, 1));
      const val = Math.min(max, Math.max(min, asNumber(p.value, min)));
      const unit = asString(p.unit);
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      return <InteractiveNativeSlider key={key} label={label} min={min} max={max} step={step}
        value={val} unit={unit} callbackId={cbId} sliderOrigin={asString(p.__bmSliderOrigin)}
        disabled={isDisabled} acceptedSourceRevision={acceptedSourceRevision} onDispatch={onDispatch} />;
    }

    case "Input": {
      const label = asString(p.label);
      const value = asString(p.value);
      const placeholder = asString(p.placeholder);
      const inputType = asString(p.type, "text") === "number" ? "number" : "text";
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      if (inputType === "text") {
        return <InteractiveTextEditor key={key} label={label} value={value} placeholder={placeholder}
          disabled={isDisabled} stageBlocked={stageBlocked}
          onChange={text => { if (cbId) onDispatch(cbId, text, undefined, undefined, "entry"); }} />;
      }
      return (
        <label key={key} className="bm-iui-field">
          {label && <span className="bm-iui-field-label">{label}</span>}
          <input
            type={inputType}
            className="bm-iui-input"
            value={value}
            placeholder={placeholder}
            disabled={isDisabled}
            onChange={(e) => {
              if (!cbId || isDisabled) return;
              onDispatch(cbId, Number(e.currentTarget.value), undefined, undefined, "entry");
            }}
          />
        </label>
      );
    }

    case "Textarea": {
      const label = asString(p.label);
      const value = asString(p.value);
      const placeholder = asString(p.placeholder);
      const rows = Math.max(2, Math.min(10, Math.round(asNumber(p.rows, 3))));
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      return <InteractiveTextEditor key={key} label={label} value={value} placeholder={placeholder} rows={rows}
        disabled={isDisabled} stageBlocked={stageBlocked}
        onChange={text => { if (cbId) onDispatch(cbId, text, undefined, undefined, "entry"); }} />;
    }

    case "Select": {
      const label = asString(p.label);
      const options = normalizeOptions(p.options);
      const value = asString(p.value);
      const cbId = asCb(p.onChange);
      const isDisabled = disabled || asBool(p.disabled) || !cbId;
      return (
        <label key={key} className="bm-iui-field">
          {label && <span className="bm-iui-field-label">{label}</span>}
          <select
            className="bm-iui-select"
            value={value}
            disabled={isDisabled}
            onChange={(e) => { if (cbId && !isDisabled) onDispatch(cbId, e.currentTarget.value); }}
          >
            {options.map((opt, idx) => (
              <option key={idx} value={String(opt.value)}>{opt.label}</option>
            ))}
          </select>
        </label>
      );
    }

    // ── Graphics & Timeline (2) ──
    case "Scene": {
      const viewBox = asString(p.viewBox, "0 0 360 180");
      const label = asString(p.label);
      const onPointCb = asCb(p.onPoint ?? p.onClick);
      return (
        <figure key={key} className="bm-iui-scene">
          {label && <figcaption>{label}</figcaption>}
          <svg
            viewBox={viewBox}
            role="img"
            aria-label={label || "Vector scene"}
            onClick={(e) => {
              if (!onPointCb || disabled) return;
              const svg = e.currentTarget;
              const rect = svg.getBoundingClientRect();
              const parts = viewBox.trim().split(/[\s,]+/).map(Number);
              if (parts.length === 4 && rect.width > 0 && rect.height > 0) {
                const vx = parts[0]! + ((e.clientX - rect.left) / rect.width) * parts[2]!;
                const vy = parts[1]! + ((e.clientY - rect.top) / rect.height) * parts[3]!;
                onDispatch(onPointCb, { x: Math.round(vx * 100) / 100, y: Math.round(vy * 100) / 100 });
              }
            }}
          >
            {node.children.map((child, idx) => renderSvgChild(child, idx))}
          </svg>
        </figure>
      );
    }

    case "Timeline":
      return <InteractiveTimeline key={key} props={p} onDispatch={onDispatch} disabled={disabled} reducedMotion={reducedMotion} />;

    default:
      return null;
  }
}

// ── Public Inline Surface Component (Rendered inside AgentMarkdownRenderer) ──

// Optional host observation of accepted actions. Neither callback IDs, input
// payloads, guest state nor program source are supplied to the observer.
export type CatalogInteraction = "entry" | { button: string };
export interface InteractiveUiFenceBlockProps {
  onReadyChange?: (ready: boolean) => void;
  onInteraction?: (receipt: Promise<InteractiveUiActionReceipt>, interaction?: CatalogInteraction) => void;
  blockIndex: number;
  isDark: boolean;
  interactiveDisabled?: boolean;
  /** Host-verified whole reply, never inferred merely from a closed fence. */
  metricMotionApproved?: boolean;
  closed: boolean;
  onStageDraft?: (text: string) => boolean;
}

const FALLBACK_LOADING_VIEW: InteractiveUiBlockViewState = Object.freeze({ blockIndex: -1, status: "loading" });

export const InteractiveUiFenceBlock = memo(function InteractiveUiFenceBlock({
  blockIndex,
  isDark,
  interactiveDisabled = false,
  metricMotionApproved = false,
  closed,
  onStageDraft,
  onInteraction,
  onReadyChange,
}: InteractiveUiFenceBlockProps) {
  const { t } = useUiPreferences();
  const reducedMotion = useReducedMotion();
  const controller = useContext(InteractiveUiControllerContext);
  const [infoOpen, setInfoOpen] = useState(false);

  const view = useSyncExternalStore(
    useCallback((cb) => (controller ? controller.subscribe(cb) : () => {}), [controller]),
    () => (controller ? controller.getBlockView(blockIndex) : FALLBACK_LOADING_VIEW),
    () => FALLBACK_LOADING_VIEW,
  );

  const ready = closed && !interactiveDisabled && view.status === "ready" && Boolean(view.tree);
  useEffect(() => { onReadyChange?.(ready); }, [onReadyChange, ready]);
  const stageBlocked = useSyncExternalStore(
    useCallback((cb) => (controller ? controller.subscribe(cb) : () => {}), [controller]),
    () => controller?.isStageBlocked() ?? true,
    () => true,
  );
  const metricMotionAllowed = useSyncExternalStore(
    useCallback((cb) => (controller ? controller.subscribe(cb) : () => {}), [controller]),
    () => controller?.isMetricMotionAllowed() ?? false,
    () => false,
  );
  // The synchronous check also covers an edit+click in the same browser tick,
  // before React has committed the disabled state from the subscription.
  const guardedStageDraft = useCallback((draft: string) => {
    if (!controller || controller.isStageBlocked() || !onStageDraft) return false;
    return onStageDraft(draft);
  }, [controller, onStageDraft]);

  const handleDispatch = useCallback(
    (callbackId: string, payload?: unknown, expectedSourceRevision?: number, sliderOrigin?: string, interaction?: CatalogInteraction) => {
      if (!controller || interactiveDisabled) return;
      const receipt = controller.dispatch({ blockIndex, callbackId, payload, sliderOrigin }, expectedSourceRevision);
      onInteraction?.(receipt, interaction);
      return receipt;
    },
    [controller, blockIndex, interactiveDisabled, onInteraction],
  );

  if (!controller) return null;

  return (
    <section
      className={`bm-iui-surface${isDark ? " is-dark" : ""}`}
      data-testid="interactive-ui-block"
      data-interactive-ui-status={view.status}
      aria-label={t("交互式回答界面", "Interactive answer surface")}
    >
      <div className="bm-iui-info-anchor">
        <button
          type="button"
          className="bm-iui-info-trigger"
          aria-label={t("运行与安全说明", "Runtime and safety info")}
          aria-expanded={infoOpen}
          onClick={() => setInfoOpen((prev) => !prev)}
        >
          <Info size={14} aria-hidden="true" />
        </button>
        {infoOpen && (
          <div className="bm-iui-info-popover" role="dialog" aria-label={t("沙箱说明", "Sandbox details")}>
            <strong>{t("本地隔离运行 · 零额外模型调用", "Isolated local sandbox · zero model calls")}</strong>
            <div>
              {t(
                "交互逻辑在独立 QuickJS 沙箱内计算，无网络与本地文件访问权限，操作不会修改个人资料或发送外部请求。",
                "Interactions run inside an isolated QuickJS sandbox with no network or file access and never modify personal data.",
              )}
            </div>
          </div>
        )}
      </div>

      {(!closed || view.status === "streaming") && (
        <div className="bm-iui-streaming-pill" role="status">
          <span className="bm-iui-streaming-dot" aria-hidden="true" />
          <span>{t("正在生成交互界面…", "Rendering interactive surface…")}</span>
        </div>
      )}

      {view.tree ? (
        <div className="bm-iui-body">
          {renderInteractiveNode(view.tree, 0, handleDispatch, interactiveDisabled, reducedMotion, undefined, onStageDraft ? guardedStageDraft : undefined, stageBlocked, metricMotionApproved && closed && view.status === "ready" && metricMotionAllowed, view.sourceRevision)}
        </div>
      ) : view.status === "error" ? (
        <div className="bm-iui-error" role="status">
          {t("该交互块未通过本地沙箱校验，已安全跳过（不影响正文阅读）。", "This interactive block did not pass local sandbox validation and was skipped safely.")}
        </div>
      ) : (
        <div className="bm-iui-streaming-pill" role="status">
          <span className="bm-iui-streaming-dot" aria-hidden="true" />
          <span>{t("准备交互界面…", "Preparing interactive surface…")}</span>
        </div>
      )}
    </section>
  );
});
