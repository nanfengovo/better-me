/** @jsxRuntime automatic */
import { useId, useRef, useState } from "react";
import { Download, RotateCcw } from "lucide-react";
import type { VisualArtifactCard } from "@better-me/agent-contracts";
import { exportSvgElementToPng } from "../../lib/svg-export";
import "../task-output-artifacts.css";
import { useUiPreferences } from "../../lib/ui-preferences";

const RADIUS = 152;
const DEPTH = 28;
type Point = { x: number; y: number };

function project(index: number, axes: number, radius: number, rotation: number, height = 0): Point {
  const angle = (index / axes + rotation / 360) * 2 * Math.PI;
  const depth = Math.cos(angle) * radius;
  const perspective = 1 + depth / 800;
  return {
    x: 320 + Math.sin(angle) * radius * perspective,
    y: 145 + (depth * 0.46 - height) * perspective,
  };
}

function coordinates(points: Point[]): string {
  return points.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
}

// Read the same activity payload from a saved reply or an AG-UI activity stream.
export interface VisualArtifactActivity {
  type: "ACTIVITY_SNAPSHOT";
  messageId: string;
  activityType: "visual_artifact";
  content: VisualArtifactCard;
}

export function AgentVisualArtifact({ activity }: { activity: VisualArtifactActivity }) {
  const { t, theme } = useUiPreferences();
  const isDark = theme !== "light";
  const id = useId();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [rotation, setRotation] = useState(0);
  const [selectedId, setSelectedId] = useState<number>(0);
  const [exporting, setExporting] = useState(false);
  const { title, chart, evidence = [] } = activity.content;
  const evidenceById = new Map(evidence.map(source => [source.id, source]));
  const axes = chart.axes.map((axis, id) => ({
    id, label: axis.label, count: axis.evidenceIds.length,
    evidence: axis.evidenceIds.flatMap(key => {
      const source = evidenceById.get(key);
      return source ? [source] : [];
    }),
  }));
  const selected = axes.find(axis => axis.id === selectedId) ?? axes[0];
  const maximum = Math.max(1, ...axes.map(axis => axis.count));
  const isRadar = chart.kind === "radar";
  const floor = axes.map((_, index) => project(index, axes.length, RADIUS, rotation));
  const base = axes.map((axis, index) => project(index, axes.length, RADIUS * axis.count / maximum, rotation));
  const top = axes.map((axis, index) => project(index, axes.length, RADIUS * axis.count / maximum, rotation, DEPTH));
  const sides = base.map((point, index) => {
    const next = (index + 1) % base.length;
    return { index, depth: (point.y + base[next]!.y) / 2, corners: [point, base[next]!, top[next]!, top[index]!] };
  }).sort((left, right) => left.depth - right.depth);

  const handleExport = async () => {
    if (!svgRef.current || exporting) return;
    setExporting(true);
    try {
      await exportSvgElementToPng(svgRef.current, title || "resume-evidence-radar", { isDark });
    } finally {
      setExporting(false);
    }
  };

  const metric = t("数值表示每组引用的简历证据条数。", "Values count the resume evidence cited for each group.");
  return <section className="task-output-artifact agent-visual-artifact" data-testid="agent-visual-artifact" data-activity-id={activity.messageId} aria-labelledby={`${id}-title`}>
    <div className="agent-visual-artifact-head">
      <div>
        <h3 id={`${id}-title`} style={{ margin: 0, overflowWrap: "anywhere" }}>{title}</h3>
        <p className="task-output-artifact-note" style={{ margin: "2px 0 0" }}>{metric}</p>
      </div>
      {isRadar && <div className="agent-visual-artifact-toolbar">
        {rotation !== 0 && <button type="button" className="agent-visual-artifact-tool-btn" onClick={() => setRotation(0)}>
          <RotateCcw size={11} aria-hidden="true" />
          <span>{t("重置视角", "Reset view")}</span>
        </button>}
        <button type="button" className="agent-visual-artifact-tool-btn" disabled={exporting} onClick={() => void handleExport()}>
          <Download size={11} aria-hidden="true" />
          <span>{exporting ? t("导出中…", "Exporting…") : t("导出高清图", "Export PNG")}</span>
        </button>
      </div>}
    </div>
    {isRadar ? <>
      <svg ref={svgRef} viewBox="0 0 640 280" role="img" aria-labelledby={`${id}-graph-title`} style={{ width: "100%", height: "auto", display: "block", color: "inherit" }}>
        <title id={`${id}-graph-title`}>{title}</title>
        <defs>
          <linearGradient id={`${id}-surface`} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
            <stop offset="0" stopColor="#0f766e" stopOpacity="0.48" />
            <stop offset="1" stopColor="#3b82f6" stopOpacity="0.2" />
          </linearGradient>
        </defs>
        {[1, 0.75, 0.5, 0.25].map(step => <polygon key={step} points={coordinates(axes.map((_, index) => project(index, axes.length, RADIUS * step, rotation)))} fill={step === 1 ? "#0f766e0d" : "none"} stroke="currentColor" strokeOpacity="0.18" />)}
        {floor.map((point, index) => <line key={axes[index]!.id} x1={320} y1={145} x2={point.x} y2={point.y} stroke="currentColor" strokeOpacity="0.18" />)}
        {sides.map(side => <polygon key={side.index} points={coordinates(side.corners)} fill={side.depth > 145 ? "#0f766e38" : "#3b82f61a"} stroke="#0f766e66" strokeWidth="1" />)}
        <polygon points={coordinates(top)} fill={`url(#${id}-surface)`} stroke="#0f766e" strokeWidth="2" />
        {top.map((point, index) => {
          const active = axes[index]!.id === selected?.id;
          return <g key={axes[index]!.id} style={{ cursor: "pointer" }} onClick={() => setSelectedId(axes[index]!.id)}>
            {active && <circle cx={point.x} cy={point.y} r={9} fill="#0f766e" fillOpacity="0.2" />}
            <circle cx={point.x} cy={point.y} r={active ? 5.5 : 3.8} fill={active ? "#0f766e" : "#3b82f6"} />
          </g>;
        })}
        {axes.map((axis, index) => {
          const label = project(index, axes.length, RADIUS + 24, rotation);
          const text = axis.label.length > 12 ? `${axis.label.slice(0, 11)}…` : axis.label;
          return <text key={axis.id} x={label.x} y={label.y} textAnchor="middle" dominantBaseline="middle" fill="currentColor" fontSize="15" fontWeight={axis.id === selected?.id ? "700" : "500"} style={{ cursor: "pointer" }} onClick={() => setSelectedId(axis.id)}>
            {text} · {axis.count}
          </text>;
        })}
      </svg>
      <label className="agent-visual-artifact-rotate">
        <span>{t("旋转视角", "Rotate view")}</span>
        <input type="range" min={-180} max={180} step={5} value={rotation} onChange={event => setRotation(event.currentTarget.valueAsNumber)} />
        <span>{rotation}°</span>
      </label>
    </> : <div role="group" aria-label={t("图表数据", "Chart data")} className="agent-visual-artifact-bars">
      {axes.map(axis => <button key={axis.id} type="button" className="agent-visual-artifact-bar" aria-pressed={axis.id === selected?.id} onClick={() => setSelectedId(axis.id)}>
        <span>{axis.label}</span>
        <span className="agent-visual-artifact-bar-track" aria-hidden="true">
          <span style={{ width: `${axis.count / maximum * 100}%` }} />
        </span>
        <b>{axis.count}</b>
      </button>)}
    </div>}
    {isRadar && <div role="group" aria-label={t("查看各技能的履历证据", "Inspect evidence for each skill")} style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {axes.map(axis => <button key={axis.id} type="button" className="studio-button" aria-pressed={axis.id === selected?.id} onClick={() => setSelectedId(axis.id)}>
        {axis.label} · {axis.count}
      </button>)}
    </div>}
    {selected?.evidence.length ? <div aria-live="polite" className="agent-visual-artifact-evidence">
      <strong>{selected.label} · {t("简历证据", "Resume evidence")}</strong>
      <ul>{selected.evidence.map(source => <li key={source.id}>
        <span>{source.label}</span>
        <blockquote>{source.text}</blockquote>
      </li>)}</ul>
    </div> : null}
  </section>;
}
