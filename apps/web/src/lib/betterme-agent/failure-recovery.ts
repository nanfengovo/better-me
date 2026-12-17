import { AgentTaskClientError, describeTaskIssue } from "../../services/agent-task-transport";
import type { AgentTask } from "./storage";

type Translate = (zh: string, en: string) => string;
const chinese: Translate = (zh) => zh;
const generic = /^(?:任务处于\s+\w+，没有完整伴写回执|未收到可核对的完整伴写回执)/;
const identifier = /^[\w-]{1,160}$/;

export function taskFailureReceipt(error: unknown): AgentTask["failure"] {
  if (!(error instanceof AgentTaskClientError)) return;
  return {
    ...(identifier.test(error.code) ? { code: error.code } : {}),
    ...(error.taskId && identifier.test(error.taskId) ? { hostTaskId: error.taskId } : {}),
  };
}

export function runFailureGuidance(status: string, code?: string, t: Translate = chinese) {
  if (!["failed", "interrupted", "budget_exhausted", "revoked"].includes(status)) return;
  const detail = describeTaskIssue(code, t);
  if (status === "interrupted") return t(
    "执行已中断。先核对最后一个执行节点和已有输出；只从可恢复节点继续，不会自动重发。",
    "The run was interrupted. Review the last event and existing output before resuming from an available checkpoint. Nothing is resent automatically.",
  ) + (detail ? " " + detail : "");
  if (status === "budget_exhausted") return detail ?? t("已达到执行额度。请先核对额度与已发生用量，再决定是否恢复。", "Review the budget and prior usage before resuming.");
  if (status === "revoked") return detail ?? t("本轮授权已撤销，不能直接继续。请回到任务来源核对授权。", "Access was revoked. Review permissions in the source before proceeding.");
  return detail ?? t("记录没有保存明确的失败原因。先查看最后的执行节点与已有输出，再决定是否从来源或可恢复节点继续。", "No specific failure reason was recorded. Inspect the last event and existing output before continuing at the source or a recoverable checkpoint.");
}

export function sidebarFailureGuidance(task: Pick<AgentTask, "status" | "detail" | "failure" | "origin">) {
  if (task.status !== "failed" && task.status !== "interrupted") return;
  if (task.status === "interrupted") return {
    reason: "本页等待已中断，不代表服务端一定失败。",
    next: "先回到来源核对已有结果与草稿，再决定是否手动恢复；不会自动重发。",
  };
  const known = describeTaskIssue(task.failure?.code);
  const detail = task.detail?.trim();
  const reason = known ?? (detail && !generic.test(detail) ? detail : "旧记录没有保存可确认的失败原因。");
  return {
    reason,
    next: task.origin === "writing"
      ? "先核对简历原文、补充和已有回执，再决定是否重新发起伴写。不会自动重发或切换模型。"
      : "先回到任务来源核对已有输出，再决定是否恢复。不会自动重发。",
  };
}
