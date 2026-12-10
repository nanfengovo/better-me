import { lazy, startTransition, StrictMode, Suspense, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { RecoverableModule, WorkspaceErrorBoundary } from "./components/atlas/RecoverableModule";
import { classifyModuleError, clearRecoveryQueryParam, tryAutoRecoverStaleChunk } from "./components/atlas/module-recovery";
import { IdentityGate } from "./components/IdentityGate";
import { RecoverySpaceGate } from "./components/RecoveryArchives";
import { ConfirmationProvider } from "./components/ConfirmationDialog";
import { StudioBootShell } from "./app-shell/StudioBootShell";
import { getResolvedFirstRunGuide, isFirstRunGuidePending, loadFirstRunGuide } from "./lib/first-run-guide-loader";
import { installPerfMonitor } from "./lib/perf-monitor";
import { initializePerfRemediation } from "./lib/perf-remediation";
import { initializeUiAppearance, UiPreferencesProvider, useUiPreferences } from "./lib/ui-preferences";
import "./index.css";
import "./studio.css";
import "./components/confirmation.css";
import "./theme.css";
import "./components/workspace-ui.css";
import "./atelier.css";
import "./themes/workspace-theme.css";
import "./components/responsive-workspace.css";
import "./components/studio-workbench.css";
import "./components/studio-materials.css";
import "./components/scroll-perf.css";
import "./design-system/tokens.css";
import "./design-system/primitives.css";
import "./styles/global-mobile.css";

let resolvedAppComponent: typeof import("./App").App | null = null;
let pendingAppImport: Promise<{ default: typeof import("./App").App }> | null = null;
const loadApp = () => {
  if (!pendingAppImport) {
    pendingAppImport = import("./App")
      .then(module => {
        resolvedAppComponent = module.App;
        return { default: module.App };
      })
      .catch(error => {
        pendingAppImport = null;
        throw error;
      });
  }
  return pendingAppImport;
};
const PublicLanding = lazy(() => import("./components/PublicLanding").then(m => ({ default: m.PublicLanding })));
const AtsDiagnosticTool = lazy(() => import("./components/AtsDiagnosticTool").then(m => ({ default: m.AtsDiagnosticTool })));

type PublicView = "landing" | "ats" | null;

function readPublicViewFromLocation(): PublicView {
  try {
    const view = new URLSearchParams(window.location.search).get("view");
    if (view === "landing" || view === "ats") return view;
  } catch {
    /* Ignore invalid URL contexts. */
  }
  return null;
}

function updateUrlPublicView(next: PublicView) {
  try {
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("view", next);
    else url.searchParams.delete("view");
    window.history.pushState({}, "", url.toString());
  } catch {
    /* Ignore restricted history environments. */
  }
}

function PublicSurfaceRouter({ children }: { children: ReactNode }) {
  const { t } = useUiPreferences();
  const [publicView, setPublicView] = useState<PublicView>(() => readPublicViewFromLocation());

  useEffect(() => {
    const onPopState = () => setPublicView(readPublicViewFromLocation());
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<PublicView>).detail ?? null;
      updateUrlPublicView(detail);
      setPublicView(detail);
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("betterme:open-public-view", onCustom);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("betterme:open-public-view", onCustom);
    };
  }, []);

  function navigateTo(next: PublicView) {
    updateUrlPublicView(next);
    setPublicView(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  if (publicView === "landing") {
    return (
      <Suspense fallback={<div className="studio-loading">{t("正在加载产品主页…", "Loading landing page…")}</div>}>
        <PublicLanding
          onEnterStudio={() => navigateTo(null)}
          onOpenStandaloneAts={() => navigateTo("ats")}
        />
      </Suspense>
    );
  }

  if (publicView === "ats") {
    return (
      <Suspense fallback={<div className="studio-loading">{t("正在加载 ATS 诊断工具…", "Loading ATS diagnostics…")}</div>}>
        <AtsDiagnosticTool standalone onOpenStudio={() => navigateTo(null)} />
      </Suspense>
    );
  }

  return <>{children}</>;
}

const LazyEarlyFirstRunGuide = lazy(loadFirstRunGuide);
const renderEmptyGuideTrigger = () => null;
const noopPrepare = () => {};

function shouldMountEarlyFirstRunGuide(): boolean {
  if (readPublicViewFromLocation() !== null || !isFirstRunGuidePending()) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has("recovery") || params.has("recoverySession")) return false;
    const ws = params.get("workspace")?.trim().toLowerCase();
    return !ws || ws === "resume";
  } catch {
    return false;
  }
}

function EarlyFirstRunTour() {
  const [enabled] = useState(shouldMountEarlyFirstRunGuide);
  if (!enabled) return null;
  const EagerGuide = getResolvedFirstRunGuide();
  if (EagerGuide) {
    return <EagerGuide eligible onPrepare={noopPrepare} renderTrigger={renderEmptyGuideTrigger} />;
  }
  return (
    <Suspense fallback={null}>
      <LazyEarlyFirstRunGuide eligible onPrepare={noopPrepare} renderTrigger={renderEmptyGuideTrigger} />
    </Suspense>
  );
}

function App() {
  const { t } = useUiPreferences();
  const [earlyTour] = useState(shouldMountEarlyFirstRunGuide);
  const [appReady, setAppReady] = useState(() => !earlyTour);
  const [appLoaded, setAppLoaded] = useState(() => resolvedAppComponent !== null);
  const [appLoadFailed, setAppLoadFailed] = useState(false);

  useEffect(() => {
    if (appReady) return;
    const prefetchTimer = window.setTimeout(() => {
      void loadApp()
        .then(() => {
          startTransition(() => setAppLoaded(true));
        })
        .catch(() => {
          /* RecoverableModule handles load retries on mount. */
        });
    }, 90);
    const mountTimer = window.setTimeout(() => {
      startTransition(() => setAppReady(true));
    }, 170);
    return () => {
      window.clearTimeout(prefetchTimer);
      window.clearTimeout(mountTimer);
    };
  }, [appReady]);

  useEffect(() => {
    if (!appReady || resolvedAppComponent !== null || appLoadFailed) return;
    let active = true;
    void loadApp()
      .then(() => {
        if (active) startTransition(() => setAppLoaded(true));
      })
      .catch((error) => {
        if (classifyModuleError(error) === "stale_chunk" && tryAutoRecoverStaleChunk()) {
          return;
        }
        if (active) setAppLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [appReady, appLoadFailed]);

  const loadingHint = t(
    "正在准备工作区资源，已保存的资料不会改变。",
    "Preparing workspace resources. Saved data will not change.",
  );
  const ResolvedApp = appLoaded ? resolvedAppComponent : null;

  return (
    <>
      {earlyTour && <EarlyFirstRunTour />}
      {!appReady ? (
        <StudioBootShell hint={loadingHint} />
      ) : ResolvedApp ? (
        <WorkspaceErrorBoundary
          label={t("工作区", "Workspace")}
          fullViewport
          autoReloadOnStaleChunk
        >
          <ResolvedApp />
        </WorkspaceErrorBoundary>
      ) : appLoadFailed ? (
        <RecoverableModule
          load={loadApp}
          componentProps={{}}
          label={t("工作区", "Workspace")}
          loadingHint={loadingHint}
          fullViewport
          autoReloadOnStaleChunk
        />
      ) : (
        <StudioBootShell hint={loadingHint} />
      )}
    </>
  );
}

installPerfMonitor();
initializePerfRemediation();
clearRecoveryQueryParam();
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    if (tryAutoRecoverStaleChunk()) {
      event.preventDefault();
    }
  });
}
const uiPreferences = initializeUiAppearance();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <UiPreferencesProvider initialPreferences={uiPreferences}>
      <PublicSurfaceRouter>
        <IdentityGate>
          <RecoverySpaceGate>
            <ConfirmationProvider>
              <App />
            </ConfirmationProvider>
          </RecoverySpaceGate>
        </IdentityGate>
      </PublicSurfaceRouter>
    </UiPreferencesProvider>
  </StrictMode>,
);

if (typeof window !== "undefined") {
  const schedulePreload = () => {
    if (shouldMountEarlyFirstRunGuide()) {
      void loadFirstRunGuide().catch(() => {
        /* Optional early tour preload; AccountControlsSlot remains available. */
      });
      return;
    }
    if (readPublicViewFromLocation() !== null) return;
    if (document.querySelector(".identity-screen")) {
      const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof idle === "function") {
        idle(() => {
          void loadApp().catch(() => {});
        }, { timeout: 1_500 });
      } else {
        window.setTimeout(() => {
          void loadApp().catch(() => {});
        }, 800);
      }
    } else {
      void loadApp().catch(() => {
        /* Deferred recovery handled by App boundary after authentication. */
      });
    }
  };
  if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(schedulePreload);
    });
  } else {
    window.setTimeout(schedulePreload, 0);
  }
}
