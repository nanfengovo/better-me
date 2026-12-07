/** @jsxRuntime automatic */
import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { BetterMeDocument } from "@better-me/storage";
import type { UiTranslator } from "../../lib/ui-preferences";
import { ResumeRefactorCanvas, type ResumeRefactorPlanViewData } from "./ResumeRefactorCanvas";
import { StrategyBriefingCanvas, type StrategyBriefingData } from "./StrategyBriefingCanvas";

export interface AgentCompanionCanvasPortalsProps {
  activeRefactorPlan: ResumeRefactorPlanViewData | null;
  activeBriefing: StrategyBriefingData | null;
  resumeDoc?: BetterMeDocument | null;
  onApplyRefactorDocument?: (nextDoc: BetterMeDocument, label: string) => Promise<boolean> | boolean;
  isDark: boolean;
  t: UiTranslator;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  onCloseRefactor: () => void;
  onCloseBriefing: () => void;
  onOpenJobSearch?: (query?: string) => void;
  onNavigateToResume?: () => void;
  onSendFollowUp: (prompt: string) => void;
  chatBusy: boolean;
}

export function AgentCompanionCanvasPortals({
  activeRefactorPlan,
  activeBriefing,
  resumeDoc,
  onApplyRefactorDocument,
  isDark,
  t,
  copiedId,
  onCopy,
  onCloseRefactor,
  onCloseBriefing,
  onOpenJobSearch,
  onNavigateToResume,
  onSendFollowUp,
  chatBusy,
}: AgentCompanionCanvasPortalsProps) {
  useEffect(() => {
    if (!activeBriefing && !activeRefactorPlan) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRefactor();
        onCloseBriefing();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeBriefing, activeRefactorPlan, onCloseBriefing, onCloseRefactor]);

  if (typeof document === "undefined") return null;

  return (
    <>
      {activeRefactorPlan &&
        resumeDoc &&
        onApplyRefactorDocument &&
        createPortal(
          <div
            className="companion-canvas-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={activeRefactorPlan.title}
            onClick={(event) => {
              if (event.target === event.currentTarget) onCloseRefactor();
            }}
          >
            <div className="companion-canvas-sheet">
              <ResumeRefactorCanvas
                plan={activeRefactorPlan}
                doc={resumeDoc}
                isDark={isDark}
                t={t}
                copiedId={copiedId}
                onCopy={onCopy}
                onApplyDocument={onApplyRefactorDocument}
                onClose={onCloseRefactor}
              />
            </div>
          </div>,
          document.body,
        )}
      {activeBriefing &&
        createPortal(
          <div
            className="companion-canvas-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={activeBriefing.title}
            onClick={(event) => {
              if (event.target === event.currentTarget) onCloseBriefing();
            }}
          >
            <div className="companion-canvas-sheet">
              <StrategyBriefingCanvas
                briefing={activeBriefing}
                isDark={isDark}
                t={t}
                copiedId={copiedId}
                onCopy={onCopy}
                onClose={onCloseBriefing}
                onOpenJobSearch={
                  onOpenJobSearch
                    ? (query) => {
                        onCloseBriefing();
                        onOpenJobSearch(query);
                      }
                    : undefined
                }
                onNavigateToResume={
                  onNavigateToResume
                    ? () => {
                        onCloseBriefing();
                        onNavigateToResume();
                      }
                    : undefined
                }
                onSendFollowUp={(followPrompt) => {
                  onCloseBriefing();
                  onSendFollowUp(followPrompt);
                }}
                chatBusy={chatBusy}
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
