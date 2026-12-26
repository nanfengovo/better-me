/** @jsxRuntime automatic */
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent } from "react";
import { ChevronDown, Pause, Play, RotateCcw } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { closestFraction, durationMs, fmt, trace, type CurveSource, type Geometry, type Point, type Trace } from "./adaptive-plot-geometry";

type Units = { t: string; x: string; y: string };
type ChartProps = {
  title: string;
  points: Point[];
  source: CurveSource;
  graph: Geometry;
  revision: number;
  vectors: boolean;
  compare: boolean;
  units: Units;
  peakLabel: string;
};

// Only the moving overlay and the time strip subscribe to animation frames.
// Neither the axes, the sampled path nor the equations need to rerender.
function createPosition() {
  const listeners = new Set<() => void>();
  let value = 0;
  return {
    read: () => value,
    set(next: number) {
      if (next === value || !Number.isFinite(next)) return;
      value = Math.max(0, Math.min(1, next));
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

type ProbeProps = { position: ReturnType<typeof createPosition>; model: Trace; vectors: boolean };

function Probe({ position, model, vectors, graph, drag, id }: ProbeProps & { graph: Geometry; drag: boolean; id: string }) {
  const fraction = useSyncExternalStore(position.subscribe, position.read, position.read);
  const pose = model.at(fraction);
  const { cx, cy } = pose;
  const vector = vectors && model.tangent(pose);
  const hint = fmt(pose.x, 4) + ", " + fmt(pose.y, 4);
  const w = Math.min(graph.width - 12, 20 + hint.length * 7);
  const anchorX = Math.max(6, Math.min(cx - w / 2, graph.width - w - 6));
  const anchorY = cy - graph.top > 38 ? cy - 40 : cy + 16;
  return <g className="bm-plot-probe">
    <path className="bm-plot-guide" d={`M${graph.left} ${cy}H${cx}V${graph.bottom}`}/>
    {[5, 4, 3, 2, 1].map(i => {
      const f = fraction - i * 0.019;
      if (f <= 0) return null;
      const p = model.at(f);
      return <circle key={i} className="bm-plot-trace" cx={p.cx} cy={p.cy} r={3.3 - i * 0.36} opacity={0.86 - i * 0.13}/>;
    })}
    {vector && <g data-plot-tangent="">
      <path className="bm-plot-dx" data-plot-dx={pose.dx} d={`M${vector.x1} ${vector.y1}H${vector.x2}`}/>
      <path className="bm-plot-dy" data-plot-dy={pose.dy} d={`M${vector.x2} ${vector.y1}V${vector.y2}`}/>
      <path className="bm-plot-direction" d={`M${vector.x1} ${vector.y1}L${vector.x2} ${vector.y2}`}
        markerEnd={`url(#${id}-arrow)`}/>
    </g>}
    <circle cx={cx} cy={cy} r={16} fill={`url(#${id}-halo)`}/>
    <circle data-plot-cursor="" cx={cx} cy={cy} r={6.2} fill={`url(#${id}-dot)`}/>
    {drag && <g transform={`translate(${anchorX} ${anchorY})`} className="bm-plot-probe-label">
      <rect width={w} height={24} rx={7}/>
      <text x={w / 2} y={16} textAnchor="middle">({hint})</text>
    </g>}
  </g>;
}

function Readout({ position, model, vectors, units }: ProbeProps & { units: Units }) {
  const { t } = useUiPreferences();
  const f = useSyncExternalStore(position.subscribe, position.read, position.read);
  const p = model.at(f);
  const value = (n: number) => Number.isFinite(n) ? fmt(n, 5) : "—";
  const derivativeUnit = (unit: string) => unit && units.t ? unit + "/" + units.t : "";
  return <div className="bm-plot-numbers" dir="ltr">
    <div className="bm-plot-readout">
      <span data-plot-time={p.t}><i>t</i><b>{value(p.t)}</b>{units.t}</span>
      <span><i>x</i><b>{value(p.x)}</b>{units.x}</span>
      <span><i>y</i><b>{value(p.y)}</b>{units.y}</span>
    </div>
    {vectors && <div className="bm-plot-derivatives" title={t("按相邻采样点估算切向分量", "Tangent components estimated from nearby samples")}>
      <span data-plot-rate="x"><i>dx/dt</i> ≈ <b>{value(p.dx)}</b>{derivativeUnit(units.x)}</span>
      <span data-plot-rate="y"><i>dy/dt</i> ≈ <b>{value(p.dy)}</b>{derivativeUnit(units.y)}</span>
    </div>}
  </div>;
}

function Timeline({ position, end, pause }: Pick<ProbeProps, "position"> & { end: number; pause: () => void }) {
  const { t } = useUiPreferences();
  const f = useSyncExternalStore(position.subscribe, position.read, position.read);
  return <input type="range" min={0} max={end} step="any" value={f * end} disabled={end === 0} data-plot-progress=""
    style={{ "--plot-progress": f * 100 + "%" } as CSSProperties}
    aria-label={t("播放进度", "Playback progress")} aria-valuetext={`t = ${fmt(f * end)}`}
    onChange={event => {
      pause();
      position.set(end ? Number(event.currentTarget.value) / end : 0);
    }}/>;
}

function PlotAxes({ graph, units }: Pick<ChartProps, "graph" | "units">) {
  const { x, y, px, py, left, right, top, bottom } = graph;
  const skip = Math.ceil((x.chars * 7 + 5) * (x.ticks.length - 1) / (right - left));
  const caption = (key: "x" | "y") => key + (units[key] && units[key].length <= 6 ? " (" + units[key] + ")" : "");
  return <g className="bm-plot-grid">
    {y.ticks.map(n => <g key={n}>
      <line className={n === 0 ? "bm-plot-axis" : ""} x1={left} x2={right} y1={py(n)} y2={py(n)}/>
      <text data-plot-axis="y" data-plot-value={n} x={left - 10} y={py(n) + 4} textAnchor="end">{fmt(n, 7)}</text>
    </g>)}
    {x.ticks.map((n, i) => <g key={n}>
      <line className={n === 0 ? "bm-plot-axis" : ""} x1={px(n)} x2={px(n)} y1={top} y2={bottom}/>
      {(!i || i === x.ticks.length - 1 || (i % skip === 0 && i + skip < x.ticks.length)) &&
        <text data-plot-axis="x" data-plot-value={n} x={px(n)} y={bottom + 18} textAnchor="middle">{fmt(n, 7)}</text>}
    </g>)}
    <text x={left - 4} y={top - 12} className="bm-plot-symbol">{caption("y")}</text>
    <text x={right + 10} y={bottom - 9} textAnchor="end" className="bm-plot-symbol">{caption("x")}</text>
  </g>;
}

function Peak({ points, graph, peakLabel, units }: Pick<ChartProps, "points" | "graph" | "peakLabel" | "units">) {
  const max = points.reduce((best, p) => p.y > best.y ? p : best);
  if (max.t === 0 || max.t === points.at(-1)!.t) return null;
  const x = graph.px(max.x), y = graph.py(max.y);
  const value = fmt(max.y) + (units.y.length <= 4 ? " " + units.y : "");
  const short = peakLabel.length <= 7 && graph.width > 300 ? peakLabel : "yₘₐₓ";
  const label = short + "  " + value;
  const width = Math.min(graph.right - graph.left, 14 + short.length * 12 + value.length * 7);
  const left = Math.min(graph.right - width, Math.max(graph.left, x - width / 2));
  const canLabel = width > label.length * 6 && (y > graph.top + 26 || left > graph.left + 42);
  return <g data-plot-peak={max.y}>
    <path d={`M${x} ${y}V${graph.bottom}`}/>
    <circle cx={x} cy={y} r={3.5}/>
    {canLabel && <g transform={`translate(${left} ${y - 27})`}>
      <rect width={width} height={20} rx={7}/>
      <text x={width / 2} y={14} textAnchor="middle">{label}</text>
    </g>}
  </g>;
}

export function PlotPlayback({ title, points, source, graph, revision, vectors, compare, units, peakLabel }: ChartProps) {
  const { t } = useUiPreferences();
  const id = "plot-" + useId().replace(/[^a-z0-9]/gi, "");
  const { width, height, left, right, top, bottom, x, y } = graph;
  const model = useMemo(() => trace(points, graph, source), [points, graph, source]);
  const [position] = useState(createPosition);
  const [playing, setPlaying] = useState(false);
  const lastFrame = useRef<number | undefined>(undefined);
  const rate = useRef(0);
  const [speed, setSpeed] = useState(1);
  const [drag, setDrag] = useState(false);
  const pointer = useRef<number | null>(null);
  const end = points.at(-1)!.t;
  const duration = durationMs(end, units.t);
  const label = playing ? t("暂停", "Pause") : t("播放", "Play");

  useLayoutEffect(() => {
    setPlaying(false);
    setSpeed(1);
    position.set(0);
  }, [revision, position]);

  useLayoutEffect(() => {
    rate.current = end && duration ? speed / duration : 0;
    if (!rate.current) { setPlaying(false); position.set(0); }
  }, [duration, end, position, speed]);

  useLayoutEffect(() => {
    if (!playing) return;
    lastFrame.current = undefined;
    let frame: number;
    const tick = (ms: number) => {
      const elapsed = Math.max(0, ms - (lastFrame.current ?? ms));
      lastFrame.current = ms;
      const next = position.read() + elapsed * rate.current;
      position.set(next);
      if (next >= 1) setPlaying(false);
      else frame = window.requestAnimationFrame(tick);
    };
    const pauseHidden = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener("visibilitychange", pauseHidden);
    frame = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", pauseHidden);
    };
  }, [playing, position]);

  function inspect(event: PointerEvent<SVGSVGElement>) {
    if (pointer.current !== event.pointerId) return;
    const matrix = event.currentTarget.getScreenCTM?.();
    if (matrix && typeof DOMPoint !== "undefined") {
      const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
        position.set(closestFraction(graph.screen, p, position.read()));
        return;
      }
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const p = { x: (event.clientX - rect.left) * width / rect.width, y: (event.clientY - rect.top) * height / rect.height };
    position.set(closestFraction(graph.screen, p, position.read()));
  }
  function release(event: PointerEvent<SVGSVGElement>) {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    setDrag(false);
  }
  return <>
    <svg data-plot-graph="" role="img" aria-label={title} width="100%" height={height}
      viewBox={`0 0 ${width} ${height}`} data-x-min={x.min} data-x-max={x.max} data-y-min={y.min} data-y-max={y.max}
      data-left={left} data-right={right} data-top={top} data-bottom={bottom} data-dragging={drag}
      onPointerDown={event => {
        if (event.button !== 0 || pointer.current !== null || !end) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        pointer.current = event.pointerId;
        setPlaying(false);
        setDrag(true);
        inspect(event);
      }} onPointerMove={inspect} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      <title>{t("在曲线上拖动，查看当前位置", "Drag along the curve to inspect a point")}</title>
      <defs>
        <linearGradient id={id + "-line"} gradientUnits="userSpaceOnUse" x1={left} x2={right} y1={top} y2={bottom}>
          <stop stopColor="var(--plot-line)"/><stop offset=".62" stopColor="var(--plot-blue)"/>
          <stop offset="1" stopColor="var(--plot-violet)"/>
        </linearGradient>
        <radialGradient id={id + "-halo"}><stop stopColor="var(--plot-hot)" stopOpacity=".43"/>
          <stop offset="1" stopColor="var(--plot-hot)" stopOpacity="0"/></radialGradient>
        <radialGradient id={id + "-dot"} cx=".32" cy=".23" r=".82">
          <stop stopColor="#ffda91"/><stop offset=".46" stopColor="#ff9c3c"/><stop offset="1" stopColor="#ed6029"/>
        </radialGradient>
        <marker id={id + "-arrow"} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
          <polygon points="0,0 10,5 0,10 2.5,5" fill="var(--plot-hot)"/>
        </marker>
      </defs>
      <PlotAxes graph={graph} units={units}/>
      {compare && graph.initial && graph.initial !== graph.path && <path className="bm-plot-initial" d={graph.initial}/>}
      <path data-plot-path="" stroke={`url(#${id}-line)`} d={graph.path}/>
      <Peak points={points} graph={graph} units={units} peakLabel={peakLabel}/>
      <Probe position={position} model={model} vectors={vectors} graph={graph} id={id} drag={drag}/>
    </svg>
    <Readout position={position} model={model} vectors={vectors} units={units}/>
    <div className="bm-plot-player" data-duration-ms={duration}>
      <button type="button" data-plot-play="" disabled={!end} aria-label={label} title={label} onClick={() => {
        if (position.read() >= 1) position.set(0);
        setPlaying(!playing);
      }}>{playing ? <Pause size={15} aria-hidden="true"/> : <Play size={15} aria-hidden="true"/>}</button>
      <button type="button" data-plot-replay="" disabled={!end} aria-label={t("重播", "Replay")} title={t("重播", "Replay")}
        onClick={() => { lastFrame.current = undefined; position.set(0); setPlaying(true); }}>
        <RotateCcw size={15} aria-hidden="true"/>
      </button>
      <Timeline position={position} end={end} pause={() => setPlaying(false)}/>
      <span data-plot-end={end}>0 – {fmt(end)} {units.t}</span>
      <label className="bm-plot-speed">
        <select data-plot-speed="" aria-label={t("播放倍速", "Playback speed")} value={speed}
          onChange={event => setSpeed(Number(event.currentTarget.value))}>
          {[0.25, 0.5, 1, 2].map(n => <option key={n} value={n}>{n}×</option>)}
        </select>
        <ChevronDown size={12} aria-hidden="true"/>
      </label>
    </div>
  </>;
}
