import { Component, lazy, Suspense, useCallback, useState, type ComponentType, type ReactNode } from "react";
import { Check, RefreshCw, Sparkles, WifiOff } from "lucide-react";
import "./module-recovery.css";
import { ProductMark } from "../ProductMark";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import {
  classifyModuleError,
  downloadSafeLocalBackup,
  formatModuleRecoveryReport,
  performCacheBustedNavigation,
  runOneClickWorkspaceRecovery,
  tryAutoRecoverStaleChunk,
  type LocalDataSummary,
  type ModuleErrorKind,
  type RecoveryStepStatus,
} from "./module-recovery";

interface ModuleBoundaryProps {
  children: ReactNode;
  label: string;
  attempt: number;
  retry: () => void;
  reloadPage: () => void;
  onExit?: () => void;
  t: UiTranslator;
  resetRevision?: number;
  fullViewport?: boolean;
  autoReloadOnStaleChunk?: boolean;
  repairSettleMs?: number;
}

interface StepView {
  status: RecoveryStepStatus;
  detail: string;
}

interface ModuleBoundaryState {
  failed: boolean;
  autoSyncing: boolean;
  repairing: boolean;
  steps: [StepView, StepView, StepView];
  error: unknown;
  kind: ModuleErrorKind;
  occurredAt: string;
  diagOpen: boolean;
  copied: boolean;
  toast: string;
}

function initialSteps(t: UiTranslator): [StepView, StepView, StepView] {
  const wait = t("等待", "Pending");
  return [
    { status: "idle", detail: wait },
    { status: "idle", detail: wait },
    { status: "idle", detail: wait },
  ];
}

function recoveryTitle(kind: ModuleErrorKind, label: string, autoSyncing: boolean, t: UiTranslator): string {
  if (autoSyncing) {
    return t(`正在为你同步最新${label}`, `Syncing latest ${label}`);
  }
  if (kind === "stale_chunk") {
    return t(`${label}需要同步更新`, `${label} needs a quick refresh`);
  }
  if (kind === "network") {
    return t(`暂未连接到本地服务`, `Unable to reach the local service`);
  }
  return t(`${label}暂时无法打开`, `${label} could not be opened`);
}

function recoveryDescription(kind: ModuleErrorKind, autoSyncing: boolean, t: UiTranslator): string {
  if (autoSyncing) {
    return t(
      "检测到资源已更新，正在后台自动刷新缓存并恢复刚才的进度，无需手动操作。",
      "Updated assets were detected. Refreshing cache automatically and restoring your session.",
    );
  }
  if (kind === "stale_chunk") {
    return t(
      "应用刚刚完成了更新，点击下方即可自动清理旧缓存并回到刚才的工作进度。",
      "The app was just updated. Run one-click repair below to clear stale cache and resume right where you left off.",
    );
  }
  if (kind === "network") {
    return t(
      "页面资源请求未收到响应，可一键检测并重新进入，或先导出本机资料备份。",
      "Module assets did not respond. Use one-click recovery to reconnect, or export a local backup first.",
    );
  }
  return t(
    "当前视图遇到了临时波动，点击下方即可重置视图状态并恢复刚才的工作进度。",
    "This view hit an unexpected interruption. Run one-click recovery below to reset cleanly and restore your work.",
  );
}

function primaryActionLabel(kind: ModuleErrorKind, repairing: boolean, t: UiTranslator): string {
  if (repairing) return t("正在自动修复并恢复…", "Repairing and restoring…");
  if (kind === "network") return t("一键重连并恢复", "Reconnect & recover");
  return t("一键修复并恢复", "One-click repair & recover");
}

function formatVerifiedSummary(summary: LocalDataSummary, t: UiTranslator): string {
  const total = summary.storageEntries + summary.databaseCount;
  if (total > 0) {
    return t(`已核验 · ${total} 项本地记录完好`, `Verified · ${total} local stores intact`);
  }
  return t("已核验 · 本地存储完好", "Verified · Local storage intact");
}

class ModuleBoundary extends Component<ModuleBoundaryProps, ModuleBoundaryState> {
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private mounted = false;

  state: ModuleBoundaryState = {
    failed: false,
    autoSyncing: false,
    repairing: false,
    steps: initialSteps(this.props.t),
    error: null,
    kind: "runtime",
    occurredAt: "",
    diagOpen: false,
    copied: false,
    toast: "",
  };

  static getDerivedStateFromError(error: unknown): Partial<ModuleBoundaryState> {
    return {
      failed: true,
      autoSyncing: false,
      repairing: false,
      error,
      kind: classifyModuleError(error),
      occurredAt: new Date().toISOString(),
      diagOpen: false,
      copied: false,
      toast: "",
    };
  }

  componentDidMount() {
    this.mounted = true;
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.handleWindowKeyDown);
    }
  }

  componentDidCatch(error: unknown) {
    const kind = classifyModuleError(error);
    if (this.props.autoReloadOnStaleChunk && kind === "stale_chunk") {
      const started = tryAutoRecoverStaleChunk({ reload: this.props.reloadPage });
      if (started) {
        if (this.mounted) this.setState({ autoSyncing: true });
        return;
      }
    }
    if (typeof console !== "undefined" && typeof console.error === "function") {
      console.error(`[RecoverableModule:${this.props.label}]`, error);
    }
  }

  componentDidUpdate(previous: Readonly<ModuleBoundaryProps>) {
    if (this.state.failed && previous.resetRevision !== this.props.resetRevision) {
      this.props.retry();
    }
  }

  componentWillUnmount() {
    this.mounted = false;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this.handleWindowKeyDown);
    }
  }

  private handleWindowKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && this.state.diagOpen) {
      this.setState({ diagOpen: false });
    }
  };

  private showToast = (message: string) => {
    if (!this.mounted) return;
    this.setState({ toast: message });
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      if (this.mounted) this.setState({ toast: "" });
    }, 2600);
  };

  private handleOneClickRepair = () => {
    if (this.state.repairing) return;
    const { t, reloadPage, repairSettleMs } = this.props;
    this.setState({
      repairing: true,
      diagOpen: false,
      toast: "",
      steps: initialSteps(t),
    });

    void runOneClickWorkspaceRecovery({
      settleMs: repairSettleMs,
      onNavigate: reloadPage,
      onStep: (update) => {
        if (!this.mounted) return;
        this.setState((prev) => {
          const next: [StepView, StepView, StepView] = [...prev.steps];
          next[update.index] = { status: update.status, detail: update.detail };
          return { steps: next };
        });
      },
      labels: {
        cleaning: t("清理中", "Cleaning"),
        cleaned: t("已清理", "Cleared"),
        verifying: t("核验中", "Checking"),
        verified: (summary) => formatVerifiedSummary(summary, t),
        reloading: t("同步中", "Syncing"),
        ready: t("已就绪", "Ready"),
      },
    }).catch(() => {
      if (!this.mounted) return;
      this.setState({ repairing: false });
      this.showToast(t("未能自动跳转，请尝试再次点击或先导出本地备份。", "Could not navigate automatically. Try again or export a backup."));
    });
  };

  private handleExportBackup = () => {
    const { t } = this.props;
    const count = downloadSafeLocalBackup();
    this.showToast(
      count > 0
        ? t(`已导出 ${count} 项本地记录备份`, `Exported ${count} local backup entries`)
        : t("已生成本地备份文件", "Exported local backup file"),
    );
  };

  private handleCopyDiagnostics = () => {
    const { t, label, attempt } = this.props;
    const report = formatModuleRecoveryReport({
      label,
      kind: this.state.kind,
      error: this.state.error,
      attempt,
      occurredAt: this.state.occurredAt || undefined,
    });
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(report).catch(() => undefined);
    }
    this.setState({ copied: true });
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => {
      if (this.mounted) this.setState({ copied: false });
    }, 2000);
    this.showToast(t("已复制脱敏排查摘要", "Copied sanitized diagnostics"));
  };

  render() {
    if (!this.state.failed) return this.props.children;
    const { t, label, retry, onExit, fullViewport } = this.props;
    const { kind, autoSyncing, repairing, steps, diagOpen, copied, toast, error, occurredAt } = this.state;
    const Icon = kind === "stale_chunk" || autoSyncing ? RefreshCw : kind === "network" ? WifiOff : Sparkles;
    const showRing = autoSyncing || repairing;
    const stepLabels = [
      t("清理浏览器过期模块缓存", "Clear stale browser asset cache"),
      t("核验本机简历与草稿完整性", "Verify local resume & draft integrity"),
      t("拉取最新工作区并恢复进度", "Fetch fresh workspace and resume"),
    ] as const;

    const diagReport = diagOpen
      ? formatModuleRecoveryReport({
          label,
          kind,
          error,
          attempt: this.props.attempt,
          occurredAt: occurredAt || undefined,
        })
      : "";

    return (
      <section
        className={`atlas-module-state ${fullViewport ? "is-full-viewport" : ""}`}
        role={autoSyncing ? "status" : "alert"}
        aria-live={autoSyncing ? "polite" : "assertive"}
        data-error-kind={kind}
      >
        {fullViewport && (
          <header className="atlas-module-menubar" aria-hidden="true">
            <div className="atlas-module-menubar-brand">
              <ProductMark size={16} />
              <strong>BetterMe</strong>
              <span>{label}</span>
            </div>
            <div className="atlas-module-menubar-status">
              <span className="atlas-module-safe-dot" />
              <span>{t("本机资料已保护", "Local data protected")}</span>
            </div>
          </header>
        )}

        <div className="atlas-module-stage">
          <div className="atlas-module-card">
            <div className="atlas-module-emblem-wrap" aria-hidden="true">
              <span className="atlas-module-emblem">
                <Icon size={21} strokeWidth={1.8} />
              </span>
              {showRing && (
                <svg className="atlas-module-emblem-ring" viewBox="0 0 64 64">
                  <circle cx="32" cy="32" r="29" fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="2" />
                  <path d="M32 3 A29 29 0 0 1 61 32" fill="none" stroke="var(--bm-recovery-emerald)" strokeWidth="2.2" strokeLinecap="round" />
                </svg>
              )}
            </div>

            <div className="atlas-module-copy">
              <h2>{recoveryTitle(kind, label, autoSyncing, t)}</h2>
              <p>{recoveryDescription(kind, autoSyncing, t)}</p>
            </div>

            {(repairing || autoSyncing) && (
              <ol className="atlas-module-steps" aria-label={t("自动修复步骤", "Recovery steps")}>
                {stepLabels.map((stepText, index) => {
                  const step = steps[index as 0 | 1 | 2];
                  return (
                    <li key={stepText} className={`atlas-module-step is-${step.status}`}>
                      <span className="atlas-module-step-indicator" aria-hidden="true">
                        {step.status === "done" && <Check size={10} strokeWidth={3} />}
                      </span>
                      <span className="atlas-module-step-label">{stepText}</span>
                      <span className="atlas-module-step-status">{step.detail}</span>
                    </li>
                  );
                })}
              </ol>
            )}

            {!autoSyncing && (
              <div className="atlas-module-actions">
                <button
                  type="button"
                  className="atlas-module-primary-btn"
                  disabled={repairing}
                  onClick={this.handleOneClickRepair}
                >
                  <RefreshCw size={15} className={repairing ? "is-spinning" : ""} aria-hidden="true" />
                  <span>{primaryActionLabel(kind, repairing, t)}</span>
                </button>

                <div className="atlas-module-links">
                  <button type="button" className="atlas-module-link-btn" disabled={repairing} onClick={retry}>
                    {t("重新加载", "Reload")}
                  </button>
                  <span className="atlas-module-link-sep" aria-hidden="true">·</span>
                  <button type="button" className="atlas-module-link-btn" onClick={this.handleExportBackup}>
                    {t("导出本地备份", "Export backup")}
                  </button>
                  <span className="atlas-module-link-sep" aria-hidden="true">·</span>
                  <button
                    type="button"
                    className="atlas-module-link-btn"
                    aria-haspopup="dialog"
                    onClick={() => this.setState({ diagOpen: true })}
                  >
                    {t("排查信息", "Diagnostics")}
                  </button>
                  {onExit && (
                    <>
                      <span className="atlas-module-link-sep" aria-hidden="true">·</span>
                      <button type="button" className="atlas-module-link-btn" onClick={onExit}>
                        {t("返回机会列表", "Back to opportunities")}
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="atlas-module-footnote">
              <span className="atlas-module-safe-dot is-pulsing" aria-hidden="true" />
              <span>
                {t(
                  "本地简历与草稿均安全保存在本机，不会丢失",
                  "Your resume and drafts stay safely saved on this device",
                )}
              </span>
            </div>

            {toast && (
              <div className="atlas-module-toast" role="status" aria-live="polite">
                {toast}
              </div>
            )}
          </div>

          {diagOpen && (
            <div
              className="atlas-module-diag-overlay"
              role="dialog"
              aria-modal="true"
              aria-label={t("脱敏排查信息", "Sanitized diagnostics")}
              onClick={(event) => {
                if (event.target === event.currentTarget) this.setState({ diagOpen: false });
              }}
            >
              <div className="atlas-module-diag-sheet">
                <div className="atlas-module-diag-header">
                  <div>
                    <strong>{t("脱敏排查信息（仅供定位问题）", "Sanitized diagnostics")}</strong>
                    <small>{t("已自动隐藏本机路径与个人简历内容", "Local file paths and personal data are automatically redacted")}</small>
                  </div>
                  <button
                    type="button"
                    className="atlas-module-link-btn"
                    onClick={() => this.setState({ diagOpen: false })}
                  >
                    {t("关闭", "Close")}
                  </button>
                </div>
                <pre className="atlas-module-diag-code">{diagReport}</pre>
                <div className="atlas-module-diag-footer">
                  <button type="button" className="atlas-module-diag-copy-btn" onClick={this.handleCopyDiagnostics}>
                    {copied ? t("已复制排查摘要", "Copied") : t("复制排查摘要", "Copy diagnostics")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }
}

export function WorkspaceErrorBoundary({
  children,
  label,
  fullViewport = false,
  autoReloadOnStaleChunk = false,
  onReloadPage,
  repairSettleMs,
}: {
  children: ReactNode;
  label: string;
  fullViewport?: boolean;
  autoReloadOnStaleChunk?: boolean;
  onReloadPage?: () => void;
  repairSettleMs?: number;
}) {
  const { t } = useUiPreferences();
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  const reloadPage = useCallback(() => {
    if (onReloadPage) {
      onReloadPage();
      return;
    }
    performCacheBustedNavigation();
  }, [onReloadPage]);

  return (
    <ModuleBoundary
      key={attempt}
      label={label}
      attempt={attempt}
      retry={retry}
      reloadPage={reloadPage}
      t={t}
      fullViewport={fullViewport}
      autoReloadOnStaleChunk={autoReloadOnStaleChunk}
      repairSettleMs={repairSettleMs}
    >
      {children}
    </ModuleBoundary>
  );
}

export function RecoverableModule<P extends object>({
  load,
  componentProps,
  label,
  onExit,
  loadingHint,
  resetRevision,
  fullViewport = false,
  autoReloadOnStaleChunk = false,
  onReloadPage,
  repairSettleMs,
}: {
  load: () => Promise<{ default: ComponentType<P> }>;
  componentProps: P;
  label: string;
  onExit?: () => void;
  loadingHint?: string;
  resetRevision?: number;
  fullViewport?: boolean;
  autoReloadOnStaleChunk?: boolean;
  onReloadPage?: () => void;
  repairSettleMs?: number;
}) {
  const { t } = useUiPreferences();
  const [Loaded, setLoaded] = useState(() => lazy(load));
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    // React.lazy caches rejected imports; a new lazy instance is needed for an explicit retry.
    setLoaded(() => lazy(load));
    setAttempt((value) => value + 1);
  }, [load]);

  const reloadPage = useCallback(() => {
    if (onReloadPage) {
      onReloadPage();
      return;
    }
    performCacheBustedNavigation();
  }, [onReloadPage]);

  const fallback = (
    <section
      className={`atlas-module-state atlas-module-loading ${fullViewport ? "is-full-viewport" : ""}`}
      role="status"
      aria-live="polite"
    >
      <div className="atlas-module-stage">
        <div className="atlas-module-loading-card">
          <span className="atlas-module-spinner" aria-hidden="true" />
          <strong>{t(`正在加载${label}…`, `Loading ${label}…`)}</strong>
          {loadingHint && <p>{loadingHint}</p>}
        </div>
      </div>
    </section>
  );

  return (
    <ModuleBoundary
      key={attempt}
      label={label}
      attempt={attempt}
      retry={retry}
      reloadPage={reloadPage}
      onExit={onExit}
      t={t}
      resetRevision={resetRevision}
      fullViewport={fullViewport}
      autoReloadOnStaleChunk={autoReloadOnStaleChunk}
      repairSettleMs={repairSettleMs}
    >
      <Suspense fallback={fallback}>
        <Loaded {...componentProps} />
      </Suspense>
    </ModuleBoundary>
  );
}
