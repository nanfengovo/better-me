import type { LivePlatformImportSummary } from "./live-platform-auto-import";
import { finishedProviderRead } from "./harvest-checkpoint";
import { liveHarvestStopReasonLabel } from "./live-harvest-view";

export function formatLivePlatformNotice(summary: LivePlatformImportSummary | undefined, embeddedRecruitment = false): string {
  if (!summary) return "";
  const parts: string[] = [];
  if (summary.importedPlatforms.length > 0) {
    parts.push(
      `🌐 商业平台本轮实时读取（${summary.importedPlatforms.join("、")}）：读取 ${summary.totalCardsFetched} 条原站岗位卡片，新增入库 ${summary.totalAdded} 岗、更新 ${summary.totalUpdated} 岗。地区与企业信息由后台按来源自动补全，进度独立显示；未生成推测办公坐标。`,
    );
  }
  if (summary.platformCoverage.length > 0) {
    parts.push(`实时采集覆盖：${summary.platformCoverage.map((entry) => {
      const { coverage } = entry;
      const progress = !coverage.pageLimit && !coverage.scrollLimit ? `${entry.platform} 未返回读取进度`
        : entry.provider === "boss" && coverage.scrollLimit > 0
        ? `${entry.platform} ${entry.cardsCollected}条 / 虚拟列表滚动${coverage.scrollSteps}/${coverage.scrollLimit}步`
        : `${entry.platform} ${entry.cardsCollected}条 / ${coverage.pagesVisited}页（预算${coverage.pageLimit}页）`;
      if (entry.status === "error") return `${progress} · 失败${entry.error ? `：${entry.error}` : ""}`;
      if (entry.status === "empty" && !coverage.partial) return `${progress} · 平台返回空列表`;
      const stopLabel = liveHarvestStopReasonLabel(entry.status, coverage.stopReason, coverage.failureKind);
      return coverage.partial && !finishedProviderRead(entry) ? `${progress} · 未完成：${stopLabel}` : `${progress} · ${stopLabel}`;
    }).join("；")}。`);
  }
  if (summary.failedQueryTerms) parts.push(`${summary.failedQueryTerms} 个检索词未收到完整回执，已保留收到的岗位和平台回执。`);
  if (summary.skippedStaleCards) parts.push(`索引已有更新的来源记录，跳过 ${summary.skippedStaleCards} 张旧卡片。`);
  const conflicts = summary.importFailures.filter((failure) => failure.conflict);
  if (conflicts.length) {
    parts.push(`公司归属冲突已逐岗隔离 ${conflicts.reduce((sum, failure) => sum + failure.cards, 0)} 条（${conflicts.map((failure) => `${failure.platform}：${failure.error}`).join("；")}）。冲突记录已保留，其余岗位照常入库和补全地区。`);
  }
  const unconfirmedImports = summary.importFailures.filter((failure) => !failure.conflict);
  if (unconfirmedImports.length > 0) {
    const failedCards = unconfirmedImports.reduce((total, failure) => total + failure.cards, 0);
    parts.push(`实时卡片提交未确认 ${failedCards} 条（${unconfirmedImports.map((failure) => `${failure.platform}：${failure.error}`).join("；")}）。卡片仍保留在原站实时列表；未收到成功回执不等于未写入，索引与地图以已确认结果为准。`);
  }
  if (summary.loginRequiredPlatforms.length > 0) {
    parts.push(`${summary.loginRequiredPlatforms.join("、")} 需要登录。`);
  }
  if (summary.verificationRequiredPlatforms.length > 0) {
    parts.push(`${summary.verificationRequiredPlatforms.join("、")} 需要完成原站安全验证。`);
  }
  if (summary.loginRequiredPlatforms.length || summary.verificationRequiredPlatforms.length) {
    parts.push(embeddedRecruitment
      ? "在「招聘账号」中完成平台操作后，选择「继续待处理采集」。"
      : "当前网页可在「招聘账号」中手动导入岗位原文。BetterMe 桌面版可在应用内完成登录和验证。");
  }
  return parts.join(" ");
}
