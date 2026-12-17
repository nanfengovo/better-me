import { z } from "zod";
import { projectSourceHistory, projectSourceUpdatePrefix, type UnderstandingSession } from "@better-me/agent-contracts";
import { isDesignOnlyContribution } from "@better-me/core/writing-grounding";

export const ContributionDraftSchema = z.object({
  stage: z.enum(["", "implementation", "design", "not-mine", "unknown"]).default(""),
  answer: z.string().max(2500).default(""), role: z.string().max(300).default(""),
  deployment: z.string().max(600).default(""), customerPrivate: z.string().max(600).default(""),
  publicContext: z.string().max(600).default(""), disclose: z.boolean().default(false),
});
export type ContributionDraft = z.infer<typeof ContributionDraftSchema>;
export const emptyContributionDraft = (): ContributionDraft => ContributionDraftSchema.parse({});

export const contributionDiscussionPrefix = "请继续核对这条贡献线索，不要把假设当事实：";

// Discussion previews share the user's text area. Neither the Agent's question nor an
// unconfirmed draft embedded in it is a personal fact. Preserve adjacent manual notes.
function writingNotes(value: string): string {
  let preview = false;
  return value.split(/\r?\n/).filter(line => {
    const text = line.trimStart();
    if (text.startsWith(contributionDiscussionPrefix)) preview = true;
    if (!preview) return !text.startsWith("已选择（服务端核对选项）：");
    if (/^(?:认领状态|请优先追问)：/.test(text)) preview = false;
    return false;
  }).join("\n").trim();
}

export function extractUnderstandingUserSupplement(session: UnderstandingSession | undefined, draftAnswer = "", includeSource = true): string {
  const filler = /^(没有|没问题|没有问题|确认|对的|好的|无|ok|okay|no|none|nothing|yes|confirmed|fine|looks good|那现在这里是闭环了吗.*)$/i;
  const messages = session?.messages ?? [];
  const { currentId, supersededIds } = projectSourceHistory(messages);
  const parts = [
    ...messages.filter(m => m.role === "user" && !m.projectFact && !supersededIds.has(m.id) && (includeSource || m.id !== currentId)).map(m =>
      m.id === currentId && m.text.startsWith(projectSourceUpdatePrefix) ? session!.sourceText : m.text),
    draftAnswer,
  ].map(writingNotes).filter(text => text.length > 0 && !filler.test(text));
  return [...new Set(parts)].join("\n");
}

const actionVerb = /负责|参与|主导|协助|承担|完成|交付|实现|编写|撰写|开发|构建|搭建|设计|规划|评审|调研|梳理|整理|优化|改造|重构|维护|定位|排查|修复|解决|处理|新增|增加|添加|引入|改进|验证|测试(?!环境|阶段)|复测|复现|回放|执行|运行|校验|去重|判重|检查|解析|识别|记录|接入|集成|对接|联调|调试|配置|部署|迁移|落地|补充|补齐|修改|做|写|改|补|\b(?:implemented|developed|built|created|wrote|designed|tested|verified|validated|fixed|maintained|delivered|deployed|optimized|integrated|migrated|deduplicated|added|executed|ran)\b/i;
const genericObject = /^(?:这个|该|本)?(?:项目|系统|团队|相关|日常|部分)?(?:开发|研发|建设|实现|设计|测试|维护)?(?:工作)?$/;
const uncertain = /不确定|不清楚|不知道|不便披露|暂不认领|不是我|并非我|\b(?:unsure|not sure|did not|didn't|never|wasn't|was not)\b/i;
const otherActor = /团队|小组|同事|他人|别人|其他人|我们|供应商|项目组|平台组|\b(?:we|they|team|colleagues?)\b/i;

function personalAction(clause: string): boolean {
  const verb = actionVerb.exec(clause);
  if (!verb || uncertain.test(clause)) return false;
  const subject = clause.slice(0, verb.index).trim();
  const object = clause.slice(verb.index + verb[0].length).trim().replace(/^(?:了|过)/, "");
  const objectBeforeVerb = /(?:按|根据|基于|针对|对|将|把).{2,}/.test(subject);
  if ((!objectBeforeVerb && (object.length < 2 || genericObject.test(object))) || /^(?:由|归|交给|是由)/.test(object)) return false;
  if (/(?:不|未|没|没有|并非|无须|无需)(?:曾|实际|直接|亲自|再)?$/.test(subject)) return false;

  // “我给团队编写…” names a beneficiary. “团队编写…” and “我让同事编写…” do not name my action.
  if (otherActor.test(subject) && !/(?:我|本人)(?:给|为|帮|替|与|和)/.test(subject)) return false;
  if (/(?:本人|我(?!们|的同事)|\bI\b)/i.test(subject)) return true;
  // The form already asks for the user's own work. Allow concise verb-first answers, including tool or location.
  return /^(?:只|仅|主要|独立|亲自|具体|还|也|曾|实际)*(?:(?:使用|采用|用|通过|在|针对|基于|利用|按|根据|对|将|把).{1,32})?$/.test(subject);
}

/** A correction to another part of the project must not erase a concrete first-person action. */
function needsClarification(draft: ContributionDraft): string | undefined {
  if (draft.stage === "not-mine" || draft.stage === "unknown") return "这条线索暂不带入伴写。还有哪一步可以确认由本人完成？";
  if (!draft.stage) return "请先确认本人实际参与了哪一部分，也可以选择暂不认领。";
  const answer = draft.answer.trim();
  if (/^(?:这)?(?:不是我做的|暂不认领|不确定|不知道|不便披露)(?:[／/、].*)?[。.!！\s]*$/m.test(answer)) {
    return "回答中有未认领的部分。请先核对，保留本人能确认的具体动作。";
  }
  const clauses = answer.split(/[，,。；;！？!?\n]+|但是|不过|\bbut\b/i)
    .map(text => text.trim().replace(/\.$/, "")).filter(Boolean);
  const actions = clauses.filter(personalAction);
  if (!actions.length) {
    return "本人具体做了哪一步？请说清处理的对象、做法和团队分工。";
  }
  const designOnly = actions.every(text => /设计|方案|design/i.test(text)
    && !/实现|开发|编写|编码|落地|部署|交付|implement|built|deployed/i.test(text));
  if (draft.stage === "implementation" && (designOnly || isDesignOnlyContribution(actions))) {
    return "回答里只提到设计。请改选参与设计，或说明本人具体实现了什么。";
  }
}

/** An allowlist, not serialization of the form. Private client names NEVER leave this draft. */
export function reviewContributionDraft(draft: ContributionDraft): { prompt: string; supplement?: string } {
  const blocker = needsClarification(draft);
  if (blocker) return { prompt: blocker };
  const supplement = [
    draft.stage === "design" ? "个人贡献口径：仅参与设计方案，未确认是否实现或上线。" : "个人贡献口径：仅限本人确认的实际工作。",
    `本人确认的动作：${draft.answer.trim()}`,
    draft.role.trim() && `本人确认的职责：${draft.role.trim()}`,
    draft.deployment.trim() && `本人确认的使用阶段：${draft.deployment.trim()}`,
    draft.disclose && draft.publicContext.trim() && `允许用于简历的客户或现场描述：${draft.publicContext.trim()}`,
  ].filter(Boolean).join("\n");
  return { prompt: followupQuestion(draft), supplement };
}

function followupQuestion(draft: ContributionDraft): string {
  if (draft.stage === "design") return "有哪些约束？为什么选这套方案？可补充评审或验证情况。";
  if (/\d\s*(?:%|％|倍|ms|毫秒|秒|QPS|TPS)/i.test(draft.answer)) {
    return "对比基线是什么？数据在哪个环境、用多大样本测得，哪些变化能归因于你的工作？";
  }
  if (/(?:回放|测试|验证|复测|复现).*(?:结果|预期|通过|失败|拦截|返回)/.test(draft.answer)) {
    return "这次验证有哪些未覆盖的边界？如果换一组输入，结论还成立吗？";
  }
  return "如何验证这一步？可以补充一个测试场景、实际结果和适用范围，未验证的部分可留空。";
}

export function contributionSupplement(draft: ContributionDraft): string | undefined {
  return reviewContributionDraft(draft).supplement;
}
