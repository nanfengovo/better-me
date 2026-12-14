import { type CareerTask } from "@better-me/agent-contracts";
import { type UiLocale, type UiTranslator } from "../../lib/ui-preferences";
export const phaseText = (t: UiTranslator): Record<CareerTask["status"], string> => ({
  ready: t("等待启动", "Ready to start"),
  running: t("正在执行", "Running"),
  awaiting_answer: t("等你补充", "Waiting for your answer"),
  awaiting_review: t("等待逐条审阅", "Awaiting item-by-item review"),
  paused: t("已暂停", "Paused"),
  interrupted: t("已中断，等待核对", "Interrupted; awaiting verification"),
  budget_exhausted: t("已达预算", "Budget reached"),
  failed: t("本次执行失败", "Run failed"),
  revoked: t("授权已撤销", "Authorization revoked"),
  completed: t("已收到版本回执", "Version receipt received"),
});
export const kindLabels = (t: UiTranslator) =>
  ({
    job: t("岗位原文", "Job source"),
    resume: t("简历原句", "Resume source"),
    user_statement: t("本人陈述", "User statement"),
    source: t("项目资料", "Project source"),
    design: t("设计材料（非交付证明）", "Design material (not delivery evidence)"),
  }) as const;
export function unresolved(t: UiTranslator, state: "missing" | "edited" | "conflict", subject: string) {
  if (state === "missing")
    return t(
      `当前工作区未找到${subject}；若曾保存，可能已移除或恢复到旧版。未创建或补写回执。`,
      `The current workspace cannot find ${subject}. If it was saved, it may have been removed or restored to an older version. No receipt was created or backfilled.`,
    );
  if (state === "edited")
    return t(
      `曾保存的${subject}后来已编辑或替代；不能把现稿当作原审批内容。未覆盖或补写回执。`,
      `The saved ${subject} was later edited or replaced. The current content cannot be treated as the approved content. Nothing was overwritten and no receipt was backfilled.`,
    );
  return t(
    `工作区的${subject}与任务、批准清单或历史指针不一致。未覆盖或补写回执。`,
    `The workspace ${subject} does not match the task, approval list, or history pointer. Nothing was overwritten and no receipt was backfilled.`,
  );
}

const errorEnglish: Record<string, string> = {
  "记录不属于当前账号与工作区，未载入。": "This record does not belong to the current account and workspace, so it was not loaded.",
  "请先登录当前账号；不会读取匿名任务或预算。": "Sign in to the current account. Anonymous tasks and budgets will not be read.",
  "当前任务未在本账号列表中找到；未覆盖现有状态。": "The current task was not found in this account’s list. Existing state was not overwritten.",
  "请先核对本次资料与模型并授权。": "Review this task’s sources and model, then authorize it.",
  "任务约定缺少岗位、源简历或选中的字段。": "The task agreement is missing a job, source resume, or selected fields.",
  "任务约定格式超限或存在重复资料；请检查字段、材料、目录和预算。":
    "The task agreement exceeds limits or contains duplicate sources. Check fields, materials, directories, and budget.",
  "资料或底座在创建期间已更新，本机仅保存约定；未启动模型。":
    "Sources or runtime changed during creation. Only the agreement was saved; the model was not started.",
  "当前原稿、岗位或模型与授权不符，未继续。": "The current source, job, or model does not match the authorization. Nothing continued.",
  "记忆引用已失效或与所选字段不匹配。请重新核对来源，选择有效引用后建立新任务。":
    "The memory reference is unavailable or does not match the selected field. Check the source and select a current reference for a new task.",
  "请先填写对这一个问题的回答。": "Answer this question before continuing.",
  "任务或草稿已变化，请刷新并重新逐条核对；未写入新版本。":
    "The task or draft changed. Refresh and review each item again; no new version was written.",
  "请核对原稿、来源与逐条批准状态；未保存。": "Review the source, citations, and item approvals. Nothing was saved.",
  "来源在保存前已变化，未保存。": "Sources changed before saving. Nothing was saved.",
  "所选改写的引用不完整，未保存。": "Selected rewrites have incomplete citations. Nothing was saved.",
  "有被语义核查标出的改写尚未逐条确认，未保存。": "Some semantically flagged rewrites have not been acknowledged item by item. Nothing was saved.",
  "未收到业务版本编号；不会标记完成。": "No business version ID was received, so the task will not be marked complete.",
  "业务版本已落盘，但宿主回执未对上。请刷新，勿重复保存。":
    "The business version was saved, but the Host receipt does not match. Refresh and do not save again.",
  "工作区未提供只读核对能力，未补写回执。": "The workspace does not provide read-only reconciliation. No receipt was backfilled.",
  "未核对到同一份草稿的真实版本回执。": "No real version receipt was found for the same draft.",
  "宿主历史回执与工作区不一致，未采用。": "The Host history receipt does not match the workspace and was not accepted.",
  "任务状态已变化，不能补写回执。": "Task state changed, so the receipt cannot be backfilled.",
  "回执仍未核对成功，未重复写入版本。": "The receipt is still unverified. The version was not written again.",
  "只能从勾选的本人陈述中摘录原句。": "Only exact text from selected user statements can be extracted.",
  "该长期事实提案已变化，未更改。": "This long-term fact proposal changed. Nothing was modified.",
  "工作区已经保存此陈述，请只补写回执。": "The workspace already saved this statement. Only backfill the receipt.",
  "工作区没有确认写入本账号事实记录，未批准。": "The workspace did not confirm writing this account’s fact record, so it was not approved.",
  "工作区未提供只读核对能力，未补写事实回执。": "The workspace does not provide read-only reconciliation. No fact receipt was backfilled.",
  "当前工作区有此本人陈述，但宿主提案不同或已撤销；请人工核对。":
    "The workspace contains this statement, but the Host proposal differs or was revoked. Review it manually.",
  "事实回执尚未确认。": "The fact receipt has not been confirmed.",
};
export const reason = (error: unknown, t: UiTranslator) =>
  error instanceof Error
    ? t(error.message, errorEnglish[error.message] ?? error.message)
    : t("操作没有获得确认。请刷新当前状态。", "The operation was not confirmed. Refresh the current state.");
export const locationLabels = (t: UiTranslator) =>
  ({
    local: t("本机 Ollama 端点（后端部署未独立验证）", "Local Ollama endpoint (backend deployment not independently verified)"),
    cloud: t("云端推理", "Cloud inference"),
    unknown: t("推理位置未证实，可能发送云端", "Inference location unverified; data may be sent to the cloud"),
  }) as const;
export function observedTime(iso: string, locale: UiLocale, t: UiTranslator) {
  const d = new Date(iso);
  return Number.isNaN(d.valueOf())
    ? t("时间未知", "Time unknown")
    : new Intl.DateTimeFormat(locale === "en" ? "en" : "zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(d);
}

export const fmt = (ms: number, t: UiTranslator) =>
  t(`${Math.floor(ms / 60_000)}分${Math.floor(ms / 1000) % 60}秒`, `${Math.floor(ms / 60_000)}m ${Math.floor(ms / 1000) % 60}s`);
