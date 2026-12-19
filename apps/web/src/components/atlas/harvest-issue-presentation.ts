import type { SourceDetailProgress } from "@better-me/source-adapters/browser-contracts";
import type { HarvestProgressState } from "./harvest-progress-presentation";
import { finiteProgressStat, stringProgressStat, unconfirmedImportCount } from "./harvest-progress-presentation";
import type { LiveHarvestProvider } from "./live-harvest-view";
import type { LivePlatformImportSummary } from "./live-platform-auto-import";

export type HarvestIssue = {
  id: string;
  scope: "source" | "query" | "ingestion" | "run";
  severity: "info" | "warning" | "error";
  source: string;
  title: string;
  reason: string;
  action: { kind: "login" | "resume" | "details"; label: string; provider?: LiveHarvestProvider["provider"] };
  advice: string;
  rawDetails: string[];
};

export type HarvestIssueInput = {
  providers?: readonly LiveHarvestProvider[];
  progress?: HarvestProgressState | null;
  failed?: boolean;
  cancelled?: boolean;
  importFailures?: readonly Pick<LivePlatformImportSummary["importFailures"][number], "platform" | "cards" | "error" | "conflict">[];
  /** A run-level catch only, not an error shared with unrelated workspace actions. */
  failureMessage?: string;
};

const CREDENTIAL_KEYS = new Set([
  "token", "accesstoken", "refreshtoken", "idtoken", "apikey", "xapikey", "key", "secret", "clientsecret",
  "password", "passwd", "pwd", "credential", "credentials", "authorization", "auth", "authcode",
  "authorizationcode", "signature", "sig", "session", "sessionid", "cookie", "setcookie", "jwt",
]);

function isCredentialKey(key: string): boolean {
  let decoded = key;
  try { decoded = decodeURIComponent(key); } catch { /* Malformed diagnostic text stays readable. */ }
  const normalized = decoded.replace(/[^a-z0-9]/gi, "").toLowerCase();
  return CREDENTIAL_KEYS.has(normalized) || /^(?:xamz|xgoog)(?:credential|signature|securitytoken)$/.test(normalized);
}

/** Limited defensive redaction, not a claim that arbitrary free text contains no sensitive data. */
export function sanitizeHarvestDiagnostic(value: string | null | undefined): string {
  const hidden = "[已隐藏]";
  return (value ?? "")
    .replace(/\b(https?:\/\/)[^/\s@]+@/gi, `$1${hidden}@`)
    .replace(/([?&#])([^=\s&#]+)=([^&#\s"'<>]*)/g, (match, separator: string, key: string) => isCredentialKey(key) ? `${separator}${key}=${hidden}` : match)
    .replace(/\b((?:set-)?cookie\s*:\s*)[^\r\n]+/gi, `$1${hidden}`)
    .replace(/\b(Bearer|Basic)[ \t]+(?:\[已隐藏\]|[^\s"'<>;,}\]]+)/gi, `$1 ${hidden}`)
    .replace(/\b([a-z][a-z0-9_-]*)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|\[已隐藏\]|[^\s,;&}\]]+)/gi, (match, key: string, separator: string, secret: string) => {
      if (!isCredentialKey(key)) return match;
      const quote = secret.startsWith('"') ? '"' : secret.startsWith("'") ? "'" : "";
      return `${key}${separator}${quote}${hidden}${quote}`;
    });
}

type SourceDescription = Pick<HarvestIssue, "title" | "reason" | "severity" | "advice"> & {
  kind: HarvestIssue["action"]["kind"];
  label: string;
};

function sourceIssue(provider: LiveHarvestProvider, code: string, description: SourceDescription): HarvestIssue {
  const rawDetails = [...new Set([provider.error, ...provider.warnings].filter((value): value is string => Boolean(value?.trim())).map(value => value.trim()))];
  const reported = rawDetails[0];
  return {
    id: `source:${provider.provider}:${code}`, scope: "source", severity: description.severity, source: provider.platform,
    title: description.title,
    reason: description.reason + (reported && !description.reason.includes(reported) ? ` 平台返回：${reported}` : ""),
    action: { kind: description.kind, label: description.label, provider: provider.provider },
    advice: description.advice, rawDetails,
  };
}

const statusDescriptions: Partial<Record<LiveHarvestProvider["status"], SourceDescription>> = {
  login_required: { title: "需要登录", reason: "平台要求先登录，当前读取无法继续。", severity: "warning",
    kind: "login", label: "打开平台登录", advice: "完成登录后再继续读取；已收到的岗位会保留。" },
  verification_required: { title: "需要安全验证", reason: "平台要求验证码或安全验证，当前读取无法继续。", severity: "warning",
    kind: "login", label: "打开平台验证", advice: "请在平台页面完成验证后再继续读取，不保证验证后可读取全部页面。" },
  unknown_layout: { title: "未识别到可读取列表", reason: "当前页面未被读取器识别，尚无法确认岗位列表。", severity: "warning",
    kind: "details", label: "查看原始诊断", advice: "查看平台页面与原始诊断，确认列表可见后再尝试读取。" },
  oversized: { title: "页面内容超过读取上限", reason: "页面内容超过当前读取上限，本轮未能继续解析。", severity: "warning",
    kind: "details", label: "查看原始诊断", advice: "如需缩小范围，请修改关键词或地区后重新采集；断点继续仍使用原来的查询条件。" },
  unsupported_page: { title: "不支持当前页面", reason: "当前读取器不支持该平台页面。", severity: "warning",
    kind: "details", label: "查看原始诊断", advice: "检查是否为该平台支持的招聘列表页面，再决定如何继续读取。" },
};

function coverageDescription(provider: LiveHarvestProvider): SourceDescription | undefined {
  const coverage = provider.coverage;
  const captureFailures: Partial<Record<NonNullable<typeof coverage.failureKind>, SourceDescription>> = {
    timeout: { title: "页面加载超时", reason: "截止时页面仍有明确加载信号，未能确认完整岗位列表。", severity: "warning", kind: "details", label: "查看加载诊断", advice: "检查本轮脱敏加载证据；未返回的页面不算已覆盖。" },
    platform_limit: { title: "平台访问受限", reason: "平台返回访问限制或限流信号，已停止派发后续请求，不自动绕过限制。", severity: "warning", kind: "details", label: "查看限制诊断", advice: "等待平台允许后再由你决定是否继续；不把限流误报为登录失败或零岗位。" },
    pagination: { title: "翻页未确认", reason: "触发翻页后未能核实下一页与岗位卡片共同更新，未确认页面不算已覆盖。", severity: "warning", kind: "details", label: "查看翻页诊断", advice: "核对翻页前后页码、控件与卡片结构证据，已收到的岗位保留。" },
    network: { title: "页面连接失败", reason: "页面连接或资源请求失败，无法确认列表完整性。", severity: "warning", kind: "details", label: "查看连接诊断", advice: "检查连接后再决定是否继续，不能据此判断没有岗位。" },
    layout: { title: "列表结构未识别", reason: "页面未通过列表解析校验，不能据此确认零岗位。", severity: "warning", kind: "details", label: "查看结构诊断", advice: "核对候选链接与列表结构证据，不放宽岗位来源校验。" },
    login: statusDescriptions.login_required,
    verification: statusDescriptions.verification_required,
  };
  if (coverage.failureKind && coverage.partial && coverage.stopReason !== "cancelled") {
    const failure = captureFailures[coverage.failureKind];
    if (failure) return failure;
  }
  const budget = { severity: "info", kind: "resume", label: "继续读取", advice: "本轮已达到采集上限。如需扩大范围，可调整采集深度后重新采集。" } as const;
  switch (coverage.stopReason) {
    case "page_limit": return { ...budget, title: "达到本轮页数上限", reason: `已读取 ${coverage.pagesVisited} / ${coverage.pageLimit} 页，本轮按预算停止，未声明覆盖全部岗位。` };
    case "scroll_limit": return { ...budget, title: "达到本轮滚动上限", reason: `已滚动 ${coverage.scrollSteps} / ${coverage.scrollLimit} 次，本轮按预算停止，未声明覆盖全部岗位。` };
    case "card_limit": return { ...budget, title: "达到本轮卡片上限", reason: `本轮卡片预算为 ${coverage.cardLimit} 张，达到预算后停止读取，未声明覆盖全部岗位。` };
    case "no_progress": return { title: "读取未取得进展", reason: "翻页或滚动后未确认页码或列表继续变化，已停止本轮读取。", severity: "warning",
      kind: "resume", label: "检查后继续读取", advice: "检查原站列表是否已加载，再决定是否继续；未确认的后续页面不计作已覆盖。" };
    case "gate": return { title: "需要登录或验证", reason: "来源要求登录或安全验证，但未返回具体拦截类型。", severity: "warning",
      kind: "login", label: "检查平台登录态", advice: "请在平台页面查看实际要求，完成后再继续读取。" };
    case "cancelled": return { title: "已停止读取", reason: "本轮已请求停止，未继续读取的页面不计作已覆盖。", severity: "info",
      kind: "resume", label: "继续读取", advice: "已收到的卡片会保留，未读页面不计入覆盖范围。" };
    case "exhausted":
      return coverage.partial ? { title: "仅确认部分覆盖", reason: "本轮仅确认部分页面或卡片，未声明覆盖全部岗位。", severity: "warning",
        kind: "resume", label: "继续读取", advice: "查看平台覆盖回执，再决定是否继续读取。" } : undefined;
    case "error": return undefined;
  }
}

/** Presentation only: source receipts never imply an ingestion result. */
export function summarizeHarvestIssues({ providers = [], progress, failed = false, cancelled = false, importFailures = [], failureMessage }: HarvestIssueInput): HarvestIssue[] {
  const issues = providers.flatMap(provider => {
    const hasReportedDiagnostic = Boolean(provider.error?.trim() || provider.warnings.some(warning => warning.trim()));
    if (provider.missingReceipt || provider.status === "running" || provider.status === "queued") {
      if (!provider.missingReceipt && !failed && !cancelled && progress?.stage !== "completed") return [];
      return [sourceIssue(provider, "missing_receipt", {
        title: cancelled ? "已停止，未收到最终回执" : "未收到最终回执",
        reason: cancelled ? "已请求停止，该平台未返回最终回执，已收到的卡片保留。"
          : `本轮已结束，但该平台未返回最终回执，无法确认完整读取结果。${hasReportedDiagnostic ? "" : "平台未返回具体原因。"}`,
        severity: cancelled ? "info" : "error", kind: "details", label: "查看原始诊断",
        advice: "未返回的页面不计入覆盖范围。请核对平台状态后再试。",
      })];
    }
    if (provider.status === "cancelled") return [sourceIssue(provider, "cancelled", {
      title: "已停止读取", reason: "本轮已请求停止，未继续读取的页面不计作已覆盖。", severity: "info",
      kind: "resume", label: "继续读取", advice: "已收到的卡片会保留，未读页面不计入覆盖范围。",
    })];
    const description = statusDescriptions[provider.status];
    if (provider.coverage.failureKind && provider.status !== "login_required" && provider.status !== "verification_required") {
      const diagnosed = coverageDescription(provider);
      if (diagnosed) return [sourceIssue(provider, provider.coverage.failureKind, diagnosed)];
    }
    if (description) return [sourceIssue(provider, provider.status, description)];
    if (provider.status === "error" || provider.coverage.stopReason === "error") return [sourceIssue(provider, "error", {
      title: provider.status === "ready" && provider.cardCount > 0 ? "部分页面读取失败" : "平台读取失败",
      reason: provider.error?.trim() || (hasReportedDiagnostic ? "平台读取未完成。" : "平台未返回具体原因。"), severity: "error", kind: "details", label: "查看原始诊断",
      advice: "查看平台返回的诊断后再决定是否重试；已收到的卡片不会因此被当作零结果。",
    })];
    const coverage = coverageDescription(provider);
    if (coverage) return [sourceIssue(provider, provider.coverage.stopReason, coverage)];
    return [];
  });
  const queryError = stringProgressStat(progress?.stats, "queryTermError")?.trim();
  if (queryError && !providers.some(provider => {
    if (!provider.error?.trim() || !issues.some(issue => issue.scope === "source" && issue.action.provider === provider.provider)) return false;
    const withoutPlatform = queryError.replace(new RegExp(`^${provider.platform}\\s*[:：]\\s*`), "");
    return withoutPlatform === provider.error.trim() || queryError === provider.error.trim();
  })) issues.push({
    id: "query:current", scope: "query", severity: "error", source: "本轮检索", title: "检索遇到异常", reason: queryError,
    action: { kind: "details", label: "查看原始诊断" }, advice: "根据这次检索返回的原因处理，再决定是否继续读取。", rawDetails: [queryError],
  });
  const unconfirmed = unconfirmedImportCount(progress?.stats);
  const describeImport = (failure: NonNullable<HarvestIssueInput["importFailures"]>[number]) => `${failure.platform}${Number.isFinite(failure.cards) && failure.cards >= 0 ? `（${failure.cards} 张卡片）` : ""}：${failure.error.trim() || "未返回具体入库原因"}`;
  const conflicts = importFailures.filter(failure => failure.conflict);
  const conflictCount = finiteProgressStat(progress?.stats, "conflictedCards") ?? conflicts.reduce((sum, failure) => sum + failure.cards, 0);
  if (conflictCount > 0) issues.push({
    id: "ingestion:company-conflict", scope: "ingestion", severity: "warning", source: "公司归属核对", title: "公司归属冲突已逐岗隔离",
    reason: `${conflictCount} 张卡片的来源公司与已有归属不一致，已明确隔离，未写入冲突岗位；其余岗位照常入库并补全地区。`,
    action: { kind: "details", label: "查看冲突记录" }, advice: "保留原公司归属和来源卡片证据，逐岗核对后再决定如何处理；不要用自动覆盖消除冲突。",
    rawDetails: [...new Set(conflicts.map(describeImport))],
  });
  const importDetails = [...new Set(importFailures.filter(failure => !failure.conflict).map(describeImport))];
  const importReason = importDetails.join("；");
  if (unconfirmed > 0 || importDetails.length > 0) issues.push({
    id: "ingestion:unconfirmed", scope: "ingestion", severity: "warning", source: "岗位入库", title: "入库回执尚未确认",
    reason: `${unconfirmed > 0 ? `${unconfirmed} 张卡片的保存结果待确认；未收到回执不等于未写入。` : "入库提交返回异常，尚不能确认保存结果。"}${importReason ? ` 返回原因：${importReason}${/[。.!?！？]$/.test(importReason) ? "" : "。"}` : ""}`,
    action: { kind: "details", label: "查看入库回执" }, advice: "已确认保存的岗位不受影响。先核对提交回执，再处理未确认项；不要把发现的卡片数当作已保存数量。", rawDetails: importDetails,
  });
  const pending = finiteProgressStat(progress?.stats, "pendingCards") ?? 0;
  if (pending > 0 && (failed || cancelled || progress?.stage === "completed")) issues.push({
    id: "ingestion:pending", scope: "ingestion", severity: "warning", source: "岗位入库", title: "还有卡片待处理",
    reason: `有 ${pending} 张卡片尚待处理；待处理不等于已保存，已确认保存的岗位不受影响。`,
    action: { kind: "details", label: "查看入库回执" }, advice: "查看本轮队列与提交回执后，再决定如何继续。", rawDetails: [],
  });
  const runError = failureMessage?.trim();
  if (runError && !issues.some(issue => issue.reason === runError || issue.rawDetails.includes(runError))) issues.push({
    id: "run:reported", scope: "run", severity: cancelled ? "info" : "error", source: "本轮采集", title: cancelled ? "停止时的返回" : "本轮处理中断",
    reason: runError, action: { kind: "details", label: "查看原始诊断" },
    advice: "根据本轮实际返回的原因处理；已确认保存的岗位保留。", rawDetails: [runError],
  });
  const blocked = finiteProgressStat(progress?.stats, "blockedPlatforms") ?? 0;
  if (blocked > 0 && !issues.some(issue => issue.action.kind === "login")) issues.push({
    id: "run:gate", scope: "run", severity: "warning", source: "招聘来源", title: "有平台需要登录或验证",
    reason: `回执记录 ${blocked} 个平台需要登录或安全验证，未返回具体平台与拦截类型。`,
    action: { kind: "login", label: "查看平台登录态" }, advice: "在平台登录态中查看实际要求，完成后再决定是否继续读取。", rawDetails: [],
  });
  const partial = finiteProgressStat(progress?.stats, "partialPlatforms") ?? 0;
  if (partial > 0 && (failed || cancelled || progress?.stage === "completed") && !issues.some(issue => issue.scope === "source")) issues.push({
    id: "run:partial", scope: "run", severity: "warning", source: "招聘来源", title: "仅确认部分覆盖",
    reason: `回执记录 ${partial} 个平台仅部分覆盖，未返回具体停止原因。`,
    action: { kind: "details", label: "查看覆盖回执" }, advice: "部分覆盖不等于服务失败；未确认的页面不计作已覆盖。", rawDetails: [],
  });
  const hasFailureCounter = (finiteProgressStat(progress?.stats, "failedPlatforms") ?? 0) > 0
    || (finiteProgressStat(progress?.stats, "failedQueryTerms") ?? 0) > 0;
  const hasVisibleFailureCause = issues.some(issue => issue.severity === "error"
    || issue.scope === "source" && issue.severity === "warning");
  if ((failed && issues.length === 0 || hasFailureCounter && !queryError && !hasVisibleFailureCause) && !cancelled) {
    issues.push({ id: "run:unexplained", scope: "run", severity: "error", source: "本轮采集", title: "平台未返回具体原因",
      reason: "平台未返回具体原因。", action: { kind: "details", label: "查看原始诊断" },
      advice: "查看本轮回执与诊断后再决定是否重试；不能据此推断登录、网络或预算问题。",
      rawDetails: progress?.message.trim() ? [progress.message.trim()] : [],
    });
  }
  // Keep the concrete source diagnosis visible even when a broken stream
  // generates the same missing-receipt warning for several other platforms.
  const priority = (issue: HarvestIssue) => {
    if (issue.scope === "ingestion") return 0;
    if (issue.id.endsWith(":missing_receipt")) return 4;
    if (issue.severity === "error") return 1;
    if (issue.action.kind === "login") return 2;
    return issue.severity === "warning" ? 3 : 5;
  };
  return issues.sort((left, right) => priority(left) - priority(right)).map(issue => ({
    ...issue, source: sanitizeHarvestDiagnostic(issue.source), reason: sanitizeHarvestDiagnostic(issue.reason),
    rawDetails: [...new Set(issue.rawDetails.map(sanitizeHarvestDiagnostic))],
  }));
}

export type AtlasSourceErrorItem = {
  key: string;
  sourceName: string;
  adapterLabel?: string;
  reason: string;
  code?: string;
};

export const INDEX_REFRESH_NEEDED = "部分来源已返回，但索引刷新未完成。已收到的回执保留。";
export const HOSTED_COLLECTION_OUTAGE = "云端岗位服务未响应，已停止等待";
export const HOSTED_COLLECTION_ACCESS = "未通过云端岗位服务的访问校验，已停止等待";

export type AtlasSourceSearchBannerModel = {
  sharedServiceIssue?: "unavailable" | "access";
  refreshIndexFirst?: boolean;
  summary: string;
  subtitle?: string;
  items: AtlasSourceErrorItem[];
  notes: string[];
};

const ATLAS_SOURCE_ERROR_LABELS: Record<string, { zh: string; en: string }> = {
  timeout: {
    zh: "采集服务结束了本次超时读取",
    en: "The collection service ended this timed-out read",
  },
  "client-receipt-timeout": {
    zh: "等待超时，未收到最终回执",
    en: "The final receipt did not arrive in time",
  },
  "source-changed": {
    zh: "未能读取公开来源；请核对网络连接或来源响应",
    en: "Could not read this source; check connectivity or the source response",
  },
  "rate-limited": {
    zh: "访问频率受限，请稍后重试",
    en: "Rate limited by source, please retry later",
  },
  "needs-auth": {
    zh: "需要登录或访问授权",
    en: "Sign-in or authorization required",
  },
  "needs-human-verification": {
    zh: "需要完成人机安全验证",
    en: "Human security verification required",
  },
  "dns-error": {
    zh: "采集服务域名解析失败（DNS），请稍后重试",
    en: "The collection service could not resolve the source domain (DNS). Retry later.",
  },
  "network-error": {
    zh: "网络连接异常，未能读取官网响应",
    en: "Network connection failed while reaching source",
  },
  "transport-error": {
    zh: "未收到本机服务回执，请检查服务连接",
    en: "No receipt from local service; check connection",
  },
  forbidden: {
    zh: "目标站点拒绝访问（权限或区域限制）",
    en: "Access forbidden by target site",
  },
  "not-authorized": {
    zh: "目标站点拒绝访问（未获授权）",
    en: "Access not authorized by source",
  },
  "http-error": {
    zh: "官网服务暂时异常（HTTP 错误）",
    en: "Upstream career server returned an HTTP error",
  },
  "response-too-large": {
    zh: "官网返回数据量过大，超出单次读取上限",
    en: "Source response exceeded single-read size limit",
  },
  "too-large": {
    zh: "服务返回内容超出读取上限，请缩小范围",
    en: "Response exceeded size limit; narrow search scope",
  },
  "invalid-response": {
    zh: "官网返回格式异常，暂无法解析",
    en: "Source returned an unreadable response",
  },
  "invalid-output": {
    zh: "官网返回数据格式不符，暂无法解析",
    en: "Source payload did not match expected format",
  },
  "invalid-input": {
    zh: "来源配置参数无效，请检查来源设置",
    en: "Invalid source configuration parameters",
  },
  "budget-exceeded": {
    zh: "已达单次采集预算上限",
    en: "Reached single-run collection budget",
  },
  "stale-version": {
    zh: "来源配置已更新，请重新同步",
    en: "Source configuration updated, please resync",
  },
  "idempotency-conflict": {
    zh: "请求标识冲突，请重新发起采集",
    en: "Request key conflict, please retry search",
  },
  "unsupported-capability": {
    zh: "当前来源暂不支持自动列表采集",
    en: "Source does not support automated listing sync",
  },
  "internal-error": {
    zh: "本机采集服务处理异常，请稍后重试",
    en: "Local job service encountered an internal error",
  },
  "partial-result": {
    zh: "仅返回部分岗位结果",
    en: "Returned partial job listings",
  },
  cancelled: {
    zh: "已取消本次读取",
    en: "Collection cancelled",
  },
};

const ADAPTER_DISPLAY_NAMES: Record<string, string> = {
  greenhouse: "Greenhouse",
  ashby: "Ashby",
  lever: "Lever",
  smartrecruiters: "SmartRecruiters",
  workable: "Workable",
  workday: "Workday",
  tencent: "腾讯招聘",
  "eightfold-pcs": "Eightfold",
  "mapped-json": "JSON",
  "jobposting-jsonld": "官网结构化",
};

const MACHINE_CODE_RE = /^[a-z][a-z0-9._:-]{1,80}$/i;
const SERVICE_TOOL_ERROR_RE = /^来源工具返回\s+([A-Za-z0-9._:-]+)。/;
const NON_SOURCE_PREFIX_RE = /^(?:刷新间隔限制|返回原因|平台返回|注意|提示|原因)$/;

export function localizeAtlasSourceErrorCode(rawReason: string, locale: "zh" | "en" = "zh"): { text: string; code?: string } {
  const sanitized = sanitizeHarvestDiagnostic(rawReason).trim();
  if (!sanitized) {
    return { text: locale === "en" ? "Source read did not finish" : "来源读取未完成" };
  }
  const toolMatch = SERVICE_TOOL_ERROR_RE.exec(sanitized);
  const candidateCode = (toolMatch ? toolMatch[1]! : sanitized).trim();
  const normalized = candidateCode.toLowerCase();
  const mapped = ATLAS_SOURCE_ERROR_LABELS[normalized];
  if (mapped) {
    return { text: mapped[locale], code: normalized };
  }
  if (MACHINE_CODE_RE.test(candidateCode)) {
    return {
      text: locale === "en"
        ? `Source unavailable (${candidateCode})`
        : `来源暂不可用（${candidateCode}）`,
      code: normalized,
    };
  }
  if (sanitized === "来源读取失败" && locale === "en") {
    return { text: "Source read failed" };
  }
  return { text: sanitized };
}

function splitSourceDisplayLabel(rawLabel: string): { sourceName: string; adapterLabel?: string } {
  const clean = sanitizeHarvestDiagnostic(rawLabel).trim();
  const separatorIndex = clean.lastIndexOf(" · ");
  if (separatorIndex <= 0) return { sourceName: clean };
  const sourceName = clean.slice(0, separatorIndex).trim();
  const rawAdapter = clean.slice(separatorIndex + 3).trim();
  if (!sourceName || !rawAdapter) return { sourceName: clean };
  const adapterLabel = ADAPTER_DISPLAY_NAMES[rawAdapter.toLowerCase()] ?? rawAdapter;
  return { sourceName, adapterLabel };
}

export function parseAtlasSourceSearchBanner(
  rawError: string | null | undefined,
  locale: "zh" | "en" = "zh",
): AtlasSourceSearchBannerModel | null {
  const trimmed = rawError?.trim() ?? "";
  if (!trimmed) return null;

  const segments = trimmed
    .split("；")
    .map((part) => part.trim())
    .filter(Boolean);
  if (segments.length === 0) return null;
  const [headline] = segments;
  if (headline === HOSTED_COLLECTION_OUTAGE || headline === HOSTED_COLLECTION_ACCESS) {
    const access = headline === HOSTED_COLLECTION_ACCESS;
    return {
      sharedServiceIssue: access ? "access" : "unavailable",
      summary: locale === "zh" ? headline : access ? "Cloud job service access was not verified" : "Cloud job service stopped responding",
      subtitle: locale === "zh"
        ? access ? "请从原入口重新登录，恢复后先读取索引核对。" : "已确认的结果保留，未下发的请求没有继续发送。恢复后请先读取索引核对。"
        : access ? "Sign in again from the original link, then refresh the index." : "Confirmed results are preserved. Queued requests were not sent. Refresh the index after reconnecting.",
      items: [],
      notes: segments.slice(1).filter(segment => /^HTTP [1-5][0-9]{2}$/.test(segment)),
    };
  }

  const items: AtlasSourceErrorItem[] = [];
  const notes = new Set<string>();
  let refreshIndexFirst = false;

  for (const [index, segment] of segments.entries()) {
    if (segment === INDEX_REFRESH_NEEDED) {
      refreshIndexFirst = true;
      notes.add(locale === "zh" ? segment : "Some receipts arrived, but the displayed index was not refreshed. Received receipts are preserved.");
      continue;
    }
    const colonIdx = segment.indexOf("：");
    if (colonIdx > 0) {
      const left = segment.slice(0, colonIdx).trim();
      const right = segment.slice(colonIdx + 1).trim();
      const looksLikeSource =
        left.length <= 120
        && !NON_SOURCE_PREFIX_RE.test(left)
        && !left.includes("，")
        && !left.includes("。")
        && Boolean(right);
      if (looksLikeSource) {
        const { sourceName, adapterLabel } = splitSourceDisplayLabel(left);
        const localized = localizeAtlasSourceErrorCode(right, locale);
        if (localized.code === "client-receipt-timeout") refreshIndexFirst = true;
        items.push({
          key: `${index}:${sourceName}:${adapterLabel ?? ""}`,
          sourceName,
          ...(adapterLabel ? { adapterLabel } : {}),
          reason: localized.text,
          ...(localized.code ? { code: localized.code } : {}),
        });
        continue;
      }
    }
    notes.add(localizeAtlasSourceErrorCode(segment, locale).text);
  }

  if (items.length > 0) {
    if (items.every(item => item.code === "dns-error")) {
      return {
        summary: locale === "en"
          ? `DNS lookup failed for ${items.length} ${items.length === 1 ? "source" : "sources"}`
          : `${items.length} 个官网来源域名解析失败（DNS）`,
        subtitle: locale === "en"
          ? "Indexed jobs are still available. Retry later; if the problem persists, check the collection service network."
          : "已收录的岗位仍可查询。请稍后重试，若持续失败请检查采集服务的网络。",
        items, notes: [...notes], refreshIndexFirst,
      };
    }
    const allTimeout = items.every((item) => item.code === "timeout");
    const summary = locale === "en"
      ? `${items.length} official career ${items.length === 1 ? "source" : "sources"} did not finish; remaining results are preserved`
      : `${items.length} 个官网来源本次未完成，已保留其余结果`;
    const subtitle = refreshIndexFirst
      ? locale === "en" ? "Refresh the index before retrying sources. Previously indexed jobs are preserved." : "请先重新读取索引核对，再决定是否重试。已收录岗位保留。"
      : allTimeout
      ? locale === "en"
        ? "The collection service stopped waiting. Previously indexed jobs are preserved."
        : "采集服务已结束超时的读取，已收录岗位保留。"
      : locale === "en"
        ? "Current view retains local indexed jobs and healthy sources; retry anytime or adjust source settings."
        : "当前已展示本地索引与其余正常来源岗位，可按需重试或调整启用来源。";
    return { summary, subtitle, items, notes: [...notes], refreshIndexFirst };
  }

  const [primary, ...restNotes] = notes;
  return {
    summary: primary ?? sanitizeHarvestDiagnostic(trimmed),
    items: [],
    notes: restNotes,
    refreshIndexFirst,
  };
}

/** Indexed list counts must not imply that the same number of descriptions was read. */
export function formatAtlasSourceDetailProgress(progress?: SourceDetailProgress, locale: "zh" | "en" = "zh"): string | undefined {
  if (!progress || !progress.remaining && !progress.unavailable) return undefined;
  const { read, remaining, unavailable, retryAfterSeconds } = progress;
  const total = read + remaining + unavailable;
  if (locale === "en") {
    return `Read ${read}/${total} job descriptions${remaining ? `, ${remaining} pending` : ""}${unavailable ? `, ${unavailable} unavailable` : ""}.${remaining ? ` Run the same collection again${retryAfterSeconds ? ` in ${retryAfterSeconds}s` : " later"} to continue.` : ""}`;
  }
  return `正文已读取 ${read}/${total}${remaining ? `，${remaining} 条待补` : ""}${unavailable ? `，${unavailable} 条未读到` : ""}。${remaining ? `${retryAfterSeconds ? `${retryAfterSeconds} 秒后` : "稍后"}按相同条件继续采集。` : ""}`;
}
