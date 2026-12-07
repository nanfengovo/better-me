import { useMemo } from "react";
import { formatUsdCost } from "@better-me/core";
import type { DesktopLiveTelemetry } from "../../lib/desktop-live-telemetry";
import type { useSystemStatus } from "../../lib/use-system-status";
import { formatTokens, type Health } from "../../services/system-status-client";

const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

type SystemStatusSnapshot = ReturnType<typeof useSystemStatus>;

function mapHealthToMatrixTone(health: Health): "ok" | "warn" | "down" | "standby" {
  switch (health) {
    case "ok":
      return "ok";
    case "warn":
      return "warn";
    case "down":
      return "down";
    case "unknown":
    default:
      return "standby";
  }
}

export function useWidgetClockAndTelemetry({
  now,
  locale,
  status,
  telemetry,
  t,
}: {
  now: Date;
  locale: string;
  status: SystemStatusSnapshot;
  telemetry?: DesktopLiveTelemetry;
  t: (zh: string, en: string) => string;
}) {
  const clockAngles = useMemo(() => {
    const sec = now.getSeconds();
    const min = now.getMinutes();
    const hr = now.getHours() % 12;
    return {
      secDeg: sec * 6,
      minDeg: min * 6 + sec * 0.1,
      hourDeg: hr * 30 + min * 0.5,
      hhmm: `${String(now.getHours()).padStart(2, "0")}:${String(min).padStart(2, "0")}`,
      dateLabel:
        locale === "zh"
          ? `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS_ZH[now.getDay()] ?? "周日"}`
          : now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
    };
  }, [now, locale]);

  const aiTelemetry = useMemo(() => {
    const allItems = status.groups.flatMap((g) => g.items);
    const measurableServices = allItems.filter(
      (item) => !(item.standby && item.health === "unknown") && item.id !== "models",
    );
    const okServices = measurableServices.filter((item) => item.health === "ok").length;
    const totalServices = measurableServices.length;

    const totalTokens = status.totals.input + status.totals.output;
    const totalCalls = status.totals.calls;

    const headerBadge =
      totalTokens > 0
        ? t(`今日 ${formatTokens(totalTokens)} tok`, `Today ${formatTokens(totalTokens)} tok`)
        : status.loading
          ? t("检测中…", "Checking…")
          : t(`${okServices}/${totalServices} 服务在线`, `${okServices}/${totalServices} online`);

    const sortedModels = [...(status.usage?.models ?? [])].sort(
      (a, b) =>
        b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) || b.calls - a.calls,
    );
    const topModel = sortedModels[0];
    const configuredModelLabel = [telemetry?.configuredProvider, telemetry?.configuredModel]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(" · ");

    let row1Label: string;
    let row1Value: string;
    let row1Scale: number;
    if (topModel) {
      const topTokens = topModel.inputTokens + topModel.outputTokens;
      row1Label = topModel.label;
      row1Value = t(
        `${formatTokens(topTokens)} tok · ${topModel.calls} 次`,
        `${formatTokens(topTokens)} tok · ${topModel.calls} calls`,
      );
      row1Scale =
        totalTokens > 0
          ? Math.max(0, Math.min(1, topTokens / totalTokens))
          : topModel.calls > 0
            ? Math.max(0, Math.min(1, topModel.calls / Math.max(1, totalCalls)))
            : 0;
    } else {
      row1Label = configuredModelLabel || t("今日模型调用", "Today's model calls");
      row1Value = t("0 次 · 0 tok", "0 calls · 0 tok");
      row1Scale = 0;
    }

    const row2Label = t("今日估算费用", "Estimated cost today");
    let row2Value: string;
    let row2Scale: number;
    if (totalCalls === 0 && totalTokens === 0) {
      row2Value = "$0.00";
      row2Scale = 0;
    } else if (totalTokens === 0) {
      if (status.costSummary.allLocalFree) {
        row2Value = t("本地免费 $0.00", "Local free $0.00");
        row2Scale = 0.18;
      } else {
        row2Value = t(`未上报 (${totalCalls} 次)`, `Unreported (${totalCalls} calls)`);
        row2Scale = 0.25;
      }
    } else if (status.costSummary.allLocalFree) {
      row2Value = t("本地免费 $0.00", "Local free $0.00");
      row2Scale = 0.18;
    } else if (status.costSummary.totalEstimatedUsd !== null) {
      const cost = status.costSummary.totalEstimatedUsd;
      row2Value = formatUsdCost(cost);
      row2Scale = Math.min(1, Math.max(0.12, cost / 5));
    } else {
      row2Value = t(`未定价 (${totalCalls} 次)`, `Unpriced (${totalCalls} calls)`);
      row2Scale = 0.35;
    }

    const engineItems = status.groups.find((g) => g.id === "engines")?.items ?? [];
    const proxyItems = status.groups.find((g) => g.id === "proxy")?.items ?? [];
    const detectedRuntimes = engineItems.filter((item) => item.id.startsWith("runtime:"));
    const readyRuntimes = detectedRuntimes.filter((item) => item.health === "ok").length;

    let row3Label: string;
    let row3Value: string;
    let row3Scale: number;
    if (detectedRuntimes.length > 0) {
      row3Label = t("本机 CLI 运行时", "Local CLI runtimes");
      row3Value = t(
        `${readyRuntimes}/${detectedRuntimes.length} 可用`,
        `${readyRuntimes}/${detectedRuntimes.length} ready`,
      );
      row3Scale = readyRuntimes / detectedRuntimes.length;
    } else {
      const coreItems = [...proxyItems, ...engineItems].filter(
        (item) =>
          !item.id.startsWith("runtime:") &&
          item.id !== "runtimes" &&
          item.id !== "static-preview",
      );
      const okCore = coreItems.filter((item) => item.health === "ok").length;
      const totalCore = coreItems.length;
      row3Label = t("核心本机服务", "Core local services");
      row3Value = t(`${okCore}/${totalCore} 在线`, `${okCore}/${totalCore} online`);
      row3Scale = totalCore > 0 ? okCore / Math.max(1, totalCore) : 0;
    }

    return {
      headerBadge,
      row1Label,
      row1Value,
      row1Scale,
      row2Label,
      row2Value,
      row2Scale,
      row3Label,
      row3Value,
      row3Scale,
    };
  }, [
    status.groups,
    status.loading,
    status.totals,
    status.usage?.models,
    status.costSummary,
    telemetry?.configuredProvider,
    telemetry?.configuredModel,
    t,
  ]);

  const channelMatrix = useMemo(() => {
    const allItems = status.groups.flatMap((g) => g.items);
    const byId = new Map(allItems.map((item) => [item.id, item]));
    const realItems: Array<{
      id: string;
      label: string;
      health: Health;
      tone: "ok" | "warn" | "down" | "standby";
    }> = [];

    const pushItem = (id: string, label: string, health: Health) => {
      realItems.push({ id, label, health, tone: mapHealthToMatrixTone(health) });
    };

    const hostItem = byId.get("host");
    if (hostItem) pushItem(hostItem.id, t("Agent 服务", "Agent Host"), hostItem.health);

    const jobsItem = byId.get("jobs");
    if (jobsItem) pushItem(jobsItem.id, t("岗位服务", "Job Service"), jobsItem.health);

    const proxyItem = byId.get("proxy");
    if (proxyItem) pushItem(proxyItem.id, t("网络代理", "Network Proxy"), proxyItem.health);

    for (const item of allItems) {
      if (item.id.startsWith("runtime:")) {
        pushItem(item.id, item.label, item.health);
      }
    }

    const vorkItem = byId.get("vork");
    if (vorkItem) pushItem(vorkItem.id, t("Vork 渲染", "Vork Engine"), vorkItem.health);

    const modelItems = allItems.filter((item) => item.id.startsWith("model:"));
    if (modelItems.length > 0) {
      for (const item of modelItems) {
        pushItem(item.id, item.label, item.health);
      }
    } else if (telemetry?.configuredProvider?.trim()) {
      pushItem("configured-provider", telemetry.configuredProvider.trim(), "unknown");
    }

    const okCount = realItems.filter((item) => item.health === "ok").length;
    return {
      pills: realItems.slice(0, 6),
      totalCount: realItems.length,
      okCount,
    };
  }, [status.groups, telemetry?.configuredProvider, t]);

  return { clockAngles, aiTelemetry, channelMatrix };
}
