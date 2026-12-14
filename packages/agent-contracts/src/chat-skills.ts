import { z } from "zod";

/** Trusted, read-only playbooks. The model sees descriptions first and may
 * request details for any subset. No file paths or user text are executable. */
const catalog = {
  "grill-me": {
    description: "Coach a decision through adaptive questions. 用于梳理权衡、逐步追问、检验计划。",
    instructions: "Identify the choices that change the outcome. Use earlier answers. Ask the highest-impact unresolved question first. Respect the requested question count and wait before branching. Skip settled or declined topics. Stop when ready to advise. You choose the presentation.",
  },
  "ag-ui": {
    description: "Build an interactive form. 用于向用户收集可点击的单选、多选、勾选或自填答案。",
    instructions: 'Use actions for interaction. 需要用户选择时，把问题和选项放到 actions 的 clarification_bundle，正文只写一句引导。用 multiple 表示多选，single 表示单选。选项给出具体示例和单位，避免占位符，保留自填。Never infer personal facts. Format: {"kind":"reply","content":"请选择","actions":[{"type":"clarification_bundle","title":"…","questions":[{"id":"q1","prompt":"…","selection":"single","options":[{"id":"a","label":"…"},{"id":"b","label":"…"}],"allowFreeText":true,"canSkip":true}]}]}',
  },
  "phone-job-search": {
    description: "Plan an iPhone job search. 用于梳理 BOSS 直聘手机查岗目标、解释中断和审阅结果。",
    instructions: "Collect only missing criteria. Use city, role, published monthly CNY floor and unique match count (1–100). The user starts a run by sending a direct instruction, such as 帮我在 BOSS 直聘找上海的 C# 岗位，月薪 25K 以上，找到 30 个通知我。Only the Host receipt establishes progress. A missing page or permission is an interruption. Keep results for review. Never infer consent to contact, apply, import or upload screenshots.",
  },
} as const;

export type ChatSkillId = keyof typeof catalog;
const ids = Object.keys(catalog) as ChatSkillId[];
export const ChatSkillSelectionSchema = z.array(z.enum(ids)).max(ids.length)
  .refine(values => new Set(values).size === values.length, "Each skill may be requested once");
export const ChatSkillIdsSchema = ChatSkillSelectionSchema.min(1);
export const chatSkillCatalog = ids.map(id => ({ id, description: catalog[id].description }));
export const ChatSkillRequestSchema = z.object({
  kind: z.literal("load_skills"),
  skills: ChatSkillIdsSchema,
}).strict();

export type ChatSkillContext = { loaded: readonly ChatSkillId[]; canLoad: boolean };

export function chatSkillGuidance({ loaded, canLoad }: ChatSkillContext): string {
  const reply = 'Reply directly with {"kind":"reply","content":"…","actions":[]} or include suitable cards in actions.';
  if (loaded.length) {
    return ["Guidance selected for this turn:", ...loaded.map(id => id + ": " + catalog[id].instructions)].join("\n");
  }
  if (!canLoad) return reply;
  return [
    "Decide the next operation. 先根据本轮目标选择一种操作，直接输出 JSON。",
    "简单问答 → kind=reply，content 写答复。需要用户交互或梳理决策 → kind=load_skills，skills 填相关技能，可组合。",
    ...ids.map(id => id + ": " + catalog[id].description),
    "只加载本轮需要的技能。不要在回复中描述技能或模拟按钮。",
  ].join("\n");
}

export const longestChatGuidance = chatSkillGuidance({ loaded: ids, canLoad: false });
