import type { PhoneResumeStack } from "../../lib/phone-resume-stack";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Sparkles } from "lucide-react";
import { useAgentSidebar } from "../agent-sidebar-context";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import type {
  InstalledMicroApp,
  projectOffersFromOpportunityLibrary,
  projectStarCardsFromFactBase,
} from "../../lib/micro-app-registry";
import type { SandboxedAppDecisionEvent } from "../SandboxedAppHost";
import {
  loadDesktopSettings,
  loadIPhoneMirrorWindow,
  loadSandboxedAppHost,
  loadWindowedLaunchpad,
  preloadDesktopTarget,
} from "../../app-shell/workspace-preload";
import { useDesktopWindowModule } from "../../app-shell/useDesktopWindowModule";
import type { DesktopPage } from "./desktop-app-registry";
import { DesktopWindow, type SnapMode } from "./DesktopWindow";
import { DesktopStageRail, StageWindowMiniPreview } from "./DesktopStageRail";
import type { StageSwapGhostState } from "./DesktopShell-stage-flip";

const DesktopWidgetLayer = lazy(() => import("./DesktopWidgetLayer").then((m) => ({ default: m.DesktopWidgetLayer })));
const IPhoneMirrorWindow = lazy(loadIPhoneMirrorWindow);
const WindowedLaunchpad = lazy(loadWindowedLaunchpad);
const StarPrompterHudOverlay = lazy(() =>
  import("../StarPrompterHudOverlay").then((m) => ({ default: m.StarPrompterHudOverlay })),
);
const MemoStageRail = memo(DesktopStageRail);

function LoadingWindowContent({ label, failed, onRetry, t }: {
  label: string;
  failed: boolean;
  onRetry: () => void;
  t: (zh: string, en: string) => string;
}) {
  return (
    <div className="studio-loading">
      <span role="status">{failed ? t("无法加载窗口内容", "Window content could not load") : label}</span>
      {failed && <button className="os-toolbar-icon-btn" type="button" onClick={onRetry}>{t("重试", "Retry")}</button>}
    </div>
  );
}

export function DesktopShellStage({
  page,
  titles,
  theme,
  resumeTab,
  onContent,
  onDesign,
  onAiConfig,
  onNetwork,
  accountControls,
  children,
  desktopTelemetry,
  phoneResumeStack,
  stageRailOpen,
  recentPages,
  swapGhost,
  setSwapGhost,
  mainHidden,
  cloakedTarget,
  settledTarget,
  minimizeMain,
  setWindowSnapMode,
  setWindowFloating,
  settingsOpen,
  settingsMounted,
  settingsRequest,
  closeSettings,
  openSettings,
  navigate,
  desktopWidgetsVisible,
  desktopWidgetsMounted,
  desktopWidgetsPinTop,
  widgetResetToken,
  toggleDesktopWidgetsPinTop,
  activeMicroApp,
  microAppForeground,
  setActiveMicroApp,
  onMicroAppSnap,
  availableOffers,
  availableStarCards,
  handleMicroAppDecision,
  starHudOpen,
  iphoneMirrorOpen,
  iphoneMirrorMounted,
  iphoneRemoteControl,
  setIphoneMirrorOpen,
  setIphoneRemoteControl,
  minimizeIphoneMirror,
  windowedLaunchpadOpen,
  windowedLaunchpadMounted,
  setWindowedLaunchpadOpen,
  t,
}: {
  page: DesktopPage;
  titles: Record<DesktopPage, string>;
  theme: "light" | "dark";
  resumeTab: "content" | "design";
  onContent?: () => void;
  onDesign: () => void;
  onAiConfig: () => void;
  onNetwork: () => void;
  accountControls?: ReactNode;
  children: ReactNode;
  desktopTelemetry?: DesktopLiveTelemetry;
  phoneResumeStack?: PhoneResumeStack;
  stageRailOpen: boolean;
  recentPages: DesktopPage[];
  swapGhost: StageSwapGhostState | null;
  setSwapGhost: Dispatch<SetStateAction<StageSwapGhostState | null>>;
  mainHidden: boolean;
  cloakedTarget: "main" | "settings" | "iphone" | null;
  settledTarget: "main" | "settings" | "iphone" | null;
  minimizeMain: (options?: { shiftKey?: boolean }) => void;
  setWindowSnapMode: Dispatch<SetStateAction<SnapMode>>;
  setWindowFloating: Dispatch<SetStateAction<boolean>>;
  settingsOpen: boolean;
  settingsMounted: boolean;
  settingsRequest?: { section: string; id: number };
  closeSettings: (options?: { shiftKey?: boolean }) => void;
  openSettings: () => void;
  navigate: (page: DesktopPage, options?: { shiftKey?: boolean }) => void;
  desktopWidgetsVisible: boolean;
  desktopWidgetsMounted: boolean;
  desktopWidgetsPinTop: boolean;
  widgetResetToken: number;
  toggleDesktopWidgetsPinTop: () => void;
  activeMicroApp: InstalledMicroApp | null;
  microAppForeground: boolean;
  setActiveMicroApp: Dispatch<SetStateAction<InstalledMicroApp | null>>;
  onMicroAppSnap: (id: string, mode: SnapMode) => void;
  availableOffers: ReturnType<typeof projectOffersFromOpportunityLibrary>;
  availableStarCards: ReturnType<typeof projectStarCardsFromFactBase>;
  handleMicroAppDecision: (decision: SandboxedAppDecisionEvent) => void;
  starHudOpen: boolean;
  iphoneMirrorOpen: boolean;
  iphoneMirrorMounted: boolean;
  iphoneRemoteControl: boolean;
  setIphoneMirrorOpen: Dispatch<SetStateAction<boolean>>;
  setIphoneRemoteControl: Dispatch<SetStateAction<boolean>>;
  minimizeIphoneMirror: (rect: DOMRect, options?: { element?: HTMLElement | null; shiftKey?: boolean }) => void;
  windowedLaunchpadOpen: boolean;
  windowedLaunchpadMounted: boolean;
  setWindowedLaunchpadOpen: Dispatch<SetStateAction<boolean>>;
  t: (zh: string, en: string) => string;
}) {
  const sidebar = useAgentSidebar();
  const settingsModule = useDesktopWindowModule(settingsOpen, loadDesktopSettings);
  const sandboxModule = useDesktopWindowModule(microAppForeground, loadSandboxedAppHost);
  const DesktopSettings = settingsModule.component;
  const SandboxedAppHost = sandboxModule.component;
  const retainedMicroAppId = useRef<string | null>(null);
  const microAppId = activeMicroApp?.appId ?? null;
  const reportMainSnap = useCallback((mode: SnapMode) => {
    setWindowSnapMode(mode);
    setWindowFloating(mode !== "maximized");
  }, [setWindowSnapMode, setWindowFloating]);
  const reportMicroAppSnap = useCallback((mode: SnapMode) => {
    if (microAppId) onMicroAppSnap(microAppId, mode);
  }, [microAppId, onMicroAppSnap]);
  useEffect(() => {
    if (!microAppId || (SandboxedAppHost && microAppForeground)) {
      retainedMicroAppId.current = microAppId;
    }
  }, [microAppId, microAppForeground, SandboxedAppHost]);
  const pendingSettings = <LoadingWindowContent label={t("正在打开设置…", "Opening settings…")} failed={settingsModule.status === "error"} onRetry={settingsModule.retry} t={t} />;

  return (
    <div className="os-stage">
      {(desktopWidgetsVisible || desktopWidgetsMounted) && (
        <Suspense fallback={null}>
          <DesktopWidgetLayer
            open={desktopWidgetsVisible}
            pinnedTop={desktopWidgetsPinTop}
            resetToken={widgetResetToken}
            telemetry={desktopTelemetry}
            onTogglePinTop={toggleDesktopWidgetsPinTop}
            onNavigate={navigate}
            onAiConfig={onAiConfig}
          />
        </Suspense>
      )}

      <MemoStageRail
        open={Boolean(stageRailOpen)}
        page={page}
        theme={theme}
        telemetry={desktopTelemetry}
        recentPages={recentPages}
        onNavigate={navigate}
      />

      {swapGhost && (
        <div
          key={swapGhost.key}
          aria-hidden="true"
          className="os-stage-swap-ghost no-print"
          style={
            {
              left: `${swapGhost.fromRect.left}px`,
              top: `${swapGhost.fromRect.top}px`,
              width: `${swapGhost.fromRect.width}px`,
              height: `${swapGhost.fromRect.height}px`,
              "--ghost-to-x": `${swapGhost.toDx.toFixed(1)}px`,
              "--ghost-to-y": `${swapGhost.toDy.toFixed(1)}px`,
              "--ghost-scale-x": swapGhost.toScaleX.toFixed(3),
              "--ghost-scale-y": swapGhost.toScaleY.toFixed(3),
            } as CSSProperties
          }
          onAnimationEnd={() => setSwapGhost((cur) => (cur?.key === swapGhost.key ? null : cur))}
        >
          <StageWindowMiniPreview page={swapGhost.page} windowTitle={swapGhost.windowTitle} theme={theme} telemetry={desktopTelemetry} />
        </div>
      )}

      <DesktopWindow
        layoutKey={page}
        title={titles[page]}
        hidden={mainHidden}
        genieCloaked={cloakedTarget === "main"}
        genieSettled={settledTarget === "main"}
        onHide={minimizeMain}
        onSnapModeChange={reportMainSnap}
        actions={
          <>
            {page === "resume" ? (
              <>
                <div className="studio-mode-switch" role="group" aria-label={t("工作室模式", "Studio mode")}>
                  <button type="button" aria-pressed={resumeTab === "content"} aria-controls="content-panel" onClick={() => (onContent ? onContent() : navigate("resume"))}>
                    {t("内容", "Content")}
                  </button>
                  <button type="button" aria-pressed={resumeTab === "design"} aria-controls="design-panel" onPointerEnter={() => preloadDesktopTarget("resume-design")} onPointerDown={() => preloadDesktopTarget("resume-design")} onFocus={() => preloadDesktopTarget("resume-design")} onClick={onDesign}>
                    {t("设计", "Design")}
                  </button>
                </div>
                <button type="button" className="studio-writing-trigger" aria-expanded={sidebar?.open && sidebar.conversation === "writing"} onClick={() => (sidebar?.open && sidebar.conversation === "writing" ? sidebar.hide() : sidebar?.show("conversation", "writing"))}>
                  <Sparkles size={14} />
                  <span>{t("写作助手", "Writing assistant")}</span>
                </button>
              </>
            ) : page === "atlas" || page === "opportunities" ? (
              <div className="os-job-app-switch" role="group" aria-label={t("岗位应用", "Job applications")}>
                <button type="button" aria-pressed={page === "opportunities"} onPointerEnter={() => preloadDesktopTarget("opportunities")} onPointerDown={() => preloadDesktopTarget("opportunities")} onClick={() => navigate("opportunities")}>
                  {t("岗位与投递", "Jobs")}
                </button>
                <button type="button" aria-pressed={page === "atlas"} onPointerEnter={() => preloadDesktopTarget("atlas")} onPointerDown={() => preloadDesktopTarget("atlas")} onClick={() => navigate("atlas")}>
                  {t("地图", "Map")}
                </button>
              </div>
            ) : null}
            {accountControls}
          </>
        }
      >
        {children}
      </DesktopWindow>

      <DesktopWindow
        title={t("系统设置", "System settings")}
        settings
        layoutKey="settings"
        defaultSnap="centered"
        hidden={!settingsOpen}
        genieCloaked={cloakedTarget === "settings"}
        genieSettled={settledTarget === "settings"}
        onHide={closeSettings}
      >
        {DesktopSettings && (settingsOpen || settingsMounted) ? (
          <Suspense fallback={pendingSettings}>
            <DesktopSettings open={settingsOpen} request={settingsRequest} onAiConfig={onAiConfig} onNetwork={onNetwork} />
          </Suspense>
        ) : settingsOpen ? pendingSettings : null}
      </DesktopWindow>

      {activeMicroApp && (
        SandboxedAppHost && (microAppForeground || retainedMicroAppId.current === activeMicroApp.appId) ? (
          <SandboxedAppHost key={activeMicroApp.appId} app={activeMicroApp} visible={microAppForeground} availableOffers={availableOffers} availableStarCards={availableStarCards} onDecision={handleMicroAppDecision} onSnapModeChange={reportMicroAppSnap} onClose={() => setActiveMicroApp(null)} />
        ) : microAppForeground ? (
          <DesktopWindow
            layoutKey={`microapp-${activeMicroApp.appId}`}
            title={`${activeMicroApp.icon} ${t(activeMicroApp.name, activeMicroApp.nameEn)} · ${t("Agent 微应用", "Agent Micro-App")}`}
            defaultSnap="centered"
            onSnapModeChange={reportMicroAppSnap}
            onHide={() => setActiveMicroApp(null)}
          >
            <LoadingWindowContent label={t("正在打开微应用…", "Opening micro-app…")} failed={sandboxModule.status === "error"} onRetry={sandboxModule.retry} t={t} />
          </DesktopWindow>
        ) : null
      )}

      {starHudOpen && (
        <Suspense fallback={null}>
          <StarPrompterHudOverlay fallbackCards={availableStarCards} disableGlobalShortcut />
        </Suspense>
      )}

      {(iphoneMirrorOpen || iphoneMirrorMounted) && (
        <Suspense fallback={null}>
          <IPhoneMirrorWindow
            open={iphoneMirrorOpen}
            genieCloaked={cloakedTarget === "iphone"}
            resumeStack={phoneResumeStack}
            suggestedRole={desktopTelemetry?.targetRole}
            remoteControlActive={iphoneRemoteControl}
            onToggleRemoteControl={() => setIphoneRemoteControl((v) => !v)}
            onSetRemoteControl={setIphoneRemoteControl}
            onClose={() => { setIphoneMirrorOpen(false); setIphoneRemoteControl(false); }}
            onShow={() => setIphoneMirrorOpen(true)}
            onMinimize={minimizeIphoneMirror}
            onNavigate={navigate}
          />
        </Suspense>
      )}

      {(windowedLaunchpadOpen || windowedLaunchpadMounted) && (
        <Suspense fallback={null}>
          <WindowedLaunchpad open={windowedLaunchpadOpen} onClose={() => setWindowedLaunchpadOpen(false)} onNavigate={navigate} onOpenMirror={() => setIphoneMirrorOpen(true)} onOpenSettings={openSettings} />
        </Suspense>
      )}
    </div>
  );
}
