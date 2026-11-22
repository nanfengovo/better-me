import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useReducedMotion, useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import { useSystemStatus } from "../../lib/use-system-status";
import { openSystemSettings, type SettingsSection } from "../../lib/settings-navigation";
import {
  formatDurationMs,
  formatTokens,
  type Health,
  type ModelUsage,
  type StatusItem,
} from "../../services/system-status-client";
import "./dynamic-island.css";

export const OPEN_STATUS_EVENT = "betterme:open-system-status";
const healthLabel: Record<Health, [string, string]> = {
  ok: ["运行正常", "Healthy"],
  warn: ["部分需关注", "Attention"],
  down: ["服务离线", "Offline"],
  unknown: ["待检测", "Standby"],
};
const kindLabel: Record<NonNullable<ModelUsage["kind"]>, [string, string]> = {
  model: ["直连", "API"],
  chatgpt: ["账号", "Plan"],
  native: ["CLI", "CLI"],
};

function statusLabel(item: StatusItem, t: UiTranslator) {
  const labels: Record<string, [string, string]> = {
    host: ["Agent 服务", "Agent service"],
    proxy: ["网络代理", "Network proxy"],
    runtimes: ["本机 CLI", "Local CLI"],
    models: ["模型通道", "Model channel"],
  };
  const entry = labels[item.id];
  return entry
    ? t(...entry)
    : item.id === "vork"
      ? t(item.label, item.label.replace("渲染 · ", "Renderer · "))
      : item.label;
}

function statusBadge(item: StatusItem, t: UiTranslator) {
  const labels: Record<string, string> = {
    在线: "Online",
    离线: "Offline",
    直连: "Direct",
    未检测: "Unchecked",
    可连接: "Reachable",
    不可达: "Unreachable",
    未知: "Unknown",
    可用: "Available",
    需配置: "Setup needed",
    异常: "Error",
    未安装: "Not installed",
    待登录: "Sign in",
    就绪: "Ready",
    待调用: "Standby",
    正常: "Healthy",
  };
  const badge = item.badge ?? item.detail;
  const failures = badge.match(/^(\d+) 失败$/);
  return t(badge, labels[badge] ?? (failures ? `${failures[1]} failed` : healthLabel[item.health][1]));
}

function Dot({ health }: { health: Health }) {
  return <span className="os-island-dot" data-health={health} aria-hidden="true" />;
}

type UsageViewTab = "models" | "recent" | "history";

export function DynamicIsland() {
  const { t, locale } = useUiPreferences();
  const reduceMotion = useReducedMotion();
  const status = useSystemStatus();
  const [open, setOpen] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [usageTab, setUsageTab] = useState<UsageViewTab>("models");
  const islandRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const initialized = useRef(false);
  const lastIssues = useRef("");
  const panelId = useId();

  const active = status.usage?.active[0];
  const totalTokens = status.totals.input + status.totals.output;
  const inputShare = totalTokens > 0 ? Math.round((status.totals.input / totalTokens) * 100) : 0;
  const usageAvailable = Boolean(status.usage);
  const hasReportedTokens = Boolean(
    status.usage && (!status.usage.models.length || status.usage.models.some((model) => model.metered)),
  );
  const tokenSummary = hasReportedTokens ? formatTokens(totalTokens) : "—";

  const usageMessages: Record<string, [string, string]> = {
    loading: ["正在读取用量…", "Loading usage…"],
    unauthorized: ["登录已失效，请重新登录", "Session expired. Sign in again."],
    unavailable: ["服务不可达，用量未知", "Service unavailable; usage unknown"],
    error: ["读取失败，请重试（不是零用量）", "Failed to load. Retry; this is not zero usage."],
    stale: ["刷新失败，下方为上次读取的数据", "Refresh failed; showing previously loaded data"],
    unknown: ["用量尚未读取", "Usage has not been read"],
  };
  const usageMessage = usageMessages[status.usageState];

  const show = () => {
    clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hideSoon = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      if (!islandRef.current?.contains(document.activeElement)) setOpen(false);
    }, 210);
  };

  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useEffect(() => {
    const toggle = () => setOpen((value) => !value);
    window.addEventListener(OPEN_STATUS_EVENT, toggle);
    return () => window.removeEventListener(OPEN_STATUS_EVENT, toggle);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".os-status-dots")) return;
      if (!islandRef.current?.contains(target)) setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if ((event.target as HTMLElement | null)?.closest?.("dialog[open]")) return;
      event.preventDefault();
      setAlert(null);
      setOpen(false);
      if (islandRef.current?.contains(document.activeElement)) {
        islandRef.current.querySelector<HTMLButtonElement>(".os-island-pill")?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  useEffect(() => {
    if (status.loading) return;
    const signature = status.issues.map((item) => item.id).join("|");
    if (!initialized.current) {
      initialized.current = true;
      lastIssues.current = signature;
      return;
    }
    const previous = lastIssues.current ? lastIssues.current.split("|") : [];
    const added = status.issues.find((item) => !previous.includes(item.id));
    lastIssues.current = signature;
    if (!added) return;
    setAlert(`${statusLabel(added, t)} · ${statusBadge(added, t)}`);
  }, [status.issues, status.loading, t]);

  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setAlert(null), 4_000);
    return () => clearTimeout(timer);
  }, [alert]);

  const state = open ? "expanded" : alert ? "alert" : active ? "active" : "idle";
  const [zhState, enState] = healthLabel[status.overall];
  const summaryText = status.loading
    ? t("检查中", "Checking")
    : status.issues.length
      ? t(`${status.issues.length} 项异常`, `${status.issues.length} issue${status.issues.length > 1 ? "s" : ""}`)
      : t(zhState, enState);
  const serviceRows = status.groups.flatMap((group) => group.items);
  const sinceTime = status.usage?.since
    ? new Date(status.usage.since).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : null;

  const jumpToSettings = (section?: SettingsSection) => {
    setOpen(false);
    openSystemSettings(section ?? "connections");
  };

  const findRuntimeUsage = (item: StatusItem): ModelUsage | undefined => {
    const models = status.usage?.models ?? [];
    const runtimeId = item.inspector?.runtimeId?.toLowerCase();
    const labelLower = item.label.toLowerCase();
    return models.find((m) => {
      const ml = m.label.toLowerCase();
      return (runtimeId && (ml === runtimeId || ml.includes(runtimeId))) || ml === labelLower || ml.includes(labelLower);
    });
  };

  const renderInspector = (item: StatusItem) => {
    const ins = item.inspector;
    const timeFmt = (iso: string) =>
      iso ? new Date(iso).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", { hour12: false }) : "—";

    if (item.id === "proxy" || ins?.kind === "proxy") {
      const modeMap: Record<string, [string, string]> = {
        direct: ["直接连接（不使用代理）", "Direct connection"],
        auto: ["自动探测本机代理", "Auto-detect local proxy"],
        manual: ["手动指定代理地址", "Manual proxy URL"],
      };
      const modeText = ins?.proxyMode ? t(...(modeMap[ins.proxyMode] ?? ["未知", "Unknown"])) : item.detail;
      return (
        <div className="os-island-inspector">
          <div className="os-island-kv">
            <span>{t("路由模式", "Mode")}</span>
            <strong>{modeText}</strong>
          </div>
          {ins?.activeProxyUrl && (
            <div className="os-island-kv">
              <span>{t("当前代理", "Active endpoint")}</span>
              <code>{ins.activeProxyUrl}</code>
            </div>
          )}
          {ins?.proxyCandidates && ins.proxyCandidates.length > 0 && (
            <div className="os-island-kv">
              <span>{t("本机端口探测", "Probed ports")}</span>
              <div className="os-island-tags">
                {ins.proxyCandidates.map((c) => (
                  <span key={c.url} className="os-island-tag" data-tone={c.reachable ? "ok" : "muted"}>
                    {c.url.replace(/^https?:\/\//, "")} · {c.reachable ? t("可达", "OK") : t("未响应", "Off")}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="os-island-inspector-actions">
            <button type="button" onClick={() => void status.retry()} disabled={status.refreshing}>
              <RefreshCw size={11} />
              <span>{t("重新探测", "Re-probe")}</span>
            </button>
            <button type="button" className="is-link" onClick={() => jumpToSettings("research")}>
              <span>{t("网络代理设置", "Proxy settings")}</span>
              <ArrowUpRight size={11} />
            </button>
          </div>
        </div>
      );
    }

    if (item.id === "host" || ins?.kind === "host") {
      const readyClis = serviceRows.filter((r) => r.id.startsWith("runtime:") && r.health === "ok").length;
      return (
        <div className="os-island-inspector">
          <div className="os-island-kv">
            <span>{t("服务地址", "Host address")}</span>
            <code>{ins?.hostOrigin ?? "http://127.0.0.1:5179"}</code>
          </div>
          <div className="os-island-kv">
            <span>{t("并发活跃调用", "Active calls")}</span>
            <strong>
              {status.usage?.active.length
                ? `${status.usage.active.length} (${status.usage.active.map((a) => a.label).join(", ")})`
                : t("0 个（空闲待命）", "0 (Idle)")}
            </strong>
          </div>
          <div className="os-island-kv">
            <span>{t("已就绪 CLI 引擎", "Ready CLI agents")}</span>
            <strong>{t(`${readyClis} 个本机 Agent 可调度`, `${readyClis} local CLI agents ready`)}</strong>
          </div>
          <div className="os-island-inspector-actions">
            <button type="button" onClick={() => void status.retry()} disabled={status.refreshing}>
              <RefreshCw size={11} />
              <span>{t("刷新自检", "Refresh")}</span>
            </button>
            <button type="button" className="is-link" onClick={() => jumpToSettings("connections")}>
              <span>{t("连接与模型设置", "Connection settings")}</span>
              <ArrowUpRight size={11} />
            </button>
          </div>
        </div>
      );
    }

    if (item.id.startsWith("runtime:") || ins?.kind === "runtime") {
      const matched = findRuntimeUsage(item);
      const tel = matched ? status.usage?.telemetry?.[matched.label] : undefined;
      const avgMs = matched && matched.calls > 0 && tel ? tel.totalDurationMs / matched.calls : 0;
      return (
        <div className="os-island-inspector">
          <div className="os-island-kv">
            <span>{t("引擎版本", "Version")}</span>
            <strong>{ins?.version || t("已安装（未报告版本号）", "Installed")}</strong>
          </div>
          {ins?.resolvedCommand && (
            <div className="os-island-kv">
              <span>{t("可执行命令", "Command")}</span>
              <code>{ins.resolvedCommand}</code>
            </div>
          )}
          <div className="os-island-kv">
            <span>{t("今日运行统计", "Today's stats")}</span>
            <strong>
              {matched
                ? t(
                    `${matched.calls} 次调用（失败 ${matched.failures}）· 均耗 ${formatDurationMs(avgMs)} · ${
                      matched.metered ? `${formatTokens(matched.inputTokens + matched.outputTokens)} tok` : "未上报 token"
                    }`,
                    `${matched.calls} calls (${matched.failures} err) · avg ${formatDurationMs(avgMs)} · ${
                      matched.metered ? `${formatTokens(matched.inputTokens + matched.outputTokens)} tok` : "unmetered"
                    }`,
                  )
                : t("今日 0 次调用 · 随时可调度", "0 calls today · Ready")}
            </strong>
          </div>
          {ins?.capabilities && ins.capabilities.length > 0 && (
            <div className="os-island-kv">
              <span>{t("支持能力", "Capabilities")}</span>
              <div className="os-island-tags">
                {ins.capabilities.map((cap) => (
                  <span key={cap} className="os-island-tag">
                    {cap}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="os-island-inspector-actions">
            <button type="button" onClick={() => void status.retry()} disabled={status.refreshing}>
              <RefreshCw size={11} />
              <span>{t("重新扫描", "Rescan")}</span>
            </button>
            <button type="button" className="is-link" onClick={() => jumpToSettings("tools")}>
              <span>{t("Agent 路由与工具", "Agent routing")}</span>
              <ArrowUpRight size={11} />
            </button>
          </div>
        </div>
      );
    }

    if (item.id === "vork" || ins?.kind === "vork") {
      return (
        <div className="os-island-inspector">
          <div className="os-island-kv">
            <span>{t("渲染核心", "Engine")}</span>
            <strong>{ins?.engine ?? "vork v0.2.0 (Rust + Slang)"}</strong>
          </div>
          <div className="os-island-kv">
            <span>{t("硬件加速", "GPU Device")}</span>
            <strong>{ins?.device ?? "Apple Silicon Metal GPU"}</strong>
          </div>
          <div className="os-island-kv">
            <span>{t("内置场景工坊", "3D Presets")}</span>
            <strong>
              {t(
                `${ins?.presetCount ?? 4} 套路径追踪场景（含专属 3D 品牌铭牌生成）`,
                `${ins?.presetCount ?? 4} path-traced scenes & 3D brand studio`,
              )}
            </strong>
          </div>
          <div className="os-island-inspector-actions">
            <button type="button" className="is-link" onClick={() => jumpToSettings("desktop")}>
              <span>{t("打开 3D 视觉工坊", "Open 3D Visual Studio")}</span>
              <ArrowUpRight size={11} />
            </button>
          </div>
        </div>
      );
    }

    // models / model:<label>
    const modelLabel = item.id.startsWith("model:") ? item.id.slice("model:".length) : undefined;
    const modelEntry = modelLabel ? status.usage?.models.find((m) => m.label === modelLabel) : undefined;
    const modelTel = modelLabel ? status.usage?.telemetry?.[modelLabel] : undefined;
    if (modelEntry) {
      const avgMs = modelEntry.calls > 0 && modelTel ? modelTel.totalDurationMs / modelEntry.calls : 0;
      const lastMs = modelTel?.lastDurationMs ?? 0;
      return (
        <div className="os-island-inspector">
          <div className="os-island-kv">
            <span>{t("调用与成功率", "Calls & reliability")}</span>
            <strong>
              {t(
                `${modelEntry.calls} 次调用 · ${modelEntry.failures} 次失败 (${Math.round(((modelEntry.calls - modelEntry.failures) / Math.max(1, modelEntry.calls)) * 100)}%)`,
                `${modelEntry.calls} calls · ${modelEntry.failures} failed`,
              )}
            </strong>
          </div>
          <div className="os-island-kv">
            <span>{t("响应耗时", "Latency")}</span>
            <strong>
              {t(
                `平均 ${formatDurationMs(avgMs)} · 最近 ${formatDurationMs(lastMs)}`,
                `Avg ${formatDurationMs(avgMs)} · Last ${formatDurationMs(lastMs)}`,
              )}
            </strong>
          </div>
          <div className="os-island-kv">
            <span>{t("Token 明细", "Tokens")}</span>
            <strong>
              {modelEntry.metered
                ? `${t("输入", "In")} ${formatTokens(modelEntry.inputTokens)} / ${t("输出", "Out")} ${formatTokens(modelEntry.outputTokens)}${
                    modelTel?.cachedInputTokens ? ` (${t("缓存", "Cache")} ${formatTokens(modelTel.cachedInputTokens)})` : ""
                  }`
                : t("该 CLI 通道未返回 Token 计量头", "Unmetered CLI runtime")}
            </strong>
          </div>
          {modelEntry.lastAt && (
            <div className="os-island-kv">
              <span>{t("最近活跃", "Last active")}</span>
              <strong>{timeFmt(modelEntry.lastAt)}</strong>
            </div>
          )}
          <div className="os-island-inspector-actions">
            <button type="button" className="is-link" onClick={() => jumpToSettings("connections")}>
              <span>{t("切换模型与通道", "Model settings")}</span>
              <ArrowUpRight size={11} />
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="os-island-inspector">
        <p className="os-island-inspector-note">
          {t(
            "模型通道采用被动零损耗观测：不主动发送付费探针，首次发起伴写、岗位匹配或对话后将自动记录每个模型的响应耗时、成功率与 Token。",
            "Passive zero-cost observation: health, latency, and tokens are recorded automatically on your first real call without paid probes.",
          )}
        </p>
        <div className="os-island-inspector-actions">
          <button type="button" className="is-link" onClick={() => jumpToSettings("connections")}>
            <span>{t("查看模型与 API 配置", "View model & API settings")}</span>
            <ArrowUpRight size={11} />
          </button>
        </div>
      </div>
    );
  };

  const recentCalls = status.usage?.recentCalls ?? [];
  const historyDays = status.usage?.history ?? [];

  return (
    <div className="os-island-anchor">
      <div
        ref={islandRef}
        className="os-island"
        data-state={state}
        data-health={status.overall}
        data-reduce-motion={Boolean(reduceMotion)}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") show();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") hideSoon();
        }}
        onFocus={() => clearTimeout(closeTimer.current)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hideSoon();
        }}
      >
        <button
          type="button"
          className="os-island-pill"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t(
            `系统状态：${summaryText}，今日 ${tokenSummary} tokens`,
            `System status: ${summaryText}, ${tokenSummary} tokens today`,
          )}
          onClick={() => {
            clearTimeout(closeTimer.current);
            setOpen(true);
          }}
        >
          <Dot health={alert ? "down" : active ? "ok" : status.overall} />
          {state === "alert" ? (
            <span className="os-island-text">{alert}</span>
          ) : state === "active" && active ? (
            <>
              <span className="os-island-text">{active.label}</span>
              <span className="os-island-wave" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <span className="os-island-chip">
                {tokenSummary}
                <small>tok</small>
              </span>
            </>
          ) : (
            <>
              <span className="os-island-text">
                {open && active ? `${t("运行中", "Running")} · ${active.label}` : summaryText}
              </span>
              <span className="os-island-trailing">
                <span className="os-island-chip">
                  {tokenSummary}
                  <small>tok</small>
                </span>
                <ChevronDown size={12} className="os-island-chevron" aria-hidden="true" />
              </span>
            </>
          )}
        </button>

        <div
          id={panelId}
          className="os-island-panel"
          role="region"
          aria-label={t("系统状态与模型用量", "System status and model usage")}
          inert={!open}
        >
          <div className="os-island-panel-inner">
            <section className="os-island-section" aria-label={t("服务与引擎", "Services and engines")}>
              <header className="os-island-section-head">
                <h3>{t("服务与引擎", "Services & Engines")}</h3>
                <span>
                  {status.issues.length
                    ? t(`${status.issues.length} 项需关注`, `${status.issues.length} warning`)
                    : status.overall === "ok"
                      ? t("链路就绪 · 点击查看详情", "Ready · Click for details")
                      : t("部分状态未知", "Some status unknown")}
                </span>
              </header>
              <ul className="os-island-surface os-island-list">
                {serviceRows.length ? (
                  serviceRows.map((item) => {
                    const label = statusLabel(item, t);
                    const metaText = item.meta
                      ? t(item.meta, item.meta === "自动" ? "Auto" : item.meta.replace(" 次", " calls"))
                      : null;
                    const isExpanded = selectedItemId === item.id;
                    return (
                      <li key={item.id} className="os-island-item" data-expanded={isExpanded || undefined}>
                        <button
                          type="button"
                          className="os-island-row os-island-row-btn"
                          aria-expanded={isExpanded}
                          onClick={() => setSelectedItemId(isExpanded ? null : item.id)}
                        >
                          <Dot health={item.standby ? "ok" : item.health} />
                          <span className="os-island-name" title={label}>
                            {label}
                          </span>
                          {metaText && (
                            <span className="os-island-sub" title={metaText}>
                              {metaText}
                            </span>
                          )}
                          <span
                            className="os-island-badge"
                            data-health={item.standby ? "standby" : item.health}
                          >
                            {statusBadge(item, t)}
                          </span>
                          <ChevronRight
                            size={12}
                            className="os-island-row-chevron"
                            data-open={isExpanded || undefined}
                            aria-hidden="true"
                          />
                        </button>
                        {isExpanded && renderInspector(item)}
                      </li>
                    );
                  })
                ) : (
                  <li className="os-island-item">
                    <div className="os-island-row">
                      <Dot health="unknown" />
                      <span className="os-island-name">{t("正在读取服务状态", "Checking services")}</span>
                    </div>
                  </li>
                )}
              </ul>
            </section>

            <section className="os-island-section" aria-label={t("今日模型用量", "Today's model usage")}>
              <header className="os-island-section-head">
                <h3>{t("今日已上报 Token", "Reported tokens today")}</h3>
                <div className="os-island-view-tabs" role="tablist" aria-label={t("遥测统计视角", "Telemetry views")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={usageTab === "models"}
                    className={`os-island-view-tab ${usageTab === "models" ? "is-active" : ""}`}
                    onClick={() => setUsageTab("models")}
                  >
                    {t("按 Agent", "Agents")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={usageTab === "recent"}
                    className={`os-island-view-tab ${usageTab === "recent" ? "is-active" : ""}`}
                    onClick={() => setUsageTab("recent")}
                  >
                    {t("最近调用", "Recent")}
                    {recentCalls.length > 0 && <small>{recentCalls.length}</small>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={usageTab === "history"}
                    className={`os-island-view-tab ${usageTab === "history" ? "is-active" : ""}`}
                    onClick={() => setUsageTab("history")}
                  >
                    {t("7 日", "7d")}
                  </button>
                </div>
              </header>
              <div className="os-island-surface os-island-usage-card">
                {usageMessage && (
                  <p className="os-island-usage-alert" role="status">
                    {t(...usageMessage)}{" "}
                    <button type="button" disabled={status.refreshing} onClick={() => void status.retry()}>
                      {t("重试", "Retry")}
                    </button>
                  </p>
                )}
                <div className="os-island-meter-summary">
                  <div className="os-island-meter-total">
                    <strong>{tokenSummary}</strong>
                    <span>tokens</span>
                  </div>
                  <div className="os-island-meter-legend" hidden={!usageAvailable}>
                    <span data-tone="in">
                      <i />
                      {t("输入", "In")} {hasReportedTokens ? formatTokens(status.totals.input) : "—"}
                    </span>
                    <span data-tone="out">
                      <i />
                      {t("输出", "Out")} {hasReportedTokens ? formatTokens(status.totals.output) : "—"}
                    </span>
                    <span>
                      {status.totals.calls} {t("次", "calls")}
                    </span>
                  </div>
                </div>
                <div className="os-island-ratio" aria-hidden="true">
                  {totalTokens > 0 && (
                    <>
                      <span className="os-island-ratio-in" style={{ width: `${inputShare}%` }} />
                      <span className="os-island-ratio-out" style={{ width: `${100 - inputShare}%` }} />
                    </>
                  )}
                </div>

                {/* View 1: Per-Agent / Per-Model Breakdown (kept mounted for test & instant tab switch) */}
                <div hidden={usageTab !== "models"}>
                  {status.usage?.models.length ? (
                    <ul className="os-island-models">
                      {status.usage.models.map((model) => {
                        const modelTotal = model.inputTokens + model.outputTokens;
                        const share = model.metered && totalTokens > 0 ? (modelTotal / totalTokens) * 100 : 0;
                        const kind = model.kind ? kindLabel[model.kind] : undefined;
                        const tel = status.usage?.telemetry?.[model.label];
                        const avgMs = model.calls > 0 && tel ? tel.totalDurationMs / model.calls : 0;
                        return (
                          <li key={model.label} className="os-island-model">
                            <div className="os-island-model-top">
                              <div className="os-island-model-title">
                                <strong title={model.label}>{model.label}</strong>
                                {kind && <span className="os-island-kind">{t(kind[0], kind[1])}</span>}
                                {avgMs > 0 && (
                                  <span className="os-island-latency" title={t("平均响应耗时", "Average latency")}>
                                    {formatDurationMs(avgMs)}
                                  </span>
                                )}
                                {model.failures > 0 && (
                                  <span className="os-island-badge" data-health="down">
                                    {model.failures} {t("失败", "err")}
                                  </span>
                                )}
                              </div>
                              <div className="os-island-model-nums">
                                {model.metered ? (
                                  <>
                                    <span>
                                      {formatTokens(model.inputTokens)} / {formatTokens(model.outputTokens)}
                                    </span>
                                    <strong>{formatTokens(modelTotal)}</strong>
                                  </>
                                ) : (
                                  <span className="os-island-unmetered">{t("未上报 token", "Unmetered")}</span>
                                )}
                                <small>
                                  {model.calls}
                                  {t("次", "×")}
                                </small>
                              </div>
                            </div>
                            {share > 0 && (
                              <div className="os-island-model-bar" aria-hidden="true">
                                <span style={{ width: `${share}%` }} />
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="os-island-empty">
                      {status.usage
                        ? t("今日暂无模型调用记录", "No model calls recorded today")
                        : t("尚无可显示的用量数据", "No usage data available")}
                    </p>
                  )}
                </div>

                {/* View 2: Recent Call Trace Ring (last 15 calls) */}
                {usageTab === "recent" && (
                  <div className="os-island-subview">
                    {recentCalls.length > 0 ? (
                      <ul className="os-island-recent-list">
                        {recentCalls.map((call, idx) => {
                          const kind = kindLabel[call.kind];
                          const timeStr = call.at
                            ? new Date(call.at).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
                                hour12: false,
                              })
                            : "—";
                          const hasTok = typeof call.inputTokens === "number" && typeof call.outputTokens === "number";
                          return (
                            <li key={`${call.at}-${idx}`} className="os-island-recent-row">
                              <Dot health={call.ok ? "ok" : "down"} />
                              <span className="os-island-recent-time">{timeStr}</span>
                              <strong className="os-island-recent-name" title={call.label}>
                                {call.label}
                              </strong>
                              {kind && <span className="os-island-kind">{t(kind[0], kind[1])}</span>}
                              <span className="os-island-recent-dur">{formatDurationMs(call.durationMs)}</span>
                              <span className="os-island-recent-tok">
                                {hasTok
                                  ? `${formatTokens((call.inputTokens ?? 0) + (call.outputTokens ?? 0))} tok`
                                  : t("未计量", "CLI")}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="os-island-empty">
                        {t("今日尚未产生调用流水，发起对话或伴写后实时记录。", "No recent calls yet today.")}
                      </p>
                    )}
                  </div>
                )}

                {/* View 3: 7-Day Rolling Daily History */}
                {usageTab === "history" && (
                  <div className="os-island-subview">
                    {historyDays.length > 0 ? (
                      <ul className="os-island-history-list">
                        {(() => {
                          const maxTok = Math.max(
                            1,
                            ...historyDays.map((d) => d.inputTokens + d.outputTokens),
                          );
                          const maxCalls = Math.max(1, ...historyDays.map((d) => d.calls));
                          return historyDays.map((dayItem) => {
                            const dayTotal = dayItem.inputTokens + dayItem.outputTokens;
                            const pct =
                              dayTotal > 0
                                ? Math.max(6, Math.round((dayTotal / maxTok) * 100))
                                : Math.max(6, Math.round((dayItem.calls / maxCalls) * 100));
                            return (
                              <li key={dayItem.day} className="os-island-history-row">
                                <span className="os-island-history-day">{dayItem.day.slice(5)}</span>
                                <div className="os-island-history-bar-wrap" aria-hidden="true">
                                  <span className="os-island-history-bar" style={{ width: `${pct}%` }} />
                                </div>
                                <strong className="os-island-history-tok">
                                  {dayTotal > 0 ? `${formatTokens(dayTotal)} tok` : t("未计量", "CLI")}
                                </strong>
                                <small className="os-island-history-calls">
                                  {dayItem.calls}
                                  {t("次", "×")}
                                </small>
                              </li>
                            );
                          });
                        })()}
                      </ul>
                    ) : (
                      <p className="os-island-empty">
                        {t("暂无近 7 日历史记录，产生调用后将自动按日归档留存。", "No 7-day history recorded yet.")}
                      </p>
                    )}
                  </div>
                )}

                <div className="os-island-usage-footnote">
                  <span>
                    {sinceTime ? `${t(`${sinceTime} 起`, `Since ${sinceTime}`)} · ` : ""}
                    {t("仅统计已上报 token（不含未计量调用）", "Reported tokens only (unmetered calls excluded)")}
                  </span>
                  {status.usage?.receivedAt && (
                    <span>
                      {t("更新于 ", "Updated ")}
                      {new Date(status.usage.receivedAt).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US")}
                    </span>
                  )}
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

export function StatusDots() {
  const { t } = useUiPreferences();
  const status = useSystemStatus();
  const [zhState, enState] = healthLabel[status.overall];
  return (
    <button
      type="button"
      className="os-status-dots"
      aria-label={t(`系统状态：${zhState}`, `System status: ${enState}`)}
      title={t("查看服务、CLI 与模型状态", "View services, CLI and model status")}
      onClick={() => window.dispatchEvent(new window.Event(OPEN_STATUS_EVENT))}
    >
      <Dot health={status.overall} />
    </button>
  );
}
