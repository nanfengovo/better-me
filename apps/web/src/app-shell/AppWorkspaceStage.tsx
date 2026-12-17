import { MemoryNetworkHost } from "../components/memory-network/MemoryNetworkHost";
import { lazy, memo, Suspense, useEffect, type ComponentProps, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { FactBase, ProjectedResume, ResumeView } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import { Loader2 } from "lucide-react";
import { useAgentSidebar } from "../components/agent-sidebar-context";
import { hasPreparation, preparationJob, rememberPreparation } from "../lib/job-journey";
import { peekOpportunityLibrary } from "../lib/opportunities";
import { useShellEvent } from "../lib/shell-bus";
import { RecoverableModule } from "../components/atlas/RecoverableModule";
import { KeepAliveSlot } from "./KeepAliveSlot";
import type { ResumeStudioPaneProps } from "./ResumeStudioPane";
import { AppStatusFooter } from "./AppStatusFooter";
import type { useAppCareerOrchestration } from "./useAppCareerOrchestration";
import type { useAppNavigationAndShortcuts } from "./useAppNavigationAndShortcuts";
import type { useResumeDocumentController } from "../lib/use-resume-document-controller";
import { downloadJson } from "../lib/use-resume-document-controller";
import type { useDocumentPersistence } from "../lib/useDocumentPersistence";
import type { PreviewFollowChannel } from "../lib/preview-follow";
import type { IssueNavigationRequest } from "../lib/issue-navigation";
import type { ResumeTextReference } from "../services/agent-client";
import type { AgentWorkspaceMode, WorkspacePage, WorkspaceTab } from "../lib/workspace-navigation";
import {
  loadAgentTaskNavigation,
  loadAgentWorkspace,
  loadAtlasWorkspace,
  loadAutopilotStudioWorkspace,
  loadCareerStudioWorkspace,
  loadContinuityHomeWorkspace,
  loadGrowthWorkspace,
  loadKnowledgeHubWorkspace,
  loadOpportunityWorkspace,
  loadResumeStudioPane,
} from "./workspace-preload";

const AgentTaskNavigation = lazy(loadAgentTaskNavigation);
const MatchEditionReview = lazy(() => import("../components/MatchEditionReview"));
const OpportunityInterviewNotes = lazy(() => import("../components/OpportunityInterviewNotes"));
const ContinuityHomeWorkspace = lazy(loadContinuityHomeWorkspace);
const LazyResumeStudioPane = lazy(loadResumeStudioPane);
function ResumeStudioPane(props: ResumeStudioPaneProps) {
  const fallback = props.visible ? (
    <div className="studio-loading" role="status"><Loader2 className="animate-spin" />{props.t("正在加载简历编辑器…", "Loading résumé editor…")}</div>
  ) : null;
  return <Suspense fallback={fallback}><LazyResumeStudioPane {...props} /></Suspense>;
}
function AtlasWorkspace(props: ComponentProps<typeof import("../components/AtlasWorkspace").default>) {
  return <RecoverableModule load={loadAtlasWorkspace} componentProps={props} label="岗位地图" onExit={props.onOpenOpportunitySources} />;
}
const CareerStudioWorkspace = lazy(loadCareerStudioWorkspace);
const GrowthJourneyWorkspace = memo(lazy(loadGrowthWorkspace));
const AgentWorkspace = lazy(loadAgentWorkspace);
const OpportunityWorkspace = memo(lazy(loadOpportunityWorkspace));
const OpportunityEditions = lazy(() => import("../components/OpportunityEditions").then(module => ({ default: module.OpportunityEditions })));
const KnowledgeHubWorkspace = memo(lazy(loadKnowledgeHubWorkspace));
const AutopilotStudioWorkspace = lazy(loadAutopilotStudioWorkspace);

export interface AppWorkspaceStageProps {
  Slot?: typeof KeepAliveSlot;
  t: (zh: string, en: string) => string;
  page: WorkspacePage;
  deferredPage: WorkspacePage;
  workspaceTab: WorkspaceTab;
  agentMode: AgentWorkspaceMode;
  deferredAgentMode: AgentWorkspaceMode;
  mountFlags: {
    shouldMountHome: boolean;
    shouldMountResume: boolean;
    shouldMountOpportunities: boolean;
    shouldMountAtlas: boolean;
    shouldMountResources: boolean;
    shouldMountGrowth: boolean;
    shouldMountAutopilot: boolean;
    shouldMountAgentAdvisor: boolean;
    shouldMountStudio: boolean;
    isCurrentWorkspacePendingMount: boolean;
  };
  doc: BetterMeDocument;
  liveDocStore: ReturnType<typeof useDocumentPersistence>["liveDocStore"];
  docRef: MutableRefObject<BetterMeDocument | null>;
  activeResume: ResumeView;
  bgDoc: BetterMeDocument;
  previewFacts: FactBase;
  previewResume: ResumeView;
  projected: ProjectedResume;
  persistence: Pick<
    ReturnType<typeof useDocumentPersistence>,
    "autoSaveSettings" | "setAutoSaveSettings" | "autoSavePreferenceError" | "status" | "loadError" | "flush"
  >;
  focused: boolean;
  setFocused: (next: boolean | ((prev: boolean) => boolean)) => void;
  isMenuOpen: boolean;
  setIsMenuOpen: Dispatch<SetStateAction<boolean>>;
  setAgentCompanionReference: (ref: ResumeTextReference | null) => void;
  setAgentCompanionPrompt: (prompt: string | null) => void;
  inventoryInvite?: string;
  setInventoryInvite: Dispatch<SetStateAction<string | undefined>>;
  inventoryOpen: boolean;
  onStartImportedIntake: () => void;
  onDismissInventoryInviteToEditor: () => void;
  jobRecommendation: { documentId: string; factBase: FactBase; requestId: number } | null;
  setJobRecommendation: Dispatch<SetStateAction<{ documentId: string; factBase: FactBase; requestId: number } | null>>;
  issueNavigation: IssueNavigationRequest | null;
  editorTranslationSync: { requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null;
  editorFocusAnchor: { anchor: string; requestId: number } | null;
  translationReveal: { requestId: number; anchors: string[]; count: number } | null;
  previewFollowChannel: PreviewFollowChannel;
  copilotActive: boolean;
  onOpenAtlas: () => void;
  docController: ReturnType<typeof useResumeDocumentController>;
  career: ReturnType<typeof useAppCareerOrchestration>;
  nav: ReturnType<typeof useAppNavigationAndShortcuts>;
  saveShortcutLabel: string;
  cmdShortcutLabel: string;
}

export function AppWorkspaceStage(p: AppWorkspaceStageProps) {
  const sidebar = useAgentSidebar();
  useShellEvent("betterme:open-opportunity", () => sidebar?.hide());
  const workspace = p.doc.documentId ?? "default";
  const { t, page, deferredPage, agentMode, deferredAgentMode, mountFlags, docController, career, nav, persistence, Slot = KeepAliveSlot } = p;
  const isAgentGrowth = page === "agent" && agentMode === "growth";
  const isGrowthActive = page === "growth" || isAgentGrowth;
  const isGrowthChildActive = deferredPage === "growth" || (deferredPage === "agent" && deferredAgentMode === "growth");
  const { agentNavigation, dismissAtlasAgentNavigation } = nav;
  useEffect(() => {
    if (agentNavigation?.origin === "atlas" && (page !== "agent" || agentMode !== "advisor")) {
      dismissAtlasAgentNavigation(agentNavigation.id);
    }
  }, [page, agentMode, agentNavigation, dismissAtlasAgentNavigation]);

  return (
    <div className="studio-workspace" data-workspace-page={page}>
      <MemoryNetworkHost workspaceKey={workspace} />
      {career.matchReview && <Suspense fallback={null}><MatchEditionReview packet={career.matchReview} docRef={p.docRef}
        save={career.saveReviewedVersion} onClose={() => career.setMatchReview(undefined)}
        onSaved={id => { career.setMatchReview(undefined); career.handleEditionAction(id, "preview"); }} /></Suspense>}
      {mountFlags.isCurrentWorkspacePendingMount && <div className="secondary-workspace no-print" aria-busy="true" />}
      {mountFlags.shouldMountHome && (
        <Slot active={page === "home"} childActive={deferredPage === "home"} className="secondary-workspace no-print">
          <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载今日中枢…", "Loading continuity home…")}</div>}>
            <ContinuityHomeWorkspace
              workspaceKey={workspace}
              active={deferredPage === "home"}
              factBase={p.previewFacts}
              activeResume={p.previewResume}
              resumeCount={p.bgDoc.resumeViews.length}
              issues={career.issues}
              onNavigate={nav.handleShellNavigate}
              onOpenResumeDiscovery={nav.handleOpenHomeResumeDiscovery}
              onOpenJobSearch={nav.handleOpenJobSearchBlank}
              onOpenInventory={nav.handleOpenHomeInventory}
              onOpenGrowthWorkshop={nav.handleNavigateGrowth}
              onAnalyzeOpportunity={nav.handleAnalyzeOpportunityRecord}
              onOpenOpportunity={nav.handleOpenOpportunityFromHome}
            />
          </Suspense>
        </Slot>
      )}
      {mountFlags.shouldMountResume && (
        <ResumeStudioPane
          visible={page === "resume"}
          active={deferredPage === "resume"}
          workspaceTab={p.workspaceTab}
          t={t}
          doc={p.doc}
          liveDocStore={p.liveDocStore}
          docRef={p.docRef}
          activeResume={p.activeResume}
          visibleFacts={career.effectiveFactBase!}
          previewFacts={p.previewFacts}
          previewResume={p.previewResume}
          projected={p.projected}
          issues={career.issues}
          issueNavigation={p.issueNavigation}
          matchReadinessReason={career.matchReadiness?.reason}
          autoSaveSettings={persistence.autoSaveSettings}
          setAutoSaveSettings={persistence.setAutoSaveSettings}
          autoSavePreferenceError={persistence.autoSavePreferenceError}
          status={persistence.status}
          hasIncompleteDraft={career.hasIncompleteDraft}
          isRestoring={docController.isRestoring}
          actionError={docController.actionError}
          loadError={persistence.loadError}
          focused={p.focused}
          setFocused={p.setFocused}
          llmConfig={career.llmConfig}
          isMenuOpen={p.isMenuOpen}
          setIsMenuOpen={p.setIsMenuOpen}
          resumeSelectionReference={nav.resumeSelectionReference}
          setResumeSelectionReference={nav.setResumeSelectionReference}
          setAgentCompanionReference={p.setAgentCompanionReference}
          captureResumeTextSelection={nav.captureResumeTextSelection}
          inventoryInvite={p.inventoryInvite}
          setInventoryInvite={p.setInventoryInvite}
          onStartImportedIntake={p.onStartImportedIntake}
          jobRecommendation={p.jobRecommendation}
          setJobRecommendation={p.setJobRecommendation}
          editorJob={career.editorJob}
          careerSourceFingerprint={career.careerSourceFingerprint}
          editionReadback={career.careerBridge.editionReadback}
          checkReplacementReadback={career.careerBridge.checkReplacementReadback}
          saveReplacementEdition={career.careerBridge.saveReplacementEdition}
          editorTranslationSync={p.editorTranslationSync}
          writingFocus={nav.writingFocus}
          editorFocusAnchor={p.editorFocusAnchor}
          copilotSources={career.copilotSources}
          inventoryOpen={p.inventoryOpen}
          currentInventorySession={career.currentInventory?.session}
          inventoryWriting={career.inventoryWriting}
          editorialFindings={career.editorialFindings}
          agentDrawerJob={career.agentDrawerJob}
          copilotActive={p.copilotActive}
          targetJdText={career.targetJdText}
          translationReveal={p.translationReveal}
          dismissTranslationReveal={nav.dismissTranslationReveal}
          previewFollowChannel={p.previewFollowChannel}
          handlePreviewTargetChange={nav.handlePreviewTargetChange}
          onDismissIssue={nav.handleDismissIssue}
          edit={docController.edit}
          updateFactBase={docController.updateFactBase}
          updateResume={docController.updateResume}
          updateStyles={docController.updateStyles}
          setResumeLocale={docController.setResumeLocale}
          setTemplate={docController.setTemplate}
          flush={persistence.flush}
          navigateToIssue={nav.navigateToIssue}
          openResumeDiscovery={career.openResumeDiscovery}
          openJobSearch={nav.openJobSearch}
          openBackgroundWatch={nav.handleOpenBackgroundWatch}
          openSkillAtlas={nav.handleOpenSkillAtlas}
          openInventory={career.openInventory}
          openTranslation={nav.handleOpenTranslation}
          openAtsDiagnostics={nav.handleOpenAtsDiagnostics}
          openHistory={nav.handleOpenHistory}
          openImportModal={nav.handleOpenImportModal}
          refreshJobRecommendations={career.refreshJobRecommendations}
          handleExportBackup={docController.handleExportBackup}
          handleExportJsonResume={docController.handleExportJsonResume}
          handleExportInteractivePortfolio={docController.handleExportInteractivePortfolio}
          onTriggerRestoreFile={nav.handleTriggerRestoreFile}
          deleteResumeView={docController.deleteResumeView}
          resetDemo={docController.resetDemo}
          setPage={nav.navigatePage}
          onOpenAtlas={p.onOpenAtlas}
          openAgentWorkspace={nav.openAgentWorkspace}
          onSelectForResume={career.handleSelectForResume}
          onEditResumeFromRecs={nav.handleEditResumeFromRecs}
          onDismissInventoryInviteToEditor={p.onDismissInventoryInviteToEditor}
          handleApplyWritingProposal={docController.handleApplyWritingProposal}
          onCopilotFocus={nav.handleCopilotFocus}
          onFocusTranslatedEditor={nav.handleFocusTranslatedEditor}
          onSelectPreviewAnchor={nav.handleSelectPreviewAnchor}
          onDownloadRawJson={downloadJson}
        />
      )}
      {mountFlags.shouldMountOpportunities && (
        <KeepAliveSlot active={page === "opportunities"} childActive={deferredPage === "opportunities"} className="secondary-workspace no-print">
          <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载机会工作区…", "Loading opportunity workspace…")}</div>}>
            <OpportunityWorkspace
              active={deferredPage === "opportunities"}
              workspaceKey={workspace}
              renderInterviewNotes={job => job.application.interviews?.length ? (
                <Suspense fallback={null}><OpportunityInterviewNotes workspaceKey={workspace} document={p.doc}
                  job={job} listHistoryVersions={career.listHistoryVersions} /></Suspense>
              ) : null}
              seed={nav.opportunitySeed}
              onSeedConsumed={nav.handleSeedConsumed}
              focusOpportunityId={nav.focusedOpportunityId}
              focusAction={nav.focusAction}
              onFocusOpportunityConsumed={nav.handleFocusOpportunityConsumed}
              linkedResumeNames={career.linkedResumeNames}
              getCurrentResumeMaterial={career.careerBridge.currentResumeMaterial}
              getDecisionEvidence={career.careerBridge.currentOpportunityDecisionEvidence}
              getDecisionContext={career.careerBridge.currentOpportunityDecisionContext}
              onOpenJd={nav.handleOpenJdModal}
              onOpenNetworkSettings={nav.handleOpenNetwork}
              onCreateResume={docController.createJobResume}
              hasPreparation={job => hasPreparation(workspace, job)}
              renderResumeActions={(job, pin, applicationPending) => (
                <Suspense fallback={null}><OpportunityEditions key={job.id} document={p.doc} job={job}
                  applicationPending={applicationPending}
                  request={career.editionRequest?.jobId === job.id ? career.editionRequest : undefined}
                  onRequestConsumed={career.consumeEditionRequest} onPinMaterial={pin} listHistoryVersions={career.listHistoryVersions} /></Suspense>
              )}
              onPrepare={(job, description, snapshotId) => {
                if (!sidebar) return docController.createJobResume(job);
                const current = peekOpportunityLibrary().library.jobs.find(row => row.id === job.id);
                if (!current) throw Error(t("岗位已移除，请重新打开机会库。", "Reopen the saved jobs to refresh the list."));
                const target = preparationJob(current, description, snapshotId);
                docController.selectJobResumeBase(job.id);
                rememberPreparation(workspace, current, snapshotId);
                sidebar.requestTask({ job: target });
              }}
              onAnalyze={nav.handleAnalyzeOpportunityRecord}
              onOpenAtlas={nav.handleOpenOpportunityOnAtlas}
            />
          </Suspense>
        </KeepAliveSlot>
      )}
      {mountFlags.shouldMountAtlas && (
        <KeepAliveSlot active={page === "atlas"} childActive={deferredPage === "atlas"} className="secondary-workspace no-print">
          <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载岗位地图…", "Loading opportunity atlas…")}</div>}>
            <AtlasWorkspace
              onOpenJobSearch={nav.openAtlasJobSearch}
              focusOpportunity={nav.atlasFocus}
              onFocusOpportunityConsumed={nav.handleAtlasFocusConsumed}
              onViewOpportunity={nav.handleViewAtlasOpportunity}
              onViewOpportunities={() => { sidebar?.hide(); nav.handleOpenOpportunitySources(); }}
              resume={p.projected}
              factBase={p.previewFacts}
              resumeIdentity={JSON.stringify([p.bgDoc.documentId, p.previewResume.id])}
              agentConfig={career.llmConfig}
              onAskAgentAboutHarvest={p.setAgentCompanionPrompt}
              onOpenOpportunitySources={nav.handleOpenOpportunitySources}
              active={deferredPage === "atlas"}
              onSaveOpportunity={nav.handleSaveAtlasOpportunity}
              onAnalyze={nav.handleAnalyzeAtlasItem}
            />
          </Suspense>
        </KeepAliveSlot>
      )}
      {mountFlags.shouldMountResources && (
        <KeepAliveSlot active={page === "resources"} childActive={deferredPage === "resources"} className="secondary-workspace no-print">
          <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载知识中心…", "Loading knowledge hub…")}</div>}>
            <KnowledgeHubWorkspace active={deferredPage === "resources"} onOpenProjectUnderstanding={nav.handleOpenProjectUnderstanding} onOpenGrowthMaterials={nav.handleNavigateGrowth} />
          </Suspense>
        </KeepAliveSlot>
      )}
      {mountFlags.shouldMountGrowth && (
        <KeepAliveSlot active={isGrowthActive} childActive={isGrowthChildActive} className="secondary-workspace no-print" style={{ flexDirection: "column" }}>
          {isAgentGrowth && (
            <Suspense fallback={null}>
              <AgentTaskNavigation active={agentMode} onOpenArea={nav.openAgentArea} onSelect={nav.handleSelectAgentTaskView} onBack={nav.handleNavigateBackToResumeContent} />
            </Suspense>
          )}
          <div className="cs-growth-slot">
            <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在打开成长工坊…", "Opening growth studio…")}</div>}>
              <GrowthJourneyWorkspace cloudConfig={career.llmConfig} mockInterviewSeed={nav.mockInterviewTrainingSeed} onNavigateToResume={nav.handleNavigateBackToResumeContent} />
            </Suspense>
          </div>
        </KeepAliveSlot>
      )}
      <div className="secondary-workspace no-print" hidden={page !== "agent" || agentMode === "growth"}>
        {agentMode === "studio" && (
          <Suspense fallback={null}>
            <AgentTaskNavigation active={agentMode} onOpenArea={nav.openAgentArea} onSelect={nav.handleSelectAgentTaskView} onBack={nav.handleNavigateBackToResumeContent} />
          </Suspense>
        )}
        {page === "agent" && agentMode !== "growth" && !mountFlags.shouldMountAgentAdvisor && !mountFlags.shouldMountStudio && <div className="cs-advisor-slot" aria-busy="true" />}
        {mountFlags.shouldMountAgentAdvisor && (
          <KeepAliveSlot active={page === "agent" && agentMode === "advisor"} childActive={deferredPage === "agent" && deferredAgentMode === "advisor"} className="cs-advisor-slot">
            <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载 AI 职业顾问…", "Loading AI career advisor…")}</div>}>
              <AgentWorkspace
                onOpenJobSearch={nav.openJobSearch}
                evidenceWorkspace={career.evidenceWorkspace!}
                navigationRequest={nav.agentNavigation}
                onOpenArea={nav.openAgentArea}
                workspaceKey={p.previewResume.id ?? "default"}
                active={deferredPage === "agent" && deferredAgentMode === "advisor"}
                onActivate={nav.handleActivateAgentAdvisor}
                job={career.agentDrawerJob}
                resume={p.projected}
                personalStatements={p.bgDoc.factBase.personalStatements}
                resumeEditContext={career.resumeEditContext}
                careerTaskConfig={career.careerTaskConfig}
                onApplyResumeProposal={docController.handleApplyResumeProposal}
                onPracticeFromInterviewAnswer={nav.openPracticeFromInterviewAnswer}
                llmConfig={career.llmConfig}
                onOpenConfig={nav.handleOpenConnectionsSettings}
                onBackToAtlas={agentNavigation?.origin === "atlas" ? () => nav.navigatePage("atlas") : undefined}
                onNavigateToResume={nav.handleNavigateBackToResumeContent}
                onApplyToResume={career.handleApplyCustomResume}
                onSaveOpportunity={nav.handleSaveAgentOpportunity}
              />
            </Suspense>
          </KeepAliveSlot>
        )}
        {mountFlags.shouldMountStudio && (
          <KeepAliveSlot active={page === "agent" && agentMode === "studio"} childActive={deferredPage === "agent" && deferredAgentMode === "studio"} className="cs-studio-slot">
            <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载证据工作台…", "Loading the evidence workspace…")}</div>}>
              <CareerStudioWorkspace
                active={deferredPage === "agent" && deferredAgentMode === "studio"}
                workspaceKey={p.bgDoc.documentId ?? "default"}
                resumeId={p.previewResume.id}
                sourceFingerprint={career.careerSourceFingerprint ?? ""}
                resume={p.projected}
                resumeEditContext={career.resumeEditContext}
                onApplyWording={career.careerBridge.handleStudioWording}
                onAdoptLayout={career.careerBridge.handleStudioLayout}
                onAdoptEvidence={career.careerBridge.handleStudioEvidence}
              />
            </Suspense>
          </KeepAliveSlot>
        )}
      </div>
      {mountFlags.shouldMountAutopilot && (
        <KeepAliveSlot active={page === "autopilot"} childActive={deferredPage === "autopilot"} className="secondary-workspace no-print">
          <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在加载 Autopilot 工坊…", "Loading Autopilot Studio…")}</div>}>
            <AutopilotStudioWorkspace
              active={deferredPage === "autopilot"}
              llmConfig={career.llmConfig}
              factBase={p.previewFacts}
              resume={p.projected}
              onOpenMicroApp={nav.handleOpenMicroApp}
              onOpenOpportunitySources={nav.handleOpenOpportunitySources}
              onOpenOpportunity={nav.handleOpenOpportunitySources}
              onAnalyzeOpportunity={nav.handleAnalyzeAutopilotJob}
            />
          </Suspense>
        </KeepAliveSlot>
      )}
      <AppStatusFooter
        t={t}
        page={page}
        undoFeedback={docController.undoFeedback}
        autoSaveSettings={persistence.autoSaveSettings}
        saveShortcutLabel={p.saveShortcutLabel}
        cmdShortcutLabel={p.cmdShortcutLabel}
      />
    </div>
  );
}
