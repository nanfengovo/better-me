import { z } from "zod";
import type { AgentTask, ConversationTask, FreeChatTask } from "./agent-task.js";

export const AgentReplayOriginSchema = z.object({
  eventSequence: z.number().int().positive(),
  sourceRevision: z.number().int().positive(),
  mode: z.enum(["restore", "rerun"]),
  turn: z.number().int().positive().optional(),
}).strict();
export type AgentReplayOrigin = z.infer<typeof AgentReplayOriginSchema>;
export const AgentTaskReplaySchema = AgentReplayOriginSchema.omit({ turn: true, sourceRevision: true }).extend({
  expectedRevision: z.number().int().positive(),
  sourceFingerprint: z.string().min(1).max(300),
  rootScopeKey: z.string().min(1).max(300),
  idempotencyKey: z.string().min(8).max(160),
  consent: z.literal(true),
}).strict();
export type AgentTaskReplayInput = z.infer<typeof AgentTaskReplaySchema>;
export type AgentReplayPlan = {
  scope: "turn" | "task" | "unavailable";
  canRestore: boolean;
  canRerun: boolean;
  turn?: number;
  reason?: string;
};

export function chatContextStartId(task: FreeChatTask): string | undefined {
  if (task.contextStartId) return task.contextStartId;
  const answers = task.events.filter(row => row.kind === "answer");
  const lastChange = answers.reduce((last, row, index) =>
    /^User explicitly (cleared|granted or updated) shared context/.test(row.detail) ? index : last, -1);
  if (lastChange < 0) return undefined;
  return task.conversation.messages.filter(message => message.role === "user").at(lastChange - answers.length)?.id;
}

/** A task can start with client-supplied chat history or a model handoff.
 * Only subsequent Host "answer" records advance its own turn counter. */
export function replayTurnStart(task: ConversationTask, turn: number) {
  const users = task.conversation.messages.flatMap((message, index) => message.role === "user" ? [index] : []);
  return users.at(turn - task.turn - 1);
}

export function agentReplayPlan(task: AgentTask, eventSequence: number,
  t: (zh: string, en: string) => string = zh => zh): AgentReplayPlan {
  function unavailable(zh: string, en: string): AgentReplayPlan {
    return { scope: "unavailable", canRestore: false, canRerun: false, reason: t(zh, en) };
  }
  const event = task.events.find(item => item.sequence === eventSequence);
  if (!event) return unavailable("所选节点未保存在这条执行记录中。", "This event is missing from the task history.");
  if (task.status === "running") return unavailable("任务仍在运行，请先暂停或等待本轮结束。", "Pause the task or wait for this turn to finish.");
  if (task.status === "revoked") return unavailable("任务授权已撤销，无法复用历史输入。", "Access to the original input has been revoked.");
  if (!task.rootScopeKey) return unavailable("历史任务尚未关联工作区账本，请先核对关联。", "Link this historical task to its workspace ledger first.");
  if (event.kind === "fact" || event.kind === "budget") return unavailable("事实采纳与额度调整需要本人单独确认，请选择之前的执行节点。", "Fact and budget decisions require separate approval. Choose an earlier execution step.");
  switch (task.kind) {
    case "free_chat":
    case "experience_refine": {
      if (task.responseContract) return unavailable("这项结构化生成依赖原业务页面的材料校验，请从原入口重新生成。", "Return to the source view to verify the material and regenerate this structured output.");
      if (task.kind === "experience_refine" && task.refinement.projectContext &&
          !/^ct_[a-f0-9]{32}$/.test(task.refinement.projectContext.sessionId)) {
        return unavailable("旧版项目理解需要在伴写页面核对原始授权。", "Verify this legacy project's access in the writing assistant first.");
      }
      const laterAnswers = task.events.filter(row => row.sequence > eventSequence && row.kind === "answer").length;
      const turn = task.turn - laterAnswers;
      if (turn < 1 || (event.trace?.turn !== undefined && event.trace.turn !== turn)) {
        return unavailable("历史事件与对话轮次无法对应，请选择其他节点。", "This event cannot be matched to a turn. Choose another step.");
      }
      const index = replayTurnStart(task, turn);
      if (index === undefined) return unavailable("此轮原始输入已不可用。", "This turn’s original input is unavailable.");
      if (task.kind === "free_chat") {
        const next = task.conversation.messages[index + 1];
        if (task.conversation.context?.investigation || (next?.role === "assistant" && next.meta?.localInvestigation)) {
          return unavailable("本轮目录授权不可复用，请重新选择资料并发起新一轮。", "Select the folders again in a new turn. Access cannot be replayed.");
        }
        const startId = chatContextStartId(task);
        const boundary = startId ? task.conversation.messages.findIndex(message => message.id === startId) : 0;
        if (boundary < 0 || index < boundary) {
          return unavailable("该轮之后共享资料已变更，无法用现在的资料还原当时的输入。", "Sharing changed after this turn. Its original context is unavailable.");
        }
      }
      return { scope: "turn", turn, canRestore: true, canRerun: true };
    }
    case "jd_match":
    case "jd_intake":
    case "career_coach":
    case "career_inventory":
    case "studio_analysis":
      return { scope: "task", canRestore: true, canRerun: true, reason: t("从原始输入重新执行整项分析，后续审批需重新确认。", "Restart the analysis from its original inputs. Review decisions require fresh approval.") };
    case "jd_ocr": return unavailable("图片仅授权给原识别任务，请回到岗位录入重新选择图片。", "Select the images again in job intake. The current grant belongs to the original OCR task.");
    case "mock_interview": return unavailable("面试轮次绑定原岗位匹配与本人回答，请在模拟面试中继续。", "Continue in the mock interview with its original job match and your answers.");
    case "project_understanding": return unavailable("项目读取依赖原目录或远程授权，请在项目理解中复核来源并继续。", "Review the local or remote source permissions in Project Understanding first.");
    case "growth_practice": return unavailable("训练依赖本人作答与独立复测，请回到训练记录继续。", "Continue from practice history with your own answers and retest.");
    case "studio_committee": return unavailable("评审依赖当轮专家与证据授权，请在工作室重新确认。", "Confirm the reviewers and their access to evidence in Studio.");
    default: return unavailable("请在岗位任务中核对原稿并选择可恢复的断点。", "Verify the original resume and choose a checkpoint in Job Task.");
  }
}
