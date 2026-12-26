/** @jsxRuntime automatic */
import { useEffect, useMemo, useState } from "react";
import type { LlmConfig } from "@better-me/core";
import type { FreeChatTask } from "@better-me/agent-contracts";
import type { LiveReplyRender } from "../../lib/reply-render-binding";
import type { ChatMessage, LocalRuntimeInfo } from "../../services/agent-client";
import { AgentMarkdownRenderer } from "../AgentMarkdownRenderer";
import type { AgentSnapshot } from "../../lib/betterme-agent/kernel";

export type ProviderCheck = "unknown" | "checking" | "ready" | "offline" | "unconfigured";

export const CHAT_GUIDES = [
  {
    id: "plan",
    zh: "规划方向",
    en: "Plan a direction",
    promptZh: "请引导我梳理下一步职业规划：先问我最关键的目标和约束，再根据我的回答分步调整方案。",
    promptEn: "Guide me through a career plan: ask about my most important goal and constraints first, then adjust the steps based on my answers.",
  },
  {
    id: "revise",
    zh: "修改建议",
    en: "Review an edit",
    promptZh: "请先了解我想修改的简历部分和目标岗位，再给出有依据的修改建议；缺少事实请先追问，不要编造。",
    promptEn: "Ask which resume section and target role I mean, then suggest evidence-based edits. Ask for missing facts instead of inventing them.",
  },
  {
    id: "study",
    zh: "学习监督",
    en: "Study check-in",
    promptZh: "请作为学习教练，先确认我的目标、可用时间与当前水平，再安排一小步练习，并在我反馈后调整。",
    promptEn: "Be my study coach: ask about my goal, available time and current level, assign one small exercise, then adjust after my feedback.",
  },
  {
    id: "interview",
    zh: "模拟面试",
    en: "Mock interview",
    promptZh: "请按目标岗位进行模拟面试：先确认岗位和级别，然后一次问我一个问题，等我回答后给出反馈和下一题。",
    promptEn: "Run a mock interview: confirm the role and level first, ask one question at a time, wait for my answer, then give feedback and the next question.",
  },
] as const;

export function runtimeTone(id: string): string {
  if (id === "claude-code") return "brand-claude";
  if (id === "opencode") return "brand-opencode";
  if (id === "gemini-cli") return "brand-gemini";
  if (id === "codex") return "brand-codex";
  if (id === "deepseek-harness") return "brand-deepseek";
  if (id === "pi") return "brand-pi";
  if (id === "antigravity") return "brand-antigravity";
  if (id === "ollama") return "brand-ollama";
  return "brand-neutral";
}

export function providerTone(config: LlmConfig): string {
  if (config.provider === "ollama") return "ollama";
  if (config.provider === "gemini") return "gemini";
  if (config.provider === "openai-compatible") {
    if (config.baseUrl.includes("deepseek")) return "deepseek";
    if (config.baseUrl.includes("openai.com")) return "openai";
    return "compatible";
  }
  return "custom";
}

export function providerName(config: LlmConfig, t: (zh: string, en: string) => string): string {
  if (config.provider === "ollama") return t("Ollama · 本地", "Ollama · local");
  if (config.provider === "gemini") return "Google Gemini";
  if (config.provider === "openai-compatible") {
    if (config.baseUrl.includes("deepseek")) return "DeepSeek · API";
    if (config.baseUrl.includes("openai.com")) return "OpenAI · API";
    return t("OpenAI-compatible · API", "OpenAI-compatible · API");
  }
  return t("自定义 Provider", "Custom provider");
}

export function providerStatusLabel(status: ProviderCheck, t: (zh: string, en: string) => string): string {
  if (status === "checking") return t("检测中", "Checking");
  if (status === "ready") return t("已连接", "Connected");
  if (status === "offline") return t("连接异常", "Offline");
  if (status === "unconfigured") return t("待配置", "Setup needed");
  return t("未检测", "Not checked");
}

export function runtimeStatusLabel(runtime: LocalRuntimeInfo, t: (zh: string, en: string) => string): string {
  if (runtime.status === "available") return t("可用", "Ready");
  if (runtime.status === "not-installed") return t("未安装", "Not installed");
  if (runtime.status === "needs-config") return t("需配置", "Needs setup");
  return t("异常", "Error");
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true,
  );

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  return reduced;
}

export function toTypewriterPreview(markdown: string): string {
  return markdown
    .replace(/^```[^\n]*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/^\s*\d+\.\s+/gm, "• ")
    .replace(/\*\*(.*?)\*\*/gs, "$1")
    .replace(/__(.*?)__/gs, "$1")
    .replace(/~~(.*?)~~/gs, "$1")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1$2")
    .trim();
}

const RICH_FENCE_RE = /^```(?:bm-ui|betterme-ui|reply-ui|mermaid)(?:\s|$)/im;

export function AgentCompanionReply({
  content,
  blocks, documentOrder, documentFailure,
  animate,
  renderProbe,
  isDark,
  skipLabel,
  messageId,
  scopeKey,
  onQuickPrompt,
  onStageDraft,
  onPartialRetry,
  programTaskId,
  programInteractive,
  interactiveDisabled,
  onComplete,
  onProgress,
}: {
  content: string;
  blocks?: ChatMessage["blocks"];
  documentOrder?: ChatMessage["documentOrder"];
  documentFailure?: ChatMessage["documentFailure"];
  animate: boolean;
  renderProbe?: LiveReplyRender;
  isDark: boolean;
  skipLabel: string;
  messageId: string;
  scopeKey?: string;
  onQuickPrompt?: (prompt: string) => void;
  onStageDraft?: (text:string)=>boolean;
  onPartialRetry?: (prompt: string) => void;
  programTaskId?: string;
  programInteractive?: boolean;
  interactiveDisabled?: boolean;
  onComplete: (messageId: string) => void;
  onProgress: () => void;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const hasRichBlock = useMemo(() => RICH_FENCE_RE.test(content), [content]);
  const skipAnimation = !animate || reducedMotion || hasRichBlock || Boolean(blocks?.length || documentOrder?.length || documentFailure);
  const preview = useMemo(() => (!skipAnimation ? toTypewriterPreview(content) : ""), [content, skipAnimation]);
  const [visibleText, setVisibleText] = useState(() => (!skipAnimation ? "" : preview));

  useEffect(() => {
    if (skipAnimation) {
      setVisibleText(preview);
      if (animate) onComplete(messageId);
      return;
    }

    const characters = Array.from(preview);
    if (!characters.length) {
      onComplete(messageId);
      return;
    }

    const steps = Math.min(120, characters.length);
    const chunkSize = Math.max(1, Math.ceil(characters.length / steps));
    const delay = Math.max(10, Math.min(18, 420 / steps));
    let position = 0;
    let timer = 0;
    const revealNext = () => {
      position = Math.min(characters.length, position + chunkSize);
      setVisibleText(characters.slice(0, position).join(""));
      onProgress();
      if (position >= characters.length) {
        onComplete(messageId);
        return;
      }
      timer = window.setTimeout(revealNext, delay);
    };

    timer = window.setTimeout(revealNext, 20);
    return () => window.clearTimeout(timer);
  }, [animate, messageId, onComplete, onProgress, preview, skipAnimation]);

  if (!skipAnimation && visibleText !== preview) {
    return (
      <div className="agent-companion-chat-typing" data-testid="agent-companion-typewriter">
        <span className="agent-companion-sr-only" aria-live="polite" aria-atomic="true">{content}</span>
        <p className="agent-companion-chat-typewriter" aria-hidden="true">
          {visibleText}
          <span className="agent-companion-typewriter-caret" />
        </p>
        <button type="button" className="agent-companion-chat-skip-typing" onClick={() => onComplete(messageId)}>
          {skipLabel}
        </button>
      </div>
    );
  }

  return (
    <AgentMarkdownRenderer
      renderProbe={renderProbe}
      content={content}
      replyBlocks={blocks} documentOrder={documentOrder} documentFailure={documentFailure}
      isDark={isDark}
      replyId={messageId}
      scopeKey={scopeKey}
      onQuickPrompt={onQuickPrompt}
      onStageDraft={onStageDraft}
      onPartialRetry={onPartialRetry}
      programTaskId={programTaskId}
      programInteractive={programInteractive}
      interactiveDisabled={interactiveDisabled}
    />
  );
}

export function hydrateSavedCompanionMessages(data: AgentSnapshot["data"]): ChatMessage[] {
  const taskStatus = new Map(data.tasks.map((task) => [task.id, task.status]));
  return data.messages
    .filter((message) => {
      if (message.archived || message.origin !== "companion" || message.role === "event") return false;
      if (message.taskId) {
        const status = taskStatus.get(message.taskId);
        if (status === "failed" || status === "cancelled" || status === "interrupted") return false;
      }
      return true;
    })
    .map((message) => ({
      id: message.id,
      role: message.role === "user" ? ("user" as const) : ("assistant" as const),
      content: message.text,
      createdAt: message.at,
    }));
}

// Inactive projections cannot rehydrate a continuation containing submitted values.
export function mapFreeChatTaskMessages(task: FreeChatTask, includeCompleteness = false, restoreReplyId?: string): ChatMessage[] {
  const latest = task.status === "awaiting_answer" ? task.reply?.id : undefined;
  return task.conversation.messages.map((msg, index, messages) => ({
    id: msg.id,
    role: msg.role,
    content: msg.content,
    ...(msg.role === "assistant" && msg.documentOrder ? {documentOrder:msg.documentOrder} : {}),
    ...(msg.role === "assistant" && msg.documentFailure ? {documentFailure:msg.documentFailure} : {}),
    ...(msg.role === "user" && msg.uiMode ? {uiMode:msg.uiMode} : {}),
    ...(msg.role === "user" && msg.adaptiveUi ? {adaptiveUi:true as const} : {}),
    ...(msg.role === "assistant" && msg.meta?.source === "agent-host" && msg.meta.status === "ready" && msg.meta.taskId && msg.adaptive?.length ? {adaptive:msg.adaptive} : {}),
    ...(msg.role === "assistant" && msg.blocks?.length ? { blocks: msg.blocks } : {}),
    ...(msg.role === "user" && msg.a2ui ? { submittedA2ui: true as const } : {}),
    ...(msg.actions?.length ? { actions: msg.actions.map(action =>
      action.type === "a2ui" && (msg.id !== latest || index !== messages.length - 1 ||
        (messages[index - 1]?.a2ui && msg.id !== restoreReplyId))
        ? { type: "a2ui" as const } : action) } : {}),
    ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
    ...(msg.references?.length ? { references: msg.references } : {}),
    ...(msg.interviewBriefing ? { interviewBriefing: msg.interviewBriefing } : {}),
    ...(msg.requestedAction ? { requestedAction: msg.requestedAction } : {}),
    ...(msg.createdAt ? { createdAt: msg.createdAt } : {}),
    ...(msg.role === "assistant"
      ? {
          meta: {
            ...(msg.meta?.localInvestigation ? { localInvestigation: true as const } : {}),
            provider: msg.meta?.provider ?? "custom",
            providerLabel: msg.meta?.providerLabel ?? "Agent Host",
            model: msg.meta?.model ?? "selected runtime",
            ...(msg.meta?.modelReport ? { modelReport: msg.meta.modelReport } : {}),
            source: "agent-host",
            status: msg.meta?.status ?? "ready",
            observedAt: msg.meta?.observedAt ?? task.updatedAt,
            ...((includeCompleteness || msg.documentFailure) && msg.meta?.completeness ? { completeness: msg.meta.completeness } : {}),
            ...(includeCompleteness && msg.meta?.finishReason ? { finishReason: msg.meta.finishReason } : {}),
            ...(includeCompleteness && msg.meta?.warning ? { warning: msg.meta.warning } : {}),
            ...(msg.meta?.effort ? { effort: msg.meta.effort } : {}),
            ...(msg.meta?.durationMs !== undefined ? { durationMs: msg.meta.durationMs } : {}),
            ...(msg.meta?.executionSummary ? { executionSummary: msg.meta.executionSummary } : {}),
            ...(msg.meta?.runTrace ? { runTrace: msg.meta.runTrace } : {}),
            taskId: task.id,
          },
        }
      : {}),
  }));
}

export function mergeFreeChatTaskMessages(task: FreeChatTask, visible: ChatMessage[]): ChatMessage[] {
  const byId = new Map(visible.map(message => [message.id, message]));
  return mapFreeChatTaskMessages(task, true, task.reply?.id).map(message => {
    const previous = byId.get(message.id);
    // Equal text does not imply equal cards. The local journal may hold only
    // redacted slots or, in older versions, omit those actions entirely.
    if (message.adaptive || previous?.adaptive || message.adaptiveUi !== previous?.adaptiveUi || message.documentOrder || previous?.documentOrder || message.documentFailure || previous?.documentFailure || message.blocks?.length || previous?.blocks?.length || message.meta?.localInvestigation || previous?.a2ui || previous?.submittedA2ui !== message.submittedA2ui ||
        message.actions?.some(action => action.type === "a2ui") || previous?.actions?.some(action => action.type === "a2ui")) return message;
    if (previous?.interviewBriefing || message.interviewBriefing || previous?.requestedAction !== message.requestedAction) return message;
    if (message.role === "assistant" && previous?.meta?.modelReport !== message.meta?.modelReport) return message;
    return previous?.content === message.content && previous.role === message.role ? previous : message;
  });
}
