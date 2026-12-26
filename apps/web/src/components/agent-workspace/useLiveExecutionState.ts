import { currentPrincipal, identityGenerationSnapshot } from "../../lib/identity";
import { clearProgressiveReplyState } from "../../lib/reply-block-state";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentExecutionEvent } from "@better-me/agent-contracts";
import { applyExecutionEvent, type AgentExecutionState } from "../agent-visualizer/execution-state";

// Streaming prose can arrive faster than it can be read. Keep the reducer current
// so terminal summaries always see every event, and coalesce only display updates.
const DISPLAY_INTERVAL_MS = 50;

export function useLiveExecutionState() {
  const [liveExecutionState, publish] = useState<AgentExecutionState | null>(null);
  const liveExecutionRef = useRef<AgentExecutionState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => cancelTimer, [cancelTimer]);

  const setLiveExecutionState = useCallback((next: AgentExecutionState | null) => {
    cancelTimer();
    const previous=liveExecutionRef.current;
    if(previous) {
      const retained=new Set([...(next?.progressiveBlocks??[]),...(next?.progressiveCompletedBlocks??[])].map(receipt=>receipt.attemptId));
      const stale=[...(previous.progressiveBlocks??[]),...(previous.progressiveCompletedBlocks??[])].filter(receipt=>!retained.has(receipt.attemptId));
      clearProgressiveReplyState(stale);
    }
    if(next && next.previewIdentityGeneration===undefined) next={...next,previewPrincipalId:currentPrincipal()?.id,previewIdentityGeneration:identityGenerationSnapshot()};
    liveExecutionRef.current = next;
    publish(next);
  }, [cancelTimer]);

  const appendExecutionEvent = useCallback((event: AgentExecutionEvent) => {
    const previous = liveExecutionRef.current;
    if (!previous || previous.previewIdentityGeneration!==identityGenerationSnapshot() || previous.previewPrincipalId!==currentPrincipal()?.id) return;
    const next = applyExecutionEvent(previous, event);
    if (next === previous) return;
    const prior=[...(previous.progressiveBlocks??[]),...(previous.progressiveCompletedBlocks??[])];
    const retained=new Set([...(next.progressiveBlocks??[]),...(next.progressiveCompletedBlocks??[])].map(receipt=>receipt.attemptId));
    clearProgressiveReplyState(prior.filter(receipt=>!retained.has(receipt.attemptId)));
    liveExecutionRef.current = next;
    if (next.phase !== previous.phase || (event.type !== "text_delta" && event.type !== "thought_delta")) {
      setLiveExecutionState(next);
    } else if (timer.current === null) {
      timer.current = setTimeout(() => {
        timer.current = null;
        publish(liveExecutionRef.current);
      }, DISPLAY_INTERVAL_MS);
    }
  }, [setLiveExecutionState]);

  return { liveExecutionState, liveExecutionRef, setLiveExecutionState, appendExecutionEvent };
}
