import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Box,
  Brain,
  Database,
  FileText,
  FolderGit2,
  GraduationCap,
  KeyRound,
  Lock,
  RefreshCw,
  Server,
  Settings2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type {
  AccountSourceLibraryItem,
  SourceCredentialSummary,
  TrustedIntranetInstance,
} from "@better-me/agent-contracts";
import { Button, PageHeader, SegmentedControl, StatusPill } from "../design-system";
import { useUiPreferences } from "../lib/ui-preferences";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { openSystemSettings } from "../lib/settings-navigation";
import { safeHref } from "../lib/safe-href";
import { sourcesClient } from "../services/sources-client";
import { useConfirmOrFallback } from "./ConfirmationDialog";
import { ResourceLibrary } from "./ResourceLibrary";
import { CorrectionMemoryPanel } from "./CorrectionMemoryPanel";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";
import { MemoryMaintenancePanel } from "./MemoryMaintenancePanel";
import { MemorySkillPanel } from "./MemorySkillPanel";
import { defaultCareerTaskClient } from "../services/career-task-client";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { emitShellEvent } from "../lib/shell-bus";
import { inspectAgent } from "./agent-runs/RunLauncher";
import "./knowledge-hub.css";

export interface KnowledgeHubWorkspaceProps {
  active?: boolean;
  onOpenProjectUnderstanding?: () => void;
  onOpenGrowthMaterials?: () => void;
}

const khSpotlightFrames = new WeakMap<HTMLElement, number>();
function isKhReducedMotion(target?: HTMLElement) {
  return typeof document !== "undefined" && (
    document.documentElement.dataset.reduceMotion === "true" ||
    document.documentElement.dataset.reducedMotion === "true" ||
    Boolean(target?.closest('[data-reduced-motion="true"]')) ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

function handleCardSpotlightMove(event: PointerEvent<HTMLElement>) {
  if (event.pointerType === "touch" || isKhReducedMotion(event.currentTarget)) return;
  const target = event.currentTarget;
  const clientX = event.clientX;
  const clientY = event.clientY;
  if (khSpotlightFrames.has(target)) return;
  const frame = requestAnimationFrame(() => {
    khSpotlightFrames.delete(target);
    const rect = target.getBoundingClientRect();
    target.style.setProperty("--spot-x", `${clientX - rect.left}px`);
    target.style.setProperty("--spot-y", `${clientY - rect.top}px`);
    target.style.setProperty("--spot-opacity", "1");
  });
  khSpotlightFrames.set(target, frame);
}

function handleCardSpotlightLeave(event: PointerEvent<HTMLElement>) {
  const target = event.currentTarget;
  const pending = khSpotlightFrames.get(target);
  if (pending !== undefined) {
    cancelAnimationFrame(pending);
    khSpotlightFrames.delete(target);
  }
  target.style.setProperty("--spot-opacity", "0");
}

function compactLabel(full: string, short: string) {
  return (
    <>
      <span className="knowledge-hub-label-full">{full}</span>
      <span aria-hidden="true" className="knowledge-hub-label-short">{short}</span>
    </>
  );
}

function sourceIconFor(sourceKind: string) {
  const normalized = sourceKind.toLowerCase();
  if (normalized.includes("repo") || normalized.includes("git")) return FolderGit2;
  if (normalized.includes("paper") || normalized.includes("doc") || normalized.includes("note")) return FileText;
  return Server;
}

export function KnowledgeHubWorkspace({
  active = true,
  onOpenProjectUnderstanding,
  onOpenGrowthMaterials,
}: KnowledgeHubWorkspaceProps = {}) {
  const { t } = useUiPreferences();
  const confirmAction = useConfirmOrFallback();
  const staticPreview = isStaticPublicPreview();
  const [tab, setTab] = useState<"sources" | "curated" | "memory">(staticPreview ? "curated" : "sources");
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const [library, setLibrary] = useState<AccountSourceLibraryItem[] | null>(null);
  const libraryCount = library?.length ?? 0;
  const [refreshVersion, setRefreshVersion] = useState(0);
  const pendingRead = useRef<AbortController | null>(null);
  const [credentials, setCredentials] = useState<SourceCredentialSummary[]>([]);
  const [instances, setInstances] = useState<TrustedIntranetInstance[]>([]);
  const [loading, setLoading] = useState(!staticPreview);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (tab !== "sources" || staticPreview) return;
    const controller = new AbortController();
    const { signal } = controller;
    pendingRead.current = controller;
    setLoading(true);
    setError("");
    async function loadSources() {
      try {
        const [lib, creds, insts] = await Promise.all([
          sourcesClient.listLibrary(signal),
          sourcesClient.listCredentials(signal),
          sourcesClient.listInstances(signal),
        ]);
        if (signal.aborted) return;
        setLibrary(lib);
        setCredentials(creds);
        setInstances(insts);
      } catch (err) {
        if (!signal.aborted) {
          setError(err instanceof Error ? err.message : t("暂时无法读取本机来源库。", "Could not load local evidence sources."));
        }
      } finally {
        if (!signal.aborted) {
          pendingRead.current = null;
          setLoading(false);
        }
      }
    }
    void loadSources();
    return () => {
      controller.abort();
      pendingRead.current = null;
    };
  }, [tab, staticPreview, refreshVersion, t]);

  const restartPendingRead = () => {
    // An earlier list response must not undo a policy change or restore a removed source.
    if (!pendingRead.current) return;
    pendingRead.current.abort();
    setRefreshVersion(version => version + 1);
  };

  const handleTightenLocalOnly = async (item: AccountSourceLibraryItem) => {
    setBusyId(item.id);
    setError("");
    try {
      const updated = await sourcesClient.updateLibraryPolicy(item.id, { mode: "local_only" });
      restartPendingRead();
      setLibrary(prev => prev?.map(entry => (entry.id === item.id ? updated : entry)) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("更新出境策略失败。", "Failed to update egress policy."));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveSource = async (item: AccountSourceLibraryItem) => {
    const confirmed = await confirmAction(
      t(`确定要从来源库移除「${item.label}」吗？移除后可重新登记。`, `Remove “${item.label}” from your source library? You can register it again later.`),
      { title: t("移除取证来源", "Remove evidence source"), confirmLabel: t("移除", "Remove"), danger: true },
    );
    if (!confirmed) return;
    setBusyId(item.id);
    setError("");
    try {
      await sourcesClient.removeLibraryItem(item.id);
      restartPendingRead();
      setLibrary(prev => prev?.filter(entry => entry.id !== item.id) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("移除来源记录失败。", "Failed to remove source item."));
    } finally {
      setBusyId(null);
    }
  };

  if (!active) {
    return <div className="knowledge-hub-workspace" hidden aria-hidden="true" />;
  }

  return (
    <div className="knowledge-hub-workspace" aria-label={t("知识与取证中心", "Knowledge & Evidence Hub")}>
      <div className="knowledge-hub-topbar">
        <PageHeader
          icon={<Database size={17} />}
          title={t("知识与取证中心", "Knowledge & Evidence Hub")}
          meta={
            <StatusPill tone="neutral">
              {tab === "sources"
                ? t(`${libraryCount} 个登记来源 · ${credentials.length} 把加密凭据`, `${libraryCount} sources · ${credentials.length} credentials`)
                : t("精选外部参考", "Curated references")}
            </StatusPill>
          }
          description={t(
            "统一管理你的仓库、云端文档与论文取证来源，以及常用外部求职参考索引。",
            "Manage your repositories, notes, and paper evidence sources alongside curated career references.",
          )}
          actions={
            <div className="knowledge-hub-actions">
              <SegmentedControl
                value={tab}
                options={[
                  { value: "sources", label: compactLabel(t("我的取证来源库", "My Evidence Sources"), t("取证来源", "Sources")) },
                  { value: "curated", label: compactLabel(t("精选求职参考", "Curated References"), t("求职参考", "References")) },
                  ...(!staticPreview ? [{ value: "memory" as const, label: t("记忆", "Memory") }] : []),
                ]}
                onChange={setTab}
                ariaLabel={t("知识中心视图", "Knowledge hub view")}
              />
              {!staticPreview && <Button variant="secondary" size="sm" onClick={() => emitShellEvent("betterme:open-memory-network")}>
                <Brain size={14} />
                {compactLabel(t("记忆星云", "Memory Nebula"), t("记忆星云", "Nebula"))}
              </Button>}
              {!staticPreview && <Button variant="secondary" size="sm" onClick={() => inspectAgent({ coveMode: "roundtable" })}>
                <Box size={14} />
                {compactLabel(t("3D 多 Agent 工位", "3D Agent Cove"), t("3D 工位", "3D Cove"))}
              </Button>}
              <Button variant="secondary" size="sm" onClick={() => openSystemSettings("sources")}>
                <Settings2 size={14} />
                {compactLabel(t("来源与凭据设置", "Sources & Credentials"), t("来源设置", "Settings"))}
              </Button>
            </div>
          }
        />
      </div>

      {tab === "curated" ? (
        <ResourceLibrary />
      ) : tab === "memory" ? (
        <section className="knowledge-hub-sources" aria-label={t("记忆中心", "Memory center")}>
          <CorrectionMemoryPanel key={identity} client={defaultCareerTaskClient} disabled={false} />
          <ProjectMemoryPanel key={`project:${identity}`} />
          <MemoryMaintenancePanel key={`maintenance:${identity}`} />
          <MemorySkillPanel key={`skill:${identity}`} />
        </section>
      ) : (
        <section className="knowledge-hub-sources" aria-label={t("我的取证来源库", "My Evidence Sources")}>
          <div className="knowledge-hub-summary-strip">
            <div className="knowledge-hub-stats-grid">
              <div
                className="knowledge-hub-stat bm-bento-card bm-gradient-border bm-spotlight-card bm-card-pattern-dots"
                data-primary-stat="true"
                onPointerMove={handleCardSpotlightMove}
                onPointerLeave={handleCardSpotlightLeave}
              >
                <span className="knowledge-hub-stat-icon bm-icon-well" aria-hidden="true"><FolderGit2 size={20} strokeWidth={1.75} /></span>
                <div>
                  <strong className="bm-bento-kpi">{libraryCount}</strong>
                  <span>{t("账号来源条目", "Saved sources")}</span>
                </div>
              </div>
              <div
                className="knowledge-hub-stat bm-bento-card bm-spotlight-card bm-card-pattern-dots"
                onPointerMove={handleCardSpotlightMove}
                onPointerLeave={handleCardSpotlightLeave}
              >
                <span className="knowledge-hub-stat-icon bm-icon-well" aria-hidden="true"><KeyRound size={20} strokeWidth={1.75} /></span>
                <div>
                  <strong className="bm-bento-kpi">{credentials.length}</strong>
                  <span>{t("OS 加密只读凭据", "Encrypted tokens")}</span>
                </div>
              </div>
              <div
                className="knowledge-hub-stat bm-bento-card bm-spotlight-card bm-card-pattern-dots"
                onPointerMove={handleCardSpotlightMove}
                onPointerLeave={handleCardSpotlightLeave}
              >
                <span className="knowledge-hub-stat-icon bm-icon-well" aria-hidden="true"><Server size={20} strokeWidth={1.75} /></span>
                <div>
                  <strong className="bm-bento-kpi">{instances.length}</strong>
                  <span>{t("受信内网实例", "Trusted intranet hosts")}</span>
                </div>
              </div>
            </div>
            <div className="knowledge-hub-quick-links">
              {onOpenProjectUnderstanding && (
                <Button variant="tinted" size="sm" onClick={onOpenProjectUnderstanding}>
                  <ShieldCheck size={14} />
                  {compactLabel(t("前往项目理解取证", "Project Evidence"), t("项目取证", "Evidence"))}
                </Button>
              )}
              {onOpenGrowthMaterials && (
                <Button variant="ghost" size="sm" onClick={onOpenGrowthMaterials}>
                  <GraduationCap size={14} />
                  {compactLabel(t("资料与隔时复测", "Learning Materials"), t("学习资料", "Materials"))}
                </Button>
              )}
              <Button variant="ghost" size="sm" disabled={loading || busyId !== null} onClick={() => setRefreshVersion(version => version + 1)}>
                <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
                {t("刷新", "Refresh")}
              </Button>
            </div>
          </div>

          {error && (
            <div className="knowledge-hub-alert" role="alert">
              <span>{error}</span>
              <Button variant="secondary" size="sm" onClick={() => setTab("curated")}>
                <BookOpen size={14} />
                {t("浏览精选参考", "Browse curated references")}
              </Button>
            </div>
          )}

          {loading && library === null ? (
            <p className="knowledge-hub-empty" role="status">
              {t("正在读取账号来源库…", "Loading account source library…")}
            </p>
          ) : !library?.length ? (
            <div
              className="knowledge-hub-empty-card bm-bento-card bm-border-beam bm-card-pattern-dots"
              onPointerMove={handleCardSpotlightMove}
              onPointerLeave={handleCardSpotlightLeave}
            >
              <span className="knowledge-hub-empty-icon bm-icon-well" aria-hidden="true">
                <Database size={20} strokeWidth={1.75} />
              </span>
              <h3>{t("尚未登记个人取证来源", "No evidence sources registered yet")}</h3>
              <p>
                {t(
                  "在项目理解、岗位定制中授权过的 GitHub / GitLab / Gitee 仓库、飞书 / 语雀 / Notion 文档或学术论文可登记在此，由出境策略统一保护私有内容不泄露到未授权云模型。",
                  "Register GitHub / GitLab / Gitee repositories, cloud docs, or papers so content egress policies protect private material before any cloud model call.",
                )}
              </p>
              <hr className="knowledge-hub-glow-divider bm-glow-divider" aria-hidden="true" />
              <div className="knowledge-hub-empty-actions">
                <Button variant="primary" size="sm" onClick={() => openSystemSettings("sources")}>
                  <Settings2 size={14} />
                  {t("配置凭据或登记来源", "Configure credentials & sources")}
                </Button>
                {onOpenProjectUnderstanding && (
                  <Button variant="secondary" size="sm" onClick={onOpenProjectUnderstanding}>
                    {t("在项目理解中授权本地或远端目录", "Grant local or remote repo in Project Understanding")}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="knowledge-hub-grid" aria-busy={loading}>
              {library.map((item, index) => {
                const policy = item.contentEgressPolicy;
                const isLocalOnly = !policy || policy.mode === "local_only";
                const allowedCount = policy && policy.mode === "allow_specific_cloud" ? policy.allowedRuntimeIds.length : 0;
                const isPrivate = item.visibility === "private" || item.visibility === "intranet";
                const SourceIcon = sourceIconFor(item.sourceKind);
                const isPrimaryCard = index === 0;
                return (
                  <article
                    key={item.id}
                    className={`knowledge-hub-card bm-bento-card bm-spotlight-card bm-card-pattern-dots${isPrimaryCard ? " bm-gradient-border is-primary-source" : ""}`}
                    onPointerMove={handleCardSpotlightMove}
                    onPointerLeave={handleCardSpotlightLeave}
                  >
                    <div className="knowledge-hub-card-top">
                      <span className="knowledge-hub-card-icon bm-icon-well" aria-hidden="true">
                        <SourceIcon size={20} strokeWidth={1.75} />
                      </span>
                      <span className="knowledge-hub-policy" data-local={isLocalOnly}>
                        <Lock size={11} />
                        {isLocalOnly
                          ? t("仅本机模型", "Local model only")
                          : t(`允许 ${allowedCount} 个指定云端`, `${allowedCount} allowed cloud model(s)`)}
                      </span>
                    </div>
                    <span className="knowledge-hub-provider">{item.provider} · {item.sourceKind} · {isPrivate ? t("私有 / 内网", "Private / Intranet") : t("公开来源", "Public source")}</span>
                    <h3>{item.label}</h3>
                    <p className="knowledge-hub-locator">{item.url}</p>
                    <hr className="knowledge-hub-glow-divider bm-glow-divider" aria-hidden="true" />
                    <div className="knowledge-hub-card-footer">
                      {(() => {
                        const safeUrl = safeHref(item.url);
                        return safeUrl ? (
                          <a href={safeUrl} target="_blank" rel="noopener noreferrer">
                            {t("打开原地址", "Open source")}
                            <ArrowUpRight size={13} />
                          </a>
                        ) : null;
                      })()}
                      <div className="knowledge-hub-card-btns">
                        {!isLocalOnly && (
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => void handleTightenLocalOnly(item)}
                          >
                            {t("收紧为仅本机", "Lock to local only")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="danger"
                          aria-label={t(`移除 ${item.label}`, `Remove ${item.label}`)}
                          disabled={busyId === item.id}
                          onClick={() => void handleRemoveSource(item)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
