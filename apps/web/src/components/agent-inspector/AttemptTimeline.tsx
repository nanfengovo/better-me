import { useMemo, useState } from "react";
import { GitBranch, Lock, RotateCcw } from "lucide-react";
import type { CareerTask } from "@better-me/agent-contracts";
import { buildAttempts, LAYOUT, layoutAttempts, rewindPreview, type Attempt, type AttemptMark, type RestoreLookup } from "./attempt-model";
import { compactNumber } from "./context-model";
import { resolveRestore, type ViewProps } from "./NodeDetails";
import { formatTime } from "./trace-model";
import "./attempt-timeline.css";

const tones = ["#3d8bfd", "#8e6cf0", "#2fb37a", "#e8a33d", "#4cc3d9"];

function Capsule({ item, x, width, tone, dim, selected, onClick }: {
  item: Extract<Attempt["items"][number], { type: "step" }>; x: number; width: number; tone: string; dim: boolean; selected: boolean; onClick: () => void;
}) {
  return <button type="button" className="ai-cap" data-failed={item.failed} data-dim={dim} aria-pressed={selected}
    style={{ left: x, width, ["--cap" as string]: tone }} onClick={onClick}
    title={item.titles.join(" · ")}>
    <span>{item.label}</span>
    {item.duration !== undefined && <small>{formatTime(item.duration)}</small>}
  </button>;
}

/** Attempts as rows on a shared axis. Checkpoints are named by the state they reached. */
export function AttemptTimeline(props: ViewProps & { branches?: CareerTask[] }) {
  const { task, t, current, onRestore, busy, canBranch, showRestore, playing } = props;
  const { restoreForEvent } = props;
  const model = useMemo(() => {
    const restore: RestoreLookup = event => resolveRestore({ task, t, restoreForEvent }, event);
    return buildAttempts({ task, trace: props.complete, t, restore, branches: props.branches });
  }, [task, props.complete, t, props.branches, restoreForEvent]);
  const layout = useMemo(() => layoutAttempts(model.attempts), [model.attempts]);
  const [mark, setMark] = useState<number>();
  const preview = mark === undefined ? undefined : rewindPreview(model, task, props.complete, mark);
  const window = model.window;
  if (!model.attempts.some(attempt => attempt.items.length)) return null;
  const selectMark = (item: AttemptMark, attempt: Attempt) => {
    if (!attempt.current) return;
    props.onSelect(item.sequence);
    setMark(item.rewind !== undefined ? item.sequence : undefined);
  };
  const confirm = () => {
    if (!preview) return;
    const event = props.complete.byId.get(preview.event)?.event;
    if (event) onRestore(event);
  };
  const blocked = !showRestore || busy || !canBranch || playing;
  return <section className="ai-attempts" aria-label={t("尝试时间轴", "Attempt timeline")}>
    <header><b>{t("尝试时间轴", "Attempts")}</b>
      <span>{t(`${model.attempts.length} 次尝试`, `${model.attempts.length} attempts`)} · {t("点击检查点可预览回退", "Select a checkpoint to preview a rewind")}</span></header>
    <div className="ai-attempt-scroll">
      <div className="ai-attempt-canvas" style={{ width: layout.width, height: layout.height }}>
        <svg width={layout.width} height={layout.height} aria-hidden="true">
          {layout.rows.map(row => row.forkX !== undefined && row.parentY !== undefined && <path key={row.attempt.key} className="ai-fork-line"
            d={`M ${row.forkX + LAYOUT.mark / 2} ${row.parentY + 40} V ${row.y + 22} Q ${row.forkX + LAYOUT.mark / 2} ${row.y + 30} ${row.start} ${row.y + 30}`}/>)}
        </svg>
        {layout.rows.map((row, index) => {
          const tone = tones[index % tones.length]!;
          const { attempt } = row;
          return <div key={attempt.key} className="ai-attempt-row" data-current={attempt.current} style={{ top: row.y, ["--cap" as string]: tone }}>
            <span className="ai-attempt-name" style={{ left: row.start }}>{t(`尝试 ${attempt.ordinal}`, `Attempt ${attempt.ordinal}`)}
              {attempt.note && <em title={attempt.note}> · {attempt.note}</em>}</span>
            {row.placed.map(({ item, x, width }, i) => {
              if (item.type === "step") {
                const dim = attempt.abandonedAfter !== undefined && item.first > attempt.abandonedAfter;
                return <Capsule key={i} item={item} x={x} width={width} tone={tone} dim={dim}
                  selected={current.event.sequence === item.first} onClick={() => props.onSelect(item.first)}/>;
              }
              if (item.type === "mark") {
                return <button key={i} type="button" className="ai-mark" data-locked={item.locked} data-active={mark === item.sequence}
                  disabled={!attempt.current} aria-label={item.label} title={item.label + (item.locked ? t("（已提交，回退不会撤销）", " (committed, rewind cannot undo)") : "")}
                  style={{ left: x, top: 32 }} onClick={() => selectMark(item, attempt)}>
                  {item.locked ? <Lock size={9}/> : null}
                  <span>{item.label}</span>
                </button>;
              }
              return <span key={i} className="ai-end" data-tone={item.tone} style={{ left: x, width }} title={item.label}>{item.tone === "failed" ? "× " : ""}{item.label}</span>;
            })}
          </div>;
        })}
      </div>
    </div>
    <div className="ai-attempt-ctx" aria-label={t("各次尝试的上下文占用", "Context per attempt")}>
      {model.attempts.map((attempt, index) => {
        const scale = window ?? Math.max(1, ...model.attempts.map(item => item.tokens.total));
        const pct = (value: number) => `${Math.min(100, 100 * value / scale)}%`;
        const tone = tones[index % tones.length]!;
        return <div key={attempt.key} className="ai-ctx-row" style={{ ["--cap" as string]: tone }}>
          <span>{t(`尝试 ${attempt.ordinal}`, `Attempt ${attempt.ordinal}`)}</span>
          <div className="ai-ctx-track"><i className="inherited" style={{ width: pct(attempt.tokens.inherited) }}/><i className="added" style={{ width: pct(attempt.tokens.added) }}/></div>
          <b>{attempt.tokens.total ? compactNumber(attempt.tokens.total) : "—"}</b>
          {attempt.tokens.dropped > 0 && <em>{t(`回退丢弃 ${compactNumber(attempt.tokens.dropped)}`, `Rewind drops ${compactNumber(attempt.tokens.dropped)}`)}</em>}
        </div>;
      })}
    </div>
    {preview && <div className="ai-rewind" role="region" aria-label={t("回退预览", "Rewind preview")}>
      <h4><RotateCcw size={13}/>{t(`回退到「${preview.label}」`, `Rewind to "${preview.label}"`)}</h4>
      <ul>
        <li>{t(`将丢弃 ${preview.droppedRequests} 次请求 · 约 ${compactNumber(preview.droppedTokens)} tok 上下文`, `Drops ${preview.droppedRequests} requests · about ${compactNumber(preview.droppedTokens)} tok`)}</li>
        {preview.droppedSteps.length > 0 && <li>{t("丢弃的步骤：", "Dropped steps: ")}{preview.droppedSteps.join("、")}</li>}
        {preview.kept.length > 0 && <li>{t("保留：", "Kept: ")}{preview.kept.join("、")}</li>}
        {preview.reread > 0 && <li>{t(`需要重新读取 ${preview.reread} 份来源`, `${preview.reread} sources will be read again`)}</li>}
        {preview.reauthorize.length > 0 && <li className="warn">{t("需要重新授权目录：", "Folders need new permission: ")}{preview.reauthorize.join("、")}</li>}
        {preview.locked.length > 0 && <li className="lock"><Lock size={11}/>{t("这些已提交的结果会保留，不会被撤销：", "Committed and kept, not undone: ")}{preview.locked.join("、")}</li>}
      </ul>
      <div className="ai-attempt-actions">
        <button type="button" className="ai-action" onClick={() => setMark(undefined)}>{t("取消", "Cancel")}</button>
        <button type="button" className="ai-primary" disabled={blocked} onClick={confirm}><GitBranch size={13}/>{t("回退并附上理由…", "Rewind with a reason…")}</button>
      </div>
    </div>}
  </section>;
}
