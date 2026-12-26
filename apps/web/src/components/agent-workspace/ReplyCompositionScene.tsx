/** @jsxRuntime automatic */
import { useMemo, type CSSProperties } from "react";
import { formatReplyNumber, projectCompositionScene, type CompositionNode } from "@better-me/agent-contracts";

type SceneNode = Extract<CompositionNode, { kind: "scene" }>;
type Projection = NonNullable<ReturnType<typeof projectCompositionScene>>;
type Shape = Projection["shapes"][number];

function VectorShape({ shape, fontSize }: { shape: Shape; fontSize: number }) {
  if (!shape.visible) return null;
  const appearance = {
    "data-composition-shape": shape.id,
    "data-semantic-tone": shape.tone,
    className: "bm-compose-shape",
    "data-fill": shape.fill,
    "data-fill-tone": shape.fillTone,
    "data-stroke": shape.stroke,
    "data-stroke-tone": shape.strokeTone,
    strokeWidth: shape.strokeWidth,
    strokeDasharray: shape.dash === "dashed" ? "4 3" : shape.dash === "dotted" ? "1 3" : shape.dash === "solid" ? "none" : undefined,
  };
  // Historical shapes retain a fixed physical outline. Explicit widths are
  // intentionally expressed in the bounded SVG viewBox coordinate system.
  const vectorEffect = shape.strokeWidth === undefined ? "non-scaling-stroke" as const : undefined;
  switch (shape.kind) {
    case "rect":
      return <rect {...appearance} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.cornerRadius} vectorEffect={vectorEffect} />;
    case "circle":
      return <circle {...appearance} cx={shape.cx} cy={shape.cy} r={shape.r} vectorEffect={vectorEffect} />;
    case "line":
      return <line {...appearance} x1={shape.x1} y1={shape.y1} x2={shape.x2} y2={shape.y2} vectorEffect={vectorEffect} />;
    case "polygon":
      return <polygon {...appearance} points={shape.points.map(pair => pair.join(",")).join(" ")} vectorEffect={vectorEffect} />;
    case "path":
      return <path {...appearance} d={shape.d} vectorEffect={vectorEffect} />;
    case "text":
      return <text {...appearance} x={shape.x} y={shape.y} fontSize={shape.textSize ?? fontSize} textAnchor={shape.anchor} data-text-weight={shape.weight}>
        {shape.text}{shape.value !== undefined && " " + formatReplyNumber(shape.value) + (shape.unit ?? "")}
      </text>;
  }
}

/** A bounded scene is a projection of the shared numeric model, not a
 * generated program. Only validated vector primitives and finite evaluated
 * coordinates enter React/SVG; nothing invokes a browser API or network. */
export function ReplyCompositionScene({ node, values }: { node: SceneNode; values: Readonly<Record<string, number>> }) {
  const scene = useMemo(() => projectCompositionScene(node, values), [node, values]);
  if (!scene) return <div className="bm-compose-scene-invalid" role="status">当前参数无法绘制此场景。请调整输入。</div>;
  const [x, y, width, height] = scene.viewBox;
  const label = node.title ?? "可视化场景";
  const visible = scene.shapes.some(shape => shape.visible);
  // Keep projected labels legible for both wide diagrams and tall scenes.
  const fontSize = Math.max(width / 35, height / 24);
  const sceneStyle = scene.height === undefined ? undefined : { "--bm-compose-scene-height": `${scene.height}px` } as CSSProperties;
  return <figure className="bm-compose-scene" data-background={scene.background} data-scene-height={scene.height} style={sceneStyle}>
    <figcaption><span>{label}</span><details className="bm-compose-scene-validation" data-scene-validation="structure-only"><summary>示意 · 关系未独立校验</summary><p>已检查有限图元、坐标及安全边界；未独立认证图中数学关系或结论。</p></details></figcaption>
    <svg viewBox={scene.viewBox.join(" ")} role="img" aria-label={label} className="bm-compose-vector"
      preserveAspectRatio="xMidYMid meet" style={{ aspectRatio: width / height }}>
      {scene.shapes.map(shape => <VectorShape key={shape.id} shape={shape} fontSize={fontSize} />)}
      {!visible && <text className="bm-compose-scene-empty" x={x + width / 2} y={y + height / 2} textAnchor="middle" dominantBaseline="central" fontSize={fontSize}>当前没有可见对象</text>}
    </svg>
  </figure>;
}
