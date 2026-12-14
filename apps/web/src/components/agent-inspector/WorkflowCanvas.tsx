import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  ArrowLeftRight,
  ArrowUpDown,
  ArrowUpRight,
  BarChart3,
  Bookmark,
  Check,
  CircleAlert,
  LoaderCircle,
  Maximize2,
  MessageCircleQuestion,
  Minus,
  Plus,
  Square,
  Workflow,
} from "lucide-react";
import {
  buildWorkflowGraph,
  CARD,
  fitView,
  footerHeight,
  initialView,
  inPoint,
  layoutWorkflow,
  loopRail,
  loopRect,
  outPoint,
  wirePath,
  workflowTurns,
  type Direction,
  type WfChannel,
  type WfNode,
  type WfState,
  type WfTaskInput,
} from "./workflow-graph";
import { formatTime, projectTrace, type Trace } from "./trace-model";
import type { UiTranslator } from "../../lib/ui-preferences";
import "./workflow-canvas.css";

const DIRECTION_KEY = "bm.workflowDirection";
const readDirection = (): Direction => {
  try {
    return localStorage.getItem(DIRECTION_KEY) === "vertical" ? "vertical" : "horizontal";
  } catch {
    return "horizontal";
  }
};

const stateLabel = (state: WfState, t: UiTranslator) => ({
  idle: t("待执行", "Queued"),
  running: t("执行中", "Running"),
  done: t("已完成", "Done"),
  failed: t("失败", "Failed"),
  waiting: t("待拍板", "Waiting"),
  stopped: t("已停止", "Stopped"),
})[state];

function StateIcon({ state }: { state: WfState }) {
  if (state === "running") return <LoaderCircle size={11} className="wfc-spin" />;
  if (state === "failed") return <CircleAlert size={11} />;
  if (state === "waiting") return <MessageCircleQuestion size={11} />;
  if (state === "stopped") return <Square size={9} />;
  return <Check size={11} />;
}

const portNames = (t: UiTranslator): Record<WfChannel, string> => ({
  prompt: "prompt",
  structured: "structured",
  session: "session",
  pass: t("通过", "Pass"),
  fail: t("打回修复", "Retry"),
});

function Card({
  node,
  inLoop,
  selected,
  direction,
  t,
  onSelect,
  onOpen,
}: {
  node: WfNode;
  inLoop: boolean;
  selected: boolean;
  direction: Direction;
  t: UiTranslator;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const names = portNames(t);
  const fHeight = footerHeight(node);
  const showIn = node.kind !== "entry" || node.inCount > 0;

  return (
    <article
      className="wfc-node"
      data-kind={node.kind}
      data-state={node.state}
      data-selected={selected}
      data-in-loop={inLoop || undefined}
      data-dir={direction}
      style={{ left: node.x, top: node.y, width: node.w, height: node.h }}
      onClick={event => {
        event.stopPropagation();
        onSelect();
      }}
      onDoubleClick={onOpen}
    >
      {(inLoop || node.attempt > 1) && <span className="wfc-loop-badge">↺{node.attempt}</span>}
      <header style={{ height: CARD.header }}>
        <h4 title={node.title}>{node.title}</h4>
        {node.refCount !== undefined && node.refCount > 0 && (
          <span className="wfc-ref" title={t(`关联 ${node.refCount} 份参考材料或证据`, `${node.refCount} references`)}>
            {t(`参考×${node.refCount}`, `Ref×${node.refCount}`)}
          </span>
        )}
        {node.checkpoint && <Bookmark size={11} className="wfc-mark" aria-label={t("检查点", "Checkpoint")} />}
        <button
          type="button"
          className="wfc-status"
          data-state={node.state}
          onClick={event => {
            event.stopPropagation();
            onOpen();
          }}
          title={t("在轨迹视图中定位此步骤", "Open step in trace")}
        >
          <StateIcon state={node.state} />
          <span>{node.durationMs !== undefined ? formatTime(node.durationMs) : stateLabel(node.state, t)}</span>
          <ArrowUpRight size={10} />
        </button>
      </header>

      <dl>
        {node.fields.map((field, index) => (
          <div key={index} data-style={field.style ?? "meta"}>
            <dt>{field.label}</dt>
            <dd data-tone={field.tone} title={field.value}>
              <span>{field.value}</span>
            </dd>
          </div>
        ))}
      </dl>

      <footer style={{ height: fHeight }}>
        <div className="wfc-in-row" data-hidden={!showIn || undefined}>
          {showIn && (
            <>
              <i className="wfc-in-dot" data-connected={node.inCount > 0} />
              <span>{node.inCount > 1 ? `in ×${node.inCount}` : "in"}</span>
            </>
          )}
        </div>

        {node.branches ? (
          <ul className="wfc-branches">
            {node.branches.map(branch => (
              <li key={branch.id} data-branch={branch.id} data-matched={branch.matched}>
                <span className="wfc-branch-pill">{branch.label}</span>
                <i className="wfc-dot" data-channel={branch.id} data-connected={branch.matched} />
              </li>
            ))}
          </ul>
        ) : (
          <ul className="wfc-outs">
            {node.ports.map(port => {
              const connected = node.connectedOut.includes(port);
              return (
                <li key={port} data-connected={connected}>
                  <span>{names[port]}</span>
                  <i className="wfc-dot" data-channel={port} data-connected={connected} />
                </li>
              );
            })}
          </ul>
        )}
      </footer>
    </article>
  );
}

/** Interactive DSH-style workflow canvas: typed multi-field cards, channel wires,
 * parallel fan-out/fan-in, controlled retry loop return rails, minimap, and zero-token summary. */
export function WorkflowCanvas({
  trace,
  task,
  selected,
  t,
  onSelect,
  onOpen,
}: {
  trace: Trace;
  task: WfTaskInput;
  selected: number;
  t: UiTranslator;
  onSelect: (sequence: number) => void;
  onOpen: (sequence: number) => void;
}) {
  const [direction, setDirection] = useState<Direction>(readDirection);
  const turns = useMemo(() => workflowTurns(trace), [trace]);
  const selectedTurn = trace.byId.get(selected)?.event.trace?.turn;
  const [turnScope, setTurnScope] = useState<"auto" | "all" | number>("auto");
  const effectiveTurn = turns.length > 1
    ? (turnScope === "all" ? undefined : turnScope === "auto" ? (selectedTurn ?? turns[turns.length - 1]) : turnScope)
    : undefined;

  const scopedTrace = useMemo(() => {
    if (effectiveTurn === undefined) return trace;
    const subset = trace.rows
      .filter(row => row.event.trace?.turn === effectiveTurn || (row.event.kind === "created" && effectiveTurn === 1))
      .map(row => row.event);
    return subset.length ? projectTrace(subset) : trace;
  }, [trace, effectiveTurn]);

  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [summary, setSummary] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | undefined>(undefined);
  const [box, setBox] = useState({ width: 520, height: 410 });

  const graph = useMemo(
    () => layoutWorkflow(buildWorkflowGraph(scopedTrace, task, t), direction),
    [scopedTrace, task, t, direction],
  );
  const byId = useMemo(() => new Map(graph.nodes.map(node => [node.id, node])), [graph]);
  const loopMembers = useMemo(() => new Set(graph.loops.flatMap(loop => loop.members)), [graph]);

  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => setBox({ width: node.clientWidth || 520, height: node.clientHeight || 410 });
    measure();
    const observer = window.ResizeObserver ? new window.ResizeObserver(measure) : undefined;
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);

  const fit = useCallback(() => {
    touched.current = true;
    setView(fitView(graph, box));
  }, [graph, box]);

  useEffect(() => {
    touched.current = false;
  }, [effectiveTurn, direction]);

  useEffect(() => {
    if (!touched.current) setView(initialView(graph, box, selected));
  }, [graph, box, selected]);

  useEffect(() => {
    try {
      localStorage.setItem(DIRECTION_KEY, direction);
    } catch {
      /* Ephemeral session fallback when storage is unavailable. */
    }
  }, [direction]);

  const zoomAt = (factor: number, cx = box.width / 2, cy = box.height / 2) => {
    touched.current = true;
    setView(value => {
      const k = Math.max(0.22, Math.min(1.6, value.k * factor));
      const ratio = k / value.k;
      return { k, x: cx - (cx - value.x) * ratio, y: cy - (cy - value.y) * ratio };
    });
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    // Only pinch-to-zoom / Cmd/Ctrl+Wheel zooms; plain vertical wheel scrolls the inspector sheet naturally.
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const rect = stage.current?.getBoundingClientRect();
    zoomAt(event.deltaY < 0 ? 1.08 : 0.92, event.clientX - (rect?.left ?? 0), event.clientY - (rect?.top ?? 0));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest(".wfc-node, button, select, .wfc-summary, .wfc-zoom")) return;
    drag.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    touched.current = true;
    setView(value => ({ ...value, x: start.vx + event.clientX - start.x, y: start.vy + event.clientY - start.y }));
  };

  const centerNode = (node: WfNode) => {
    onSelect(node.sequence);
    touched.current = true;
    setView(v => ({
      ...v,
      x: Math.round(box.width / 2 - (node.x + node.w / 2) * v.k),
      y: Math.round(box.height / 2 - (node.y + node.h / 2) * v.k),
    }));
  };

  const running = task.status === "running";
  const waitingForHuman =
    (task.status === "awaiting_answer" && task.kind !== "free_chat") || task.status === "awaiting_review";
  const headline = running
    ? t("执行中", "Running")
    : waitingForHuman
      ? t("待你拍板", "Awaiting confirmation")
      : task.status === "failed"
        ? t("执行异常", "Failed")
        : task.status === "completed" || (task.kind === "free_chat" && task.status === "awaiting_answer")
          ? t("已完成", "Completed")
          : t("已就绪", "Ready");
  const statusTone = task.kind === "free_chat" && task.status === "awaiting_answer" ? "completed" : task.status;
  const slowest = Math.max(1, ...graph.nodes.map(node => node.durationMs ?? 0));
  const totalTokens = graph.summary.tokens + graph.summary.outputTokens;

  return (
    <section className="wfc" aria-label={t("工作流画布", "Workflow canvas")}>
      <div className="wfc-bar">
        <span className="wfc-run" data-running={running} data-status={statusTone}>
          <i />
          {headline}
        </span>
        <span className="wfc-count">
          {t(`${graph.nodes.length} 节点`, `${graph.nodes.length} nodes`)}
          {graph.loops.length > 0 && ` · ↺ ${graph.loops.reduce((n, l) => n + l.rounds, 0)}`}
        </span>

        {turns.length > 1 && (
          <select
            className="wfc-turn"
            aria-label={t("切换对话轮次", "Select turn")}
            value={effectiveTurn === undefined ? "all" : String(effectiveTurn)}
            onChange={event => {
              const raw = event.target.value;
              if (raw === "all") {
                setTurnScope("all");
              } else {
                const num = Number(raw);
                setTurnScope(num);
                const first = trace.rows.find(row => row.event.trace?.turn === num);
                if (first) onSelect(first.event.sequence);
              }
            }}
          >
            {turns.map(turn => (
              <option key={turn} value={String(turn)}>
                {t(`第 ${turn} 轮`, `Turn ${turn}`)}
              </option>
            ))}
            <option value="all">{t(`全部 ${turns.length} 轮`, `All ${turns.length} turns`)}</option>
          </select>
        )}

        <div className="wfc-seg" role="group" aria-label={t("布局方向", "Layout direction")}>
          <button
            type="button"
            aria-pressed={direction === "horizontal"}
            onClick={() => setDirection("horizontal")}
          >
            <ArrowLeftRight size={11} />
            {t("横排", "Horizontal")}
          </button>
          <button
            type="button"
            aria-pressed={direction === "vertical"}
            onClick={() => setDirection("vertical")}
          >
            <ArrowUpDown size={11} />
            {t("竖排", "Vertical")}
          </button>
        </div>
        <button
          type="button"
          className="wfc-tool"
          onClick={fit}
          aria-label={t("适应画布", "Fit")}
          title={t("适应画布", "Fit")}
        >
          <Maximize2 size={13} />
        </button>
      </div>

      <div
        className="wfc-stage"
        ref={stage}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          drag.current = undefined;
        }}
      >
        {!graph.nodes.length ? (
          <p className="wfc-none">
            <Workflow size={16} />
            {t("等待首个节点", "Waiting for the first step")}
          </p>
        ) : (
          <div
            className="wfc-world"
            style={{
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
              width: graph.width,
              height: graph.height,
            }}
          >
            <svg className="wfc-wires" width={graph.width} height={graph.height} aria-hidden="true">
              {graph.loops.map(loop => {
                const rect = loopRect(graph, loop);
                const rail = loopRail(graph, loop, direction);
                return (
                  <g key={loop.id} className="wfc-loop" data-exhausted={loop.exhausted}>
                    {rect && <rect className="wfc-loop-frame" x={rect.x} y={rect.y} width={rect.w} height={rect.h} rx="16" />}
                    {rail && (
                      <>
                        <path className="wfc-loop-glow" d={rail.path} />
                        <path className="wfc-loop-rail" d={rail.path} />
                        <g transform={`translate(${rail.badge.x}, ${rail.badge.y})`}>
                          <rect className="wfc-loop-pill" x="-22" y="-10" width="44" height="20" rx="10" />
                          <text y="3.5" textAnchor="middle">↺ ×{loop.rounds}</text>
                        </g>
                      </>
                    )}
                  </g>
                );
              })}

              {graph.edges.map(edge => {
                const from = byId.get(edge.from);
                const to = byId.get(edge.to);
                if (!from || !to) return null;
                const d = wirePath(outPoint(from, direction, edge.channel), inPoint(to, direction), direction);
                return (
                  <g key={edge.id}>
                    <path className="wfc-wire-halo" data-channel={edge.channel} d={d} />
                    <path className="wfc-wire" data-channel={edge.channel} data-live={edge.live} d={d} />
                  </g>
                );
              })}
            </svg>

            {graph.nodes.map(node => (
              <Card
                key={node.id}
                node={node}
                inLoop={loopMembers.has(node.id)}
                direction={direction}
                t={t}
                selected={node.sequences.includes(selected)}
                onSelect={() => onSelect(node.sequence)}
                onOpen={() => onOpen(node.sequence)}
              />
            ))}
          </div>
        )}

        <div className="wfc-zoom">
          <button type="button" onClick={() => zoomAt(0.85)} aria-label={t("缩小", "Zoom out")}>
            <Minus size={11} />
          </button>
          <button
            type="button"
            onClick={fit}
            title={t("点击适应画布", "Click to fit view")}
          >
            {Math.round(view.k * 100)}%
          </button>
          <button type="button" onClick={() => zoomAt(1.18)} aria-label={t("放大", "Zoom in")}>
            <Plus size={11} />
          </button>
        </div>

        {graph.nodes.length > 1 && graph.width > 0 && graph.height > 0 && (
          <svg
            className="wfc-mini"
            viewBox={`0 0 ${graph.width} ${graph.height}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
          >
            {graph.nodes.map(node => (
              <rect
                key={node.id}
                x={node.x}
                y={node.y}
                width={node.w}
                height={node.h}
                rx="14"
                data-kind={node.kind}
                data-state={node.state}
              />
            ))}
            <rect
              className="wfc-mini-view"
              x={-view.x / view.k}
              y={-view.y / view.k}
              width={box.width / view.k}
              height={box.height / view.k}
              rx="10"
            />
          </svg>
        )}

        <div className="wfc-summary" data-open={summary}>
          <button type="button" onClick={() => setSummary(!summary)} aria-expanded={summary}>
            <BarChart3 size={12} />
            <b>{t("复盘", "Summary")}</b>
            <span>
              {formatTime(graph.summary.elapsedMs)} · {graph.summary.done}/{graph.summary.total}
            </span>
            {graph.summary.failed > 0 && (
              <em>{t(`失败 ${graph.summary.failed}`, `${graph.summary.failed} failed`)}</em>
            )}
            {totalTokens > 0 && <span className="wfc-tok">{totalTokens.toLocaleString()} tok</span>}
          </button>
          {summary && (
            <ul>
              {graph.nodes.map(node => (
                <li key={node.id} data-state={node.state} data-kind={node.kind}>
                  <button type="button" onClick={() => centerNode(node)}>
                    <span>{node.title}</span>
                    <i style={{ width: `${Math.max(5, (100 * (node.durationMs ?? 0)) / slowest)}%` }} />
                    <time>{node.durationMs !== undefined ? formatTime(node.durationMs) : stateLabel(node.state, t)}</time>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
