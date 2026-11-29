import { useCallback, useId, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  GitBranch,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type {
  AccountSourceLibraryItem,
  CareerRuntimeBinding,
  ContentEgressPolicy,
  RemoteGrantRequest,
  SourceCredentialSummary,
  SourceInspectResult,
  TrustedIntranetInstance,
} from "@better-me/agent-contracts";
import { sourcesClient } from "../services/sources-client";
import { openSystemSettings } from "../lib/settings-navigation";
import { useUiPreferences } from "../lib/ui-preferences";
import "./remote-source-grant-control.css";

type Props = {
  disabled?: boolean;
  currentRuntimeBinding?: CareerRuntimeBinding;
  onAddRemoteGrant: (request: RemoteGrantRequest) => Promise<void>;
  /** Optional mode when used inside CareerTaskPanel before task creation (queues request rather than calling Host directly). */
  submitLabel?: string;
};

export function RemoteSourceGrantControl({
  disabled = false,
  currentRuntimeBinding,
  onAddRemoteGrant,
  submitLabel,
}: Props) {
  const { t } = useUiPreferences();
  const uid = useId();
  const [subMode, setSubMode] = useState<"url" | "library">("url");
  const [url, setUrl] = useState("");
  const [branch, setBranch] = useState("");
  const [credentialRefId, setCredentialRefId] = useState("");
  const [instanceId, setInstanceId] = useState("");
  const [includeForks, setIncludeForks] = useState(false);
  const [includePrivate, setIncludePrivate] = useState(false);
  const [saveToLibrary, setSaveToLibrary] = useState(true);
  const [egressMode, setEgressMode] = useState<"local_only" | "allow_specific_cloud">("local_only");
  const [preview, setPreview] = useState<SourceInspectResult>();
  const [inspecting, setInspecting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const [library, setLibrary] = useState<AccountSourceLibraryItem[]>([]);
  const [credentials, setCredentials] = useState<SourceCredentialSummary[]>([]);
  const [instances, setInstances] = useState<TrustedIntranetInstance[]>([]);
  const [metaLoaded, setMetaLoaded] = useState(false);

  const loadAccountSources = useCallback(async () => {
    try {
      const [lib, creds, insts] = await Promise.all([
        sourcesClient.listLibrary().catch(() => []),
        sourcesClient.listCredentials().catch(() => []),
        sourcesClient.listInstances().catch(() => []),
      ]);
      setLibrary(lib);
      setCredentials(creds);
      setInstances(insts);
      setMetaLoaded(true);
    } catch {
      setMetaLoaded(true);
    }
  }, []);

  const ensureMetaLoaded = useCallback(() => {
    if (!metaLoaded) void loadAccountSources();
  }, [metaLoaded, loadAccountSources]);

  const handleInspect = async () => {
    if (!url.trim() || inspecting) return;
    setInspecting(true);
    setError("");
    setPreview(undefined);
    try {
      const result = await sourcesClient.inspect({
        url: url.trim(),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(credentialRefId ? { credentialRefId } : {}),
        ...(instanceId ? { instanceId } : {}),
        includeForks,
        includePrivate,
      });
      setPreview(result);
      if (result.defaultBranch && !branch.trim()) setBranch(result.defaultBranch);
      setEgressMode("local_only");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("无法预览该远程链接。", "Unable to preview this remote link."));
    } finally {
      setInspecting(false);
    }
  };

  const buildEgressPolicy = (visibility: "public" | "private" | "intranet"): ContentEgressPolicy | undefined => {
    if (visibility === "public") return undefined;
    if (egressMode === "allow_specific_cloud" && currentRuntimeBinding && currentRuntimeBinding.id !== "project:unbound") {
      return {
        mode: "allow_specific_cloud",
        allowedRuntimeIds: [currentRuntimeBinding.id],
        authorizedAt: new Date().toISOString(),
      };
    }
    return { mode: "local_only" };
  };

  const handleGrantFromPreview = async () => {
    if (!preview || preview.restrictedPlatform || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const egressPolicy = buildEgressPolicy(preview.visibility);
      let libraryItemId: string | undefined;
      if (saveToLibrary) {
        // One-time cloud consent belongs only to this task — never persist cloud egress consent into the Source Library.
        const saved = await sourcesClient.saveLibraryItem({
          label: preview.label,
          url: preview.url,
          sourceKind: preview.sourceKind,
          provider: preview.provider,
          visibility: preview.visibility,
          scope: {
            url: preview.url,
            ...(branch.trim() ? { branch: branch.trim() } : preview.defaultBranch ? { branch: preview.defaultBranch } : {}),
            ...(preview.pinnedCommitSha ? { pinnedCommitSha: preview.pinnedCommitSha } : {}),
            ...(preview.instanceOrigin ? { instanceOrigin: preview.instanceOrigin } : {}),
            ...(preview.instanceId ? { instanceId: preview.instanceId } : instanceId ? { instanceId } : {}),
            ...(preview.username ? { username: preview.username } : {}),
            ...(preview.repoFullName ? { repoFullName: preview.repoFullName } : {}),
            ...(preview.sourceKind === "git_profile" ? { includeForks, includePrivate, continuousSync: true } : {}),
            ...(credentialRefId ? { credentialRefId } : {}),
            ...(preview.readCoverage ? { readCoverage: preview.readCoverage } : {}),
          },
        });
        libraryItemId = saved.id;
        setLibrary(old => [saved, ...old.filter(item => item.id !== saved.id)]);
      }

      const grantReq: RemoteGrantRequest = {
        url: preview.url,
        label: preview.label,
        ...(branch.trim() ? { branch: branch.trim() } : preview.defaultBranch ? { branch: preview.defaultBranch } : {}),
        ...(preview.pinnedCommitSha && (!branch.trim() || branch.trim() === preview.defaultBranch) ? { pinnedCommitSha: preview.pinnedCommitSha } : {}),
        ...(preview.sourceKind === "git_profile" ? { includeForks, includePrivate } : {}),
        ...(credentialRefId ? { credentialRefId } : {}),
        ...(preview.instanceId ? { instanceId: preview.instanceId } : instanceId ? { instanceId } : {}),
        visibility: preview.visibility,
        ...(egressPolicy ? { contentEgressPolicy: egressPolicy } : {}),
        ...(libraryItemId ? { libraryItemId } : {}),
      };
      await onAddRemoteGrant(grantReq);
      setUrl("");
      setBranch("");
      setPreview(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("授予远程只读权限失败。", "Failed to grant read-only access to the remote source."));
    } finally {
      setSubmitting(false);
    }
  };

  const handleGrantFromLibrary = async (item: AccountSourceLibraryItem) => {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      // Re-attaching from Source Library never silently carries over a prior task's cloud egress exception.
      const libraryGrantPolicy: ContentEgressPolicy | undefined =
        item.visibility === "public" ? undefined : { mode: "local_only" };
      await onAddRemoteGrant({
        url: item.url,
        label: item.label,
        ...(item.scope.branch ? { branch: item.scope.branch } : {}),
        ...(item.scope.pinnedCommitSha ? { pinnedCommitSha: item.scope.pinnedCommitSha } : {}),
        ...(item.scope.includeForks !== undefined ? { includeForks: item.scope.includeForks } : {}),
        ...(item.scope.includePrivate !== undefined ? { includePrivate: item.scope.includePrivate } : {}),
        ...(item.scope.credentialRefId ? { credentialRefId: item.scope.credentialRefId } : {}),
        ...(item.scope.instanceId ? { instanceId: item.scope.instanceId } : {}),
        visibility: item.visibility,
        ...(libraryGrantPolicy ? { contentEgressPolicy: libraryGrantPolicy } : {}),
        libraryItemId: item.id,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("从来源库挂载失败。", "Failed to attach source from your library."));
    } finally {
      setSubmitting(false);
    }
  };

  const isPrivatePreview = preview && (preview.visibility === "private" || preview.visibility === "intranet");

  return (
    <div className="remote-grant-control">
      <div className="remote-grant-subtabs" role="tablist" aria-label={t("外部来源添加方式", "Remote source mode")}>
        <button type="button" role="tab" aria-selected={subMode === "url"} onClick={() => setSubMode("url")}>
          <Link2 size={13} />
          {t("粘贴链接预览", "Paste URL & preview")}
        </button>
        <button type="button" role="tab" aria-selected={subMode === "library"} onClick={() => { setSubMode("library"); void loadAccountSources(); }}>
          <BookOpen size={13} />
          {t(`我的外部来源库 (${library.length})`, `Source library (${library.length})`)}
        </button>
        <button type="button" className="remote-grant-settings-link" onClick={() => openSystemSettings("sources")}>
          <KeyRound size={12} />
          {t("管理凭据与内网实例", "Manage tokens & intranet")}
        </button>
      </div>

      {subMode === "url" ? (
        <div className="remote-grant-form">
          <div className="remote-grant-url-row">
            <input
              id={`${uid}-url`}
              type="url"
              value={url}
              disabled={disabled || inspecting || submitting}
              placeholder={t("粘贴 GitHub / Gitee / GitLab 仓库或主页、Notion / 语雀、arXiv / ORCID、个人网站链接", "Paste GitHub / Gitee / GitLab repo or profile, Notion / Yuque, arXiv / ORCID, or portfolio URL")}
              onFocus={ensureMetaLoaded}
              onChange={e => { setUrl(e.target.value); setPreview(undefined); setError(""); }}
            />
            <button type="button" disabled={disabled || inspecting || submitting || !url.trim()} onClick={() => void handleInspect()}>
              {inspecting ? <Loader2 size={13} className="understanding-grant-spinner" /> : <Globe size={13} />}
              {inspecting ? t("解析中…", "Inspecting…") : t("预览范围", "Preview scope")}
            </button>
          </div>

          <div className="remote-grant-options-row">
            <label>
              <span>{t("指定分支（可选）", "Branch (optional)")}</span>
              <input
                value={branch}
                disabled={disabled || inspecting || submitting}
                placeholder={t("默认分支，如 agent-os", "Default branch, e.g. agent-os")}
                onChange={e => setBranch(e.target.value)}
              />
            </label>
            <label>
              <span>{t("只读凭据（私有来源）", "Read-only token (private)")}</span>
              <select value={credentialRefId} disabled={disabled || inspecting || submitting} onFocus={ensureMetaLoaded} onChange={e => setCredentialRefId(e.target.value)}>
                <option value="">{t("不使用凭据（公开访问）", "No token (public)")}</option>
                {credentials.map(cred => (
                  <option key={cred.id} value={cred.id}>
                    {cred.label} · {cred.platformAccountLogin} ({cred.tokenHint})
                  </option>
                ))}
              </select>
            </label>
            {instances.length > 0 && (
              <label>
                <span>{t("受信内网实例", "Trusted intranet instance")}</span>
                <select value={instanceId} disabled={disabled || inspecting || submitting} onChange={e => setInstanceId(e.target.value)}>
                  <option value="">{t("公网来源", "Public internet")}</option>
                  {instances.map(inst => (
                    <option key={inst.id} value={inst.id}>
                      {inst.label} ({inst.origin})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {error && (
            <div className="remote-grant-alert" role="alert">
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}

          {preview && (
            <div className="remote-grant-preview" data-restricted={Boolean(preview.restrictedPlatform)}>
              <div className="remote-grant-preview-head">
                <strong>{preview.label}</strong>
                <div className="remote-grant-badges">
                  <span className="remote-badge">{preview.provider}</span>
                  <span className="remote-badge">{preview.visibility === "public" ? t("公开", "Public") : preview.visibility === "intranet" ? t("企业内网", "Intranet") : t("私有", "Private")}</span>
                  {preview.pinnedCommitSha && (
                    <span className="remote-badge">
                      <GitBranch size={11} />
                      {branch.trim() || preview.defaultBranch} · {preview.pinnedCommitSha.slice(0, 8)}
                    </span>
                  )}
                  {preview.readCoverage === "abstract_only" && (
                    <span className="remote-badge is-warn">{t("已读摘要（Abstract Only）", "Abstract Only")}</span>
                  )}
                </div>
              </div>

              {preview.branches && preview.branches.length > 1 && (
                <label className="remote-grant-inline-select">
                  <span>{t("选择分支：", "Select branch:")}</span>
                  <select value={branch || preview.defaultBranch || ""} onChange={e => setBranch(e.target.value)}>
                    {preview.branches.map(b => <option key={b} value={b}>{b}{b === preview.defaultBranch ? t("（默认）", " (default)") : ""}</option>)}
                  </select>
                </label>
              )}

              {preview.sourceKind === "git_profile" && (
                <div className="remote-grant-profile-box">
                  <p>
                    {t(
                      `非 Fork 仓库 ${preview.nonForkRepoCount ?? 0} 个 · Fork 仓库 ${preview.forkRepoCount ?? 0} 个${preview.privateRepoCount ? ` · 含私有 ${preview.privateRepoCount} 个` : ""}`,
                      `${preview.nonForkRepoCount ?? 0} non-Fork repos · ${preview.forkRepoCount ?? 0} Fork repos${preview.privateRepoCount ? ` · ${preview.privateRepoCount} private` : ""}`,
                    )}
                  </p>
                  {preview.continuousSyncNotice && <small>{preview.continuousSyncNotice}</small>}
                  <label className="remote-grant-check">
                    <input type="checkbox" checked={includeForks} onChange={e => setIncludeForks(e.target.checked)} />
                    <span>{t("同时纳入 Fork 仓库（默认优先非 Fork 仓库，Fork 仍标明上游）", "Also include Fork repositories (non-Fork prioritized by default)")}</span>
                  </label>
                  <label className="remote-grant-check">
                    <input type="checkbox" checked={includePrivate} onChange={e => setIncludePrivate(e.target.checked)} />
                    <span>{t("包含凭据有权访问的个人私有仓库（不含组织仓与协作仓）", "Include accessible personal private repositories (excludes org & collaborator repos)")}</span>
                  </label>
                </div>
              )}

              {preview.restrictedPlatform ? (
                <div className="remote-grant-restricted">
                  <AlertCircle size={15} />
                  <p>{preview.restrictionGuidance}</p>
                </div>
              ) : (
                <>
                  {isPrivatePreview && (
                    <fieldset className="remote-grant-egress">
                      <legend><Lock size={12} /> {t("私有正文出境策略（仅本次任务生效，不写入来源库）", "Private content egress policy (this task only, never saved to library)")}</legend>
                      <label className="remote-grant-check">
                        <input
                          type="radio"
                          name={`${uid}-egress`}
                          checked={egressMode === "local_only"}
                          onChange={() => setEgressMode("local_only")}
                        />
                        <span>{t("仅本机模型处理（默认，需经核验本地权重且开启 OLLAMA_NO_CLOUD=1 的本机 Ollama，云端收到 0 请求）", "Local model only (default; verified local-weight Ollama with OLLAMA_NO_CLOUD=1 required, 0 cloud requests)")}</span>
                      </label>
                      <label className="remote-grant-check">
                        <input
                          type="radio"
                          name={`${uid}-egress`}
                          disabled={!currentRuntimeBinding || currentRuntimeBinding.id === "project:unbound"}
                          checked={egressMode === "allow_specific_cloud"}
                          onChange={() => setEgressMode("allow_specific_cloud")}
                        />
                        <span>
                          {currentRuntimeBinding && currentRuntimeBinding.id !== "project:unbound"
                            ? t(`一次性允许发送给当前指定模型：${currentRuntimeBinding.label}`, `Allow current specific runtime: ${currentRuntimeBinding.label}`)
                            : t("允许指定云端模型（请先在下方选定具体模型）", "Allow specific cloud model (select a model below first)")}
                        </span>
                      </label>
                    </fieldset>
                  )}

                  {preview.warnings.length > 0 && (
                    <ul className="remote-grant-warnings">
                      {preview.warnings.map((w, i) => <li key={i}>{w}</li>)}
                    </ul>
                  )}

                  <div className="remote-grant-confirm-row">
                    <label className="remote-grant-check">
                      <input type="checkbox" checked={saveToLibrary} onChange={e => setSaveToLibrary(e.target.checked)} />
                      <span>{t("同时保存到「我的外部来源库」以便跨任务复用", "Save to my Source Library for reuse across tasks")}</span>
                    </label>
                    <button type="button" className="understanding-primary" disabled={disabled || submitting} onClick={() => void handleGrantFromPreview()}>
                      {submitting ? <Loader2 size={13} className="understanding-grant-spinner" /> : <ShieldCheck size={13} />}
                      {submitLabel ?? t("确认授予只读权限", "Grant read-only access")}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="remote-grant-library">
          <div className="remote-grant-library-head">
            <small>{t("已保存的外部作品来源可按任务勾选复用，无需重贴链接或 Token。", "Reuse saved external IP sources across tasks without re-pasting URLs or tokens.")}</small>
            <button type="button" disabled={disabled} onClick={() => void loadAccountSources()}>
              <RefreshCw size={12} /> {t("刷新", "Refresh")}
            </button>
          </div>
          {error && (
            <div className="remote-grant-alert" role="alert">
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}
          {library.length === 0 ? (
            <p className="remote-grant-empty">{t("外部来源库为空。先在左侧粘贴 GitHub / 笔记 / 论文链接预览并保存，或在系统设置中统一管理。", "Your source library is empty. Preview and save a URL on the left, or manage them in Settings.")}</p>
          ) : (
            <ul className="remote-grant-library-list">
              {library.map(item => (
                <li key={item.id}>
                  <div>
                    <strong>{item.label}</strong>
                    <code>{item.url}</code>
                    <div className="remote-grant-badges">
                      <span className="remote-badge">{item.provider}</span>
                      {item.scope.branch && <span className="remote-badge">{item.scope.branch}</span>}
                      {item.visibility !== "public" && (
                        <span className="remote-badge is-private">
                          <Lock size={10} />
                          {item.contentEgressPolicy?.mode === "allow_specific_cloud" ? t("私有 · 指定云端", "Private · Specific cloud") : t("私有 · 仅本机", "Private · Local only")}
                        </span>
                      )}
                    </div>
                  </div>
                  <button type="button" disabled={disabled || submitting} onClick={() => void handleGrantFromLibrary(item)}>
                    <ShieldCheck size={13} />
                    {t("本任务选用", "Attach")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
