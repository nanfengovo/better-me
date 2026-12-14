import { useState } from "react";
import { GitBranch, RotateCcw, Workflow } from "lucide-react";
import { isCareerTask } from "@better-me/agent-contracts";
import { NodeDetails, type ViewProps } from "./NodeDetails";
import { AttemptTimeline } from "./AttemptTimeline";
import { WorkflowCanvas } from "./WorkflowCanvas";

export function WorkflowView(props: ViewProps) {
  const { current, task, trace, onSelect, onTab, t, restoreForEvent } = props;
  const [surface, setSurface] = useState<"canvas" | "attempts">("canvas");
  const career = isCareerTask(task) ? task : undefined;
  const checkpoints = new Set(career?.checkpoints?.map(item => item.sequence));
  const milestones = trace.rows.filter(
    ({ event }) =>
      checkpoints.has(event.sequence) ||
      ((event.kind === "created" || event.kind === "answer") && Boolean(restoreForEvent?.(event))),
  );
  const selected = current.event.sequence;
  const hasRewind = milestones.length > 0 || Boolean(props.branches?.length);

  return (
    <div className="ai-workflow">
      {(career?.branch || props.onParent) && (
        <div className="ai-lineage">
          <GitBranch size={15} />
          {career?.branch && (
            <>
              {t("父任务检查点", "Parent checkpoint")} #{career.branch.checkpointSequence}
            </>
          )}
          {career?.branch?.eventSequence !== undefined && (
            <>
              {" "}
              · {t("目标节点", "Target")} #{career.branch.eventSequence}
            </>
          )}
          {props.onParent && (
            <button type="button" className="ai-action" disabled={props.busy} onClick={props.onParent}>
              {t("查看父任务", "Parent task")}
            </button>
          )}
        </div>
      )}

      {hasRewind && (
        <div className="ai-between ai-section-label">
          <div className="ai-pair" role="group" aria-label={t("工作流视图模式", "Workflow mode")}>
            <button type="button" aria-pressed={surface === "canvas"} onClick={() => setSurface("canvas")}>
              <Workflow size={13} />
              {t("工作流画布", "Workflow DAG")}
            </button>
            <button type="button" aria-pressed={surface === "attempts"} onClick={() => setSurface("attempts")}>
              <RotateCcw size={13} />
              {career ? t("检查点与回退", "Checkpoints & rewind") : t("恢复时间轴", "Restore timeline")}{" "}
              {milestones.length > 0 ? milestones.length : ""}
            </button>
          </div>
          <span className="ai-sub">
            {surface === "canvas"
              ? t("单击节点查看详情 · 双击跳转轨迹", "Click to inspect · Double-click for trace")
              : t("选择检查点可预览回退丢弃项", "Pick a checkpoint to preview rewind")}
          </span>
        </div>
      )}

      {surface === "attempts" ? (
        <AttemptTimeline {...props} />
      ) : (
        <WorkflowCanvas
          trace={trace}
          task={task}
          selected={selected}
          t={t}
          onSelect={onSelect}
          onOpen={sequence => {
            onSelect(sequence);
            onTab("trace");
          }}
        />
      )}

      <NodeDetails key={selected} {...props} />
    </div>
  );
}
