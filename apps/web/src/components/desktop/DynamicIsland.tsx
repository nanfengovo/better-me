import { estimateModelCost, formatPriceRateSummary, formatUsdCost, type ModelCostEstimate } from "@better-me/core";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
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
import { dispatchGlassToast } from "./DesktopToastStack";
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
    jobs: ["岗位服务", "Job service"],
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
    连接未就绪: "Connection unavailable",
    鉴权失败: "Authentication failed",
    健康检查异常: "Invalid health response",
    部分读线程未就绪: "Some readers unavailable",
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

function describeModelCost(estimate: ModelCostEstimate, t: UiTranslator, locale: string) {
  const amount = estimate.costUsd === null ? "" : formatUsdCost(estimate.costUsd);
  const rate = estimate.rate ? formatPriceRateSummary(estimate.rate, locale) : "";
  const family = estimate.matchQuality === "family_fallback" && estimate.matchedModelId
    ? t(`按同系 ${estimate.matchedModelId} 折算`, `via ${estimate.matchedModelId} family rate`) : "";
  const freshness = estimate.freshness === "cached_fallback" ? t("缓存单价（官网更新失败）", "cached rate (official check failed)")
    : estimate.freshness === "seed_fallback" ? t("内置缓存单价", "built-in cached rate")
    : estimate.freshness === "live"
      ? estimate.rate?.sourceTier === "registry" ? t("目录已同步", "Registry prices synced") : t("官网已同步", "Official prices synced")
      : "";
  const detail = [rate, family, freshness].filter(Boolean).join(" · ");
  switch (estimate.billingMode) {
    case "api":
      return { label: amount, detail };
    case "plan-equivalent":
      return {
        label: t(`折合 ${amount}`, `${amount} eq.`),
        detail: t(`套餐用量按 API 单价折算 · ${detail}`, `Plan usage at equivalent API rates · ${detail}`),
      };
    case "local-free": {
      const reference = estimate.referenceRate;
      if (reference && estimate.referenceCostUsd !== undefined) {
        const amount = formatUsdCost(estimate.referenceCostUsd);
        const rateSummary = formatPriceRateSummary(reference, locale);
        const source = estimate.referenceMatchQuality === "size_tier_fallback"
          ? t("按参数档位估算", "Parameter-size tier estimate")
          : estimate.referenceFreshness === "user_override" ? t("自定义单价", "Custom rate")
            : reference.sourceTier === "seed" ? t("内置参考价", "Built-in reference")
              : reference.sourceUrl?.startsWith("https://openrouter.ai/") ? "OpenRouter" : "models.dev";
        const sourceNote = estimate.referenceFreshness === "cached_fallback"
          ? `${source} · ${t("本地缓存", "Local cache")}` : source;
        return {
          label: t(`本地 · 参考 ${amount}`, `Local · ref ${amount}`),
          detail: t(`本地推理免费（实际 $0.00）· 云端参考价：${rateSummary}（${sourceNote}）`,
            `Local inference is free (actual $0.00) · Cloud reference rate: ${rateSummary} (${sourceNote})`),
          inspector: t(`本地免费 ($0.00) · 云端参考 ${amount}`, `Local free ($0.00) · Cloud reference ${amount}`)
            + ` · ${rateSummary} · ${sourceNote}`,
        };
      }
      return { label: t("本地免费", "Free"), detail: t("本地推理无 API 费用", "Local inference has no API charge") };
    }
    case "plan":
      return { label: t("未定价", "N/A"), detail: t("套餐用量，未收录对应 API 单价", "Plan usage with no listed API rate") };
    case "unmetered":
      return { label: "—", detail: t("未上报 token", "No tokens reported") };
    case "unknown":
      return { label: t("未定价", "N/A"), detail: t("未收录该模型单价", "No listed rate for this model") };
  }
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
  const wasOpen = useRef(false);
  const initialized = useRef(false);
  const lastIssues = useRef("");
  const panelId = useId();

  const active = status.usage?.active[0];
  const totalTokens = status.totals.input + status.totals.output;
  const inputShare = totalTokens > 0 ? Math.round((status.totals.input / totalTokens) * 100) : 0;
  const usageAvailable = Boolean(status.usage);
  const { refreshingPricing, refreshPricing } = status;
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (opening && usageAvailable && !refreshingPricing) void refreshPricing?.({ reason: "panel_open" });
  }, [open, usageAvailable, refreshingPricing, refreshPricing]);

  const hasReportedTokens = Boolean(
    status.usage && (!status.usage.models.length || status.usage.models.some((model) => model.metered)),
  );
  const tokenSummary = hasReportedTokens ? formatTokens(totalTokens) : "—";
  const { totalEstimatedUsd, apiCostUsd, planEquivalentUsd, hasApiCost, hasPlanEquivalent, allLocalFree, unpricedMeteredCount, localReferenceUsd, hasLocalReference } = status.costSummary;
  const { freshness, failedProviders, oldestCachedAt, pricedModelCount } = status.costSummary;
  const isCached = freshness === "cached_fallback" || freshness === "seed_fallback";
  const providerNames: Record<string, string> = { openai: "OpenAI", deepseek: "DeepSeek", gemini: "Gemini", anthropic: "Anthropic", registry: "models.dev", openrouter: "OpenRouter" };
  const failedNames = failedProviders.map(provider => providerNames[provider] ?? provider).join(t("、", ", "));
  const sources = Object.values(status.pricing?.sources ?? {});
  const formatPricingTime = (iso: string) =>
    new Date(iso).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const cacheAt = sources.filter(source => failedProviders.includes(source.provider))
    .flatMap(source => source.lastSuccessAt ? [source.lastSuccessAt] : []).sort()[0] ?? oldestCachedAt;
  const lastSyncAt = sources.filter(source => source.status === "ok" && source.provider !== "registry" && source.provider !== "openrouter")
    .flatMap(source => source.lastSuccessAt ? [source.lastSuccessAt] : []).sort().at(-1);
  const failureSource = failedNames ? t(`（${failedNames}）`, ` (${failedNames})`) : "";
  const cachedSuffix = isCached ? t("（缓存单价）", " (cached)") : "";
  const partialCost = unpricedMeteredCount > 0;
  const missingRates = t("部分已计量模型的单价未收录", "Some metered models have no listed rate");
  const planDetail = t("套餐覆盖的用量，按 API 单价折算", "Usage covered by the plan, valued at API list rates");
  const compactCost = totalEstimatedUsd === null ? "" : formatUsdCost(totalEstimatedUsd, { compact: true });
  const pillCost = !hasReportedTokens || totalEstimatedUsd === null ? ""
    : allLocalFree ? localReferenceUsd >= 0.001
      ? t(`本地·省${formatUsdCost(localReferenceUsd, { compact: true })}`, `Local · save ${formatUsdCost(localReferenceUsd, { compact: true })}`)
      : t("本地", "Local")
    : `${hasPlanEquivalent ? "≈" : ""}${compactCost}${partialCost ? "+" : ""}`;
  const apiAmount = formatUsdCost(apiCostUsd);
  const planAmount = formatUsdCost(planEquivalentUsd);
  const todayCost = [
    hasApiCost ? t(`约 ${apiAmount}`, `~${apiAmount}`) : "",
    hasPlanEquivalent ? t(`折合 ${planAmount}`, `~${planAmount} eq.`) : "",
    allLocalFree ? t("本地 $0.00", "Local $0.00") : "",
  ].filter(Boolean).join(" · ");
  const todayCostLabel = todayCost ? `${todayCost}${partialCost ? "+" : ""}`
    : hasReportedTokens && totalTokens > 0 && partialCost ? t("未收录单价", "Rate N/A") : "";
  const localSavings = hasLocalReference && (allLocalFree || localReferenceUsd > 0)
    ? allLocalFree
      ? t(`省约 ${formatUsdCost(localReferenceUsd)}`, `Saved ~${formatUsdCost(localReferenceUsd)}`)
      : t(`本地省 ${formatUsdCost(localReferenceUsd)}`, `Local saved ${formatUsdCost(localReferenceUsd)}`)
    : "";
  const todayCostTitle = [hasPlanEquivalent ? planDetail : "", partialCost ? missingRates : ""].filter(Boolean).join(" · ");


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
  const openedByHoverAt = useRef(0);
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
    const resolveElement = (raw: EventTarget | null): Element | null => {
      if (!raw) return null;
      if (typeof Element !== "undefined" && raw instanceof Element) return raw;
      if (typeof (raw as { closest?: unknown }).closest === "function") return raw as Element;
      const parent = (raw as { parentElement?: unknown }).parentElement;
      if (parent && typeof Element !== "undefined" && parent instanceof Element) return parent;
      return null;
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = resolveElement(event.target);
      if (target?.closest(".os-status-dots")) return;
      if (!target || !islandRef.current?.contains(target)) setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = resolveElement(event.target);
      if (target?.closest("dialog[open]")) return;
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
    const summaryLabel = statusLabel(added, t);
    const badgeText = statusBadge(added, t);
    setAlert(`${summaryLabel} · ${badgeText}`);
    dispatchGlassToast({
      id: `status-${added.id}`,
      title: summaryLabel,
      body: added.detail,
      badge: badgeText,
      tone: added.health === "down" ? "rose" : "amber",
    });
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
  const healthyServicesCount = serviceRows.filter((item) => item.standby || item.health === "ok").length;
  const totalServicesCount = Math.max(1, serviceRows.length);
  const readyClisCount = serviceRows.filter((item) => item.id.startsWith("runtime:") && (item.standby || item.health === "ok")).length;
  const topModel = status.usage?.models[0];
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

    if (item.id === "jobs" || ins?.kind === "jobs") {
      const modeLabel =
        ins?.jobMode === "runtime"
          ? t("桌面端托管服务", "Desktop managed service")
          : ins?.jobMode === "dev-local"
            ? t("本地开发引导服务", "Local dev bootstrap")
            : t("未连接本机服务", "Public / unconnected");
      return (
        <div className="os-island-inspector">
          <p className="os-island-inspector-note">
            {t(
              "本机岗位索引与后台寻岗服务，用于岗位地图检索、招聘官网直连抓取及后台机会监听；未开启时不影响简历编辑与 AI 对话。",
              "Local job index & discovery service for Job Atlas, employer career scraping, and watchlists. Resume editing and AI chat still work without it.",
            )}
          </p>
          <div className="os-island-kv">
            <span>{t("健康检查", "Health check")}</span>
            <strong>{statusBadge(item, t)}</strong>
          </div>
          <div className="os-island-kv">
            <span>{t("运行模式", "Mode")}</span>
            <strong>{modeLabel}</strong>
          </div>
          {ins?.jobEndpoint && (
            <div className="os-island-kv">
              <span>{t("服务地址", "Endpoint")}</span>
              <code>{ins.jobEndpoint}</code>
            </div>
          )}
          {item.health !== "ok" && (
            <>
              {ins?.jobError && (
                <div className="os-island-kv">
                  <span>{t("诊断信息", "Diagnostic")}</span>
                  <strong>{ins.jobError}</strong>
                </div>
              )}
              <p className="os-island-inspector-note">
                {t(
                  "排查建议：确认本机岗位服务（@better-me/job-service）已启动或端口未被拦截，然后点击「重新探测」；也可前往「信息源设置」查看配置。",
                  "Tip: Make sure the local job service (@better-me/job-service) is running, then click Re-probe, or check Sources settings.",
                )}
              </p>
            </>
          )}
          <div className="os-island-inspector-actions">
            <button type="button" onClick={() => void status.retry()} disabled={status.refreshing}>
              <RefreshCw size={11} />
              <span>{t("重新探测", "Re-probe")}</span>
            </button>
            <button type="button" className="is-link" onClick={() => jumpToSettings("sources")}>
              <span>{t("信息源与岗位设置", "Sources settings")}</span>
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
      const cost = describeModelCost(estimateModelCost({ ...modelEntry, cachedInputTokens: modelTel?.cachedInputTokens }, status.pricing), t, locale);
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
          <div className="os-island-kv">
            <span>{t("参考花费", "Est. cost")}</span>
            <strong>{cost.inspector ?? `${cost.label} · ${cost.detail}`}</strong>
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
  const showsPillCost = hasReportedTokens && totalEstimatedUsd !== null;
  const tokenChip = (
    <span className="os-island-chip">
      {tokenSummary}
      <small>tok</small>
      {showsPillCost && (
        <span className="os-island-cost-val" data-freshness={freshness} title={`${todayCostTitle || pillCost}${cachedSuffix}`}>
          <span className="os-island-cost-sep" aria-hidden="true">·</span>
          {pillCost}
          {isCached && <i className="os-island-cost-stale-dot" aria-hidden="true" />}
        </span>
      )}
    </span>
  );

  return (
    <div className="os-island-anchor">
      <div
        ref={islandRef}
        className="os-island"
        data-state={state}
        data-has-cost={showsPillCost || undefined}
        data-health={status.overall}
        data-reduce-motion={Boolean(reduceMotion)}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") {
            if (!open) openedByHoverAt.current = Date.now();
            show();
          }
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
          title={showsPillCost ? `${pillCost}${cachedSuffix}` : undefined}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t(
            `系统状态：${summaryText}，今日 ${tokenSummary} tokens${showsPillCost ? `，参考花费 ${pillCost}${cachedSuffix}` : ""}`,
            `System status: ${summaryText}, ${tokenSummary} tokens today${showsPillCost ? `, estimated cost ${pillCost}${cachedSuffix}` : ""}`,
          )}
          onClick={() => {
            clearTimeout(closeTimer.current);
            if (open && Date.now() - openedByHoverAt.current < 400) {
              openedByHoverAt.current = 0;
              return;
            }
            openedByHoverAt.current = 0;
            setOpen((value) => !value);
          }}
        >
          <Dot health={alert ? "down" : active ? "ok" : status.overall} />
          {state === "alert" ? (
            <><span className="os-island-text">{alert}</span>{showsPillCost && tokenChip}</>
          ) : state === "active" && active ? (
            <>
              <span className="os-island-text">{active.label}</span>
              <span className="os-island-wave" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              {tokenChip}
            </>
          ) : (
            <>
              <span className="os-island-text">
                {open && active ? `${t("运行中", "Running")} · ${active.label}` : summaryText}
              </span>
              <span className="os-island-trailing">
                {tokenChip}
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
            <div className="os-island-bento">
              <div className="os-island-bento-head">
                <span className="os-island-bento-title">
                  <i aria-hidden="true">✦</i>
                  {t("AI 额度与引擎管家", "AI Quota & Engine Hub")}
                </span>
                <div className="os-island-bento-pills">
                  <span className="os-island-bento-pill is-blue">
                    ⚡ {healthyServicesCount}/{serviceRows.length || 0} {t("在线", "Online")}
                  </span>
                  <span className="os-island-bento-pill is-green">
                    ✦ {t("今日", "Today")} {tokenSummary}
                  </span>
                </div>
              </div>
              <div className="os-island-bento-cards">
                <div className="os-island-bento-card" data-accent="cyan">
                  <small>{t("活跃引擎", "Engine")}</small>
                  <strong title={active?.label ?? topModel?.label ?? t("待命就绪", "Standby")}>
                    {active?.label ?? topModel?.label ?? t("待命就绪", "Standby")}
                  </strong>
                  <div className="os-island-bento-bar" aria-hidden="true">
                    <span
                      style={
                        {
                          "--bar-scale": (
                            (active ? 86 : topModel ? Math.min(100, Math.max(20, inputShare || 56)) : 28) / 100
                          ).toFixed(3),
                        } as CSSProperties
                      }
                    />
                  </div>
                </div>
                <div className="os-island-bento-card" data-accent="emerald">
                  <small>{t("费用与节省", "Cost & Save")}</small>
                  <strong title={todayCostTitle || undefined}>
                    {todayCostLabel || localSavings || t("本地 $0.00", "Local $0.00")}
                  </strong>
                  <div className="os-island-bento-bar" aria-hidden="true">
                    <span
                      style={
                        {
                          "--bar-scale": (
                            (hasReportedTokens && totalTokens > 0 ? Math.min(100, Math.max(24, 100 - inputShare)) : 24) /
                            100
                          ).toFixed(3),
                        } as CSSProperties
                      }
                    />
                  </div>
                </div>
                <div className="os-island-bento-card" data-accent="indigo">
                  <small>{t("通道与 CLI", "Runtimes")}</small>
                  <strong>
                    {t(`${readyClisCount} 引擎 · ${status.totals.calls} 次`, `${readyClisCount} CLI · ${status.totals.calls}×`)}
                  </strong>
                  <div className="os-island-bento-bar" aria-hidden="true">
                    <span
                      style={
                        {
                          "--bar-scale": (
                            (serviceRows.length ? Math.max(16, Math.round((healthyServicesCount / totalServicesCount) * 100)) : 32) /
                            100
                          ).toFixed(3),
                        } as CSSProperties
                      }
                    />
                  </div>
                </div>
              </div>
            </div>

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
                    id={`${panelId}-tab-models`}
                    aria-controls={`${panelId}-panel-models`}
                    aria-selected={usageTab === "models"}
                    className={`os-island-view-tab ${usageTab === "models" ? "is-active" : ""}`}
                    onClick={() => setUsageTab("models")}
                  >
                    {t("按 Agent", "Agents")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id={`${panelId}-tab-recent`}
                    aria-controls={`${panelId}-panel-recent`}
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
                    id={`${panelId}-tab-history`}
                    aria-controls={`${panelId}-panel-history`}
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
                    {todayCostLabel && <span className="os-island-meter-cost" title={todayCostTitle || undefined}>{todayCostLabel}</span>}
                    {localSavings && <span className="os-island-local-savings" title={t("本地推理实际 $0.00，按云端参考价估算", "Actual local cost $0.00, compared with cloud reference rates")}>{localSavings}</span>}
                    {todayCostLabel && isCached && <span className="os-island-pricing-badge" data-freshness={freshness}>
                      {freshness === "cached_fallback" ? t("缓存单价", "Cached") : t("内置缓存", "Seed cache")}
                    </span>}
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
                    <span className="os-island-meter-calls">
                      <span className="os-island-meter-sep" aria-hidden="true">·</span>
                      {status.totals.calls} {t("次", "calls")}
                    </span>
                  </div>
                </div>
                <div className="os-island-ratio" aria-hidden="true">
                  {totalTokens > 0 && (
                    <>
                      <span
                        className="os-island-ratio-in"
                        style={{ "--ratio-scale": (inputShare / 100).toFixed(3) } as CSSProperties}
                      />
                      <span
                        className="os-island-ratio-out"
                        style={{ "--ratio-scale": ((100 - inputShare) / 100).toFixed(3) } as CSSProperties}
                      />
                    </>
                  )}
                </div>

                {(freshness === "cached_fallback" || failedProviders.includes("openrouter") || failedProviders.includes("registry")) && (
                  <div className="os-island-pricing-alert" role="status">
                    <span>{cacheAt ? t(
                      `定价刷新失败${failureSource}，已使用本地缓存单价（${formatPricingTime(cacheAt)}）`,
                      `Price check failed${failureSource}. Using local cache (${formatPricingTime(cacheAt)})`,
                    ) : t(
                      `定价刷新失败${failureSource}，当前使用内置缓存单价`,
                      `Price check failed${failureSource}. Using built-in cached rates`,
                    )}</span>
                    <button type="button" disabled={refreshingPricing} onClick={() => void refreshPricing?.({ force: true, reason: "manual_retry" })}>
                      {t("重试", "Retry")}
                    </button>
                  </div>
                )}
                {freshness === "seed_fallback" && pricedModelCount > 0 && (
                  <div className="os-island-pricing-alert" data-freshness="seed_fallback">
                    <span>{t("当前使用内置缓存单价", "Using built-in cached rates")}</span>
                    <button type="button" disabled={refreshingPricing} onClick={() => void refreshPricing?.({ force: true, reason: "manual_refresh" })}>
                      {t("同步官价", "Sync prices")}
                    </button>
                  </div>
                )}

                {/* View 1: Per-Agent / Per-Model Breakdown (kept mounted for test & instant tab switch) */}
                <div role="tabpanel" id={`${panelId}-panel-models`} aria-labelledby={`${panelId}-tab-models`} hidden={usageTab !== "models"}>
                  {status.usage?.models.length ? (
                    <ul className="os-island-models">
                      {status.usage.models.map((model) => {
                        const modelTotal = model.inputTokens + model.outputTokens;
                        const share = model.metered && totalTokens > 0 ? (modelTotal / totalTokens) * 100 : 0;
                        const kind = model.kind ? kindLabel[model.kind] : undefined;
                        const tel = status.usage?.telemetry?.[model.label];
                        const avgMs = model.calls > 0 && tel ? tel.totalDurationMs / model.calls : 0;
                        const estimate = estimateModelCost({ ...model, cachedInputTokens: tel?.cachedInputTokens }, status.pricing);
                        const cost = describeModelCost(estimate, t, locale);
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
                                <span className="os-island-model-cost" data-freshness={estimate.freshness} data-match={estimate.matchQuality} title={cost.detail}>{cost.label}</span>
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
                  <div role="tabpanel" id={`${panelId}-panel-recent`} aria-labelledby={`${panelId}-tab-recent`} className="os-island-subview">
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
                          const estimate = estimateModelCost({ ...call, metered: hasTok }, status.pricing);
                          const localReference = estimate.billingMode === "local-free" && estimate.referenceCostUsd !== undefined
                            ? formatUsdCost(estimate.referenceCostUsd, { compact: true }) : undefined;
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
                              {estimate.costUsd !== null && (
                                <span className="os-island-recent-cost" data-billing={estimate.billingMode} title={describeModelCost(estimate, t, locale).detail}>
                                  {estimate.billingMode === "plan-equivalent" ? "≈" : ""}
                                  {localReference ? t(`省${localReference}`, `~${localReference} saved`)
                                    : formatUsdCost(estimate.costUsd, { compact: true })}
                                </span>
                              )}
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
                  <div role="tabpanel" id={`${panelId}-panel-history`} aria-labelledby={`${panelId}-tab-history`} className="os-island-subview">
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
                                {dayItem.estimatedCostUsd !== undefined && (
                                  <span className="os-island-history-cost" title={t("收录单价的估算合计，含套餐折合金额", "Total at listed rates, including plan equivalents")}>
                                    {formatUsdCost(dayItem.estimatedCostUsd, { compact: true })}
                                  </span>
                                )}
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
                  <span>{t("参考花费按收录的供应商公开 API 标价估算", "Estimated using the catalog of providers’ public API list prices")}</span>
                  {usageAvailable && (
                    <span className="os-island-pricing-status">
                      {freshness === "live" && lastSyncAt
                        ? t(`官网单价已同步 · ${formatPricingTime(lastSyncAt)}`, `Official prices synced · ${formatPricingTime(lastSyncAt)}`)
                        : isCached ? t("本地 SQLite 缓存", "Local SQLite cache") : null}
                      <button type="button" className="os-island-pricing-refresh" disabled={refreshingPricing}
                        onClick={() => void refreshPricing?.({ force: true, reason: "manual_refresh" })}>
                        <RefreshCw size={10} className={refreshingPricing ? "os-island-spin" : undefined} />
                        {t("刷新官价", "Refresh prices")}
                      </button>
                    </span>
                  )}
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
