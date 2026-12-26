import { lazy, memo, Suspense, useCallback, useEffect, useState, type ComponentProps, type RefObject } from "react";
import { ShieldCheck } from "lucide-react";
import { privateStorage as localStorage } from "../lib/identity";
import { openSystemSettings } from "../lib/settings-navigation";
import { getResolvedFirstRunGuide, isFirstRunGuidePending, loadFirstRunGuide } from "../lib/first-run-guide-loader";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { useAgentSidebar } from "../components/AgentSidebar";
import { WorkspacePreferences } from "../components/WorkspacePreferences";
import { WorkspaceMenu } from "../components/WorkspaceMenu";
import { downloadJson } from "../lib/use-resume-document-controller";
import { loadGlobalWorkspaceOverlays } from "./workspace-preload";
import type { useDocumentPersistence } from "../lib/useDocumentPersistence";
import type { WorkspacePage } from "../lib/workspace-navigation";

const GlobalWorkspaceOverlays = lazy(loadGlobalWorkspaceOverlays);
const LazyNetworkSettingsModal = lazy(() => import("../components/NetworkSettingsModal").then(module => ({ default: module.NetworkSettingsModal })));
const FirstRunGuide = lazy(loadFirstRunGuide);
const UnifiedCareerTaskSurface = lazy(() => import("../components/UnifiedCareerTaskSurface").then(module => ({ default: module.UnifiedCareerTaskSurface })));

export function NetworkSettingsModal({ isOpen, onClose, llmConfig }: import("../components/NetworkSettingsModal").NetworkSettingsModalProps) {
  if (!isOpen) return null;
  return <Suspense fallback={null}><LazyNetworkSettingsModal isOpen={isOpen} onClose={onClose} llmConfig={llmConfig} /></Suspense>;
}

function hasSavedActiveCareerTask(workspaceKey: string): boolean {
  try { return Boolean(localStorage.getItem(`career-task.v1:${encodeURIComponent(workspaceKey)}`)); } catch { return false; }
}

export function DeferredCareerTaskSurface(props: ComponentProps<typeof UnifiedCareerTaskSurface>) {
  const sidebar = useAgentSidebar();
  const activeNow = Boolean(sidebar?.open || sidebar?.taskRequest);
  const [mounted, setMounted] = useState(() => hasSavedActiveCareerTask(props.workspaceKey));
  if (activeNow && !mounted) setMounted(true);
  if (!mounted && !activeNow) return null;
  return <Suspense fallback={null}><UnifiedCareerTaskSurface {...props} /></Suspense>;
}

const FrozenGlobalOverlays = memo(
  function FrozenGlobalOverlays({ overlayProps }: { activeNow: boolean; overlayProps: ComponentProps<typeof GlobalWorkspaceOverlays> }) {
    return <GlobalWorkspaceOverlays {...overlayProps} />;
  },
  (prev, next) => !prev.activeNow && !next.activeNow,
);

export function DeferredWorkspaceOverlays({ hasOpenOverlay, overlayProps }: { hasOpenOverlay: boolean; overlayProps: ComponentProps<typeof GlobalWorkspaceOverlays> }) {
  const sidebar = useAgentSidebar();
  const { snapshot } = useBetterMeAgent();
  // The tools tab hosts companion controls even if the sidebar has never opened.
  const activeNow = Boolean(hasOpenOverlay || sidebar?.open || sidebar?.toolsSettingsActive || snapshot?.centerOpen);
  const [mounted, setMounted] = useState(false);
  if (activeNow && !mounted) setMounted(true);
  useEffect(() => {
    if (mounted) return;
    const onOpenCompanion = () => { setMounted(true); sidebar?.show("conversation", "companion"); };
    window.addEventListener("betterme:open-companion", onOpenCompanion);
    return () => window.removeEventListener("betterme:open-companion", onOpenCompanion);
  }, [mounted, sidebar]);
  if (!mounted && !activeNow) return null;
  return <Suspense fallback={null}><FrozenGlobalOverlays activeNow={activeNow} overlayProps={overlayProps} /></Suspense>;
}

export const AccountControlsSlot = memo(function AccountControlsSlot({ avatarInitial, eligible, onPrepare }: { avatarInitial: string; eligible: boolean; onPrepare: () => void }) {
  const [guideReady, setGuideReady] = useState(() => Boolean(getResolvedFirstRunGuide()) || isFirstRunGuidePending());
  const EagerGuide = getResolvedFirstRunGuide();
  const handleAiConfig = useCallback(() => openSystemSettings("connections"), []);
  const renderTrigger = useCallback(
    (start: () => void) => <WorkspaceMenu initial={avatarInitial} onGuide={start} onAiConfig={handleAiConfig} />,
    [avatarInitial, handleAiConfig],
  );
  if (EagerGuide) return <EagerGuide eligible={eligible} onPrepare={onPrepare} renderTrigger={renderTrigger} />;
  if (!guideReady) {
    return (
      <div
        onPointerEnter={() => { void loadFirstRunGuide().catch(() => {}); setGuideReady(true); }}
        onFocusCapture={() => { void loadFirstRunGuide().catch(() => {}); setGuideReady(true); }}
      >
        <WorkspaceMenu initial={avatarInitial} onGuide={() => setGuideReady(true)} onAiConfig={handleAiConfig} />
      </div>
    );
  }
  return (
    <Suspense fallback={<WorkspaceMenu initial={avatarInitial} onGuide={() => {}} onAiConfig={handleAiConfig} />}>
      <FirstRunGuide eligible={eligible} onPrepare={onPrepare} renderTrigger={renderTrigger} />
    </Suspense>
  );
});

export interface AppRecoveryScreenProps {
  t: (zh: string, en: string) => string;
  loadError: string;
  actionError?: string;
  rawOfficialRecovery?: string;
  rawDraftRecovery?: string;
  rawPreviousDraftRecovery?: string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileSelected: ComponentProps<"input">["onChange"];
  onResetDemo: () => Promise<void>;
}

export function AppRecoveryScreen({
  t,
  loadError,
  actionError,
  rawOfficialRecovery,
  rawDraftRecovery,
  rawPreviousDraftRecovery,
  fileInputRef,
  onFileSelected,
  onResetDemo,
}: AppRecoveryScreenProps) {
  const hasRecoveryBytes = [rawOfficialRecovery, rawDraftRecovery, rawPreviousDraftRecovery].some(raw => raw !== undefined);
  return (
    <div className="recovery-screen">
      <WorkspacePreferences />
      <div className="recovery-card">
        <ShieldCheck size={28} />
        <h1>{t("先保护好你的简历", "Protect your resume first")}</h1>
        <p role="alert">{loadError}</p>
        <p>
          {hasRecoveryBytes
            ? t("可以下载此工作区的原始记录，或从有效备份恢复。", "Download the original records from this workspace or restore a valid backup.")
            : t("此工作区暂未读到可下载的原始数据。可以从有效备份恢复。", "No original data is available to download from this workspace. You can restore a valid backup.")}
        </p>
        <input type="file" ref={fileInputRef} accept=".json" onChange={onFileSelected} className="hidden" />
        <div className="flex flex-wrap gap-3">
          {rawOfficialRecovery !== undefined && (
            <button className="studio-button" onClick={() => downloadJson(rawOfficialRecovery, "better-me-backup-recovery.json")}>
              {t("下载原始数据", "Download original data")}
            </button>
          )}
          {rawDraftRecovery !== undefined && (
            <button className="studio-button" onClick={() => downloadJson(rawDraftRecovery, "better-me-draft-recovery.json")}>
              {t("下载原始草稿", "Download original draft")}
            </button>
          )}
          {rawPreviousDraftRecovery !== undefined && (
            <button className="studio-button" onClick={() => downloadJson(rawPreviousDraftRecovery, "better-me-draft-before-switch.json")}>
              {t("下载切换前草稿", "Download pre-switch draft")}
            </button>
          )}
          <button className="studio-button primary" onClick={() => fileInputRef.current?.click()}>{t("恢复 JSON 备份", "Restore a JSON backup")}</button>
          <button className="studio-button" onClick={() => void onResetDemo()}>{t("恢复演示", "Reset demo")}</button>
        </div>
        {actionError && <p role="alert">{actionError}</p>}
      </div>
    </div>
  );
}

export interface AppStatusFooterProps {
  t: (zh: string, en: string) => string;
  page: WorkspacePage;
  undoFeedback: string | null;
  autoSaveSettings: ReturnType<typeof useDocumentPersistence>["autoSaveSettings"];
  saveShortcutLabel: string;
  cmdShortcutLabel: string;
}

export function AppStatusFooter({
  t,
  page,
  undoFeedback,
  autoSaveSettings,
  saveShortcutLabel,
  cmdShortcutLabel,
}: AppStatusFooterProps) {
  const autoSaveDescription = !autoSaveSettings.enabled
    ? t("自动保存已关闭", "Autosave is off")
    : autoSaveSettings.trigger === "enter"
      ? t("按回车保存", "Press Enter to save")
      : autoSaveSettings.trigger === "blur"
        ? t("离开编辑项时保存", "Save when leaving a field")
        : t(
            `停止输入 ${autoSaveSettings.delayMs / 1000} 秒后保存`,
            `Save after ${autoSaveSettings.delayMs / 1000} seconds of inactivity`,
          );

  const storageLabel = t("本地优先存储", "Local-first storage");
  const hint = page === "resume"
          ? t(
              `${autoSaveDescription} · ${saveShortcutLabel} 保存 · ${cmdShortcutLabel} 命令面板`,
              `${autoSaveDescription} · ${saveShortcutLabel} save · ${cmdShortcutLabel} commands`,
            )
          : page === "home"
            ? t(
                `今日与目标中枢 · 零自动模型消耗 · ${cmdShortcutLabel} 命令面板`,
                `Continuity Home · Zero auto LLM · ${cmdShortcutLabel} commands`,
              )
            : page === "growth"
              ? t(
                  `靶向练习与隔时复测工坊 · ${cmdShortcutLabel} 命令面板`,
                  `Growth & Retest Studio · ${cmdShortcutLabel} commands`,
                )
              : page === "opportunities"
                ? t(
                    `变更需点击保存 · ${cmdShortcutLabel} 命令面板`,
                    `Save to apply changes · ${cmdShortcutLabel} commands`,
                  )
                : page === "atlas"
                  ? t(
                      `实时索引与地图同步 · ${cmdShortcutLabel} 命令面板`,
                      `Map & index synced · ${cmdShortcutLabel} commands`,
                    )
                  : page === "agent"
                    ? t(
                        `AI 职业顾问工作台 · ${cmdShortcutLabel} 命令面板`,
                        `AI Career Workspace · ${cmdShortcutLabel} commands`,
                      )
                    : page === "autopilot"
                      ? t(
                          `投递自动化工作台 · ${cmdShortcutLabel} 命令面板`,
                          `Autopilot Studio · ${cmdShortcutLabel} commands`,
                        )
                      : t(
                          `知识与取证中心 · ${cmdShortcutLabel} 命令面板`,
                          `Knowledge & Evidence Hub · ${cmdShortcutLabel} commands`,
                        );
  const storageTitle = undoFeedback ? `${storageLabel} · ${undoFeedback}` : storageLabel;
  return (
    <footer className="studio-footer no-print">
      <span className="studio-footer-status" title={`${storageTitle} · ${hint}`}>
        <ShieldCheck size={12} aria-hidden="true" />
        <span className="studio-footer-copy">{storageLabel}{undoFeedback && <span className="bm-undo-feedback"> · {undoFeedback}</span>}</span>
      </span>
      <span className="studio-footer-hint" title={hint}>
        <span className="studio-footer-copy">{hint}</span>
      </span>
    </footer>
  );
}
