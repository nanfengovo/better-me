import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowLeft, ArrowRight, Bookmark, CircleStop, GitBranch, Lock, RotateCcw } from "lucide-react";
import type { CareerTask } from "@better-me/agent-contracts";
import { buildAttempts, layoutAttempts, rewindPreview, type Attempt, type AttemptMark, type RestoreLookup } from "./attempt-model";
import { compactNumber, isEstimated, tokensAt } from "./context-model";
import { resolveRestore, type ViewProps } from "./NodeDetails";
import { formatTime } from "./trace-model";
import "./attempt-timeline.css";

function Capsule({ item, x, width, dim, selected, disabled, t, onClick }: {
  item: Extract<Attempt["items"][number], { type: "step" }>; x: number; width: number; dim: boolean;
  selected: boolean; disabled: boolean; t: ViewProps["t"]; onClick: () => void;
}) {
  const duration = item.duration === undefined ? "" : formatTime(item.duration);
  const sub = [item.failed ? t("异常", "Issue") : "", duration, item.rows.length > 1 ? t(`${item.rows.length} 条记录`, `${item.rows.length} events`) : ""].filter(Boolean).join(" · ");
  const label = [item.label, sub, `#${item.first}`].filter(Boolean).join(" · ");
  return <button type="button" className="ai-cap" data-failed={item.failed} data-dim={dim} aria-pressed={selected}
    disabled={disabled} style={{ left: x, width }} onClick={onClick} aria-label={label}
    title={item.titles.length ? `${label}\n${item.titles.join(" · ")}` : label}>
    <strong>{item.label}</strong>
    <small>{sub || `#${item.first}`}</small>
  </button>;
}

function InputCount({ attempt, t }: { attempt: Attempt; t: ViewProps["t"] }) {
  const last = attempt.usage.at(-1);
  if (!last) return <span className="ai-attempt-unknown">{t("未记录输入量", "Input usage not recorded")}</span>;
  const receipt = last.inputTokens;
  const estimate = receipt === undefined && isEstimated(last.counting);
  return <span className="ai-attempt-input"
    title={t("不是模型窗口占用率。装配数值不能证明请求已发送。", "Not a model window percentage. A prepared input count does not prove dispatch.")}>
    <span>{receipt === undefined ? t("末次装配输入", "Last prepared input") : t("末次回执输入", "Last input receipt")}</span>
    <b>{estimate ? "≈ " : ""}{compactNumber(receipt ?? last.tokens)} tok</b>
    {estimate && <small>{t("估算", "Estimate")}</small>}
  </span>;
}

/** One lane per recorded attempt; inspecting a checkpoint never dispatches a rewind. */
export function AttemptTimeline(props: ViewProps & { branches?: CareerTask[] }) {
  const { task, t, current, onRestore, busy, canBranch, showRestore, playing } = props;
  const { restoreForEvent } = props;
  const model = useMemo(() => {
    const restore: RestoreLookup = event => resolveRestore({ task, t, restoreForEvent }, event);
    return buildAttempts({ task, trace: props.complete, t, restore, branches: props.branches });
  }, [task, props.complete, t, props.branches, restoreForEvent]);
  const layout = useMemo(() => layoutAttempts(model.attempts), [model.attempts]);
  const [mark, setMark] = useState<number>();
  const [scrollState, setScrollState] = useState({ left: false, right: false });
  const viewport = useRef<HTMLDivElement>(null);
  const preview = mark === undefined || mark !== current.event.sequence ? undefined : rewindPreview(model, task, props.complete, mark);
  const present = model.attempts.some(attempt => attempt.items.length);
  const sequence = current.event.sequence;
  const measure = useCallback(() => {
    const root = viewport.current;
    if (!root) return;
    const left = root.scrollLeft > 2;
    const right = root.scrollWidth - root.clientWidth - root.scrollLeft > 2;
    setScrollState(old => old.left === left && old.right === right ? old : { left, right });
  }, []);
  const revealSelection = useCallback(() => {
    const root = viewport.current;
    const active = root?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (root && active && root.scrollWidth > root.clientWidth) {
      const outer = root.getBoundingClientRect(), inner = active.getBoundingClientRect();
      if (inner.left < outer.left + 8) root.scrollLeft += inner.left - outer.left - 8;
      else if (inner.right > outer.right - 8) root.scrollLeft += inner.right - outer.right + 8;
    }
    measure();
  }, [measure]);
  useLayoutEffect(() => {
    const root = viewport.current;
    if (!root) return;
    revealSelection();
    const observer = window.ResizeObserver ? new window.ResizeObserver(revealSelection) : undefined;
    observer?.observe(root);
    return () => observer?.disconnect();
  }, [layout.width, present, revealSelection]);
  useLayoutEffect(revealSelection, [sequence, revealSelection]);
  if (!present) return null;
  const selectMark = (item: AttemptMark, attempt: Attempt) => {
    if (!attempt.current) return;
    props.onSelect(item.sequence);
    setMark(item.rewind !== undefined ? item.sequence : undefined);
  };
  const select = (event: number) => { setMark(undefined); props.onSelect(event); };
  const confirm = () => {
    if (!preview) return;
    const event = props.complete.byId.get(preview.event)?.event;
    if (event) onRestore(event);
  };
  const blocked = !showRestore || busy || !canBranch || playing;
  const latest = [...model.attempts].reverse().find(attempt => attempt.current);
  const selectedStatus = latest?.status === "waiting" ? t("待确认", "Waiting") : latest?.status === "failed" ? t("已停止", "Stopped") :
    latest?.status === "running" ? t("运行中", "Running") : task.status === "completed" ? t("已完成", "Completed") : undefined;
  return <section className="ai-attempts" aria-label={t("恢复时间轴", "Restore timeline")}>
    <header className="ai-attempt-head">
      <div><h3>{t("恢复时间轴", "Restore timeline")}</h3>
        <p>{t("按执行顺序排列。点击步骤查看回执，点击检查点预览恢复范围。", "Ordered by step. Select a step to inspect it, or a checkpoint to preview recovery.")}</p></div>
      <div className="ai-attempt-meta"><span>{t(`${model.attempts.length} 次尝试`, `${model.attempts.length} attempts`)}</span>
        {selectedStatus && <strong data-state={latest?.status}>{selectedStatus}</strong>}
        {(scrollState.left || scrollState.right) && <div className="ai-attempt-scroll-controls">
          {([-1, 1] as const).map(direction => <button type="button" key={direction} className="ai-icon"
            aria-label={direction < 0 ? t("向前滚动时间轴", "Scroll to earlier steps") : t("向后滚动时间轴", "Scroll to later steps")}
            disabled={direction < 0 ? !scrollState.left : !scrollState.right}
            onClick={() => { const root = viewport.current; if (root) root.scrollLeft += direction * Math.max(100, root.clientWidth - 48); }}>
            {direction < 0 ? <ArrowLeft size={14}/> : <ArrowRight size={14}/>}
          </button>)}
        </div>}
      </div>
    </header>
    <div className="ai-attempt-scroll" ref={viewport} onScroll={measure}>
      <div className="ai-attempt-canvas" style={{ width: layout.width, height: layout.height }}>
        <svg width={layout.width} height={layout.height} aria-hidden="true">
          {layout.rows.map(row => <g key={row.attempt.key}>
            <path className="ai-attempt-lane" d={`M ${row.start} ${row.y + 47} H ${row.placed.at(-1) ? row.placed.at(-1)!.x + row.placed.at(-1)!.width : row.start}`}/>
            {row.forkX !== undefined && row.parentY !== undefined && <path className="ai-fork-line"
              d={`M ${row.forkX} ${row.parentY + 69} V ${row.y + 38} Q ${row.forkX} ${row.y + 47} ${row.start} ${row.y + 47}`}/>}
          </g>)}
        </svg>
        {layout.rows.map(row => {
          const { attempt } = row;
          return <div key={attempt.key} className="ai-attempt-row" data-current={attempt.current} style={{ top: row.y }}>
            <p className="ai-attempt-name" style={{ left: row.start }}>
              <b>{t(`尝试 ${attempt.ordinal}`, `Attempt ${attempt.ordinal}`)}</b>
              <span>{attempt.current ? t("本任务", "This run") : t("关联分支 · 只读", "Related branch · read-only")}</span>
              {attempt.note && <em title={attempt.note}>{attempt.note}</em>}
            </p>
            {row.placed.map(({ item, x, width }, i) => {
              if (item.type === "step") {
                const dim = attempt.abandonedAfter !== undefined && item.first > attempt.abandonedAfter;
                const active = attempt.current && item.rows.some(row => row.event.sequence === sequence || row.result?.sequence === sequence);
                return <Capsule key={i} item={item} x={x} width={width} dim={dim} selected={active} disabled={!attempt.current} t={t} onClick={() => select(item.first)}/>;
              }
              if (item.type === "mark") {
                const annotation = item.locked ? t("已提交 · 不会撤销", "Committed · not undone")
                  : item.rewind !== undefined ? t("检查点", "Checkpoint") : t("记录节点", "Recorded event");
                return <button key={i} type="button" className="ai-mark" data-locked={item.locked} aria-pressed={attempt.current && sequence === item.sequence}
                  disabled={!attempt.current} aria-label={`${item.label} · ${annotation}`} title={`${item.label} · ${annotation}`}
                  style={{ left: x, width } as CSSProperties} onClick={() => selectMark(item, attempt)}>
                  {item.locked ? <Lock size={13}/> : <Bookmark size={13}/>}
                  <span><strong>{item.label}</strong><small>{annotation}</small></span>
                </button>;
              }
              return <button key={i} type="button" className="ai-end" data-tone={item.tone} aria-pressed={attempt.current && sequence === item.sequence}
                style={{ left: x, width }} title={item.label} disabled={!attempt.current} onClick={() => select(item.sequence)}>
                <CircleStop size={12}/><strong>{item.label}</strong>
              </button>;
            })}
          </div>;
        })}
      </div>
    </div>
    <div className="ai-attempt-summary">
      <span className="ai-attempt-selection">{t("当前查看", "Inspecting")} <b>#{sequence}</b>{preview && <em>{t("检查点预览", "Checkpoint preview")}</em>}</span>
      {latest && <InputCount attempt={latest} t={t}/>}
    </div>
    {model.attempts.length > 1 && <details className="ai-attempt-usage">
      <summary>{t("比较各次尝试的输入量", "Compare input across attempts")}</summary>
      {model.attempts.map(attempt => <div key={attempt.key}><span>{t(`尝试 ${attempt.ordinal}`, `Attempt ${attempt.ordinal}`)}</span><InputCount attempt={attempt} t={t}/></div>)}
    </details>}
    {preview && <div className="ai-rewind" role="region" aria-label={t("恢复预览", "Restore preview")}>
      <h4><RotateCcw size={14}/>{t(`从「${preview.label}」恢复`, `Restore from "${preview.label}"`)}</h4>
      <p>{t("预览不会执行任务或改变原记录。确认后进入独立分支。", "Preview does not run the task or change the original record. Confirming opens a new branch.")}</p>
      <ul>
        <li>{t(`新分支不沿用此后 ${preview.droppedRequests} 次请求`, `The new branch does not carry forward the next ${preview.droppedRequests} requests`)}
          {preview.droppedTokens > 0 && tokensAt(model.usage, preview.checkpoint) && t(` · 输入差约 ${compactNumber(preview.droppedTokens)} tok`, ` · about ${compactNumber(preview.droppedTokens)} fewer input tokens`)}</li>
        {preview.droppedSteps.length > 0 && <li>{t("不沿用：", "Not carried forward: ")}{preview.droppedSteps.join("、")}</li>}
        {preview.kept.length > 0 && <li>{t("保留：", "Kept: ")}{preview.kept.join("、")}</li>}
        {preview.reread > 0 && <li>{t(`涉及 ${preview.reread} 份此前读取的来源，请核对后续是否需要重读`, `Check whether ${preview.reread} previously read sources need to be read again`)}</li>}
        {preview.reauthorize.length > 0 && <li className="warn">{t("需要重新授权目录：", "Folders need new permission: ")}{preview.reauthorize.join("、")}</li>}
        {preview.locked.length > 0 && <li className="lock"><Lock size={12}/>{t("已提交，不会撤销：", "Committed, not undone: ")}{preview.locked.join("、")}</li>}
      </ul>
      <div className="ai-attempt-actions">
        <button type="button" className="ai-action" onClick={() => setMark(undefined)}>{t("收起预览", "Close preview")}</button>
        <button type="button" className="ai-primary" disabled={blocked} onClick={confirm}><GitBranch size={14}/>{t("恢复选项…", "Restore options…")}</button>
      </div>
    </div>}
  </section>;
}
