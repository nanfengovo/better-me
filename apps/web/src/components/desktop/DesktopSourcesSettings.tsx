import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, BookOpen, KeyRound, Lock, Plus, RefreshCw, Server, ShieldCheck, Trash2 } from "lucide-react";
import type {
  AccountSourceLibraryItem,
  CredentialPlatform,
  SourceCredentialSummary,
  TrustedIntranetInstance,
} from "@better-me/agent-contracts";
import { sourcesClient } from "../../services/sources-client";
import { useUiPreferences } from "../../lib/ui-preferences";
import "./desktop-sources-settings.css";

const DEFAULT_ORIGINS: Record<CredentialPlatform, string> = {
  github: "https://github.com",
  gitee: "https://gitee.com",
  gitlab: "https://gitlab.com",
  git_generic: "https://git.example.com",
  notion: "https://api.notion.com",
  yuque: "https://www.yuque.com",
  feishu: "https://open.feishu.cn",
};

export function DesktopSourcesSettings({ active = true }: { active?: boolean } = {}) {
  const { t } = useUiPreferences();
  const [library, setLibrary] = useState<AccountSourceLibraryItem[]>([]);
  const [credentials, setCredentials] = useState<SourceCredentialSummary[]>([]);
  const [instances, setInstances] = useState<TrustedIntranetInstance[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState({ library: false, credentials: false, instances: false });
  const loadController = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Credential form
  const [credLabel, setCredLabel] = useState("");
  const [credPlatform, setCredPlatform] = useState<CredentialPlatform>("github");
  const [credOrigin, setCredOrigin] = useState(DEFAULT_ORIGINS.github);
  const [credLogin, setCredLogin] = useState("");
  const [credToken, setCredToken] = useState("");
  const [savingCred, setSavingCred] = useState(false);

  // Intranet instance form
  const [instLabel, setInstLabel] = useState("");
  const [instProvider, setInstProvider] = useState<"gitlab" | "gitee" | "git_generic" | "feishu" | "yuque" | "web">("gitlab");
  const [instOrigin, setInstOrigin] = useState("");
  const [savingInst, setSavingInst] = useState(false);

  const loadAll = useCallback(async () => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    const timeout = AbortSignal.timeout(8_000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    setLoading(true);
    setError("");
    const result = await Promise.allSettled([
      sourcesClient.listLibrary(signal),
      sourcesClient.listCredentials(signal),
      sourcesClient.listInstances(signal),
    ] as const);
    if (controller.signal.aborted) return;
    const [lib, creds, insts] = result;
    if (lib.status === "fulfilled") setLibrary(lib.value);
    if (creds.status === "fulfilled") setCredentials(creds.value);
    if (insts.status === "fulfilled") setInstances(insts.value);
    setLoaded(old => ({
      library: old.library || lib.status === "fulfilled",
      credentials: old.credentials || creds.status === "fulfilled",
      instances: old.instances || insts.status === "fulfilled",
    }));
    if (result.some(item => item.status === "rejected")) {
      setError(timeout.aborted
        ? t("部分数据读取超时，已保留可用结果。请刷新重试。", "Some lists timed out. Available data was retained. Refresh to try again.")
        : t("部分数据未能读取，已保留可用结果。请刷新重试。", "Some lists could not load. Available data was retained. Refresh to try again."));
    }
    setLoading(false);
  }, [t]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) void loadAll(); });
    return () => { cancelled = true; loadController.current?.abort(); };
  }, [active, loadAll]);

  const handleSaveCredential = async () => {
    if (!credLabel.trim() || !credOrigin.trim() || !credLogin.trim() || !credToken.trim()) return;
    setSavingCred(true);
    setError("");
    setNotice("");
    try {
      const saved = await sourcesClient.saveCredential({
        label: credLabel.trim(),
        platform: credPlatform,
        instanceOrigin: credOrigin.trim(),
        platformAccountLogin: credLogin.trim(),
        token: credToken.trim(),
      });
      setCredentials(old => [saved, ...old]);
      setCredLabel("");
      setCredLogin("");
      setCredToken("");
      setNotice(t(`凭据「${saved.label}」已通过系统安全存储加密保存（${saved.encryptionBackend}），明文不会写入日志或发送给模型。`, `Token "${saved.label}" encrypted with OS secure storage (${saved.encryptionBackend}). Plaintext is never logged or sent to models.`));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("保存凭据失败。", "Failed to save credential."));
    } finally {
      setSavingCred(false);
    }
  };

  const handleRegisterInstance = async () => {
    if (!instLabel.trim() || !instOrigin.trim()) return;
    setSavingInst(true);
    setError("");
    setNotice("");
    try {
      const saved = await sourcesClient.registerInstance({
        label: instLabel.trim(),
        provider: instProvider,
        origin: instOrigin.trim(),
      });
      setInstances(old => [...old, saved]);
      setInstLabel("");
      setInstOrigin("");
      setNotice(t(`已登记受信内网实例 ${saved.origin}（严格绑定协议 + 主机 + 端口，零权限继承）。`, `Registered trusted intranet instance ${saved.origin} (exact protocol + host + port binding, zero privilege inheritance).`));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("登记内网实例失败。", "Failed to register intranet instance."));
    } finally {
      setSavingInst(false);
    }
  };

  const count = (ready: boolean, size: number) => ready ? size : "—";

  return (
    <div className="sources-settings">
      {error && <div className="sources-banner is-error" role="alert"><AlertCircle size={15} /><span>{error}</span></div>}
      {notice && <div className="sources-banner is-ok" role="status"><ShieldCheck size={15} /><span>{notice}</span></div>}

      {/* 1. Account Source Library */}
      <div className="os-settings-section-head">
        <h2><BookOpen size={15} /> {t(`我的外部来源库 (${count(loaded.library, library.length)})`, `Account source library (${count(loaded.library, library.length)})`)}</h2>
        <div className="sources-toolbar">
          <button type="button" disabled={loading} onClick={() => void loadAll()}>
            <RefreshCw size={12} />
            {loading ? t("读取中…", "Loading…") : t("刷新状态", "Refresh")}
          </button>
        </div>
      </div>
      <div className="os-settings-card sources-card">
        <p className="sources-note">
          {t(
            "添加一次即可在项目理解、简历精修与 JD 匹配中按需勾选复用；仓库事实需经你本人确认后才会进入 FactBase。",
            "Save once and select per task across project understanding, refinement, and JD matching. Personal contributions still require explicit confirmation before entering FactBase.",
          )}
        </p>
        {!loaded.library ? (
          <div className="sources-empty-box" role="status">{loading ? t("正在读取来源库…", "Loading sources…") : t("来源库暂不可用。", "Source library is unavailable.")}</div>
        ) : library.length === 0 ? (
          <div className="sources-empty-box">
            <BookOpen size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span>{t("尚未保存外部来源。在项目理解的「资料范围 → 远程链接」中预览授权时可一键加入来源库。", "No saved sources yet. Preview and attach any remote URL in Project Understanding to save it here.")}</span>
          </div>
        ) : (
          <ul className="sources-list">
            {library.map(item => (
              <li key={item.id}>
                <div className="sources-item-main">
                  <strong>{item.label}</strong>
                  <code>{item.url}</code>
                  <div className="sources-tags">
                    <span>{item.provider}</span>
                    <span>{item.sourceKind}</span>
                    {item.scope.branch && <span>{item.scope.branch}</span>}
                    {item.visibility !== "public" && (
                      <span className="is-private">
                        <Lock size={10} />
                        {item.contentEgressPolicy?.mode === "allow_specific_cloud"
                          ? t("私有 · 允许指定云端", "Private · Specific cloud")
                          : t("私有 · 仅本机模型", "Private · Local only")}
                      </span>
                    )}
                  </div>
                </div>
                <div className="sources-item-actions">
                  {item.visibility !== "public" && item.contentEgressPolicy?.mode !== "local_only" && (
                    <button
                      type="button"
                      onClick={() => {
                        setError("");
                        setNotice("");
                        void sourcesClient.updateLibraryPolicy(item.id, { mode: "local_only" }).then(updated => {
                          setLibrary(old => old.map(x => x.id === updated.id ? updated : x));
                          setNotice(t(`已将「${updated.label}」恢复为「仅本机模型处理」。`, `Reset "${updated.label}" to local-only processing.`));
                        }).catch(err => {
                          setError(err instanceof Error ? err.message : t("更新策略失败。", "Failed to update policy."));
                        });
                      }}
                    >
                      {t("收紧为仅本机", "Set local-only")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => {
                      setError("");
                      setNotice("");
                      void sourcesClient.removeLibraryItem(item.id).then(() => setLibrary(old => old.filter(x => x.id !== item.id))).catch(err => {
                        setError(err instanceof Error ? err.message : t("移除来源失败。", "Failed to remove source."));
                      });
                    }}
                  >
                    <Trash2 size={13} />
                    {t("移除", "Remove")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 2. Read-only PAT Vault */}
      <h2><KeyRound size={15} /> {t(`只读平台凭据库 (${count(loaded.credentials, credentials.length)})`, `Read-only PAT vault (${count(loaded.credentials, credentials.length)})`)}</h2>
      <div className="os-settings-card sources-card">
        <p className="sources-note">
          {t(
            "每条凭据严格绑定三元组（BetterMe 账号 · 平台实例地址 · 平台登录名），使用本机 OS 钥匙串/安全存储加密，拒绝明文回退，绝不发给跨域名重定向或模型。",
            "Every token is strictly bound to (BetterMe account, instance origin, platform login), encrypted via OS keychain/safeStorage with zero plaintext fallback, and never forwarded across origins or to models.",
          )}
        </p>
        <div className="sources-form-grid">
          <label>
            <span>{t("平台类型", "Platform")}</span>
            <select
              value={credPlatform}
              onChange={e => {
                const next = e.target.value as CredentialPlatform;
                setCredPlatform(next);
                setCredOrigin(DEFAULT_ORIGINS[next]);
              }}
            >
              <option value="github">GitHub</option>
              <option value="gitee">Gitee</option>
              <option value="gitlab">GitLab / 自建 GitLab</option>
              <option value="git_generic">通用 Git</option>
              <option value="notion">Notion</option>
              <option value="yuque">语雀</option>
              <option value="feishu">飞书</option>
            </select>
          </label>
          <label>
            <span>{t("备注名称", "Label")}</span>
            <input autoComplete="off" name="betterme-pat-label" value={credLabel} onChange={e => setCredLabel(e.target.value)} placeholder={t("如：GitHub 个人只读 PAT", "e.g. Personal GitHub read-only PAT")} />
          </label>
          <label>
            <span>{t("绑定实例 Origin", "Instance origin")}</span>
            <input autoComplete="off" autoCapitalize="off" spellCheck={false} name="betterme-pat-origin" value={credOrigin} onChange={e => setCredOrigin(e.target.value)} placeholder="https://github.com" />
          </label>
          <label>
            <span>{t("平台登录名 / 账号标识", "Platform account login")}</span>
            <input autoComplete="off" autoCapitalize="off" spellCheck={false} name="betterme-pat-account-id" value={credLogin} onChange={e => setCredLogin(e.target.value)} placeholder={t("如：octocat", "e.g. octocat")} />
          </label>
          <label className="sources-span-2">
            <span>{t("只读 Token / PAT（仅写入加密存储，不回显明文）", "Read-only token / PAT (encrypted at rest, never displayed again)")}</span>
            <input type="password" name="betterme-readonly-api-token" spellCheck={false} value={credToken} onChange={e => setCredToken(e.target.value)} placeholder="github_pat_... / glpat-... / secret_..." autoComplete="new-password" />
          </label>
        </div>
        <div className="sources-form-footer">
          <button
            type="button"
            className="sources-primary-btn"
            disabled={loading || savingCred || !credLabel.trim() || !credOrigin.trim() || !credLogin.trim() || !credToken.trim()}
            onClick={() => void handleSaveCredential()}
          >
            <Plus size={13} />
            {savingCred ? t("加密保存中…", "Encrypting…") : t("加密保存只读凭据", "Encrypt & save token")}
          </button>
        </div>

        {credentials.length > 0 && (
          <ul className="sources-list">
            {credentials.map(cred => (
              <li key={cred.id}>
                <div className="sources-item-main">
                  <strong>{cred.label}</strong>
                  <code>{cred.instanceOrigin} · @{cred.platformAccountLogin} · {cred.tokenHint}</code>
                  <div className="sources-tags">
                    <span>{cred.platform}</span>
                    <span>{cred.encryptionBackend}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="is-danger"
                  onClick={() => {
                    setError("");
                    setNotice("");
                    void sourcesClient.removeCredential(cred.id).then(() => setCredentials(old => old.filter(x => x.id !== cred.id))).catch(err => {
                      setError(err instanceof Error ? err.message : t("删除凭据失败。", "Failed to delete credential."));
                    });
                  }}
                >
                  <Trash2 size={13} />
                  {t("删除", "Delete")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 3. Trusted Enterprise Intranet Instances */}
      <h2><Server size={15} /> {t(`受信企业内网实例 (${count(loaded.instances, instances.length)})`, `Trusted intranet instances (${count(loaded.instances, instances.length)})`)}</h2>
      <div className="os-settings-card sources-card">
        <p className="sources-note">
          {t(
            "按 OWASP SSRF 边界，仅允许连接显式登记的协议 + 主机 + 端口（如 https://gitlab.company.internal:8443）。普通网页、README 外链、跨 Host 重定向与 Git 子模块均不得继承内网权限。",
            "Following OWASP SSRF boundaries, only explicitly registered exact protocol + host + port instances are reachable. Public web reads, README links, redirects, and git submodules never inherit intranet access.",
          )}
        </p>
        <div className="sources-form-grid">
          <label>
            <span>{t("实例平台", "Provider")}</span>
            <select value={instProvider} onChange={e => setInstProvider(e.target.value as typeof instProvider)}>
              <option value="gitlab">自建 GitLab</option>
              <option value="gitee">私有化 Gitee</option>
              <option value="git_generic">内网 Git 服务</option>
              <option value="yuque">私有化语雀</option>
              <option value="feishu">私有化飞书</option>
              <option value="web">内网文档站点</option>
            </select>
          </label>
          <label>
            <span>{t("实例名称", "Instance name")}</span>
            <input value={instLabel} onChange={e => setInstLabel(e.target.value)} placeholder={t("如：公司内部 GitLab", "e.g. Company GitLab")} />
          </label>
          <label className="sources-span-2">
            <span>{t("精确实例地址（仅协议 + 主机 + 端口）", "Exact origin (protocol + host + port only)")}</span>
            <input value={instOrigin} onChange={e => setInstOrigin(e.target.value)} placeholder="https://gitlab.company.internal:8443" />
          </label>
        </div>
        <div className="sources-form-footer">
          <button type="button" className="sources-primary-btn" disabled={loading || savingInst || !instLabel.trim() || !instOrigin.trim()} onClick={() => void handleRegisterInstance()}>
            <Plus size={13} />
            {savingInst ? t("登记中…", "Registering…") : t("登记受信内网实例", "Register intranet instance")}
          </button>
        </div>

        {instances.length > 0 && (
          <ul className="sources-list">
            {instances.map(inst => (
              <li key={inst.id}>
                <div className="sources-item-main">
                  <strong>{inst.label}</strong>
                  <code>{inst.origin}</code>
                  <div className="sources-tags">
                    <span>{inst.provider}</span>
                    <span>{inst.protocol}//{inst.hostname}:{inst.port}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="is-danger"
                  onClick={() => {
                    setError("");
                    setNotice("");
                    void sourcesClient.removeInstance(inst.id).then(() => setInstances(old => old.filter(x => x.id !== inst.id))).catch(err => {
                      setError(err instanceof Error ? err.message : t("移除实例失败。", "Failed to remove instance."));
                    });
                  }}
                >
                  <Trash2 size={13} />
                  {t("移除实例", "Remove")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
