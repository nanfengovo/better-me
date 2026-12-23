/** @jsxRuntime automatic */
import { memo } from "react";
import { stripTrailingPresentationFragment } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { ReplyDocumentBlock } from "./ReplyDocumentBlock";
import { AgentMarkdownRenderer } from "../AgentMarkdownRenderer";
import type { AgentExecutionState } from "../agent-visualizer/execution-state";

const CompletedPreviewBlocks = memo(function CompletedPreviewBlocks({
  blocks,
}: {
  blocks?: readonly string[];
}) {
  return blocks?.map((text, index) => (
    <span
      key={index}
      className={text.endsWith("\n") && (!index || blocks[index - 1]!.endsWith("\n")) ? "agent-companion-preview-lines" : undefined}
    >
      {text}
    </span>
  ));
});

/** Find root-level blocks and split completed object boundaries without parsing
 * the unfinished envelope. Only bounded noninteractive previews are exposed. */
function nativeBlockPreviews(raw: string): Array<{ code: string; closed: boolean }> {
  const envelope = raw.trimStart().replace(/^```(?:json)?\s*/i, "");
  if (!envelope.startsWith("{") || !envelope.includes('"blocks"')) return [];
  let depth = 0;
  let startArray = -1;
  for (let index = 0; index < envelope.length; index++) {
    const char = envelope[index];
    if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
    else if (char === '"') {
      const start = index++;
      for (; index < envelope.length && envelope[index] !== '"'; index++) {
        if (envelope[index] === "\\") index++;
      }
      if (depth !== 1 || envelope.slice(start, index + 1) !== '"blocks"') continue;
      const match = /^\s*:\s*\[/.exec(envelope.slice(index + 1));
      if (match) { startArray = index + 1 + match[0].length; break; }
    }
  }
  if (startArray < 0) return [];
  const previews: Array<{ code: string; closed: boolean }> = [];
  let start = -1, nested = 0, quoted = false;
  for (let i = startArray; i < envelope.length && previews.length < 6; i++) {
    const char = envelope[i];
    if (start < 0) {
      if (char === "]") return previews;
      if (char === "{") { start = i; nested = 1; }
      else if (!/[\s,]/.test(char ?? "")) return previews;
      continue;
    }
    if (quoted) {
      if (char === "\\") i++;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{" || char === "[") nested++;
    else if (char === "}" || char === "]") {
      nested--;
      if (nested === 0) { previews.push({ code: envelope.slice(start, i + 1).slice(0, 32768), closed: true }); start = -1; }
    }
  }
  if (start >= 0 && previews.length < 6) previews.push({ code: envelope.slice(start, start + 32768), closed: false });
  if (!previews.length && !envelope.slice(startArray).trimStart().startsWith("]")) previews.push({ code: "", closed: false });
  return previews;
}

export interface LiveStreamingReplyPreviewProps {
  variant: "companion" | "advisor";
  state: AgentExecutionState;
  isDark: boolean;
  t: UiTranslator;
}

/**
 * Shared streaming preview surface for both the main Agent companion thread
 * and the job Advisor chat pane.
 *
 * Ensures provisional `bm-ui` / Markdown prose renders identically with
 * `verificationState="provisional"` and `interactiveDisabled` across both panes.
 */
export function LiveStreamingReplyPreview({
  variant,
  state,
  isDark,
  t,
}: LiveStreamingReplyPreviewProps) {
  const hasText = state.previewHasText ?? Boolean(state.streamingPreviewText.trim());
  const nativePreviews = nativeBlockPreviews(state.rawOutputText ?? "");
  const hasNativeBlocks = nativePreviews.length > 0;
  if (!hasText && !hasNativeBlocks) return null;

  // Legacy UI fences have their own inert parser; keep the provisional component, not its raw payload.
  const previewText = /^\s*```(?:bm-ui|betterme-ui|reply-ui)(?:\s|$)/im.test(state.streamingPreviewText) ? state.streamingPreviewText : stripTrailingPresentationFragment(state.streamingPreviewText, "");
  const withheldFragment=previewText !== state.streamingPreviewText;
  const isJsonEnvelope = previewText.trimStart().startsWith("{");
  const hasUiFence = /^\s*```(?:bm-ui|betterme-ui|reply-ui)(?:\s|$)/im.test(previewText);
  const hasEncodedUiFence = isJsonEnvelope && /```(?:bm-ui|betterme-ui|reply-ui)(?:\\n|\s|$)/i.test(previewText);
  const looksLikeEnvelope = isJsonEnvelope && (/^\s*\{\s*$/.test(previewText) || /^\s*\{\s*"(?:kind|blocks|documentOrder|content)"(?:\s*:|$)/i.test(previewText));
  const showStructuredPreview = Boolean(state.provisionalProse || hasUiFence || hasEncodedUiFence || looksLikeEnvelope || withheldFragment);
  const containerProps =
    variant === "companion"
      ? {
          className: "agent-companion-chat-message is-assistant is-streaming-preview",
          "data-testid": "agent-companion-live-stream",
        }
      : {
          className: "mt-2 break-words rounded-xl px-3 py-2 text-sm",
          "aria-live": "off" as const,
          "data-testid": "advisor-live-reply",
        };

  return (
    <div {...containerProps}>
      {hasText && (showStructuredPreview ? (
        <>
          <span className="mb-1 block text-xs opacity-70">
            {t("回复生成中 · 待校验", "Generating · not yet verified")}
          </span>
          {(isJsonEnvelope || (withheldFragment && !previewText.trim())) ? (
            <p className={variant === "companion" ? "agent-companion-chat-typewriter" : "whitespace-pre-wrap break-words"}>
              <span className="whitespace-pre-wrap break-words">{looksLikeEnvelope || hasUiFence || hasEncodedUiFence || withheldFragment ? t("交互内容生成中…", "Generating interactive content…") : previewText}</span>
              <span className="agent-companion-typewriter-caret" aria-hidden="true" />
            </p>
          ) : (
            <>
              <div inert>
                <AgentMarkdownRenderer
                  content={previewText}
                  isDark={isDark}
                  interactiveDisabled
                  verificationState="provisional"
                />
              </div>
              <span className="agent-companion-typewriter-caret" aria-hidden="true" />
            </>
          )}
        </>
      ) : (
        <p className={variant === "companion" ? "agent-companion-chat-typewriter" : "whitespace-pre-wrap break-words"}>
          <CompletedPreviewBlocks blocks={state.previewBlocks} />
          {state.previewTail ?? state.streamingPreviewText}
          <span className="agent-companion-typewriter-caret" aria-hidden="true" />
        </p>
      ))}
      {hasNativeBlocks && (
        <div data-native-block-preview="provisional" aria-busy="true" inert>
          {nativePreviews.map((preview, index) => <ReplyDocumentBlock key={index}
            blockId={`stream:structured:${index}`} code={preview.code} closed={preview.closed}
            isDark={isDark} interactiveDisabled verificationState="provisional" />)}
        </div>
      )}
    </div>
  );
}
