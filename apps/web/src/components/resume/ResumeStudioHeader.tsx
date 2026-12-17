import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ClaimIssue, FactBase, LlmConfig, Locale, ResumeView } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import {
  ArrowLeft,
  BookOpenCheck,
  Check,
  ChevronDown,
  Compass,
  Download,
  FileSearch,
  FileText,
  GitBranch,
  Globe,
  Languages,
  Maximize2,
  MessageSquare,
  MoreHorizontal,
  Radar,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import { Button, SegmentedControl, SelectMenu } from "../../design-system";
import { AutoSaveControls } from "../AutoSaveControls";
import { DocumentSaveStatus } from "../DocumentSaveStatus";
import { IssuesPanel } from "../IssuesPanel";
import { addResumeView, duplicateResumeView } from "../../lib/resume-views";
import { isAtsEnglishPreset, toggleAtsEnglishPreset } from "../../lib/ats-english-preset";
import { openSystemSettings } from "../../lib/settings-navigation";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import type { IssueNavigationRequest } from "../../lib/issue-navigation";
import type { useDocumentPersistence } from "../../lib/useDocumentPersistence";
import type { WorkspacePage } from "../../lib/workspace-navigation";

const LazyAgentTopBarStatus = lazy(() =>
  import("../AgentTopBarStatus").then(module => ({ default: module.AgentTopBarStatus })),
);

export interface ResumeStudioHeaderProps {
  t: (zh: string, en: string) => string;
  doc: BetterMeDocument;
  activeResume: ResumeView;
  visibleFacts: FactBase;
  issues: ClaimIssue[];
  issueNavigation: IssueNavigationRequest | null;
  matchReadinessReason: string | null | undefined;
  autoSaveSettings: ReturnType<typeof useDocumentPersistence>["autoSaveSettings"];
  setAutoSaveSettings: ReturnType<typeof useDocumentPersistence>["setAutoSaveSettings"];
  autoSavePreferenceError: string | null | undefined;
  status: ReturnType<typeof useDocumentPersistence>["status"];
  focused: boolean;
  setFocused: (updater: (prev: boolean) => boolean) => void;
  llmConfig: LlmConfig;
  isMenuOpen: boolean;
  setIsMenuOpen: (open: boolean) => void;
  onSelectResumeView: (viewId: string) => void;
  onUpdateResume: (view: ResumeView) => void;
  onEditDocument: (next: BetterMeDocument) => void;
  onFlush: () => void;
  onNavigateToIssue: (issue: ClaimIssue) => void;
  onConfirmMetric: (experienceId: string, claimId: string) => void;
  onConfirmAllMetrics: () => void;
  onSetResumeLocale: (locale: Locale) => void;
  onOpenResumeDiscovery: () => void;
  onOpenJobSearch: () => void;
  onOpenBackgroundWatch: () => void;
  onOpenSkillAtlas: () => void;
  onOpenInventory: () => void;
  onOpenTranslation: () => void;
  onOpenAtsDiagnostics: () => void;
  onOpenHistory: () => void;
  onOpenImportModal: () => void;
  onRefreshJobRecommendations: () => void;
  onExportBackup: () => void;
  onExportJsonResume: () => void;
  onExportInteractivePortfolio: () => void;
  onTriggerRestoreFile: () => void;
  onDeleteResumeView: (id: string) => void;
  onResetDemo: () => void;
  onSetPage: (page: WorkspacePage) => void;
}

export function ResumeStudioHeader(props: ResumeStudioHeaderProps) {
  const {
    t,
    doc,
    activeResume,
    visibleFacts,
    issues,
    issueNavigation,
    matchReadinessReason,
    autoSaveSettings,
    setAutoSaveSettings,
    autoSavePreferenceError,
    status,
    focused,
    setFocused,
    llmConfig,
    isMenuOpen,
    setIsMenuOpen,
    onSelectResumeView,
    onUpdateResume,
    onEditDocument,
    onFlush,
    onNavigateToIssue,
    onConfirmMetric,
    onConfirmAllMetrics,
    onSetResumeLocale,
    onOpenResumeDiscovery,
    onOpenJobSearch,
    onOpenBackgroundWatch,
    onOpenSkillAtlas,
    onOpenInventory,
    onOpenTranslation,
    onOpenAtsDiagnostics,
    onOpenHistory,
    onOpenImportModal,
    onRefreshJobRecommendations,
    onExportBackup,
    onExportJsonResume,
    onExportInteractivePortfolio,
    onTriggerRestoreFile,
    onDeleteResumeView,
    onResetDemo,
    onSetPage,
  } = props;

  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsPresence = useAnimatedPresence(toolsOpen, 140);
  const menuPresence = useAnimatedPresence(isMenuOpen, 140);
  const atsEnActive = isAtsEnglishPreset(activeResume);
  const sourceResumeId = activeResume.careerTaskReceipt?.sourceResumeId;
  const sourceResume = sourceResumeId && sourceResumeId !== activeResume.id
    ? doc.resumeViews.find(view => view.id === sourceResumeId)
    : undefined;
  // Manual job drafts have no signed source. Offer a shortcut only when the general view is unambiguous.
  const generalViews = activeResume.targetJdId && !activeResume.careerTaskReceipt
    ? doc.resumeViews.filter(view => !view.targetJdId && !view.careerTaskReceipt)
    : [];
  const returnView = sourceResume ?? (generalViews.length === 1 ? generalViews[0] : undefined);
  const menuRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const hasSampleContent = matchReadinessReason === "demo" || matchReadinessReason === "mixed-demo";

  function openImport(trigger: HTMLButtonElement | null) {
    // The menu item unmounts while the dialog is open. Restore focus to a stable control.
    trigger?.focus({ preventScroll: true });
    setIsMenuOpen(false);
    onOpenImportModal();
  }

  const isSavedClean = status.kind === "saved" && !status.hasPendingChanges;
  const compactSaveLabel = isSavedClean
    ? t("已保存", "Saved")
    : status.kind === "draft"
      ? status.draftSavedAt
        ? t("草稿已保护", "Draft safe")
        : t("待保存", "Unsaved")
      : status.kind === "pending" || status.kind === "saved"
        ? t("保存中…", "Saving…")
        : status.kind === "error"
          ? t("保存异常", "Save error")
          : t("载入中", "Loading");
  const fullSaveDetail = [
    isSavedClean
      ? t("简历已保存", "Resume saved")
      : status.kind === "draft"
        ? status.draftSavedAt
          ? t("草稿已保护 · 完整简历待保存", "Draft protected · Resume save pending")
          : t("完整简历待保存", "Resume save pending")
        : status.kind === "pending" || status.kind === "saved"
          ? t("等待保存", "Save pending")
          : status.kind === "error"
            ? t("保存需要处理", "Save needs attention")
            : t("正在载入", "Loading"),
    status.historyError ? t("历史备份需处理", "History backup needs attention") : "",
    autoSaveSettings.enabled ? t("自动保存开", "Autosave on") : t("自动保存关", "Autosave off"),
    status.message ?? "",
    status.historyError ?? "",
  ].filter(Boolean).join(" · ");
  const saveTone: "saved" | "draft" | "pending" | "error" = status.kind === "error" || status.historyError
    ? "error"
    : isSavedClean
      ? "saved"
      : status.kind === "draft"
        ? "draft"
        : "pending";

  useEffect(() => {
    if (!isMenuOpen && !toolsOpen) return;
    const close = (event: PointerEvent) => {
      if (isMenuOpen && !menuRef.current?.contains(event.target as Node)) setIsMenuOpen(false);
      if (toolsOpen && !toolsRef.current?.contains(event.target as Node)) setToolsOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (isMenuOpen) {
          setIsMenuOpen(false);
          menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
        }
        if (toolsOpen) {
          setToolsOpen(false);
          toolsRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
        }
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [isMenuOpen, toolsOpen, setIsMenuOpen]);

  return (
    <div className="studio-document-bar no-print">
      <div className="document-heading">
        <div className="document-title-row">
          <div className="resume-view-picker">
            <SelectMenu
              appearance="title"
              ariaLabel={t("切换简历", "Switch resume")}
              value={activeResume.id}
              options={doc.resumeViews.map(view => ({
                value: view.id,
                label: view.name === "Default" ? t("我的简历", "My resume") : view.name,
              }))}
              onChange={onSelectResumeView}
            />
          </div>
          {returnView && (
            <Button variant="ghost" size="xs" onClick={() => onSelectResumeView(returnView.id)}>
              <ArrowLeft size={14} aria-hidden="true" />
              {sourceResume ? t("返回原稿", "Back to source resume") : t("切回通用版", "General resume")}
            </Button>
          )}
          <div data-onboarding="save">
            <AutoSaveControls
              settings={autoSaveSettings}
              onChange={setAutoSaveSettings}
              onSave={onFlush}
              saving={status.kind === "pending"}
              preferenceError={autoSavePreferenceError ?? undefined}
              compactTitle={fullSaveDetail}
              compactStatus={
                <span
                  className={`save-indicator save-indicator-chip ${status.kind}`}
                  data-tone={saveTone}
                  title={fullSaveDetail}
                  role="status"
                  aria-live="polite"
                >
                  <span className="save-status-dot" aria-hidden="true" />
                  <span>{compactSaveLabel}</span>
                </span>
              }
              statusDetail={<DocumentSaveStatus status={status} autoSaveEnabled={autoSaveSettings.enabled} />}
            />
          </div>
          {hasSampleContent && (
            <span className="document-badge">{t("含示例内容", "Includes samples")}</span>
          )}
          {!activeResume.targetJdId && !activeResume.careerTaskReceipt && (
            <Button
              variant={hasSampleContent ? "tinted" : "secondary"}
              size="sm"
              className="studio-import-btn"
              aria-haspopup="dialog"
              title={t("选择文件或粘贴简历文本，核对后再替换", "Choose a file or paste your resume. Review before replacing.")}
              onClick={event => openImport(event.currentTarget)}
            >
              <Upload size={14} aria-hidden="true" />
              {t("导入简历", "Import resume")}
            </Button>
          )}
        </div>
      </div>

      <div className="document-actions">
        <IssuesPanel
          compact
          issues={issues}
          factBase={visibleFacts}
          onNavigate={onNavigateToIssue}
          activeIssue={issueNavigation?.issue}
          onConfirmMetric={onConfirmMetric}
          onConfirmAllMetrics={onConfirmAllMetrics}
        />

        <SegmentedControl
          value={activeResume.locale}
          options={[
            { value: "zh", label: "中文" },
            { value: "en", label: "EN" },
          ]}
          onChange={onSetResumeLocale}
          ariaLabel={t("简历输出语言", "Resume output language")}
          title={t("只影响这份简历的预览与导出，不改变界面语言", "Only changes this resume’s preview and exports, independently of the interface language")}
        />

        <Button
          variant={atsEnActive ? "tinted" : "secondary"}
          size="sm"
          className="studio-ats-preset-btn"
          aria-pressed={atsEnActive}
          data-preset-toggle="ats-en"
          title={atsEnActive
            ? t("关闭外企 ATS 英文版并恢复原语言、模板与照片设置", "Turn off English ATS preset and restore previous language, template, and photo visibility")
            : t("一键切换：英文输出、极简单栏模板、隐藏照片", "One-click preset: English output, single-column ATS template, no photo")}
          onClick={() => onUpdateResume(toggleAtsEnglishPreset(activeResume))}
        >
          <Globe size={13} aria-hidden="true" />
          {t("外企 ATS 英文版", "EN ATS")}
        </Button>

        <Button
          variant="tinted"
          size="sm"
          className="studio-discover-btn"
          aria-haspopup="dialog"
          title={t("用当前简历的岗位方向、技能和城市搜索招聘官网", "Search employer sites using the role, skills and city in this resume")}
          onClick={onOpenResumeDiscovery}
        >
          <Search size={14} aria-hidden="true" />
          {t("按简历找岗位", "Find jobs with this resume")}
        </Button>

        <div className="document-menu" ref={toolsRef}>
          <Button
            variant="secondary"
            size="sm"
            aria-label={t("AI 与资产工具", "AI & career tools")}
            aria-expanded={toolsOpen}
            onClick={() => setToolsOpen(open => !open)}
          >
            <Sparkles size={13} />
            {t("工具箱", "Tools")}
            <ChevronDown size={12} className="document-menu-chevron" aria-hidden="true" />
          </Button>
          {toolsPresence.mounted && (
            <div
              className="document-dropdown"
              data-state={toolsPresence.phase}
              aria-hidden={toolsPresence.phase === "closing" ? "true" : undefined}
              onAnimationEnd={toolsPresence.onAnimationEnd}
              role="menu"
              aria-label={t("AI 与资产工具", "AI & career tools")}
            >
              <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onOpenJobSearch(); }}>
                <MessageSquare size={14} />
                {t("对话寻岗与排序", "Conversational job search")}
              </button>
              <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onOpenBackgroundWatch(); }}>
                <Radar size={14} />
                {t("后台定时寻岗", "Background job watch")}
              </button>
              <hr />
              <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onOpenInventory(); }}>
                <BookOpenCheck size={14} />
                {t("盘点履历与近期变化", "Career inventory")}
              </button>
              <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onOpenTranslation(); }}>
                <Languages size={14} />
                {t("生成英文版并逐段审阅", "Generate English edition")}
              </button>
              <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onOpenSkillAtlas(); }}>
                <Compass size={14} />
                {t("个人能力与证据图谱", "Skill & evidence atlas")}
              </button>
              <button type="button" role="menuitem" onClick={() => { setToolsOpen(false); onOpenAtsDiagnostics(); }}>
                <FileSearch size={14} />
                {t("ATS 纯文本体检（零模型）", "ATS plain-text check")}
              </button>
            </div>
          )}
        </div>

        <Button
          variant="ghost"
          size="sm"
          className="studio-focus-button"
          aria-pressed={focused}
          aria-label={focused ? t("退出专注", "Exit focus") : t("专注", "Focus")}
          title={focused ? t("退出专注", "Exit focus") : t("专注", "Focus")}
          onClick={() => setFocused(value => !value)}
        >
          <Maximize2 size={13} />
          <span className="studio-focus-label">{focused ? t("退出专注", "Exit focus") : t("专注", "Focus")}</span>
        </Button>

        {!autoSaveSettings.enabled && (
          <Button variant="ghost" size="sm" disabled={status.kind === "pending"} onClick={onFlush}>
            <Check size={14} />
            {t("立即保存", "Save now")}
          </Button>
        )}

        <div className="document-menu" ref={menuRef}>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            ref={moreButtonRef}
            aria-label={t("更多简历操作", "More resume actions")}
            aria-expanded={isMenuOpen}
            onClick={() => setIsMenuOpen(!isMenuOpen)}
          >
            <MoreHorizontal size={16} />
          </Button>
          {menuPresence.mounted && (
            <div
              className="document-dropdown"
              data-state={menuPresence.phase}
              aria-hidden={menuPresence.phase === "closing" ? "true" : undefined}
              onAnimationEnd={menuPresence.onAnimationEnd}
              role="menu"
              aria-label={t("更多简历操作", "More resume actions")}
            >
              <label className="document-rename">
                {t("简历名称", "Resume name")}
                <input
                  aria-label={t("简历名称", "Resume name")}
                  value={activeResume.name === "Default" ? t("我的简历", "My resume") : activeResume.name}
                  onChange={event => onUpdateResume({ ...activeResume, name: event.target.value })}
                />
              </label>
              <button type="button" role="menuitem" onClick={() => { onEditDocument(addResumeView(doc)); setIsMenuOpen(false); }}>
                <FileText size={14} />
                {t("新建简历", "New resume")}
              </button>
              <button type="button" role="menuitem" onClick={() => { onEditDocument(duplicateResumeView(doc, activeResume.id)); setIsMenuOpen(false); }}>
                <FileText size={14} />
                {t("复制当前简历", "Duplicate resume")}
              </button>
              <button type="button" role="menuitem" onClick={() => { onOpenHistory(); setIsMenuOpen(false); }}>
                <GitBranch size={14} />
                {t("历史版本", "Version history")}
              </button>
              <Suspense fallback={null}>
                <LazyAgentTopBarStatus
                  config={llmConfig}
                  active={false}
                  onNavigateToAgent={() => { onSetPage("agent"); setIsMenuOpen(false); }}
                  onOpenAiConfig={() => { openSystemSettings("connections"); setIsMenuOpen(false); }}
                />
              </Suspense>
              <button type="button" role="menuitem" aria-haspopup="dialog" onClick={() => openImport(moreButtonRef.current)}>
                <Upload size={14} />
                {t("导入简历", "Import resume")}
              </button>
              <button type="button" role="menuitem" onClick={() => { onRefreshJobRecommendations(); setIsMenuOpen(false); }}>
                <Sparkles size={14} />
                {t("寻找匹配岗位", "Find matching roles")}
              </button>
              <hr />
              <button type="button" role="menuitem" onClick={onExportBackup}>
                <Download size={14} />
                {t("下载 JSON 备份", "Download JSON backup")}
              </button>
              <button type="button" role="menuitem" onClick={onExportJsonResume}>
                <Download size={14} />
                {t("导出 JSON Resume", "Export JSON Resume")}
              </button>
              <button type="button" role="menuitem" onClick={onExportInteractivePortfolio}>
                <Globe size={14} />
                {t("导出交互式职业主页 (.html)", "Export Interactive Portfolio (.html)")}
              </button>
              <button type="button" role="menuitem" onClick={onTriggerRestoreFile}>
                <RotateCcw size={14} />
                {t("从备份 / JSON Resume 恢复", "Restore backup / JSON Resume")}
              </button>
              <hr />
              <span className="document-danger-label">{t("谨慎操作", "Use with care")}</span>
              <button type="button" role="menuitem" className="document-danger-action" disabled={doc.resumeViews.length <= 1} onClick={() => onDeleteResumeView(activeResume.id)}>
                {t("删除当前简历版本", "Delete current resume")}
              </button>
              <button type="button" role="menuitem" className="document-danger-action" onClick={onResetDemo}>
                <RotateCcw size={14} />
                {t("恢复演示简历", "Reset demo resume")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
