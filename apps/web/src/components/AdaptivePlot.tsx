/** @jsxRuntime automatic */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChartSpline, CopyPlus, RotateCcw, X } from "lucide-react";
import { evaluateAdaptivePlot, type AdaptivePlot as PlotSpec } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { fmt, geometry, nearZero, plotLabel, type ScaleMode } from "./adaptive-plot-geometry";
import { PlotPlayback } from "./PlotPlayback";
import { PlotEquations } from "./PlotEquations";
import "./adaptive-plot.css";

type Props = { block: PlotSpec; isDark: boolean; onChange?: (valid: boolean) => void };
type Input = PlotSpec["inputs"][number];
type Series = NonNullable<ReturnType<typeof evaluateAdaptivePlot>>;

function unitFor(block: PlotSpec, axis: "x" | "y" | "t") {
  const units = block.metrics.filter(m => axis === "t" ? m.expression === "end" : m.expression.startsWith(axis))
    .map(m => m.unit.trim().replace(/^米$/u, "m").replace(/^秒$/u, "s")).filter(Boolean);
  return new Set(units).size === 1 ? units[0]! : "";
}

function initialScale(series: Series | undefined, units: { x: string; y: string }): ScaleMode {
  if (!series || (units.x && units.x === units.y)) return "equal";
  const span = (key: "x" | "y") => {
    const values = series.points.map(p => p[key]);
    return Math.max(...values) - Math.min(...values);
  };
  const dx = span("x"), dy = span("y");
  return dx && dy && Math.max(dx, dy) / Math.min(dx, dy) > 120 ? "fit" : "equal";
}

function Parameter({ input, value, onChange }: { input: Input; value: number; onChange: (value: number) => void }) {
  const { t } = useUiPreferences();
  const [draft, edit] = useState<string>();
  const precise = draft ?? String(value);
  const invalid = !precise || !Number.isFinite(Number(precise)) || Number(precise) < input.min || Number(precise) > input.max;
  return <div className="bm-plot-parameter">
    <span className="bm-plot-input-name">{plotLabel(input)}</span>
    <div className="bm-plot-entry">
      <input type="number" min={input.min} max={input.max} step="any" data-plot-number={input.name}
        aria-label={plotLabel(input) + t("精确值", " exact value")} aria-invalid={invalid}
        style={{ width: Math.max(3, Math.min(12, precise.length + 1)) + "ch" }}
        value={precise} onChange={event => {
          const { value: text, valueAsNumber: n } = event.currentTarget;
          edit(text);
          if (Number.isFinite(n) && n >= input.min && n <= input.max) onChange(n);
        }} onBlur={() => edit(undefined)} onKeyDown={event => {
          if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        }}/>
      {input.unit && <span>{input.unit}</span>}
    </div>
    <input type="range" data-plot-input={input.name} aria-label={input.label}
      aria-valuetext={fmt(value, 7) + " " + input.unit}
      style={{ "--plot-progress": (value - input.min) / (input.max - input.min) * 100 + "%" } as CSSProperties}
      min={input.min} max={input.max} step="any" value={value}
      onChange={event => {
        edit(undefined);
        const n = Number(event.currentTarget.value);
        const rounded = Number(n.toPrecision(6));
        onChange(rounded > input.min && rounded < input.max ? rounded : n);
      }}/>
    {invalid && <span role="status">{t("可用范围", "Range")} {input.min} – {input.max}</span>}
  </div>;
}

function Stats({ block, current, reference }: { block: PlotSpec; current: Series; reference?: Series }) {
  const { t } = useUiPreferences();
  const scale = useMemo(() => ({
    x: Math.max(...current.points.map(p => Math.abs(p.x))),
    y: Math.max(...current.points.map(p => Math.abs(p.y))),
  }), [current]);
  return <dl className="bm-plot-stats">
    {block.metrics.map((metric, i) => {
      const n = current.metrics[i]!;
      const amplitude = metric.expression === "end" ? 0 : metric.expression.startsWith("x") ? scale.x : scale.y;
      const delta = reference ? nearZero(n - reference.metrics[i]!, Math.max(amplitude, Math.abs(n))) : 0;
      return <div key={metric.expression} className="bm-plot-stat" data-plot-metric={metric.name} data-plot-value={n}>
        <dt>{plotLabel(metric)}</dt>
        <dd><span className="bm-plot-number">{fmt(nearZero(n, amplitude))}</span>
          {metric.unit && <span className="bm-plot-unit">{metric.unit}</span>}</dd>
        {reference && <small data-plot-delta={delta}>{t("较参照", "Change")} {delta > 0 ? "+" : ""}{fmt(delta)}</small>}
      </div>;
    })}
  </dl>;
}

export function AdaptivePlot({ block, isDark, onChange }: Props) {
  const { t } = useUiPreferences();
  const initial = useMemo(() => ({
    values: Object.fromEntries(block.inputs.map(input => [input.name, input.value])),
    result: evaluateAdaptivePlot(block),
  }), [block]);
  const [{ values, result }, setState] = useState(initial);
  const [reference, setReference] = useState<{ values: Record<string, number>; result: Series }>();
  const [revision, setRevision] = useState(0);
  const units = useMemo(() => ({
    x: unitFor(block, "x"), y: unitFor(block, "y"), t: unitFor(block, "t"),
  }), [block]);
  const [defaultMode] = useState(() => initialScale(initial.result, units));
  const [mode, setMode] = useState<ScaleMode>(defaultMode);
  const [vectors, setVectors] = useState(true);
  const pane = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  useLayoutEffect(() => {
    const node = pane.current;
    if (!node || !window.ResizeObserver) return;
    const measure = () => { if (node.clientWidth) setWidth(Math.max(180, node.clientWidth)); };
    measure();
    const observer = new window.ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const source = useMemo(() => ({x:block.x,y:block.y,values}),[block.x,block.y,values]);
  const baseline = reference?.result ?? initial.result;
  const graph = useMemo(() => result && geometry(result.points, baseline?.points ?? result.points, width, mode),
    [result, baseline, width, mode]);
  const normalized = useMemo(() => ({
    ...block, inputs: block.inputs.map(i => ({ ...i, label: plotLabel(i) })),
    metrics: block.metrics.map(m => ({ ...m, label: plotLabel(m) })),
  }), [block]);

  function reset() {
    setMode(defaultMode);
    setReference(undefined);
    setVectors(true);
    setState(initial);
    setRevision(n => n + 1);
    onChange?.(!!initial.result);
  }
  function update(input: Input, value: number) {
    const next = { ...values, [input.name]: value };
    const computed = evaluateAdaptivePlot(block, next);
    setState({ values: next, result: computed });
    onChange?.(!!computed);
  }

  return <section className="bm-plot" data-theme={isDark ? "dark" : "light"} aria-label={block.title}>
    <header>
      <ChartSpline size={18} aria-hidden="true"/><strong>{block.title}</strong>
      <div className="bm-plot-actions">
        <button type="button" data-plot-compare="" aria-pressed={!!reference} disabled={!result && !reference}
          title={t("保留当前曲线，再调参数进行对比", "Keep this curve as a reference while adjusting parameters")}
          onClick={() => setReference(reference || !result ? undefined : { result, values })}>
          {reference ? <X size={14} aria-hidden="true"/> : <CopyPlus size={14} aria-hidden="true"/>}
          {reference ? t("取消对比", "Clear") : t("对比", "Compare")}
        </button>
        <button type="button" data-plot-reset="" onClick={reset}>
          <RotateCcw size={14} aria-hidden="true"/>{t("复位", "Reset")}
        </button>
      </div>
    </header>
    {result && <Stats block={normalized} current={result} reference={reference?.result}/>}
    <div className="bm-plot-chart" ref={pane}>
      {result && graph ? <>
        <div className="bm-plot-toolbar">
          <span className="bm-plot-key">{t("曲线", "Curve")}</span>
          <button type="button" data-plot-vectors="" aria-pressed={vectors} onClick={() => setVectors(!vectors)}
            title={t("显示切向量和横纵分量", "Show the tangent vector and its components")}>
            {t("切向分量", "Tangent")}
          </button>
          <div className="bm-plot-scale" role="group" aria-label={t("坐标轴比例", "Axis scaling")}>
            <button type="button" data-plot-scale="equal" aria-pressed={mode === "equal"} onClick={() => setMode("equal")}
              title={t("横纵轴每单位长度相同", "Use the same length per unit on both axes")}>{t("等比", "Equal")}</button>
            <button type="button" data-plot-scale="fit" aria-pressed={mode === "fit"} onClick={() => setMode("fit")}
              title={t("分别缩放横纵轴，放大曲线细节", "Scale each axis independently for detail")}>{t("自适应", "Fit")}</button>
          </div>
        </div>
        {reference && <div className="bm-plot-reference">
          <span>{t("参照", "Reference")}</span>
          {normalized.inputs.map(i => <span key={i.name}>{i.label} {fmt(reference.values[i.name]!, 7)} {i.unit}</span>)}
        </div>}
        <PlotPlayback source={source} title={block.title} graph={graph} points={result.points} revision={revision} units={units}
          vectors={vectors} compare={!!reference}
          peakLabel={normalized.metrics.find(m => m.expression === "yMax")?.label ?? t("最高点", "Peak")}/>
      </> : <div className="bm-plot-error" role="status">
        {t("当前参数无法绘制曲线，请调整参数或复位。", "The current values cannot be plotted. Adjust them or reset.")}
      </div>}
    </div>
    <div className="bm-plot-parameters">
      {block.inputs.map(input => <Parameter key={input.name + ":" + revision} input={input}
        value={values[input.name]!} onChange={value => update(input, value)}/>)}
    </div>
    <PlotEquations block={normalized} values={values} end={result?.points.at(-1)?.t} metrics={result?.metrics} isDark={isDark}/>
  </section>;
}
