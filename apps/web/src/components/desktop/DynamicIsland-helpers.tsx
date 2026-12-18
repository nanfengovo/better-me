import {
  estimateModelCost,
  formatPriceRateSummary,
  formatUsdCost,
  type ModelCostEstimate,
  type PricingCatalogSnapshot,
} from "@better-me/core";
import { ArrowUpRight, Loader2, Play, RefreshCw } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { SettingsSection } from "../../lib/settings-navigation";
import {
  formatDurationMs,
  formatTokens,
  type Health,
  type ModelUsage,
  type StartableServiceId,
  type StatusItem,
  type UsageSnapshot,
} from "../../services/system-status-client";
import { inferProviderKey } from "./dynamic-island-analytics";

export const healthLabel: Record<Health, [string, string]> = {
  ok: ["运行正常", "Healthy"],
  warn: ["部分需关注", "Attention"],
  down: ["服务离线", "Offline"],
  unknown: ["待检测", "Standby"],
};

export const kindLabel: Record<NonNullable<ModelUsage["kind"]>, [string, string]> = {
  model: ["直连", "API"],
  chatgpt: ["账号", "Plan"],
  native: ["CLI", "CLI"],
};

export function statusLabel(item: StatusItem, t: UiTranslator) {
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
      ? t(item.label || "vork", (item.label || "vork").replace("渲染 · ", "Renderer · "))
      : item.label || item.id;
}

export function statusBadge(item: StatusItem, t: UiTranslator) {
  const labels: Record<string, string> = {
    在线: "Online",
    离线: "Offline",
    服务恢复中: "Recovering",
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
  const badge = String(item.badge ?? item.detail ?? "");
  const failures = badge.match(/^(\d+) 失败$/);
  const fallbackEn = (healthLabel[item.health] ?? healthLabel.unknown)[1];
  return t(badge, labels[badge] ?? (failures ? `${failures[1]} failed` : fallbackEn));
}

export function formatServiceRowDisplay(item: StatusItem, t: UiTranslator) {
  const fullLabel = statusLabel(item, t);
  let label = fullLabel;
  if (item.id === "vork" || item.inspector?.kind === "vork") {
    const ver = /(v\d+\.\d+\.\d+)/i.exec(item.label)?.[1];
    label = ver ? t(`vork 渲染引擎 ${ver}`, `vork Engine ${ver}`) : t("vork 渲染引擎", "vork Engine");
  }
  const rawMeta = item.meta
    ? t(item.meta, item.meta === "自动" ? "Auto" : item.meta.replace(" 次", " calls"))
    : null;
  let metaText = rawMeta;
  if (rawMeta && /apple silicon metal/i.test(rawMeta)) {
    metaText = "Apple Metal GPU";
  }

  let brandIconId: string | null = null;
  if (item.id.startsWith("runtime:")) {
    const rawId = item.inspector?.runtimeId ?? item.id.slice("runtime:".length);
    const providerKey = inferProviderKey(rawId || item.label);
    const iconMap: Record<string, string> = {
      codex: "codex",
      "claude-code": "claude-code",
      opencode: "opencode",
      gemini: "gemini-cli",
      antigravity: "antigravity",
    };
    brandIconId = iconMap[providerKey] ?? null;
  }

  return { label, fullLabel, metaText, rawMeta, brandIconId };
}

export function Dot({ health }: { health: Health }) {
  return <span className="os-island-dot" data-health={health} aria-hidden="true" />;
}

export function describeModelCost(estimate: ModelCostEstimate, t: UiTranslator, locale: string) {
  const amount = estimate.costUsd === null ? "" : formatUsdCost(estimate.costUsd);
  const rate = estimate.rate ? formatPriceRateSummary(estimate.rate, locale) : "";
  const family =
    estimate.matchQuality === "family_fallback" && estimate.matchedModelId
      ? t(`按同系 ${estimate.matchedModelId} 折算`, `via ${estimate.matchedModelId} family rate`)
      : "";
  const freshness =
    estimate.freshness === "cached_fallback"
      ? t("缓存单价（官网更新失败）", "cached rate (official check failed)")
      : estimate.freshness === "seed_fallback"
        ? t("内置缓存单价", "built-in cached rate")
        : estimate.freshness === "live"
          ? estimate.rate?.sourceTier === "registry"
            ? t("目录已同步", "Registry prices synced")
            : t("官网已同步", "Official prices synced")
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
        const refAmount = formatUsdCost(estimate.referenceCostUsd);
        const rateSummary = formatPriceRateSummary(reference, locale);
        const source =
          estimate.referenceMatchQuality === "size_tier_fallback"
            ? t("按参数档位估算", "Parameter-size tier estimate")
            : estimate.referenceFreshness === "user_override"
              ? t("自定义单价", "Custom rate")
              : reference.sourceTier === "seed"
                ? t("内置参考价", "Built-in reference")
                : reference.sourceUrl?.startsWith("https://openrouter.ai/")
                  ? "OpenRouter"
                  : "models.dev";
        const sourceNote =
          estimate.referenceFreshness === "cached_fallback"
            ? `${source} · ${t("本地缓存", "Local cache")}`
            : source;
        return {
          label: t(`本地 · 参考 ${refAmount}`, `Local · ref ${refAmount}`),
          detail: t(
            `本地推理免费（实际 $0.00）· 云端参考价：${rateSummary}（${sourceNote}）`,
            `Local inference is free (actual $0.00) · Cloud reference rate: ${rateSummary} (${sourceNote})`,
          ),
          inspector:
            t(`本地免费 ($0.00) · 云端参考 ${refAmount}`, `Local free ($0.00) · Cloud reference ${refAmount}`) +
            ` · ${rateSummary} · ${sourceNote}`,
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

export function DynamicIslandServiceInspector({
  item,
  serviceRows,
  usage,
  pricing,
  refreshing,
  startingService,
  actionError,
  locale,
  t,
  onRetry,
  onStartService,
  onJumpToSettings,
}: {
  item: StatusItem;
  serviceRows: readonly StatusItem[];
  usage: UsageSnapshot | undefined;
  pricing: PricingCatalogSnapshot | undefined;
  refreshing: boolean;
  startingService?: StartableServiceId | null;
  actionError?: string | null;
  locale: string;
  t: UiTranslator;
  onRetry: () => Promise<void>;
  onStartService?: (service: StartableServiceId) => Promise<void>;
  onJumpToSettings: (section?: SettingsSection) => void;
}) {
  const ins = item.inspector;
  const timeFmt = (iso: string) =>
    iso ? new Date(iso).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", { hour12: false }) : "—";

  const aggregateRuntimeUsage = (
    row: StatusItem,
  ): { calls: number; failures: number; metered: boolean; inputTokens: number; outputTokens: number; totalDurationMs: number } | undefined => {
    const models = usage?.models ?? [];
    const rawRuntimeId = (
      row.inspector?.runtimeId ?? (row.id.startsWith("runtime:") ? row.id.slice("runtime:".length) : "")
    )
      .trim()
      .toLowerCase();
    const baseRuntimeId = rawRuntimeId.split("@")[0] || row.label.trim().toLowerCase();
    const expectedProvider = baseRuntimeId === "gemini-cli" ? "gemini" : baseRuntimeId;
    const labelLower = row.label.trim().toLowerCase();

    const matchedModels = models.filter((m) => {
      if (m.kind === "model" || m.kind === "chatgpt") return false;
      const ml = m.label.trim().toLowerCase();
      if (baseRuntimeId !== "antigravity" && (ml.startsWith("antigravity") || m.source?.provider === "antigravity")) {
        return false;
      }
      if (rawRuntimeId.includes("@")) {
        return ml === rawRuntimeId || ml.startsWith(`${rawRuntimeId} · `);
      }
      if (m.source?.provider) {
        return m.source.provider.toLowerCase() === expectedProvider;
      }
      return (
        ml === baseRuntimeId ||
        ml.startsWith(`${baseRuntimeId}@`) ||
        ml.startsWith(`${baseRuntimeId} · `) ||
        ml.startsWith(`${baseRuntimeId}-`) ||
        ml === labelLower ||
        ml.startsWith(`${labelLower} · `)
      );
    });

    if (matchedModels.length === 0) return undefined;
    let calls = 0;
    let failures = 0;
    let metered = false;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalDurationMs = 0;
    for (const m of matchedModels) {
      calls += m.calls;
      failures += m.failures;
      if (m.metered) {
        metered = true;
        inputTokens += m.inputTokens;
        outputTokens += m.outputTokens;
      }
      const tel = usage?.telemetry?.[m.label];
      if (tel && tel.totalDurationMs > 0) {
        totalDurationMs += tel.totalDurationMs;
      }
    }
    return { calls, failures, metered, inputTokens, outputTokens, totalDurationMs };
  };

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
          <button type="button" onClick={() => void onRetry()} disabled={refreshing}>
            <RefreshCw size={11} />
            <span>{t("重新探测", "Re-probe")}</span>
          </button>
          <button type="button" className="is-link" onClick={() => onJumpToSettings("research")}>
            <span>{t("网络代理设置", "Proxy settings")}</span>
            <ArrowUpRight size={11} />
          </button>
        </div>
      </div>
    );
  }

  if (item.id === "jobs" || ins?.kind === "jobs") {
    const hosted = ins?.jobMode === "hosted";
    const modeLabel =
      hosted ? t("云端托管服务", "Cloud-hosted service") : ins?.jobMode === "runtime"
        ? t("桌面端托管服务", "Desktop managed service")
        : ins?.jobMode === "dev-local"
          ? t("本地开发引导服务", "Local dev bootstrap")
          : t("未连接本机服务", "Public / unconnected");
    const canStart = Boolean(onStartService) && item.health !== "ok" && !hosted && ins?.jobMode !== "public";
    const isStarting = startingService === "jobs";
    const diagnostic = actionError || ins?.jobError;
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
            {diagnostic && (
              <div className="os-island-kv">
                <span>{t("诊断信息", "Diagnostic")}</span>
                <strong>{diagnostic}</strong>
              </div>
            )}
            <p className="os-island-inspector-note">
              {hosted
                ? t("这里只能重新检测岗位服务。云端服务的恢复由部署端负责。", "Recheck job service here. Recovery is handled by the deployment host.")
                : canStart ? t(
                    "排查建议：点击「一键启动」自动拉起本机岗位服务（@better-me/job-service）；若端口被占用或启动失败，可前往「信息源与岗位设置」查看配置。",
                    "Tip: Click Start service to launch the local job service (@better-me/job-service) automatically, or open Sources settings to inspect configuration.",
                  )
                : t(
                    "排查建议：确认本机岗位服务（@better-me/job-service）已启动或端口未被拦截，然后点击「重新探测」；也可前往「信息源设置」查看配置。",
                    "Tip: Make sure the local job service (@better-me/job-service) is running, then click Re-probe, or check Sources settings.",
                  )}
            </p>
          </>
        )}
        <div className="os-island-inspector-actions">
          {canStart && (
            <button
              type="button"
              className="is-primary"
              onClick={() => void onStartService?.("jobs")}
              disabled={isStarting || refreshing}
            >
              {isStarting ? <Loader2 size={11} className="os-island-spin" aria-hidden="true" /> : <Play size={11} aria-hidden="true" />}
              <span>{isStarting ? t("启动中…", "Starting…") : t("一键启动", "Start service")}</span>
            </button>
          )}
          <button type="button" onClick={() => void onRetry()} disabled={refreshing || isStarting}>
            <RefreshCw size={11} />
            <span>{t("重新探测", "Re-probe")}</span>
          </button>
          <button type="button" className="is-link" onClick={() => onJumpToSettings("sources")}>
            <span>{t("信息源与岗位设置", "Sources settings")}</span>
            <ArrowUpRight size={11} />
          </button>
        </div>
      </div>
    );
  }

  if (item.id === "host" || ins?.kind === "host") {
    const readyClis = serviceRows.filter((r) => r.id.startsWith("runtime:") && r.health === "ok").length;
    const hosted = ins?.hostMode === "hosted";
    const canStart = Boolean(onStartService) && item.health !== "ok" && !hosted && ins?.hostMode !== "public";
    const isStarting = startingService === "host";
    const diagnostic = actionError || ins?.hostError;
    return (
      <div className="os-island-inspector">
        <div className="os-island-kv">
          <span>{hosted ? t("云端服务地址", "Cloud service address") : t("服务地址", "Host address")}</span>
          <code>{ins?.hostOrigin ?? "http://127.0.0.1:5179"}</code>
        </div>
        <div className="os-island-kv">
          <span>{t("并发活跃调用", "Active calls")}</span>
          <strong>
            {usage?.active.length
              ? `${usage.active.length} (${usage.active.map((a) => a.label).join(", ")})`
              : t("0 个（空闲待命）", "0 (Idle)")}
          </strong>
        </div>
        <div className="os-island-kv">
          <span>{t("已就绪 CLI 引擎", "Ready CLI agents")}</span>
          <strong>{t(`${readyClis} 个本机 Agent 可调度`, `${readyClis} local CLI agents ready`)}</strong>
        </div>
        {item.health !== "ok" && (
          <>
            {diagnostic && (
              <div className="os-island-kv">
                <span>{t("诊断信息", "Diagnostic")}</span>
                <strong>{diagnostic}</strong>
              </div>
            )}
            <p className="os-island-inspector-note">
              {hosted
                ? t("刷新自检只重新连接云端 Agent，不会启动服务器。若持续离线，请检查演示链接或部署进程。", "Refresh rechecks the cloud Agent only. If it remains offline, check the preview link or deployment.")
                : canStart ? t(
                    "排查建议：点击「一键启动」自动拉起本机 Agent 服务（@better-me/agent-host）；若端口被占用，可前往「连接与模型设置」查看配置。",
                    "Tip: Click Start service to launch the local Agent service (@better-me/agent-host) automatically, or open Connection settings.",
                  )
                : t(
                    "排查建议：确认本机 Agent 服务已启动，然后点击「刷新自检」；也可前往「连接与模型设置」查看配置。",
                    "Tip: Make sure the local Agent service is running, then click Refresh, or open Connection settings.",
                  )}
            </p>
          </>
        )}
        <div className="os-island-inspector-actions">
          {canStart && (
            <button
              type="button"
              className="is-primary"
              onClick={() => void onStartService?.("host")}
              disabled={isStarting || refreshing}
            >
              {isStarting ? <Loader2 size={11} className="os-island-spin" aria-hidden="true" /> : <Play size={11} aria-hidden="true" />}
              <span>{isStarting ? t("启动中…", "Starting…") : t("一键启动", "Start service")}</span>
            </button>
          )}
          <button type="button" onClick={() => void onRetry()} disabled={refreshing || isStarting}>
            <RefreshCw size={11} />
            <span>{t("刷新自检", "Refresh")}</span>
          </button>
          <button type="button" className="is-link" onClick={() => onJumpToSettings("connections")}>
            <span>{t("连接与模型设置", "Connection settings")}</span>
            <ArrowUpRight size={11} />
          </button>
        </div>
      </div>
    );
  }

  if (item.id.startsWith("runtime:") || ins?.kind === "runtime") {
    const matched = aggregateRuntimeUsage(item);
    const avgMs = matched && matched.calls > 0 ? matched.totalDurationMs / matched.calls : 0;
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
                <span key={cap} className="os-island-tag">{cap}</span>
              ))}
            </div>
          </div>
        )}
        <div className="os-island-inspector-actions">
          <button type="button" onClick={() => void onRetry()} disabled={refreshing}>
            <RefreshCw size={11} />
            <span>{t("重新扫描", "Rescan")}</span>
          </button>
          <button type="button" className="is-link" onClick={() => onJumpToSettings("tools")}>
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
          <button type="button" className="is-link" onClick={() => onJumpToSettings("desktop")}>
            <span>{t("打开 3D 视觉工坊", "Open 3D Visual Studio")}</span>
            <ArrowUpRight size={11} />
          </button>
        </div>
      </div>
    );
  }

  const modelLabel = item.id.startsWith("model:") ? item.id.slice("model:".length) : undefined;
  const modelEntry = modelLabel ? usage?.models.find((m) => m.label === modelLabel) : undefined;
  const modelTel = modelLabel ? usage?.telemetry?.[modelLabel] : undefined;
  if (modelEntry) {
    const avgMs = modelEntry.calls > 0 && modelTel ? modelTel.totalDurationMs / modelEntry.calls : 0;
    const lastMs = modelTel?.lastDurationMs ?? 0;
    const cost = describeModelCost(
      estimateModelCost({ ...modelEntry, cachedInputTokens: modelTel?.cachedInputTokens }, pricing),
      t,
      locale,
    );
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
          <button type="button" className="is-link" onClick={() => onJumpToSettings("connections")}>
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
        <button type="button" className="is-link" onClick={() => onJumpToSettings("connections")}>
          <span>{t("查看模型与 API 配置", "View model & API settings")}</span>
          <ArrowUpRight size={11} />
        </button>
      </div>
    </div>
  );
}
