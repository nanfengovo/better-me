import type { AgentActionCard } from "../services/agent-client";
import type { UiTranslator } from "./ui-preferences";

const MISSING_RESUME_PATTERN =
  /(?:还没有|未看到|未提供|尚未共享|缺少|没有看到|无法读取|请提供|需要你的?).{0,24}(?:简历|技术栈|项目经历|背景材料|技能清单)|(?:请|把|发给我|贴给我).{0,20}(?:完整简历|简历文本|简历内容|核心技能清单|项目经历)/iu;

/**
 * Detect when an assistant reply asks for resume details while resume sharing is still off,
 * so the UI can attach a 1-click redacted resume-share consent card even on fast/minimal models.
 */
export function shouldSynthesizeResumeShareRequest(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed || trimmed.startsWith("⚠️")) return false;
  return MISSING_RESUME_PATTERN.test(trimmed);
}

/** Build a fallback `resume_share_request` card that grants consent and continues in the same thread. */
export function buildFallbackResumeShareRequestCard(t: UiTranslator): AgentActionCard {
  return {
    type: "resume_share_request",
    title: t("授权读取当前脱敏简历并继续", "Share redacted resume & continue"),
    reason: t(
      "Agent 当前未读取到你的简历字段。授权后将直接基于你已加载的简历与上文达成的共识继续完成本轮请求，无需重新开新对话或手动粘贴。",
      "The Agent cannot see your resume fields yet. Authorizing will let it read your loaded redacted resume and continue right here with full conversation context.",
    ),
    fieldsSummary: t(
      "仅共享当前视图的脱敏简介、技能与可见经历要点；绝不发送姓名、联系方式、头像或原文全文。",
      "Shares only redacted headline, skills, and visible highlights; never name, contact details, photo, or full document.",
    ),
    continuePrompt: t(
      "我已在本对话授权读取当前脱敏简历字段，请直接结合上文已确认的目标与偏好，继续完成刚才的请求。",
      "I have authorized reading my redacted resume fields in this conversation. Please continue fulfilling my previous request using the agreed goals and preferences.",
    ),
  };
}
