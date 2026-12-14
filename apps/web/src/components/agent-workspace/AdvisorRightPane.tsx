/** @jsxRuntime automatic */
import type { PersonalStatement } from "@better-me/core";
import { PanelRightOpen } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { DrawerJobContext } from "../JdMatchDrawer";
import { StrategyBriefingCanvas, useStrategyRequest, type StrategyBriefingData, type StrategyFollowUp } from "./StrategyBriefingCanvas";
import { AdvisorSetupRightPane } from "./AdvisorJobSetupPane";
import { AdvisorSplitDivider } from "./AdvisorSplitDivider";
import { AgentFitAnalyticsHeader } from "./AgentFitAnalyticsHeader";
import { AgentProposalListSection } from "./AgentProposalListSection";
import type { useAdvisorSplitPane } from "./useAdvisorSplitPane";
import type { useAdvisorMatching } from "./useAdvisorMatching";
import type { SampleJobPreset } from "./useAdvisorJobIntake";

export interface AdvisorRightPaneProps {
  isDark: boolean;
  t: UiTranslator;
  isSetupMode: boolean;
  isEditingJob: boolean;
  isGlobalAdvisorActive: boolean;
  showRightPane: boolean;
  showStrategyCanvasInRightPane: boolean;
  activeStrategyBriefing: StrategyBriefingData | null;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  onCloseBriefing: () => void;
  onReopenRightPane: () => void;
  onHideRightPane: () => void;
  onOpenJobSearch?: (message?: string) => void;
  onNavigateToResume: () => void;
  onSendFollowUp: StrategyFollowUp;
  chatLoading: boolean;
  split: ReturnType<typeof useAdvisorSplitPane>;
  currentJob: DrawerJobContext | null;
  currentJobView: DrawerJobContext;
  inputTitle: string;
  inputCompany: string;
  inputSalary: string;
  inputLocation: string;
  inputDescription: string;
  sampleJobs: SampleJobPreset[];
  onCancelJobEdit: () => void;
  onLoadSampleJob: (preset: SampleJobPreset) => void;
  matching: ReturnType<typeof useAdvisorMatching>;
  matchKey: string | undefined;
  personalStatements?: readonly PersonalStatement[];
  onEditJob: () => void;
  onAskGap: (jdItem: string) => void;
  linkableRequirements: Map<string, string | undefined>;
  onLinkRequirement: (quote: string, itemId?: string) => void;
}

export function AdvisorRightPane({
  isDark,
  t,
  isSetupMode,
  isEditingJob,
  isGlobalAdvisorActive,
  showRightPane,
  showStrategyCanvasInRightPane,
  activeStrategyBriefing,
  copiedId,
  onCopy,
  onCloseBriefing,
  onReopenRightPane,
  onHideRightPane,
  onOpenJobSearch,
  onNavigateToResume,
  onSendFollowUp,
  chatLoading,
  split,
  currentJob,
  currentJobView,
  inputTitle,
  inputCompany,
  inputSalary,
  inputLocation,
  inputDescription,
  sampleJobs,
  onCancelJobEdit,
  onLoadSampleJob,
  matching,
  matchKey,
  personalStatements,
  onEditJob,
  onAskGap,
  linkableRequirements,
  onLinkRequirement,
}: AdvisorRightPaneProps) {
  const request = useStrategyRequest(activeStrategyBriefing, t);
  return (
    <>
      {!isSetupMode && !showRightPane && (!isGlobalAdvisorActive || Boolean(activeStrategyBriefing)) && (
        <button
          type="button"
          onClick={onReopenRightPane}
          className={`hidden lg:flex w-9 shrink-0 my-4 ml-2 flex-col items-center justify-center gap-1 rounded-2xl border text-[11px] font-medium cursor-pointer ${
            isDark
              ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface,#27282f)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white"
              : "border-slate-200 bg-white text-slate-600 hover:text-slate-900 shadow-sm"
          }`}
          title={activeStrategyBriefing ? t("展开策略画布", "Open strategy canvas") : t("展开匹配结果", "Show match results")}
        >
          <PanelRightOpen size={14} />
          <span className="[writing-mode:vertical-rl] tracking-widest">
            {activeStrategyBriefing ? t("画布", "Canvas") : t("匹配", "Match")}
          </span>
        </button>
      )}

      {showRightPane && (
        <AdvisorSplitDivider
          displaySplitPercent={split.displaySplitPercent}
          isDraggingSplitter={split.isDraggingSplitter}
          onPointerDown={split.handleSplitPointerDown}
          onPointerMove={split.handleSplitPointerMove}
          onPointerUp={split.handleSplitPointerUp}
          onKeyDown={split.handleSplitKeyDown}
          onDoubleClick={split.handleSplitReset}
          t={t}
        />
      )}

      {showRightPane && (
        <div
          style={{ width: typeof window !== "undefined" && window.innerWidth >= 1024 ? `calc(${100 - split.splitPercent}% - 8px)` : "100%" }}
          className={`flex-1 lg:flex-none flex flex-col min-h-0 min-w-[340px] rounded-3xl border shadow-md overflow-hidden ${
            split.isDraggingSplitter ? "" : "transition-[width] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          } ${isDark ? "bg-[var(--ui-surface,#27282f)] border-[var(--ui-border,#484b58)] shadow-xl" : "bg-white border-slate-200/90 shadow-sm"}`}
        >
          {showStrategyCanvasInRightPane && activeStrategyBriefing ? (
            <StrategyBriefingCanvas
              briefing={activeStrategyBriefing}
              request={request}
              isDark={isDark}
              t={t}
              copiedId={copiedId}
              onCopy={onCopy}
              onClose={onCloseBriefing}
              onOpenJobSearch={onOpenJobSearch}
              onNavigateToResume={onNavigateToResume}
              onSendFollowUp={onSendFollowUp}
              chatBusy={chatLoading}
            />
          ) : isSetupMode ? (
            <AdvisorSetupRightPane
              isDark={isDark}
              t={t}
              isEditingJob={isEditingJob}
              hasCurrentJobDescription={Boolean(currentJob?.description)}
              inputTitle={inputTitle}
              inputCompany={inputCompany}
              inputSalary={inputSalary}
              inputLocation={inputLocation}
              inputDescription={inputDescription}
              sampleJobs={sampleJobs}
              onCancelJobEdit={onCancelJobEdit}
              onLoadSampleJob={onLoadSampleJob}
            />
          ) : (
            <AgentFitAnalyticsHeader
              isDark={isDark}
              t={t}
              loading={matching.loading}
              isApplying={matching.isApplying}
              hasPendingEdit={!!matching.editingProposalId}
              stats={matching.stats}
              jobTitle={currentJob?.title}
              company={currentJob?.company ? currentJobView.company : undefined}
              errorNotice={matching.errorNotice}
              proposalFilter={matching.proposalFilter}
              onChangeFilter={matching.setProposalFilter}
              onHideRightPane={onHideRightPane}
              sharesPersonalStatements={Boolean(personalStatements?.length)}
              onRunMatching={() => {
                if (currentJob?.description) void matching.runMatching(currentJob);
                else onEditJob();
              }}
              onApply={matching.handleApply}
            >
              <AgentProposalListSection
                isDark={isDark}
                t={t}
                loading={matching.loading}
                proposals={matching.proposals}
                gapProposals={matching.gapProposals}
                filteredProposals={matching.filteredProposals}
                proposalFilter={matching.proposalFilter}
                decisions={matching.decisions}
                editingProposalId={matching.editingProposalId}
                editedText={matching.editedText}
                activeDiffProposalId={matching.activeDiffProposalId}
                showGapsSummary={matching.showGapsSummary}
                onToggleGapsSummary={() => matching.setShowGapsSummary((open) => !open)}
                onAskGap={onAskGap}
                linkableRequirements={linkableRequirements}
                onLinkRequirement={onLinkRequirement}
                onSetActiveDiffProposalId={matching.setActiveDiffProposalId}
                onDecision={matching.handleDecision}
                onStartEdit={matching.startEdit}
                onSaveEdit={matching.saveEdit}
                onCancelEdit={matching.cancelEdit}
                onChangeEditedText={(text) => matching.updateMatch(matchKey, (previous) => ({ ...previous, editedText: text }))}
                getClaimText={matching.getClaimText}
              />
            </AgentFitAnalyticsHeader>
          )}
        </div>
      )}
    </>
  );
}
