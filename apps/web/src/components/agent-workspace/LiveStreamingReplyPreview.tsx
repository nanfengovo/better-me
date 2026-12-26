/** @jsxRuntime automatic */
import { memo, useRef, useSyncExternalStore } from "react";
import { hasStreamingInteractiveJsxBlock, stripTrailingPresentationFragment, nativeBlockPreviews, parseReplyUiBlock, type TaskAgUiProjection } from "@better-me/agent-contracts";
import { BmuiStaticPreview,useBmuiStaticPreview } from "./BmuiStaticPreview";
import type { UiTranslator } from "../../lib/ui-preferences";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { progressivePreviewBlockId } from "../../lib/reply-block-state";
import { ProgramUiLiveCandidate, useProgramUiPreviewBridge } from "./ProgramUiPreviewBridge";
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

export interface LiveStreamingReplyPreviewProps {
  variant: "companion" | "advisor";
  state: AgentExecutionState;
  isDark: boolean;
  t: UiTranslator;
  scopeKey?: string;
  progress?:TaskAgUiProjection;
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
  scopeKey,
  progress,
}: LiveStreamingReplyPreviewProps) {
  const hasText = state.previewHasText ?? Boolean(state.streamingPreviewText.trim());
  const nativePreviews = nativeBlockPreviews(state.rawOutputText ?? "");
  const boundPrincipal=useRef(currentPrincipal()?.id).current;
  const boundGeneration=useRef(identityGenerationSnapshot()).current;
  const generation=useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const ownerCurrent=Boolean(boundPrincipal&&boundPrincipal===currentPrincipal()?.id&&generation===boundGeneration
    && (state.previewIdentityGeneration===undefined||state.previewIdentityGeneration===generation&&state.previewPrincipalId===boundPrincipal));
  const liveProgram=useProgramUiPreviewBridge()?.live;
  const ready = state.progressiveBlocks?.filter(receipt => receipt.taskId===state.taskId)??[];
  const blocksByIndex=new Map(ready.map(receipt=>[receipt.blockIndex,receipt]));
  // Raw recognition affects only skeleton count, not authority or execution.
  const regionStream=ready.some(receipt=>receipt.programRegionCount!==undefined)||/^\{\s*"kind"\s*:\s*"programRegionRoot"/u.test(nativePreviews[0]?.code??"");
  const hasNativeBlocks = nativePreviews.length > 0 || ready.length>0;
  const bmuiUnits=useBmuiStaticPreview({state:variant==="companion"&&ownerCurrent?state.bmuiStaticPreview:undefined,
    scopeKey,taskId:state.taskId,progress,ownerId:state.previewPrincipalId,identityGeneration:state.previewIdentityGeneration});
  if (boundPrincipal && !ownerCurrent || !hasText && !hasNativeBlocks&&!bmuiUnits.length) return null;

  // Legacy UI fences have their own inert parser; keep the provisional component, not its raw payload.
  const previewText = /^\s*```(?:bm-ui|betterme-ui|reply-ui)(?:\s|$)/im.test(state.streamingPreviewText) ? state.streamingPreviewText : stripTrailingPresentationFragment(state.streamingPreviewText, "");
  const withheldFragment=previewText !== state.streamingPreviewText;
  const isJsonEnvelope = previewText.trimStart().startsWith("{");
  const hasUiFence = /^\s*```(?:bm-ui|betterme-ui|reply-ui)(?:\s|$)/im.test(previewText);
  const hasStreamingJsx = !isJsonEnvelope && hasStreamingInteractiveJsxBlock(previewText);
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
          ) : hasStreamingJsx && ownerCurrent && state.taskId ? (
            <>
              <AgentMarkdownRenderer
                content={previewText}
                replyId={`stream:${state.taskId}`}
                scopeKey={scopeKey}
                isDark={isDark}
                verificationState="provisional"
              />
              <span className="agent-companion-typewriter-caret" aria-hidden="true" />
            </>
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
      <BmuiStaticPreview units={bmuiUnits} t={t} isDark={isDark}/>
      {hasNativeBlocks && (
        <div data-native-block-preview="provisional" aria-busy={!liveProgram}>
          {Array.from({length:regionStream?1:Math.max(nativePreviews.length,...ready.map(r=>r.blockIndex+1),0)},(_,index)=>{
            const receipt=blocksByIndex.get(index);
            const preview=nativePreviews[index];
            if(ownerCurrent && receipt?.status==="ready" && receipt.code && scopeKey && parseReplyUiBlock(receipt.code,true,"preview").status==="ready") {
              return <ReplyDocumentBlock key={progressivePreviewBlockId(receipt)} blockId={progressivePreviewBlockId(receipt)}
                scopeKey={scopeKey} principalId={boundPrincipal} code={receipt.code} closed isDark={isDark} localPreview />;
            }
            if(ownerCurrent&&receipt?.status==="awaiting_commit"&&receipt.taskId&&receipt.programCandidateDigest&&liveProgram&&
              liveProgram.candidate.taskId===receipt.taskId&&liveProgram.candidate.attemptId===receipt.attemptId&&
              liveProgram.candidate.blockIndex===receipt.blockIndex&&(liveProgram.candidate.candidateDigest===receipt.programCandidateDigest||
                liveProgram.candidate.regionCount!==undefined&&receipt.programRegionCount!==undefined&&liveProgram.candidate.regionCount<receipt.programRegionCount))
              return <ProgramUiLiveCandidate key={progressivePreviewBlockId(receipt)} candidate={liveProgram.candidate} isDark={isDark}/>;
            if(receipt?.status==="awaiting_commit" && receipt.programCandidateDigest) return <div inert key={progressivePreviewBlockId(receipt)}
              className="bm-program-host-status py-2" data-testid="program-candidate-pending">
              {t("交互界面正在验证…","Verifying interactive interface…")}
            </div>;
            if(receipt?.status==="degraded")return <div inert key={progressivePreviewBlockId(receipt)}><ReplyDocumentBlock
              blockId={progressivePreviewBlockId(receipt)} code="" closed isDark={isDark} verificationState="local_failed" /></div>;
            return <div inert key={receipt?progressivePreviewBlockId(receipt):index}><ReplyDocumentBlock blockId={`stream:structured:${index}`} code={preview?.code??""}
              closed={preview?.closed??false} isDark={isDark} interactiveDisabled verificationState="provisional" /></div>;
          })}
        </div>
      )}
    </div>
  );
}
