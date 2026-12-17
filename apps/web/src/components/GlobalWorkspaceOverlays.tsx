import { lazy, Suspense, useEffect, useState, type MutableRefObject } from "react";
import { projectedResumeToMarkdown, type FactBase, type LlmConfig, type PersonalStatement, type ProjectedResume, type ResumeView } from "@better-me/core";
import type { BetterMeDocument, DocumentFieldChange, DocumentVersion } from "@better-me/storage";
import type { InventorySource, InventoryView } from "@better-me/agent-contracts";
import { Loader2 } from "lucide-react";
import { CommandPalette, type CommandItem } from "../design-system";
import { useAgentSidebar } from "./AgentSidebar";
import { LazyResumeImportModal } from "./LazyResumeImportModal";
import { WorkspaceRecoveryNotice } from "./WorkspaceRecoveryNotice";
import { BetterMeAgentCenter } from "./BetterMeAgentCenter";
import { toAtsPlainText } from "./ResumePreview";
import type { BackgroundWatchTarget } from "./BackgroundJobWatch";
import type { ResumeDiscoverySelection } from "./ResumeJobDiscoveryDialog";
import type { DrawerJobContext } from "./JdMatchDrawer";
import type { OpportunitySeed } from "./OpportunityWorkspace";
import type { InventoryWritingControl } from "./ResumeWritingCopilot";
import type { ReviewedMatchPacket } from "../lib/reviewed-match";
import type { ResumeTextReference } from "../services/agent-client";
import type { TranslationCandidate, TranslationField } from "../lib/resume-translation";
import type { EvidenceWorkspace } from "../lib/requirement-evidence";
import { createResumeAgentContext, type ResumeProposalWrite } from "../lib/resume-agent-context";
import { writingSources, writingTargetKey, type WritingSource } from "../lib/resume-copilot";
import { showResumeEditor } from "../lib/agent-navigation";
import { openSystemSettings } from "../lib/settings-navigation";
import { emitShellEvent } from "../lib/shell-bus";
import type { WorkspacePage, WorkspaceTab } from "../lib/workspace-navigation";
import type { useDocumentPersistence } from "../lib/useDocumentPersistence";

const LazyNetworkSettingsModal = lazy(() => import("./NetworkSettingsModal").then(module => ({ default: module.NetworkSettingsModal })));
const CareerInventory = lazy(() => import("./CareerInventory").then(m => ({ default: m.CareerInventory })));
const AiConfigModal = lazy(() => import("./AiConfigModal").then(module => ({ default: module.AiConfigModal })));
const ResumeJobDiscoveryDialog = lazy(() => import("./ResumeJobDiscoveryDialog").then(module => ({ default: module.ResumeJobDiscoveryDialog })));
const JdMatchModal = lazy(() => import("./JdMatchModal").then(module => ({ default: module.JdMatchModal })));
const ResumeTranslationDialog = lazy(() => import("./ResumeTranslationDialog").then(module => ({ default: module.ResumeTranslationDialog })));
const VersionHistoryPanel = lazy(() => import("./VersionHistoryPanel").then(module => ({ default: module.VersionHistoryPanel })));
const JdMatchDrawer = lazy(() => import("./JdMatchDrawer").then(module => ({ default: module.JdMatchDrawer })));
const AgentCompanion = lazy(() => import("./AgentCompanion").then(module => ({ default: module.AgentCompanion })));
const JobSearchConversation = lazy(() => import("./JobSearchConversation").then(module => ({ default: module.JobSearchConversation })));
const AtsDiagnosticTool = lazy(() => import("./AtsDiagnosticTool").then(module => ({ default: module.AtsDiagnosticTool })));
const SkillEvidenceAtlas = lazy(() => import("./SkillEvidenceAtlas").then(module => ({ default: module.SkillEvidenceAtlas })));

function NetworkSettingsModal({ isOpen, onClose, llmConfig }: import("./NetworkSettingsModal").NetworkSettingsModalProps) {
  if (!isOpen) return null;
  return (
    <Suspense fallback={null}>
      <LazyNetworkSettingsModal isOpen={isOpen} onClose={onClose} llmConfig={llmConfig} />
    </Suspense>
  );
}

export interface JdSelectionState {
  token: string;
  text: string;
  source: {
    title: string;
    url?: string;
    platform: string;
    observedAt?: string;
    sourcePublishedAt?: string;
    sourcePublishedText?: string;
  };
}

export interface GlobalWorkspaceOverlaysProps {
  t: (zh: string, en: string) => string;
  page: WorkspacePage;
  setPage: (page: WorkspacePage) => void;
  setWorkspaceTab: (tab: WorkspaceTab) => void;
  doc: BetterMeDocument;
  docRef: MutableRefObject<BetterMeDocument | null>;
  activeResume: ResumeView;
  visibleFacts: FactBase;
  projected: ProjectedResume;
  personalStatements: PersonalStatement[] | undefined;
  llmConfig: LlmConfig;
  onSaveLlmConfig: (config: LlmConfig) => void;
  evidenceWorkspace: EvidenceWorkspace;
  openGrowthRequirement: (job: DrawerJobContext, quote: string, itemId: string) => void;
  isNetworkSettingsOpen: boolean;
  setIsNetworkSettingsOpen: (open: boolean) => void;
  inventoryOpen: boolean;
  setInventoryOpen: (open: boolean) => void;
  inventoryMaterial: InventorySource | null;
  inventoryFields: WritingSource[];
  assertInventorySource: () => void;
  inventoryWriting: MutableRefObject<InventoryWritingControl | null>;
  setInventoryReview: (review: InventoryView | null) => void;
  isAiConfigOpen: boolean;
  setIsAiConfigOpen: (open: boolean) => void;
  resumeDiscovery: ResumeDiscoverySelection | undefined;
  setResumeDiscovery: (selection: ResumeDiscoverySelection | undefined) => void;
  openBackgroundWatch: (selection?: ResumeDiscoverySelection) => void;
  jobRecommendationDocumentId: string | undefined;
  refreshJobRecommendations: () => void;
  isJdMatchOpen: boolean;
  setIsJdMatchOpen: (open: boolean) => void;
  jdSelection: JdSelectionState | null;
  setJdSelection: (selection: JdSelectionState | null) => void;
  setOpportunitySeed: (seed: OpportunitySeed | null) => void;
  editResumeForMatching: () => void;
  isImportModalOpen: boolean;
  setIsImportModalOpen: (open: boolean) => void;
  onImportResumeSuccess: (factBase: FactBase, rawText: string, fileName: string) => Promise<void>;
  isTranslationOpen: boolean;
  setIsTranslationOpen: (open: boolean) => void;
  restoreOperationRef: MutableRefObject<number>;
  adoptEnglishTranslation: (
    documentId: string | undefined,
    resumeId: string,
    fields: TranslationField[],
    candidates: TranslationCandidate[],
  ) => void;
  isHistoryOpen: boolean;
  setIsHistoryOpen: (open: boolean) => void;
  history: ReturnType<typeof useDocumentPersistence>["history"];
  persistenceStatus: ReturnType<typeof useDocumentPersistence>["status"];
  checkpoint: ReturnType<typeof useDocumentPersistence>["checkpoint"];
  restoreVersion: (version: DocumentVersion) => Promise<boolean>;
  restoreVersionField: (version: DocumentVersion, change: DocumentFieldChange) => Promise<boolean>;
  isAgentDrawerOpen: boolean;
  setIsAgentDrawerOpen: (open: boolean) => void;
  agentDrawerJob: DrawerJobContext | null;
  setAgentDrawerJob?: (job: DrawerJobContext | null) => void;
  onSelectResumeView?: (viewId: string) => void;
  handleApplyCustomResume: (payload: ReviewedMatchPacket) => void;
  navigationRecovery: { error: string; restored: boolean; download: () => void };
  openJobSearch: (initialMessage?: string) => void;
  agentCompanionReference: ResumeTextReference | null;
  setAgentCompanionReference: (reference: ResumeTextReference | null) => void;
  agentCompanionPrompt: string | null;
  setAgentCompanionPrompt: (prompt: string | null) => void;
  importedIntake?: { token: number; documentId: string; fileName?: string } | null;
  onImportedIntakeConsumed?: () => void;
  jobSearch: { initialMessage?: string } | undefined;
  setJobSearch: (next: { initialMessage?: string } | undefined) => void;
  setBackgroundWatch: (target: BackgroundWatchTarget | undefined) => void;
  isCommandPaletteOpen: boolean;
  setIsCommandPaletteOpen: (open: boolean) => void;
  commandItems: CommandItem[];
  isAtsDiagnosticsOpen: boolean;
  setIsAtsDiagnosticsOpen: (open: boolean) => void;
  isSkillAtlasOpen: boolean;
  setIsSkillAtlasOpen: (open: boolean) => void;
  updateResume: (view: ResumeView) => void;
  updateFactBase?: (factBase: FactBase) => void;
  handleApplyResumeProposal?: (proposal: ResumeProposalWrite) => Promise<{ ok: boolean; message?: string }>;
  onApplyRefactorDocument?: (nextDoc: BetterMeDocument, label: string, source: BetterMeDocument) => Promise<boolean> | boolean;
  handleExportInteractivePortfolio: () => Promise<void>;
  onJumpToAnchor: (anchor: string) => void;
  onNavigateGrowth?: () => void;
}

export function GlobalWorkspaceOverlays(props: GlobalWorkspaceOverlaysProps) {
  const {
    t,
    page,
    setPage,
    setWorkspaceTab,
    doc,
    docRef,
    activeResume,
    visibleFacts,
    projected,
    personalStatements,
    llmConfig,
    onSaveLlmConfig,
    evidenceWorkspace,
    openGrowthRequirement,
    isNetworkSettingsOpen,
    setIsNetworkSettingsOpen,
    inventoryOpen,
    setInventoryOpen,
    inventoryMaterial,
    inventoryFields,
    assertInventorySource,
    inventoryWriting,
    setInventoryReview,
    isAiConfigOpen,
    setIsAiConfigOpen,
    resumeDiscovery,
    setResumeDiscovery,
    openBackgroundWatch,
    jobRecommendationDocumentId,
    refreshJobRecommendations,
    isJdMatchOpen,
    setIsJdMatchOpen,
    jdSelection,
    setJdSelection,
    setOpportunitySeed,
    editResumeForMatching,
    isImportModalOpen,
    setIsImportModalOpen,
    onImportResumeSuccess,
    isTranslationOpen,
    setIsTranslationOpen,
    restoreOperationRef,
    adoptEnglishTranslation,
    isHistoryOpen,
    setIsHistoryOpen,
    history,
    persistenceStatus,
    checkpoint,
    restoreVersion,
    restoreVersionField,
    isAgentDrawerOpen,
    setIsAgentDrawerOpen,
    agentDrawerJob,
    handleApplyCustomResume,
    navigationRecovery,
    openJobSearch,
    agentCompanionReference,
    setAgentCompanionReference,
    agentCompanionPrompt,
    setAgentCompanionPrompt,
    importedIntake,
    onImportedIntakeConsumed,
    jobSearch,
    setJobSearch,
    setBackgroundWatch,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    commandItems,
    isAtsDiagnosticsOpen,
    setIsAtsDiagnosticsOpen,
    isSkillAtlasOpen,
    setIsSkillAtlasOpen,
    updateResume,
    updateFactBase,
    handleApplyResumeProposal,
    onApplyRefactorDocument,
    handleExportInteractivePortfolio,
    onJumpToAnchor,
    onNavigateGrowth,
  } = props;

  const sidebar = useAgentSidebar();
  const shouldMountCompanionNow =
    !sidebar ||
    sidebar.open ||
    Boolean(importedIntake || agentCompanionReference || agentCompanionPrompt);
  const [companionMounted, setCompanionMounted] = useState(
    () =>
      shouldMountCompanionNow ||
      Boolean(
        typeof window !== "undefined" &&
          (window as Window & { __bettermeAgentSettingsActive?: boolean }).__bettermeAgentSettingsActive,
      ),
  );
  useEffect(() => {
    if (shouldMountCompanionNow && !companionMounted) {
      setCompanionMounted(true);
    }
  }, [shouldMountCompanionNow, companionMounted]);
  useEffect(() => {
    if (companionMounted) return;
    const onSettingsActivated = () => setCompanionMounted(true);
    window.addEventListener("betterme:agent-settings-activated", onSettingsActivated);
    return () => window.removeEventListener("betterme:agent-settings-activated", onSettingsActivated);
  }, [companionMounted]);

  return (
    <div className="no-print">
      <NetworkSettingsModal llmConfig={llmConfig} isOpen={isNetworkSettingsOpen} onClose={() => setIsNetworkSettingsOpen(false)} />
      {inventoryOpen && inventoryMaterial && page === "resume" && (
        <Suspense fallback={null}>
          <CareerInventory
            key={inventoryMaterial.fingerprint}
            source={inventoryMaterial}
            fields={inventoryFields}
            config={llmConfig}
            assertSource={assertInventorySource}
            onPickSource={(field, review) => {
              assertInventorySource();
              const cur = docRef.current;
              const view = cur?.resumeViews.find(r => r.id === cur.activeResumeId);
              const live =
                cur && view
                  ? writingSources(createResumeAgentContext(cur.factBase, view)).filter(
                      f => writingTargetKey(f.targetRef) === writingTargetKey(field.targetRef),
                    )
                  : [];
              if (!live[0] || live.length !== 1 || live[0].text !== field.text || !inventoryWriting.current) {
                throw Error("当前版本已无法定位这条原句，请重新核对。");
              }
              inventoryWriting.current.openField(live[0]);
              setInventoryReview(review);
              setInventoryOpen(false);
              showResumeEditor();
            }}
            onClose={() => setInventoryOpen(false)}
            onConfirmed={setInventoryReview}
            onRefine={() => {
              setInventoryOpen(false);
              setWorkspaceTab("content");
              showResumeEditor();
            }}
          />
        </Suspense>
      )}
      {isAiConfigOpen && (
        <Suspense fallback={null}>
          <AiConfigModal
            isOpen={isAiConfigOpen}
            onClose={() => setIsAiConfigOpen(false)}
            config={llmConfig}
            onSave={onSaveLlmConfig}
            onChooseAgentSource={() => openSystemSettings("tools")}
            rootScopeKey={doc.documentId ?? activeResume.id}
          />
        </Suspense>
      )}
      {page === "resume" && resumeDiscovery && resumeDiscovery.documentId === doc.documentId && resumeDiscovery.viewId === activeResume.id && (
        <Suspense fallback={<p className="persistence-notice" role="status">{t("正在打开岗位搜索…", "Opening job search…")}</p>}>
          <ResumeJobDiscoveryDialog
            selection={resumeDiscovery}
            onOpenBackgroundWatch={() => openBackgroundWatch(resumeDiscovery)}
            onClose={() => setResumeDiscovery(undefined)}
            onCollected={() => {
              if (jobRecommendationDocumentId === doc.documentId) refreshJobRecommendations();
            }}
            onOpenMap={() => {
              setResumeDiscovery(undefined);
              setPage("atlas");
            }}
            onAnalyzeJob={props.setAgentDrawerJob ? job => {
              props.setAgentDrawerJob!(job);
              setIsAgentDrawerOpen(true);
            } : undefined}
          />
        </Suspense>
      )}
      {isJdMatchOpen && !jdSelection && (
        <Suspense fallback={null}>
          <JdMatchModal
            evidenceWorkspace={evidenceWorkspace}
            onGrowthRequirement={openGrowthRequirement}
            workspaceKey={doc.documentId ?? activeResume.id}
            onImportResume={() => setIsImportModalOpen(true)}
            onEditResume={editResumeForMatching}
            onSaveOpportunity={({ text, provenance, job }) => {
              setOpportunitySeed({
                token: crypto.randomUUID(),
                description: text,
                title: job?.title ?? provenance?.title,
                company: job?.company,
                sourceUrl: job?.sourceUrl ?? provenance?.url,
                sourcePlatform: job?.sourcePlatform ?? provenance?.platform,
                collectedAt: provenance?.observedAt,
                sourcePublishedAt: provenance?.sourcePublishedAt,
                sourcePublishedText: provenance?.sourcePublishedText,
              });
              setIsJdMatchOpen(false);
              setPage("opportunities");
            }}
            isOpen={isJdMatchOpen && !jdSelection}
            onClose={() => setIsJdMatchOpen(false)}
            resume={projected}
            personalStatements={personalStatements}
            llmConfig={llmConfig}
            onOpenNetworkSettings={() => setIsNetworkSettingsOpen(true)}
            onOpenConfig={() => {
              setIsJdMatchOpen(false);
              openSystemSettings("connections");
            }}
          />
        </Suspense>
      )}
      {jdSelection && isJdMatchOpen && (
        <Suspense fallback={null}>
          <JdMatchModal
            evidenceWorkspace={evidenceWorkspace}
            onGrowthRequirement={openGrowthRequirement}
            workspaceKey={doc.documentId ?? activeResume.id}
            onImportResume={() => setIsImportModalOpen(true)}
            onEditResume={editResumeForMatching}
            key={jdSelection.token}
            initialText={jdSelection.text}
            initialSource={jdSelection.source}
            isOpen={isJdMatchOpen}
            onClose={() => {
              setIsJdMatchOpen(false);
              setJdSelection(null);
            }}
            resume={projected}
            personalStatements={personalStatements}
            llmConfig={llmConfig}
            onOpenNetworkSettings={() => setIsNetworkSettingsOpen(true)}
            onOpenConfig={() => {
              setIsJdMatchOpen(false);
              setJdSelection(null);
              openSystemSettings("connections");
            }}
          />
        </Suspense>
      )}
      <LazyResumeImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        llmConfig={llmConfig}
        onImportSuccess={onImportResumeSuccess}
        onOpenAiConfig={() => {
          setIsImportModalOpen(false);
          openSystemSettings("connections");
        }}
      />
      {page === "resume" && isTranslationOpen && (
        <Suspense fallback={null}>
          <ResumeTranslationDialog
            key={JSON.stringify([doc.documentId, activeResume.id])}
            base={visibleFacts}
            view={activeResume}
            workspaceKey={`resume-translation:${doc.documentId ?? "legacy"}:${activeResume.id}`}
            rootScopeKey={doc.documentId ?? activeResume.id}
            config={llmConfig}
            readEditRevision={() => restoreOperationRef.current}
            onClose={() => setIsTranslationOpen(false)}
            onApply={(fields, candidates) => adoptEnglishTranslation(doc.documentId, activeResume.id, fields, candidates)}
          />
        </Suspense>
      )}
      {isHistoryOpen && (
        <Suspense fallback={null}>
          <VersionHistoryPanel
            history={history}
            currentDocument={doc}
            persistenceStatus={persistenceStatus}
            onCheckpoint={checkpoint}
            onRestore={restoreVersion}
            onRestoreField={restoreVersionField}
            onClose={() => setIsHistoryOpen(false)}
          />
        </Suspense>
      )}
      {isAgentDrawerOpen && (
        <Suspense fallback={null}>
          <JdMatchDrawer
            workspaceKey={activeResume.id}
            isOpen={isAgentDrawerOpen}
            onClose={() => setIsAgentDrawerOpen(false)}
            job={agentDrawerJob}
            resume={projected}
            resumeViews={doc.resumeViews}
            activeResumeId={activeResume.id}
            onSelectResumeView={props.onSelectResumeView}
            onOpenTranslation={() => {
              setIsAgentDrawerOpen(false);
              setIsTranslationOpen(true);
            }}
            personalStatements={personalStatements}
            llmConfig={llmConfig}
            onOpenConfig={() => {
              setIsAgentDrawerOpen(false);
              openSystemSettings("connections");
            }}
            onApplyToResume={handleApplyCustomResume}
            onSaveOpportunity={job => {
              setOpportunitySeed({
                token: crypto.randomUUID(),
                title: job.title,
                company: job.company,
                description: job.description,
                sourceJobId: job.id,
                sourceUrl: job.sourceUrl,
                sourcePlatform: job.sourcePlatform,
              });
              setIsAgentDrawerOpen(false);
              setPage("opportunities");
            }}
          />
        </Suspense>
      )}
      {navigationRecovery.error && <div className="os-global-recovery-toast"><WorkspaceRecoveryNotice {...navigationRecovery} /></div>}
      {(companionMounted || shouldMountCompanionNow) && (
        <Suspense fallback={null}>
          <AgentCompanion
            workspaceKey={activeResume.id}
            onOpenJobSearch={openJobSearch}
            onNavigateToResume={() => setPage("resume")}
            onOpenWorkspace={() => setPage("agent")}
            llmConfig={llmConfig}
            resume={projected}
            factBase={visibleFacts}
            resumeView={activeResume}
            document={doc}
            onUpdateFactBase={updateFactBase}
            onApplyResumeProposal={handleApplyResumeProposal}
            onApplyRefactorDocument={onApplyRefactorDocument}
            onJumpToAnchor={onJumpToAnchor}
            importedIntake={importedIntake}
            onImportedIntakeConsumed={onImportedIntakeConsumed}
            initialReference={agentCompanionReference}
            onReferenceConsumed={() => setAgentCompanionReference(null)}
            initialPrompt={agentCompanionPrompt}
            onPromptConsumed={() => setAgentCompanionPrompt(null)}
            onOpenAiConfig={() => openSystemSettings("connections")}
          />
        </Suspense>
      )}
      {jobSearch && (
        <Suspense fallback={null}>
          <JobSearchConversation
            initialMessage={jobSearch.initialMessage}
            scopeKey="career-search"
            rootScopeKey={doc.documentId ?? activeResume.id}
            llmConfig={llmConfig}
            onClose={() => setJobSearch(undefined)}
            onWatch={(intent, versionKey) => {
              setJobSearch(undefined);
              setBackgroundWatch({
                scopeKey: "conversation:" + versionKey,
                name: [intent.role || intent.skills.join(" / "), intent.region].filter(Boolean).join(" · "),
                defaults: { targetRole: intent.role, skills: intent.skills, location: intent.region },
                conversationRules: intent.rules,
              });
            }}
          />
        </Suspense>
      )}
      <BetterMeAgentCenter
        onNavigate={origin => {
          if (origin === "growth") {
            if (onNavigateGrowth) onNavigateGrowth();
            else {
              setPage("agent");
              emitShellEvent("betterme:open-growth");
            }
          } else if (origin === "companion") {
            emitShellEvent("betterme:open-companion");
          } else {
            setPage("resume");
            setWorkspaceTab("content");
          }
        }}
      />
      <CommandPalette
        open={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        items={commandItems}
        placeholder={t("搜索命令、工作台或版式模板…", "Search actions, workspaces, or templates…")}
        emptyLabel={t("未找到匹配的命令", "No matching commands")}
        ariaLabel={t("全局命令面板", "Command palette")}
      />
      {isAtsDiagnosticsOpen && (
        <div
          className="bm-ats-modal-backdrop"
          role="presentation"
          onPointerDown={event => {
            if (event.target === event.currentTarget) setIsAtsDiagnosticsOpen(false);
          }}
        >
          <div className="bm-ats-modal-dialog" role="dialog" aria-modal="true" aria-label={t("ATS 纯文本与 JD 匹配诊断", "ATS & JD Diagnostics")}>
            <Suspense fallback={<div className="studio-loading"><Loader2 className="animate-spin" />{t("正在打开 ATS 诊断…", "Opening ATS diagnostics…")}</div>}>
              <AtsDiagnosticTool
                initialResumeText={toAtsPlainText(projectedResumeToMarkdown(projected))}
                onClose={() => setIsAtsDiagnosticsOpen(false)}
              />
            </Suspense>
          </div>
        </div>
      )}
      {isSkillAtlasOpen && (
        <Suspense fallback={null}>
          <SkillEvidenceAtlas
            factBase={visibleFacts}
            view={activeResume}
            onViewChange={updateResume}
            onExportInteractiveHtml={handleExportInteractivePortfolio}
            onJumpToAnchor={onJumpToAnchor}
            onClose={() => setIsSkillAtlasOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
