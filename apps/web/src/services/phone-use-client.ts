import { LlmConfigSchema } from "@better-me/core";
import { PhoneSearchStackSchema, PhoneSearchPreferenceSnapshot, type PhoneSearchPreferences, type PhoneSearchStack, type TaskAgUiProjection } from "@better-me/agent-contracts";
import { DEFAULT_ATLAS_ENDPOINT, readAtlasConnectionSession } from "../components/atlas/connection-session";
import { ATLAS_DEV_JOB_INDEX_PATH, parseDevJobIndexBootstrap } from "../components/atlas/dev-index-bootstrap";
import { atlasPreviewOrigin, currentAtlasPageOrigin, isAtlasSessionAuth } from "../components/atlas/preview-origin";
import { atlasReadHeaders, atlasReadScope } from "../components/atlas/read-identity";
import { agentOrigin, captureIdentityLease, IdentityBoundaryError, ownedFetch, privateStorage } from "../lib/identity";
import { upgradeGeminiDefault } from "../lib/llm-config";
import { SESSION_AUTH_TOKEN, readRuntimeConnection } from "../lib/runtime-connection";
import { AGENT_HOST_DEV_TOKEN } from "./vork-client";
import { observeTaskAgUi } from "./task-ag-ui-events";

export type PhonePlatform = "boss" | "51job" | "liepin" | "linkedin" | "zhaopin";

export type PhonePlatformName = "BOSS直聘" | "51JOB" | "猎聘" | "LinkedIn" | "智联招聘";

export type PhoneDeviceType = "ios-continuity" | "android-scrcpy";

export type PhoneNavigationKey =
  | "home"
  | "back"
  | "switcher"
  | "enter"
  | "spotlight"
  | "escape"
  | "clear";

export type PhoneAppInstallState = "installed" | "not_installed" | "unknown";

export type PhoneAppDiscoveryMethod =
  | "adb-pm"
  | "foreground-ocr"
  | "homescreen-ocr"
  | "homescreen-vlm"
  | "ios-spotlight"
  | "spotlight-vlm"
  | "none";

export type PhoneScreenState =
  | "device_locked"
  | "human_gate"
  | "spotlight_search"
  | "home_screen"
  | "benign_popup"
  | "target_app_job_list"
  | "target_app_search_input"
  | "target_app_wrong_tab"
  | "target_app_job_detail"
  | "other_app"
  | "unknown";

export type PhoneCollectPhase =
  | "idle"
  | "discovering"
  | "launching_app"
  | "dismissing_popup"
  | "navigating_tab"
  | "searching"
  | "collecting"
  | "enriching_detail"
  | "paused_for_human"
  | "completed"
  | "stopped"
  | "error";

export type PhoneHumanGateReason =
  | "login"
  | "captcha"
  | "risk_control"
  | "device_locked"
  | "confirm_action";

export interface PhonePlatformOption {
  id: PhonePlatform;
  label: string;
  fullName: PhonePlatformName;
}

export const PHONE_PLATFORM_OPTIONS: readonly PhonePlatformOption[] = [
  { id: "boss", label: "BOSS直聘", fullName: "BOSS直聘" },
  { id: "51job", label: "51JOB", fullName: "51JOB" },
  { id: "liepin", label: "猎聘", fullName: "猎聘" },
  { id: "linkedin", label: "LinkedIn", fullName: "LinkedIn" },
  { id: "zhaopin", label: "智联", fullName: "智联招聘" },
];

export interface PhoneActionTraceEntry {
  at: string;
  phase: PhoneCollectPhase;
  action: string;
  detail: string;
  ok: boolean;
}

export interface PhoneDiscoveredApp {
  platform: PhonePlatform;
  platformName: PhonePlatformName;
  installState: PhoneAppInstallState;
  active: boolean;
  discoveryMethod: PhoneAppDiscoveryMethod;
  packageName?: string;
  matchedLabel?: string;
  iconCenter?: [number, number];
  homePage?: number;
  checkedAt: string;
}

export interface PhoneOcrBlock {
  id: number;
  text: string;
  confidence: number;
  bbox: [number, number, number, number];
  center: [number, number];
}

export interface PhoneHumanGate {
  reason: PhoneHumanGateReason;
  matchedText?: string;
  confidence?: number;
}

export type PhoneJobReviewStatus = "matched" | "pending" | "excluded";

export interface PhoneJobReview {
  procedureVersion?: number;
  status: PhoneJobReviewStatus;
  userExcluded?: true;
  criteria: Array<{ label: string; status: PhoneJobReviewStatus; quote?: string; reason: string }>;
}

export interface PhoneCollectedJob {
  review?: PhoneJobReview;
  id: string;
  platform: PhonePlatform;
  platformName?: string;
  title: string;
  company: string;
  salaryText?: string;
  locationText?: string;
  experienceText?: string;
  educationText?: string;
  recruiterText?: string;
  tags: string[];
  cardText: string;
  jdText?: string;
  screenshotHash: string;
  capturedAt: string;
  bbox?: [number, number, number, number];
  tapCenter?: [number, number];
}

export interface PhoneVisionModelSettings {
  provider?: "openai-compatible" | "gemini" | "ollama" | "custom";
  baseUrl?: string;
  model: string;
  apiKey?: string;
  consent?: boolean;
}

export interface PhoneUseStatus {
  ok: boolean;
  platform: string;
  activeDeviceType: PhoneDeviceType | null;
  appleVisionAvailable: boolean;
  opencvAvailable: boolean;
  opencvVersion?: string | null;
  visionModelAvailable?: boolean;
  visionModelName?: string | null;
  ready: boolean;
  permissions?: {
    screenRecording?: "granted" | "denied" | "unknown";
    accessibility?: "granted" | "denied" | "unknown";
  };
  discoveredApps?: PhoneDiscoveredApp[];
  activePlatform?: PhonePlatform | null;
  lastDiscoveryAt?: string;
}

export interface PhoneObserveRequest {
  platform?: PhonePlatform;
  renderSom?: boolean;
  fast?: boolean;
}

export interface PhoneObserveResult {
  ok: boolean;
  elapsedMs: number;
  width: number;
  height: number;
  sha256: string;
  ocrEngine: string;
  blocks: PhoneOcrBlock[];
  cards: PhoneCollectedJob[];
  humanGate: PhoneHumanGate | null;
  somPngBase64?: string;
  screenState?: PhoneScreenState;
  detectedPlatform?: PhonePlatform | null;
  error?: string;
}

export interface PhoneAppDiscoveryRequest {
  strategy?: "auto" | "fast" | "spotlight" | "homescreen";
  platforms?: PhonePlatform[];
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionConsent?: boolean;
}

export interface PhoneAppDiscoveryResult {
  ok: boolean;
  error?: string;
  deviceType?: PhoneDeviceType;
  strategy: "auto" | "fast" | "spotlight" | "homescreen";
  elapsedMs: number;
  apps: PhoneDiscoveredApp[];
  activePlatform: PhonePlatform | null;
  screenState: PhoneScreenState;
  humanGate: PhoneHumanGate | null;
  trace: PhoneActionTraceEntry[];
}

export interface PhoneAppLaunchRequest {
  platform: PhonePlatform;
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionConsent?: boolean;
}

export interface PhoneAppLaunchResult {
  ok: boolean;
  platform: PhonePlatform;
  platformName: PhonePlatformName;
  installed?: boolean;
  launched: boolean;
  alreadyForeground?: boolean;
  screenState: PhoneScreenState;
  humanGate: PhoneHumanGate | null;
  trace: PhoneActionTraceEntry[];
  error?: string;
  message?: string;
}

export interface PhoneAppSearchRequest {
  platform: PhonePlatform;
  keyword: string;
  city?: string;
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionConsent?: boolean;
}

export interface PhoneAppSearchResult {
  ok: boolean;
  platform: PhonePlatform;
  keyword: string;
  city?: string;
  screenState: PhoneScreenState;
  cards: PhoneCollectedJob[];
  humanGate: PhoneHumanGate | null;
  trace: PhoneActionTraceEntry[];
  error?: string;
  message?: string;
}

export interface PhoneTapRequest {
  x?: number;
  y?: number;
  targetText?: string;
  index?: number;
}

export interface PhoneTapResponse {
  ok: boolean;
  blockedBySafety?: boolean;
  reason?: PhoneHumanGateReason | string;
  error?: string;
}

export interface PhoneSwipeRequest {
  from: [number, number];
  to: [number, number];
  durationMs?: number;
}

export interface PhoneActionResponse {
  ok: boolean;
  error?: string;
}

export type PhoneCollectSessionStatus =
  | "idle"
  | "running"
  | "paused_for_human"
  | "completed"
  | "stopped"
  | "failed";

export interface PhoneCollectionEpisode {
  allApps?: boolean;
  userExcludedCount?: number;
  sessionId: string;
  finishedAt: string;
  platform: PhonePlatform;
  matched: number;
  reviewed: number;
  outcome: "completed" | "stopped" | "error";
  keyword?: string;
  city?: string;
  minMonthlyCny?: number;
}

export interface PhoneCollectSessionState {
  minMonthlyCny?: number;
  criteriaVersion?: number;
  procedureVersion?: number;
  recoveryPending?: boolean;
  pendingDetailJobId?: string;
  recalledEpisodes?: PhoneCollectionEpisode[];
  preferredStack?: PhoneSearchStack;
  sessionId: string;
  platform: PhonePlatform;
  status: PhoneCollectSessionStatus;
  maxJobs: number;
  openDetail: boolean;
  maxScrolls: number;
  adaptiveScrollLimit?: number;
  scrollCount: number;
  screenNumber: number;
  jobs: PhoneCollectedJob[];
  reviewedJobs?: PhoneCollectedJob[];
  humanGate: PhoneHumanGate | null;
  pauseReason?: PhoneHumanGateReason | null;
  pauseMessage?: string | null;
  lastElapsedMs?: number;
  startedAt?: string;
  updatedAt?: string;
  error?: string | null;
  keyword?: string;
  city?: string;
  autoNavigate?: boolean;
  allApps?: boolean;
  targetPlatforms?: PhonePlatform[];
  completedPlatforms?: PhonePlatform[];
  skippedPlatforms?: Array<{ platform: PhonePlatform; reason: string }>;
  currentPlatformIndex?: number;
  perPlatformMaxJobs?: number;
  phase?: PhoneCollectPhase;
  screenState?: PhoneScreenState;
  trace?: PhoneActionTraceEntry[];
}

export interface StartPhoneCollectionRequest {
  requestId?: string;
  minMonthlyCny?: number;
  preferredStack?: PhoneSearchStack;
  platform: PhonePlatform;
  allApps?: boolean;
  platforms?: PhonePlatform[];
  keyword?: string;
  city?: string;
  autoNavigate?: boolean;
  maxJobs?: number;
  openDetail?: boolean;
  maxScrolls?: number;
  autoRun?: boolean;
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionConsent?: boolean;
}

export type PhoneCollectStartOptions = StartPhoneCollectionRequest;

export interface PhoneCapturedCardPayload {
  platform: PhonePlatform;
  hostJobId?: string;
  title: string;
  company: string;
  salaryText?: string;
  locationText?: string;
  experienceText?: string;
  educationText?: string;
  recruiterText?: string;
  tags?: string[];
  cardText: string;
  jdText?: string;
  screenshotHash: string;
  capturedAt: string;
}

export interface PhoneCardsPreviewResponse {
  expectedRevision: number;
  previewFingerprint: string;
  sourceId: string;
  completeness: "full" | "excerpt" | string;
  availability: string;
  cards: Array<{
    jobId: string;
    listingId: string;
    url?: string;
    title: string;
    company: string;
    locationText?: string;
    salaryText?: string;
    existing?: boolean;
  }>;
  warnings: string[];
}

export interface PhoneCardsImportReceipt {
  skippedStaleCards?: { sourceRecordId: string }[];
  conflicts?: { sourceRecordId: string }[];
  ok: true;
  revision: number;
  jobIds: string[];
  snapshotIds?: string[];
  counts: {
    newJobs: number;
    updatedJobs: number;
    unchangedJobs: number;
    newListings?: number;
    newObservations?: number;
    newSnapshots?: number;
  };
}

export interface PreviewAndImportPhoneJobsOptions {
  collectionCommandId?: string;
  endpoint?: string;
  token?: string;
  expectedRevision?: number;
  idempotencyKey?: string;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}

export interface PreviewAndImportPhoneJobsResult {
  ok: true;
  revision: number;
  jobIds: string[];
  importedCount: number;
  skippedStaleCount: number;
  conflictCount: number;
  counts: PhoneCardsImportReceipt["counts"];
  warnings: string[];
}

const DEFAULT_DEV_JOB_TOKEN = "better-me-dev-job-token-0123456789abcdef";

function agentAuthHeader(): Record<string, string> {
  const connection = readRuntimeConnection();
  if (connection?.agentToken) return { Authorization: `Bearer ${connection.agentToken}` };
  if (connection?.sessionAuth === true) return {};
  return { Authorization: `Bearer ${AGENT_HOST_DEV_TOKEN}` };
}

function combineTimeout(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function normalizeGateReason(raw: unknown): PhoneHumanGateReason {
  if (
    raw === "login" ||
    raw === "captcha" ||
    raw === "risk_control" ||
    raw === "device_locked" ||
    raw === "confirm_action"
  ) {
    return raw;
  }
  return "captcha";
}

const PHONE_SCREEN_STATES = new Set<PhoneScreenState>([
  "device_locked",
  "human_gate",
  "spotlight_search",
  "home_screen",
  "benign_popup",
  "target_app_job_list",
  "target_app_search_input",
  "target_app_wrong_tab",
  "target_app_job_detail",
  "other_app",
  "unknown",
]);

const PHONE_COLLECT_PHASES = new Set<PhoneCollectPhase>([
  "idle",
  "discovering",
  "launching_app",
  "dismissing_popup",
  "navigating_tab",
  "searching",
  "collecting",
  "enriching_detail",
  "paused_for_human",
  "completed",
  "stopped",
  "error",
]);

function normalizePhonePlatform(raw: unknown): PhonePlatform | null {
  if (
    raw === "boss" ||
    raw === "51job" ||
    raw === "liepin" ||
    raw === "linkedin" ||
    raw === "zhaopin"
  ) {
    return raw;
  }
  return null;
}

function defaultPlatformName(platform: PhonePlatform): PhonePlatformName {
  return PHONE_PLATFORM_OPTIONS.find((item) => item.id === platform)?.fullName ?? "BOSS直聘";
}

function normalizePhoneDeviceType(raw: unknown): PhoneDeviceType | undefined {
  if (raw === "ios-continuity" || raw === "android-scrcpy") return raw;
  return undefined;
}

function normalizePhoneScreenState(raw: unknown): PhoneScreenState {
  if (typeof raw === "string" && PHONE_SCREEN_STATES.has(raw as PhoneScreenState)) {
    return raw as PhoneScreenState;
  }
  return "unknown";
}

function normalizePhoneCollectPhase(raw: unknown): PhoneCollectPhase | undefined {
  if (typeof raw === "string" && PHONE_COLLECT_PHASES.has(raw as PhoneCollectPhase)) {
    return raw as PhoneCollectPhase;
  }
  return undefined;
}

function normalizeInstallState(raw: unknown): PhoneAppInstallState {
  if (raw === "installed" || raw === "not_installed" || raw === "unknown") return raw;
  return "unknown";
}

function normalizeDiscoveryMethod(raw: unknown): PhoneAppDiscoveryMethod {
  if (
    raw === "adb-pm" ||
    raw === "foreground-ocr" ||
    raw === "homescreen-ocr" ||
    raw === "homescreen-vlm" ||
    raw === "ios-spotlight" ||
    raw === "spotlight-vlm" ||
    raw === "none"
  ) {
    return raw;
  }
  return "none";
}

export const PHONE_USE_VISION_CLOUD_CONSENT_KEY = "phoneUseVisionCloudConsent";

function isLoopbackVisionBaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

function readOptionalVisionModelSettings(visionConsent?: boolean): PhoneVisionModelSettings | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = privateStorage.getItem("better-me:llm-config");
    if (!raw) return undefined;
    const parsed = LlmConfigSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return undefined;
    const cfg = upgradeGeminiDefault(parsed.data);
    const model = cfg.model?.trim();
    if (!model) return undefined;
    if (/^(?:deepseek-chat|deepseek-reasoner|deepseek-coder|qwen2\.5:(?!vl)|llama3)/i.test(model)) {
      return undefined;
    }
    const baseUrl = cfg.baseUrl?.trim();
    if (baseUrl && /^https:\/\/api\.deepseek\.com/i.test(baseUrl)) {
      return undefined;
    }
    const apiKey = cfg.apiKey?.trim();
    if (cfg.provider !== "ollama" && !apiKey) {
      return undefined;
    }
    const isLocalLoopbackOllama = cfg.provider === "ollama" && (!baseUrl || isLoopbackVisionBaseUrl(baseUrl));
    const hasCloudConsent =
      visionConsent ?? (privateStorage.getItem(PHONE_USE_VISION_CLOUD_CONSENT_KEY) === "true");
    if (!isLocalLoopbackOllama && !hasCloudConsent) {
      return undefined;
    }
    return {
      ...(cfg.provider ? { provider: cfg.provider } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      model,
      ...((!isLocalLoopbackOllama || hasCloudConsent) && apiKey ? { apiKey } : {}),
      ...(!isLocalLoopbackOllama && hasCloudConsent ? { consent: true } : {}),
    };
  } catch {
    return undefined;
  }
}

function normalizeActionTrace(raw: unknown): PhoneActionTraceEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: PhoneActionTraceEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const detail = typeof obj.detail === "string" ? obj.detail.trim() : "";
    const action = typeof obj.action === "string" ? obj.action.trim() : "";
    if (!detail && !action) continue;
    entries.push({
      at: typeof obj.at === "string" && obj.at.trim() ? obj.at : new Date().toISOString(),
      phase: normalizePhoneCollectPhase(obj.phase) ?? "idle",
      action: action || "step",
      detail: detail || action,
      ok: Boolean(obj.ok ?? true),
    });
  }
  return entries;
}

function normalizeDiscoveredApps(raw: unknown): PhoneDiscoveredApp[] {
  if (!Array.isArray(raw)) return [];
  const apps: PhoneDiscoveredApp[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const platform = normalizePhonePlatform(obj.platform);
    if (!platform) continue;
    const rawName = obj.platformName;
    const platformName: PhonePlatformName =
      rawName === "BOSS直聘" ||
      rawName === "51JOB" ||
      rawName === "猎聘" ||
      rawName === "LinkedIn" ||
      rawName === "智联招聘"
        ? rawName
        : defaultPlatformName(platform);
    apps.push({
      platform,
      platformName,
      installState: normalizeInstallState(obj.installState),
      active: Boolean(obj.active),
      discoveryMethod: normalizeDiscoveryMethod(obj.discoveryMethod),
      ...(typeof obj.packageName === "string" && obj.packageName.trim() ? { packageName: obj.packageName.trim() } : {}),
      ...(typeof obj.matchedLabel === "string" && obj.matchedLabel.trim() ? { matchedLabel: obj.matchedLabel.trim() } : {}),
      ...(Array.isArray(obj.iconCenter) && obj.iconCenter.length === 2
        ? { iconCenter: [Number(obj.iconCenter[0]), Number(obj.iconCenter[1])] as [number, number] }
        : {}),
      ...(typeof obj.homePage === "number" && Number.isFinite(obj.homePage) ? { homePage: obj.homePage } : {}),
      checkedAt: typeof obj.checkedAt === "string" && obj.checkedAt.trim() ? obj.checkedAt : new Date().toISOString(),
    });
  }
  return apps;
}

export function describePhoneScreenState(
  state: PhoneScreenState,
  t?: (zh: string, en: string) => string,
): string {
  const pick = t ?? ((zh: string) => zh);
  switch (state) {
    case "device_locked":
      return pick("待解锁", "Locked");
    case "human_gate":
      return pick("需人工验证", "Human Check");
    case "spotlight_search":
      return pick("Spotlight 搜索", "Spotlight");
    case "home_screen":
      return pick("主屏幕", "Home Screen");
    case "benign_popup":
      return pick("启动弹窗", "Popup");
    case "target_app_job_list":
      return pick("职位列表页", "Job List");
    case "target_app_search_input":
      return pick("搜索输入页", "Search Input");
    case "target_app_wrong_tab":
      return pick("非职位标签页", "Other Tab");
    case "target_app_job_detail":
      return pick("职位详情页", "Job Detail");
    case "other_app":
      return pick("其他应用", "Other App");
    default:
      return pick("未知界面", "Unknown");
  }
}

export function describePhoneCollectPhase(
  phase: PhoneCollectPhase,
  t?: (zh: string, en: string) => string,
): string {
  const pick = t ?? ((zh: string) => zh);
  switch (phase) {
    case "discovering":
      return pick("扫描 App", "Discovering");
    case "launching_app":
      return pick("启动 App", "Launching App");
    case "dismissing_popup":
      return pick("关闭弹窗", "Dismissing Popup");
    case "navigating_tab":
      return pick("切换职位页", "Navigating Tab");
    case "searching":
      return pick("搜索岗位", "Searching");
    case "collecting":
      return pick("滚动采集", "Collecting");
    case "enriching_detail":
      return pick("补全 JD", "Enriching JD");
    case "paused_for_human":
      return pick("需人工确认", "Human Check");
    case "completed":
      return pick("已完成", "Completed");
    case "stopped":
      return pick("已停止", "Stopped");
    case "error":
      return pick("出错", "Error");
    default:
      return pick("待命", "Idle");
  }
}

export function describeHumanGateReason(
  reason: PhoneHumanGateReason,
  t?: (zh: string, en: string) => string,
): string {
  const pick = t ?? ((zh: string) => zh);
  switch (reason) {
    case "login":
      return pick("登录验证", "Login Required");
    case "captcha":
      return pick("滑块或图形验证码", "CAPTCHA / Slider Verification");
    case "risk_control":
      return pick("平台风控", "Platform Risk Control");
    case "device_locked":
      return pick("手机镜像已锁定", "Phone Mirror Locked");
    case "confirm_action":
      return pick("敏感写操作已拦截", "Write Action Blocked");
    default:
      return pick("滑块或图形验证码", "CAPTCHA Verification");
  }
}

export function formatPhoneUseErrorMessage(
  rawError: string | null | undefined,
  t?: (zh: string, en: string) => string,
  fallback?: string,
): string {
  const pick = t ?? ((zh: string) => zh);
  const trimmed = typeof rawError === "string" ? rawError.trim() : "";
  if (!trimmed) {
    return fallback ?? pick("操作失败（未返回具体原因）", "Operation failed (no details returned)");
  }
  // Preserve already-localized Chinese diagnostics verbatim without appending machine codes.
  if (/[\u4e00-\u9fff]/.test(trimmed)) {
    return trimmed;
  }

  const lower = trimmed.toLowerCase();
  if (lower.includes("hardware_control_busy") || lower.includes("collection_busy")) {
    return pick("手机正在执行其他任务，请先暂停当前操作。", "Another task controls this phone. Pause it first.");
  }
  if (/hardware_lease_invalid|collection_lease_lost|mirror_window_changed/.test(lower)) {
    return pick("设备连接已变化，请确认原手机再继续本轮查岗。", "Device connection changed. Confirm the original phone to resume.");
  }
  if (lower.includes("mirror_permission_probe_failed")) {
    return pick("无法读取当前版本的镜像许可，请检查安装位置并重开 BetterMe。", "Could not verify this build’s permissions. Check the app location and reopen BetterMe.");
  }
  if (lower.includes("iphone_mirroring_unavailable")) {
    return pick("这台设备无法使用系统 iPhone 镜像。", "iPhone Mirroring is unavailable on this host.");
  }
  if (lower.includes("mirror_background_unavailable")) {
    return pick("暂时无法将系统镜像放到后台，请检查辅助功能许可后重试。", "Unable to park the mirror. Check Accessibility permission and retry.");
  }
  if (/search_(?:not_verified|input|focus|query)|spotlight|target_app_not_verified/.test(lower)) {
    return pick("未能确认职位搜索页面，请回到目标应用的职位页后继续。", "Could not verify job search. Return to the app’s Jobs tab to continue.");
  }
  if (lower.includes("criteria_version_conflict")) {
    return pick("其他窗口已经更新本轮条件，请核对最新结果后再操作。", "This run’s criteria changed in another window. Check the latest results and try again.");
  }
  if (lower === "collect_job_not_matched") {
    return pick("所选岗位的核验结果已变化，请核对最新名单。", "A selected job’s verdict changed. Check the current matches.");
  }
  if (lower === "discovery_busy") {
    return pick("手机正在执行另一项操作，请稍候再扫描。", "The phone is busy. Try scanning again shortly.");
  }
  if (lower === "collection_busy") {
    return pick("手机采集正在进行，请查看当前任务。", "Phone collection is already running. Open the current task.");
  }
  if (lower === "collection_match_limit") {
    return pick("符合岗位数已达到本轮目标。请先排除一条误收岗位，再恢复此岗位。", "The match target is full. Exclude an unsuitable match before restoring this job.");
  }
  if (lower === "collection_lease_lost") {
    return pick("手机控制连接已失效，请重新连接后继续采集。", "The phone control session expired. Reconnect before resuming collection.");
  }
  if (lower === "discovery_timeout") {
    return pick("扫描超时，请检查手机连接并解锁后重试。", "Scan timed out. Check the connection and unlock the phone before retrying.");
  }
  if (lower === "no_active_phone_device") {
    return pick(
      "未检测到可用的手机镜像或 Android 设备，请先打开系统「iPhone 镜像」或连接 Android 后重试（no_active_phone_device）",
      "No active iPhone Mirroring window or Android device detected (no_active_phone_device).",
    );
  }
  if (lower === "path_outside_sandbox") {
    return pick(
      "本地视觉辅助进程临时截图路径校验失败（path_outside_sandbox），请重试或重启 Agent 服务",
      "Native vision helper temporary image sandbox check failed (path_outside_sandbox). Retry or restart Agent Host.",
    );
  }
  if (lower === "window_not_found" || lower === "mirror_app_not_running") {
    return pick(
      `未找到系统「iPhone 镜像」窗口，请先打开并连接到 iPhone 后重试（${trimmed}）`,
      `System iPhone Mirroring window not found (${trimmed}). Open and connect iPhone Mirroring then retry.`,
    );
  }
  if (lower === "screen_recording_denied") {
    return pick(
      "当前 BetterMe 无法录屏。请检查「录屏与系统录音」。如果更新后开关已开启仍失败，请移除旧条目，重新添加当前 BetterMe 并重开应用。",
      "Check Screen Recording for BetterMe. If it is already on after an update, remove the old entry, add the current app and reopen it.",
    );
  }
  if (lower === "accessibility_denied") {
    return pick(
      "当前 BetterMe 无法控制镜像。请检查「辅助功能」。如果更新后开关已开启仍失败，请移除旧条目，重新添加当前 BetterMe 并重开应用。",
      "Check Accessibility for BetterMe. If it is already on after an update, remove the old entry, add the current app and reopen it.",
    );
  }
  if (
    lower === "screenshot_timeout" ||
    lower === "screenshot_empty" ||
    lower.startsWith("screenshot_failed")
  ) {
    return pick(
      `截取手机镜像画面失败，请确认「iPhone 镜像」窗口正常显示后重试（${trimmed}）`,
      `Failed to capture phone mirror screenshot (${trimmed}). Ensure iPhone Mirroring window is visible and retry.`,
    );
  }
  if (lower.startsWith("shareable_content_")) {
    return pick(
      `获取 macOS 可共享窗口列表失败，请确认「屏幕录制」权限并重试（${trimmed}）`,
      `Failed to query macOS shareable windows (${trimmed}). Check Screen Recording permission and retry.`,
    );
  }
  if (
    lower.startsWith("vision_ocr_failed") ||
    lower === "observe_failed" ||
    lower === "invalid_vision_ocr_json"
  ) {
    return pick(
      `Apple Vision 屏幕文字识别失败，请确认镜像画面可见后重试（${trimmed}）`,
      `Apple Vision screen OCR failed (${trimmed}). Ensure mirror screen is visible and retry.`,
    );
  }
  if (lower === "helper_unavailable" || lower === "macos_too_old" || lower === "macos_14_required") {
    return pick(
      `macOS 视觉辅助进程不可用，请检查系统版本与 Xcode 命令行工具（swiftc）后重试（${trimmed}）`,
      `macOS vision helper unavailable (${trimmed}). Check macOS version and Xcode Command Line Tools (swiftc).`,
    );
  }
  if (lower === "hardware_lease_held_by_another_owner") {
    return pick(
      "物理手机控制权正被其他会话占用，请稍后重试（hardware_lease_held_by_another_owner）",
      "Physical device control is currently held by another owner session (hardware_lease_held_by_another_owner).",
    );
  }
  if (lower === "unauthorized" || lower === "identity_required" || lower === "identity_changed") {
    return pick(
      `本机 Agent 会话认证已失效，请刷新页面或重新登录后重试（${trimmed}）`,
      `Local Agent Host authentication expired (${trimmed}). Refresh or sign in again.`,
    );
  }
  if (lower === "invalid_request") {
    return pick(
      "请求参数校验失败（invalid_request），请检查模型配置或刷新页面后重试",
      "Request validation failed (invalid_request). Check vision model configuration or refresh the page.",
    );
  }
  if (lower === "internal_error") {
    return pick(
      "本机 Agent 服务内部错误（internal_error），请查看日志或重启 Agent 服务",
      "Local Agent Host internal error (internal_error). Check logs or restart Agent Host.",
    );
  }
  if (/failed to fetch|networkerror|load failed/i.test(trimmed)) {
    return pick(
      `无法连接本机 Agent 服务（${trimmed}），请确认 Agent 服务已启动`,
      `Unable to reach local Agent Host (${trimmed}). Ensure Agent Host is running.`,
    );
  }
  if (/^phone app discovery http \d+$/i.test(trimmed)) {
    return pick(
      `扫描手机 App 请求失败（${trimmed}），请确认本机 Agent 服务已启动并完成登录`,
      `Phone app discovery request failed (${trimmed}). Check Agent Host status and authentication.`,
    );
  }
  return trimmed;
}

function normalizeHumanGate(raw: unknown): PhoneHumanGate | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.reason && !obj.matchedText) return null;
  return {
    reason: normalizeGateReason(obj.reason),
    ...(typeof obj.matchedText === "string" && obj.matchedText.trim()
      ? { matchedText: obj.matchedText.trim() }
      : {}),
    ...(typeof obj.confidence === "number" && Number.isFinite(obj.confidence)
      ? { confidence: obj.confidence }
      : {}),
  };
}

function normalizeHex64(raw: string | undefined, fallbackSeed: string): string {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(trimmed)) return trimmed;
  const hexOnly = trimmed.replace(/[^a-f0-9]/g, "");
  if (hexOnly.length >= 64) return hexOnly.slice(0, 64);
  // Deterministic 64-hex padding for short fixture hashes in tests while preserving prefix (#a1b2c3d4)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < fallbackSeed.length; i += 1) {
    const ch = fallbackSeed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  const padUnit = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return `${hexOnly}${padUnit.repeat(5)}`.slice(0, 64);
}

const HOST_JOB_ID = /^phone-job-[a-f0-9]{16}$/;

/** Host identities distinguish same-role offers, including location and salary
 * variants. Older captures may instead carry an ID scoped to one screenshot. */
export function buildPhoneJobDedupKey(
  job: Pick<PhoneCollectedJob, "platform" | "title" | "company" | "locationText"> & { id?: string },
): string {
  if (job.id && HOST_JOB_ID.test(job.id)) return job.id;
  const norm = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\u200B-\u200D\uFEFF\s]/gu, "");
  const place = norm(job.locationText ?? "").replace(/[·•]/gu, "");
  return JSON.stringify([job.platform, norm(job.title), norm(job.company), place]);
}

function readReviewStatus(value: unknown): PhoneJobReviewStatus {
  return value === "matched" || value === "excluded" ? value : "pending";
}

function readJobReview(raw: unknown): PhoneJobReview | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const criteria: PhoneJobReview["criteria"] = [];
  for (const entry of Array.isArray(value.criteria) ? value.criteria : []) {
    if (!entry || typeof entry.label !== "string" || typeof entry.reason !== "string") continue;
    criteria.push({
      label: entry.label, status: readReviewStatus(entry.status), reason: entry.reason,
      ...(typeof entry.quote === "string" && entry.quote.trim() ? { quote: entry.quote } : {}),
    });
  }
  return {
    status: value.userExcluded === true ? "excluded" : readReviewStatus(value.status),
    ...(positiveInteger(value.procedureVersion) ? { procedureVersion: value.procedureVersion } : {}),
    criteria,
    ...(value.userExcluded === true ? { userExcluded: true } : {}),
  };
}

export function canImportPhoneJob(job: PhoneCollectedJob): boolean {
  return !job.review || (job.review.status === "matched" && !job.review.userExcluded);
}

function normalizeCollectedJob(raw: unknown, fallbackPlatform: PhonePlatform = "boss"): PhoneCollectedJob | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  const company = typeof obj.company === "string" ? obj.company.trim() : "";
  if (!title || !company) return null;
  const platform: PhonePlatform =
    obj.platform === "boss" ||
    obj.platform === "51job" ||
    obj.platform === "liepin" ||
    obj.platform === "linkedin" ||
    obj.platform === "zhaopin"
      ? obj.platform
      : fallbackPlatform;
  const rawHash = typeof obj.screenshotHash === "string" ? obj.screenshotHash.trim() : "";
  const screenshotHash = normalizeHex64(rawHash, `${platform}:${title}:${company}`);
  const id =
    typeof obj.id === "string" && obj.id.trim()
      ? obj.id.trim()
      : buildPhoneJobDedupKey({ platform, title, company,
          locationText: typeof obj.locationText === "string" ? obj.locationText : undefined });
  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map((t) => t.trim())
    : [];
  const cardText =
    typeof obj.cardText === "string" && obj.cardText.trim()
      ? obj.cardText.trim()
      : [title, company, typeof obj.salaryText === "string" ? obj.salaryText : "", typeof obj.locationText === "string" ? obj.locationText : ""]
          .filter(Boolean)
          .join(" · ");
  const capturedAt =
    typeof obj.capturedAt === "string" && Number.isFinite(Date.parse(obj.capturedAt))
      ? obj.capturedAt
      : new Date().toISOString();

  const review = readJobReview(obj.review);
  return {
    ...(review ? { review } : {}),
    id,
    platform,
    ...(typeof obj.platformName === "string" && obj.platformName.trim() ? { platformName: obj.platformName.trim() } : {}),
    title,
    company,
    ...(typeof obj.salaryText === "string" && obj.salaryText.trim() ? { salaryText: obj.salaryText.trim() } : {}),
    ...(typeof obj.locationText === "string" && obj.locationText.trim() ? { locationText: obj.locationText.trim() } : {}),
    ...(typeof obj.experienceText === "string" && obj.experienceText.trim()
      ? { experienceText: obj.experienceText.trim() }
      : {}),
    ...(typeof obj.educationText === "string" && obj.educationText.trim()
      ? { educationText: obj.educationText.trim() }
      : {}),
    ...(typeof obj.recruiterText === "string" && obj.recruiterText.trim()
      ? { recruiterText: obj.recruiterText.trim() }
      : {}),
    tags,
    cardText,
    ...(typeof obj.jdText === "string" && obj.jdText.trim() ? { jdText: obj.jdText.trim() } : {}),
    screenshotHash,
    capturedAt,
    ...(Array.isArray(obj.bbox) && obj.bbox.length === 4
      ? { bbox: obj.bbox.map(Number) as [number, number, number, number] }
      : {}),
    ...(Array.isArray(obj.tapCenter) && obj.tapCenter.length === 2
      ? { tapCenter: obj.tapCenter.map(Number) as [number, number] }
      : {}),
  };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function readCollectionEpisodes(raw: unknown): PhoneCollectionEpisode[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((entry): PhoneCollectionEpisode[] => {
    if (!entry || typeof entry !== "object") return [];
    const episode = entry as Record<string, unknown>;
    const platform = normalizePhonePlatform(episode.platform);
    const { sessionId, finishedAt, outcome, matched, reviewed } = episode;
    if (!platform || typeof sessionId !== "string" || !sessionId || typeof finishedAt !== "string" || !Number.isFinite(Date.parse(finishedAt))
      || (outcome !== "completed" && outcome !== "stopped" && outcome !== "error") || typeof matched !== "number"
      || !Number.isSafeInteger(matched) || matched < 0 || typeof reviewed !== "number" || !Number.isSafeInteger(reviewed) || reviewed < matched) return [];
    return [{ sessionId, finishedAt, platform, outcome, matched, reviewed,
      ...(episode.allApps === true ? { allApps: true } : {}),
      ...(positiveInteger(episode.userExcludedCount) ? { userExcludedCount: episode.userExcludedCount } : {}),
      ...(typeof episode.keyword === "string" ? { keyword: episode.keyword } : {}),
      ...(typeof episode.city === "string" ? { city: episode.city } : {}),
      ...(positiveInteger(episode.minMonthlyCny) ? { minMonthlyCny: episode.minMonthlyCny } : {}),
    }];
  });
}

function normalizeSessionState(
  raw: unknown,
  fallbackPlatform: PhonePlatform = "boss",
): PhoneCollectSessionState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const platform: PhonePlatform =
    obj.platform === "boss" ||
    obj.platform === "51job" ||
    obj.platform === "liepin" ||
    obj.platform === "linkedin" ||
    obj.platform === "zhaopin"
      ? obj.platform
      : fallbackPlatform;
  const rawStatus = String(obj.status ?? "idle");
  const status: PhoneCollectSessionStatus =
    rawStatus === "running" ||
    rawStatus === "paused_for_human" ||
    rawStatus === "completed" ||
    rawStatus === "stopped" ||
    rawStatus === "failed"
      ? rawStatus
      : rawStatus === "error"
        ? "failed"
        : "idle";

  const rawJobs = Array.isArray(obj.jobs) ? obj.jobs : Array.isArray(obj.cards) ? obj.cards : [];
  const jobs = rawJobs
    .map((entry) => normalizeCollectedJob(entry, platform))
    .filter((entry): entry is PhoneCollectedJob => entry !== null);

  const reviewedJobs = Array.isArray(obj.reviewedJobs)
    ? obj.reviewedJobs.map((raw) => normalizeCollectedJob(raw, platform)).filter((job): job is PhoneCollectedJob => job !== null)
      .map((job) => job.review ? job : { ...job, review: { status: "pending" as const, criteria: [] } })
    : undefined;
  const scrollCount =
    typeof obj.scrollCount === "number" && Number.isFinite(obj.scrollCount)
      ? Math.max(0, Math.round(obj.scrollCount))
      : typeof obj.scrollsCompleted === "number" && Number.isFinite(obj.scrollsCompleted)
        ? Math.max(0, Math.round(obj.scrollsCompleted))
        : 0;

  const screenNumber =
    typeof obj.screensScanned === "number" && obj.screensScanned > 0
      ? Math.round(obj.screensScanned)
      : typeof obj.screenNumber === "number" && obj.screenNumber > 0
        ? Math.round(obj.screenNumber)
        : typeof obj.stepCount === "number" && obj.stepCount > 0
          ? Math.round(obj.stepCount)
          : typeof obj.page === "number" && obj.page > 0
            ? Math.round(obj.page)
            : Math.max(1, scrollCount + 1);

  const pauseReason = obj.pauseReason ? normalizeGateReason(obj.pauseReason) : null;
  const pauseMessage = typeof obj.pauseMessage === "string" && obj.pauseMessage.trim() ? obj.pauseMessage.trim() : null;
  const explicitGate = normalizeHumanGate(obj.humanGate);
  const humanGate: PhoneHumanGate | null =
    explicitGate ??
    (obj.recoveryPending !== true && pauseReason
      ? {
          reason: pauseReason,
          ...(pauseMessage ? { matchedText: pauseMessage } : {}),
        }
      : null);

  const keyword = typeof obj.keyword === "string" && obj.keyword.trim() ? obj.keyword.trim() : undefined;
  const preferredStack = PhoneSearchStackSchema.safeParse(obj.preferredStack);
  const city = typeof obj.city === "string" && obj.city.trim() ? obj.city.trim() : undefined;
  const autoNavigate = typeof obj.autoNavigate === "boolean" ? obj.autoNavigate : undefined;
  const allApps = typeof obj.allApps === "boolean" ? obj.allApps : undefined;
  const targetPlatforms = Array.isArray(obj.targetPlatforms)
    ? obj.targetPlatforms
        .map((p) => normalizePhonePlatform(p))
        .filter((p): p is PhonePlatform => p !== null)
    : undefined;
  const completedPlatforms = Array.isArray(obj.completedPlatforms)
    ? obj.completedPlatforms
        .map((p) => normalizePhonePlatform(p))
        .filter((p): p is PhonePlatform => p !== null)
    : undefined;
  const skippedPlatforms = Array.isArray(obj.skippedPlatforms)
    ? obj.skippedPlatforms
        .map((entry) => {
          if (!entry || typeof entry !== "object") return null;
          const rec = entry as Record<string, unknown>;
          const p = normalizePhonePlatform(rec.platform);
          if (!p) return null;
          return {
            platform: p,
            reason: typeof rec.reason === "string" ? rec.reason : "",
          };
        })
        .filter((entry): entry is { platform: PhonePlatform; reason: string } => entry !== null)
    : undefined;
  const currentPlatformIndex =
    typeof obj.currentPlatformIndex === "number" && Number.isFinite(obj.currentPlatformIndex)
      ? Math.max(0, Math.round(obj.currentPlatformIndex))
      : undefined;
  const perPlatformMaxJobs =
    typeof obj.perPlatformMaxJobs === "number" && Number.isFinite(obj.perPlatformMaxJobs)
      ? Math.max(1, Math.round(obj.perPlatformMaxJobs))
      : undefined;
  const phase = normalizePhoneCollectPhase(obj.phase);
  const screenState = obj.screenState !== undefined ? normalizePhoneScreenState(obj.screenState) : undefined;
  const trace = Array.isArray(obj.trace) ? normalizeActionTrace(obj.trace) : undefined;

  return {
    sessionId:
      typeof obj.sessionId === "string" && obj.sessionId.trim()
        ? obj.sessionId.trim()
        : typeof obj.id === "string" && obj.id.trim()
          ? obj.id.trim()
          : "phone-collect-session",
    platform,
    status,
    maxJobs:
      typeof obj.maxJobs === "number" && obj.maxJobs > 0
        ? Math.round(obj.maxJobs)
        : typeof obj.targetJobs === "number" && obj.targetJobs > 0
          ? Math.round(obj.targetJobs)
          : 20,
    openDetail: Boolean(obj.openDetail),
    maxScrolls: typeof obj.maxScrolls === "number" && obj.maxScrolls > 0 ? Math.round(obj.maxScrolls) : 12,
    ...(positiveInteger(obj.adaptiveScrollLimit) ? { adaptiveScrollLimit: obj.adaptiveScrollLimit } : {}),
    scrollCount,
    screenNumber,
    jobs,
    ...(reviewedJobs ? { reviewedJobs } : {}),
    ...(positiveInteger(obj.criteriaVersion) ? { criteriaVersion: obj.criteriaVersion } : {}),
    ...(positiveInteger(obj.procedureVersion) ? { procedureVersion: obj.procedureVersion } : {}),
    ...(positiveInteger(obj.minMonthlyCny) ? { minMonthlyCny: obj.minMonthlyCny } : {}),
    ...(obj.recoveryPending === true ? { recoveryPending: true } : {}),
    ...(typeof obj.pendingDetailJobId === "string" ? { pendingDetailJobId: obj.pendingDetailJobId } : {}),
    recalledEpisodes: readCollectionEpisodes(obj.recalledEpisodes),
    humanGate,
    pauseReason,
    pauseMessage,
    ...(typeof obj.lastElapsedMs === "number" ? { lastElapsedMs: Math.round(obj.lastElapsedMs) } : {}),
    ...(typeof obj.startedAt === "string" ? { startedAt: obj.startedAt } : {}),
    ...(typeof obj.updatedAt === "string" ? { updatedAt: obj.updatedAt } : {}),
    ...(keyword ? { keyword } : {}),
    ...(preferredStack.success ? { preferredStack: preferredStack.data } : {}),
    ...(city ? { city } : {}),
    ...(autoNavigate !== undefined ? { autoNavigate } : {}),
    ...(allApps !== undefined ? { allApps } : {}),
    ...(targetPlatforms ? { targetPlatforms } : {}),
    ...(completedPlatforms ? { completedPlatforms } : {}),
    ...(skippedPlatforms ? { skippedPlatforms } : {}),
    ...(currentPlatformIndex !== undefined ? { currentPlatformIndex } : {}),
    ...(perPlatformMaxJobs !== undefined ? { perPlatformMaxJobs } : {}),
    ...(phase ? { phase } : {}),
    ...(screenState ? { screenState } : {}),
    ...(trace ? { trace } : {}),
    error:
      typeof obj.error === "string" && obj.error.trim()
        ? obj.error.trim()
        : status === "failed" && pauseMessage
          ? pauseMessage
          : typeof obj.lastError === "string" && obj.lastError.trim()
            ? obj.lastError.trim()
            : null,
  };
}

async function parseAgentJson<T extends Record<string, unknown>>(res: Response, fallbackLabel: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!res.ok) {
    throw new Error(body.message || body.error || `${fallbackLabel} HTTP ${res.status}`);
  }
  return body;
}

export async function fetchPhoneUseStatus(
  signal?: AbortSignal,
  fetcher?: typeof fetch,
  mode: "fresh" | "cached" = "fresh",
): Promise<PhoneUseStatus> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/status${mode === "cached" ? "?cached=1" : ""}`,
    {
      headers: agentAuthHeader(),
      signal: combineTimeout(12_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<Partial<PhoneUseStatus> & Record<string, unknown>>(res, "Phone-use status");
  const discoveredApps = Array.isArray(body.discoveredApps)
    ? normalizeDiscoveredApps(body.discoveredApps)
    : undefined;
  const activePlatform =
    body.activePlatform !== undefined ? normalizePhonePlatform(body.activePlatform) : undefined;
  const lastDiscoveryAt =
    typeof body.lastDiscoveryAt === "string" && body.lastDiscoveryAt.trim()
      ? body.lastDiscoveryAt.trim()
      : undefined;

  return {
    ok: Boolean(body.ok ?? true),
    platform: typeof body.platform === "string" ? body.platform : "darwin",
    activeDeviceType: normalizePhoneDeviceType(body.activeDeviceType) ?? null,
    appleVisionAvailable: Boolean(body.appleVisionAvailable),
    opencvAvailable: Boolean(body.opencvAvailable),
    opencvVersion: typeof body.opencvVersion === "string" ? body.opencvVersion : null,
    visionModelAvailable: Boolean(body.visionModelAvailable),
    visionModelName: typeof body.visionModelName === "string" ? body.visionModelName : null,
    ready: Boolean(body.ready),
    permissions: body.permissions,
    ...(discoveredApps !== undefined ? { discoveredApps } : {}),
    ...(activePlatform !== undefined ? { activePlatform } : {}),
    ...(lastDiscoveryAt ? { lastDiscoveryAt } : {}),
  };
}

export const getPhoneUseStatus = fetchPhoneUseStatus;

export async function observePhoneScreen(
  params: PhoneObserveRequest = {},
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneObserveResult> {
  const fallbackPlatform = params.platform ?? "boss";
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/observe`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(20_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<Record<string, unknown>>(res, "Phone observe");
  if (body.ok === false) {
    throw new Error(typeof body.error === "string" ? body.error : "当前手机画面识别失败，请检查镜像连接状态。");
  }
  const cards = (Array.isArray(body.cards) ? body.cards : [])
    .map((entry) => normalizeCollectedJob(entry, fallbackPlatform))
    .filter((entry): entry is PhoneCollectedJob => entry !== null);

  return {
    ok: true,
    elapsedMs: typeof body.elapsedMs === "number" && Number.isFinite(body.elapsedMs) ? Math.round(body.elapsedMs) : 0,
    width: typeof body.width === "number" ? body.width : 0,
    height: typeof body.height === "number" ? body.height : 0,
    sha256: typeof body.sha256 === "string" ? body.sha256 : "",
    ocrEngine: typeof body.ocrEngine === "string" ? body.ocrEngine : "apple-vision",
    blocks: Array.isArray(body.blocks) ? (body.blocks as PhoneOcrBlock[]) : [],
    cards,
    humanGate: normalizeHumanGate(body.humanGate),
    ...(typeof body.somPngBase64 === "string" ? { somPngBase64: body.somPngBase64 } : {}),
    ...(body.screenState !== undefined ? { screenState: normalizePhoneScreenState(body.screenState) } : {}),
    ...(body.detectedPlatform !== undefined
      ? { detectedPlatform: normalizePhonePlatform(body.detectedPlatform) }
      : {}),
  };
}

function formatClientNetworkError(err: unknown, fallbackZh: string): Error {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || /signal timed out|aborted due to timeout/i.test(err.message)) {
      return new Error(`${fallbackZh}（操作耗时超过上限，请确认手机已解锁停留在桌面或目标 App 后重试）`);
    }
    return err;
  }
  return new Error(fallbackZh);
}

function waitForDiscoveryPoll(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function requestDiscoveryReceipt(
  base: string, headers: Record<string, string>, payload: object,
  receiptDeadline: AbortSignal, signal?: AbortSignal, fetcher?: typeof fetch,
) {
  // Keep a briefly delayed 202 readable after the drawer closes so we can
  // cancel the exact accepted operation. Bound the grace period for older hosts.
  const grace = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => { timer = setTimeout(() => grace.abort(), 2_000); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await ownedFetch(`${base}?async=1`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([receiptDeadline, grace.signal]),
    }, fetcher);
    return { response, body: await response.json() as Record<string, unknown> };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    clearTimeout(timer);
  }
}

export async function discoverPhoneApps(
  options: PhoneAppDiscoveryRequest = {},
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneAppDiscoveryResult> {
  const { visionConsent, ...restOptions } = options;
  const visionModel = readOptionalVisionModelSettings(visionConsent);
  const payload = visionModel ? { ...restOptions, visionModel } : restOptions;
  const base = `${agentOrigin()}/api/v1/agent/phone-use/apps/discover`;
  const headers = agentAuthHeader();
  const owner = captureIdentityLease();
  const receiptDeadline = combineTimeout(75_000, owner.signal);
  const deadline = signal ? AbortSignal.any([receiptDeadline, signal]) : receiptDeadline;
  deadline.throwIfAborted();
  let operationUrl: string | undefined;
  let body: Record<string, unknown>;
  let httpOk: boolean;
  try {
    const receipt = await requestDiscoveryReceipt(base, headers, payload, receiptDeadline, signal, fetcher);
    const res = receipt.response;
    httpOk = res.ok;
    body = receipt.body;
    if (res.status === 202) {
      if (typeof body.operationId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.operationId)) {
        throw new Error("扫描服务未返回有效的任务编号");
      }
      operationUrl = `${base}/${body.operationId}`;
      let retryMs = 120;
      while (true) {
        await waitForDiscoveryPoll(retryMs, deadline);
        const status = await ownedFetch(operationUrl, { headers, signal: deadline, cache: "no-store" }, fetcher);
        const receipt = await parseAgentJson(status, "Phone discovery status");
        if (status.status === 202 && receipt.state === "running") {
          retryMs = Math.min(retryMs * 2, 800);
          continue;
        }
        if (receipt.state === "failed" || receipt.state === "cancelled") {
          operationUrl = undefined;
          throw new Error(typeof receipt.error === "string" ? receipt.error : "扫描已停止");
        }
        if (receipt.state !== "completed" || !receipt.result || typeof receipt.result !== "object") {
          throw new Error("扫描服务返回了无法识别的任务状态");
        }
        operationUrl = undefined;
        body = receipt.result as Record<string, unknown>;
        break;
      }
    }
    deadline.throwIfAborted();
    if (!res.ok && !normalizeHumanGate(body.humanGate)) {
      throw new Error(String(body.message || body.error || `Phone app discovery HTTP ${res.status}`));
    }
  } catch (err) {
    if (operationUrl && !owner.signal.aborted) {
      void ownedFetch(`${operationUrl}/cancel`, {
        method: "POST", headers, keepalive: true, signal: AbortSignal.timeout(3_000),
      }, fetcher).catch(() => {});
    }
    throw formatClientNetworkError(deadline.aborted ? deadline.reason : err, "扫描手机招聘 App 超时");
  }
  const humanGate = normalizeHumanGate(body.humanGate);
  const strategy =
    body.strategy === "auto" ||
    body.strategy === "fast" ||
    body.strategy === "spotlight" ||
    body.strategy === "homescreen"
      ? body.strategy
      : options.strategy ?? "auto";
  const deviceType = normalizePhoneDeviceType(body.deviceType);

  return {
    ok: Boolean(body.ok ?? httpOk),
    ...(typeof body.error === "string" && body.error.trim() ? { error: body.error.trim() } : {}),
    ...(deviceType ? { deviceType } : {}),
    strategy,
    elapsedMs: typeof body.elapsedMs === "number" && Number.isFinite(body.elapsedMs) ? Math.round(body.elapsedMs) : 0,
    apps: normalizeDiscoveredApps(body.apps),
    activePlatform: normalizePhonePlatform(body.activePlatform),
    screenState: normalizePhoneScreenState(body.screenState),
    humanGate,
    trace: normalizeActionTrace(body.trace),
  };
}

export async function launchPhoneApp(
  options: PhoneAppLaunchRequest,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneAppLaunchResult> {
  const { visionConsent, ...restOptions } = options;
  const visionModel = readOptionalVisionModelSettings(visionConsent);
  const payload = visionModel ? { ...restOptions, visionModel } : restOptions;
  let res: Response;
  try {
    res = await ownedFetch(
      `${agentOrigin()}/api/v1/agent/phone-use/apps/launch`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...agentAuthHeader(),
        },
        body: JSON.stringify(payload),
        signal: combineTimeout(65_000, signal),
      },
      fetcher,
    );
  } catch (err) {
    throw formatClientNetworkError(err, "启动手机招聘 App 超时");
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const humanGate = normalizeHumanGate(body.humanGate);
  const errCode = typeof body.error === "string" ? body.error : undefined;
  if (!res.ok && !humanGate && errCode !== "app_not_installed") {
    const errMsg =
      (typeof body.message === "string" && body.message) ||
      errCode ||
      `Phone app launch HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  const platform = normalizePhonePlatform(body.platform) ?? options.platform;
  const rawName = body.platformName;
  const platformName: PhonePlatformName =
    rawName === "BOSS直聘" ||
    rawName === "51JOB" ||
    rawName === "猎聘" ||
    rawName === "LinkedIn" ||
    rawName === "智联招聘"
      ? rawName
      : defaultPlatformName(platform);

  return {
    ok: Boolean(body.ok ?? false),
    platform,
    platformName,
    ...(typeof body.installed === "boolean" ? { installed: body.installed } : {}),
    launched: Boolean(body.launched),
    ...(typeof body.alreadyForeground === "boolean" ? { alreadyForeground: body.alreadyForeground } : {}),
    screenState: normalizePhoneScreenState(body.screenState),
    humanGate,
    trace: normalizeActionTrace(body.trace),
    ...(errCode ? { error: errCode } : {}),
    ...(typeof body.message === "string" && body.message.trim() ? { message: body.message.trim() } : {}),
  };
}

export async function searchPhoneJobs(
  options: PhoneAppSearchRequest,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneAppSearchResult> {
  const { visionConsent, ...restOptions } = options;
  const visionModel = readOptionalVisionModelSettings(visionConsent);
  const payload = {
    ...restOptions,
    keyword: restOptions.keyword.trim(),
    ...(restOptions.city?.trim() ? { city: restOptions.city.trim() } : { city: undefined }),
    ...(visionModel ? { visionModel } : {}),
  };
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/apps/search`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(payload),
      signal: combineTimeout(45_000, signal),
    },
    fetcher,
  );
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const humanGate = normalizeHumanGate(body.humanGate);
  const errCode = typeof body.error === "string" ? body.error : undefined;
  if (!res.ok && !humanGate && errCode !== "app_not_installed") {
    const errMsg =
      (typeof body.message === "string" && body.message) ||
      errCode ||
      `Phone job search HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  const platform = normalizePhonePlatform(body.platform) ?? options.platform;
  const cards = (Array.isArray(body.cards) ? body.cards : [])
    .map((entry) => normalizeCollectedJob(entry, platform))
    .filter((entry): entry is PhoneCollectedJob => entry !== null);

  return {
    ok: Boolean(body.ok ?? res.ok),
    platform,
    keyword: typeof body.keyword === "string" && body.keyword.trim() ? body.keyword.trim() : payload.keyword,
    ...(typeof body.city === "string" && body.city.trim()
      ? { city: body.city.trim() }
      : payload.city
        ? { city: payload.city }
        : {}),
    screenState: normalizePhoneScreenState(body.screenState),
    cards,
    humanGate,
    trace: normalizeActionTrace(body.trace),
    ...(errCode ? { error: errCode } : {}),
    ...(typeof body.message === "string" && body.message.trim() ? { message: body.message.trim() } : {}),
  };
}

export async function tapPhoneScreen(
  params: PhoneTapRequest,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneTapResponse> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/tap`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(10_000, signal),
    },
    fetcher,
  );
  const body = (await res.json().catch(() => ({}))) as Partial<PhoneTapResponse> & { message?: string };
  if (!res.ok && !body.blockedBySafety) {
    throw new Error(body.error || body.message || `Phone tap HTTP ${res.status}`);
  }
  return {
    ok: Boolean(body.ok),
    blockedBySafety: body.blockedBySafety,
    reason: body.reason,
    error: body.error,
  };
}

export async function swipePhoneScreen(
  params: PhoneSwipeRequest,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneActionResponse> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/swipe`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(10_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<Partial<PhoneActionResponse>>(res, "Phone swipe");
  return { ok: Boolean(body.ok ?? true), error: body.error };
}

export async function typePhoneText(
  params: { text: string; submit?: boolean },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneActionResponse> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/type`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(10_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<Partial<PhoneActionResponse>>(res, "Phone type");
  return { ok: Boolean(body.ok ?? true), error: body.error };
}

export async function pressPhoneKey(
  params: { key: PhoneNavigationKey; deviceType?: PhoneDeviceType; serial?: string },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneActionResponse> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/key`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(8_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<Partial<PhoneActionResponse>>(res, "Phone key");
  return { ok: Boolean(body.ok ?? true), error: body.error };
}

export async function startPhoneCollection(
  params: StartPhoneCollectionRequest,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneCollectSessionState> {
  const { visionConsent, allApps, platforms, ...restParams } = params;
  const visionModel = readOptionalVisionModelSettings(visionConsent);
  const payload = {
    ...restParams,
    ...(allApps !== undefined ? { allApps } : {}),
    ...(Array.isArray(platforms) && platforms.length > 0 ? { platforms } : {}),
    keyword: restParams.keyword?.trim() ? restParams.keyword.trim() : undefined,
    city: restParams.city?.trim() ? restParams.city.trim() : undefined,
    ...(restParams.autoNavigate !== undefined ? { autoNavigate: restParams.autoNavigate } : {}),
    ...(visionModel ? { visionModel } : {}),
  };
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/start`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(payload),
      signal: combineTimeout(25_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<{ ok?: boolean; session?: unknown; error?: string }>(
    res,
    "Start phone collection",
  );
  const session = normalizeSessionState(body.session ?? body, params.platform);
  if (!session) {
    throw new Error(body.error || "未能启动手机岗位采集会话。");
  }
  return session;
}

export const startPhoneCollect = startPhoneCollection;

export async function getPhoneCollectionStatus(
  sessionId?: string,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneCollectSessionState | null> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/status${query}`,
    {
      headers: agentAuthHeader(),
      signal: combineTimeout(10_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<{ ok?: boolean; session?: unknown }>(res, "Phone collection status");
  if (body.session === null || body.session === undefined) return null;
  return normalizeSessionState(body.session);
}

export async function observePhoneCollection(
  sessionId: string,
  signal: AbortSignal,
  onState: (state: TaskAgUiProjection) => Promise<void>,
): Promise<void> {
  const lease = captureIdentityLease();
  const response = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/ag-ui?sessionId=${encodeURIComponent(sessionId)}`,
    { headers: { ...agentAuthHeader(), Accept: "text/event-stream" }, signal },
  );
  if (!response.ok || !response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
    await response.body?.cancel().catch(() => {});
    throw Error("phone_collection_observation_unavailable");
  }
  await observeTaskAgUi(response.body, sessionId, lease.assert, onState);
}

export async function stepPhoneCollection(
  params: { sessionId?: string } = {},
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneCollectSessionState> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/step`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(25_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<{ ok?: boolean; session?: unknown; error?: string }>(
    res,
    "Step phone collection",
  );
  const session = normalizeSessionState(body.session ?? body);
  if (!session) throw new Error(body.error || "单步执行采集失败。");
  return session;
}

async function controlPhoneCollection(
  action: "pause" | "resume",
  params: { sessionId?: string } = {},
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneCollectSessionState> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/${action}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(20_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<{ ok?: boolean; session?: unknown; error?: string }>(
    res,
    action + " phone collection",
  );
  const session = normalizeSessionState(body.session ?? body);
  if (!session || (params.sessionId && session.sessionId !== params.sessionId)) {
    throw new Error(body.error || "无法确认本轮手机查岗状态。");
  }
  return session;
}

export const pausePhoneCollection = controlPhoneCollection.bind(null, "pause");
export const resumePhoneCollection = controlPhoneCollection.bind(null, "resume");

export async function takeOverPhoneControl(signal?: AbortSignal): Promise<void> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/takeover`,
    { method: "POST", headers: { "Content-Type": "application/json", ...agentAuthHeader() },
      body: "{}", signal: combineTimeout(5_000, signal) },
  );
  const result = await parseAgentJson<{ ok: boolean }>(res, "Take over phone control");
  if (!result.ok) throw new Error("hardware_control_busy");
}

export async function updatePhoneCollectionCriteria(
  params: { sessionId: string; expectedVersion: number; minMonthlyCny: number | null },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneCollectSessionState> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/criteria`,
    { method: "POST", headers: { "Content-Type": "application/json", ...agentAuthHeader() },
      body: JSON.stringify(params), signal: combineTimeout(25_000, signal) }, fetcher,
  );
  const body = await parseAgentJson<{ session?: unknown }>(res, "Update phone collection criteria");
  const state = normalizeSessionState(body.session);
  if (!state || state.sessionId !== params.sessionId || state.criteriaVersion === undefined ||
    state.criteriaVersion < params.expectedVersion || (state.minMonthlyCny ?? null) !== params.minMonthlyCny) {
    throw new Error("未收到本轮岗位筛选条件的有效回执。");
  }
  return state;
}

export async function reviewPhoneCollectionJob(
  params: { sessionId: string; jobId: string; action: "exclude" | "restore" },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneCollectSessionState> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...agentAuthHeader() },
      body: JSON.stringify(params),
      signal: combineTimeout(10_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<{ session?: unknown }>(res, "Review phone job");
  const session = normalizeSessionState(body.session);
  if (!session || session.sessionId !== params.sessionId) throw new Error("未收到本轮采集的纠正回执。");
  return session;
}

export async function stopPhoneCollection(
  params: { sessionId?: string } = {},
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<PhoneCollectSessionState> {
  const res = await ownedFetch(
    `${agentOrigin()}/api/v1/agent/phone-use/collect/stop`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...agentAuthHeader(),
      },
      body: JSON.stringify(params),
      signal: combineTimeout(8_000, signal),
    },
    fetcher,
  );
  const body = await parseAgentJson<{ ok?: boolean; session?: unknown; error?: string }>(
    res,
    "Stop phone collection",
  );
  const session = normalizeSessionState(body.session ?? body);
  if (!session) throw new Error(body.error || "停止岗位采集失败。");
  return session;
}

async function resolveJobServiceIdentity(
  signal: AbortSignal,
  fetcher: typeof fetch,
  explicit?: { endpoint?: string; token?: string },
): Promise<{ endpoint: string; token: string }> {
  if (explicit?.endpoint && explicit?.token) {
    return { endpoint: explicit.endpoint, token: explicit.token };
  }

  const stored = readAtlasConnectionSession();
  if (stored?.dataMode === "live") {
    return { endpoint: stored.endpoint, token: stored.token };
  }

  const runtime = readRuntimeConnection();
  if (runtime) {
    return {
      endpoint: runtime.origin,
      token: runtime.sessionAuth ? SESSION_AUTH_TOKEN : runtime.jobToken,
    };
  }

  try {
    const preview = atlasPreviewOrigin();
    const bootstrapBase =
      typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
        ? window.location.origin
        : "http://127.0.0.1:5173";
    const res = await fetcher(new URL(ATLAS_DEV_JOB_INDEX_PATH, bootstrapBase).toString(), {
      signal,
      method: preview ? "POST" : "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: {
        Accept: "application/json",
        ...(preview ? { "X-Atlas-Preview": preview } : {}),
      },
    });
    if (res.ok) {
      const raw: unknown = await res.json().catch(() => undefined);
      const parsed = parseDevJobIndexBootstrap(raw);
      if (parsed?.ok) {
        return { endpoint: parsed.endpoint, token: parsed.token };
      }
      if (parsed && !parsed.ok) {
        throw new Error(parsed.error);
      }
    }
  } catch (err: unknown) {
    if (signal.aborted) throw err;
  }

  return {
    endpoint: explicit?.endpoint ?? DEFAULT_ATLAS_ENDPOINT,
    token: explicit?.token ?? DEFAULT_DEV_JOB_TOKEN,
  };
}

function unwrapJobServiceEnvelope<T>(payload: unknown, status: number, label: string): T {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const obj = payload as Record<string, unknown>;
    if (obj.ok === false) {
      const errObj = obj.error && typeof obj.error === "object" ? (obj.error as Record<string, unknown>) : undefined;
      const code = typeof errObj?.code === "string" ? errObj.code : typeof obj.error === "string" ? obj.error : undefined;
      const msg = typeof errObj?.message === "string" ? errObj.message : undefined;
      const err = new Error(msg || (code ? `${label}失败 (${code})` : `${label} HTTP ${status}`)) as Error & {
        code?: string;
      };
      err.code = code;
      throw err;
    }
    if (obj.ok === true && "value" in obj && obj.value && typeof obj.value === "object") {
      return obj.value as T;
    }
  }
  return payload as T;
}

async function callJobServiceJson<T>(
  endpoint: string,
  token: string,
  path: string,
  options: {
    method?: "GET" | "POST";
    body?: unknown;
    idempotencyKey?: string;
    signal: AbortSignal;
    fetcher: typeof fetch;
    label: string;
  },
): Promise<{ status: number; data: T }> {
  const base = new URL(endpoint);
  const trimmedToken = token.trim();
  const sameOrigin = base.origin === currentAtlasPageOrigin();
  const sameOriginHttps = base.protocol === "https:" && sameOrigin;
  const scope = atlasReadScope({ signal: options.signal });
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const { fetcher } = options;
  const response = await fetcher(new URL(path, base).toString(), {
    method,
    signal: scope.signal,
    credentials:
      base.origin === atlasPreviewOrigin() || sameOriginHttps || isAtlasSessionAuth(base, trimmedToken)
        ? "same-origin"
        : "omit",
    redirect: "error",
    cache: "no-store",
    headers: {
      ...atlasReadHeaders(base, trimmedToken, sameOrigin ? scope.ownerId : undefined),
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });

  const raw: unknown = await response.json().catch(() => ({}));
  scope.signal.throwIfAborted();
  if (!response.ok) {
    if (response.status === 409 && raw && typeof raw === "object" && "error" in raw && raw.error === "identity_changed") {
      throw new IdentityBoundaryError();
    }
    unwrapJobServiceEnvelope<T>(raw, response.status, options.label);
    throw new Error(`${options.label}返回 HTTP ${response.status}`);
  }
  return {
    status: response.status,
    data: unwrapJobServiceEnvelope<T>(raw, response.status, options.label),
  };
}

export async function readJobServiceRevision(
  endpoint: string,
  token: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<number> {
  const scope = atlasReadScope({ signal });
  // 1. Prefer lightweight authenticated metadata route (`enrichment/status`)
  try {
    const { data } = await callJobServiceJson<{ revision?: number }>(endpoint, token, "/api/v1/enrichment/status", {
      method: "GET",
      signal: scope.signal,
      fetcher,
      label: "读取岗位索引版本",
    });
    if (typeof data?.revision === "number" && Number.isSafeInteger(data.revision) && data.revision >= 0) {
      return data.revision;
    }
  } catch (err: unknown) {
    if (scope.signal.aborted || err instanceof IdentityBoundaryError) throw err;
    const msg = err instanceof Error ? err.message : "";
    if (/HTTP (401|403)/.test(msg)) throw err;
  }

  // 2. Fallback to `/api/v1/dataset/export` snapshot revision
  try {
    const { data } = await callJobServiceJson<{ revision?: number }>(endpoint, token, "/api/v1/dataset/export", {
      method: "GET",
      signal: scope.signal,
      fetcher,
      label: "读取公开岗位快照版本",
    });
    if (typeof data?.revision === "number" && Number.isSafeInteger(data.revision) && data.revision >= 0) {
      return data.revision;
    }
  } catch (err: unknown) {
    if (scope.signal.aborted || err instanceof IdentityBoundaryError) throw err;
    const msg = err instanceof Error ? err.message : "";
    if (/HTTP (401|403)/.test(msg)) throw err;
  }

  return 0;
}

export function toPhoneCapturedCardPayload(
  job: PhoneCollectedJob,
  fallbackPlatform: PhonePlatform,
  nowMs = Date.now(),
): PhoneCapturedCardPayload {
  const platform = job.platform || fallbackPlatform;
  const title = job.title.trim();
  const company = job.company.trim();
  const screenshotHash = normalizeHex64(job.screenshotHash, `${platform}:${title}:${company}`);
  const parsedTime = Date.parse(job.capturedAt);
  const capturedAt =
    Number.isFinite(parsedTime) && parsedTime <= nowMs + 60_000
      ? new Date(parsedTime).toISOString()
      : new Date(nowMs).toISOString();
  const cleanTags = Array.isArray(job.tags)
    ? job.tags.filter((t) => Boolean(t?.trim())).map((t) => t.trim())
    : [];

  return {
    platform,
    // Forward the stable Host identity, never a UI fallback or a per-frame ID.
    ...(HOST_JOB_ID.test(job.id) ? { hostJobId: job.id } : {}),
    title,
    company,
    ...(job.salaryText?.trim() ? { salaryText: job.salaryText.trim() } : {}),
    ...(job.locationText?.trim() ? { locationText: job.locationText.trim() } : {}),
    ...(job.experienceText?.trim() ? { experienceText: job.experienceText.trim() } : {}),
    ...(job.educationText?.trim() ? { educationText: job.educationText.trim() } : {}),
    ...(job.recruiterText?.trim() ? { recruiterText: job.recruiterText.trim() } : {}),
    ...(cleanTags.length > 0 ? { tags: cleanTags } : {}),
    cardText: job.cardText.trim() || `${title} · ${company}`,
    ...(job.jdText?.trim() ? { jdText: job.jdText.trim() } : {}),
    screenshotHash,
    capturedAt,
  };
}

function createIdempotencyKey(): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `phone-cards-${rand}`;
}

export async function previewAndImportPhoneJobs(
  platform: PhonePlatform,
  selectedJobs: readonly PhoneCollectedJob[],
  options: PreviewAndImportPhoneJobsOptions = {},
): Promise<PreviewAndImportPhoneJobsResult> {
  if (selectedJobs.length === 0) {
    throw new Error("请至少勾选 1 条待导入岗位。");
  }
  if (selectedJobs.some((job) => !canImportPhoneJob(job))) {
    throw new Error("请仅导入已符合条件的岗位。");
  }
  const fetcher = options.fetcher ?? fetch;
  // Keep a single login lifetime across revision reads, previews, receipts and all retries.
  const combinedSignal = combineTimeout(30_000, atlasReadScope({ signal: options.signal }).signal);
  const { endpoint, token } = await resolveJobServiceIdentity(combinedSignal, fetcher, {
    endpoint: options.endpoint,
    token: options.token,
  });

  // Group by platform (keeping active platform first) and chunk by max 50 cards per batch
  const grouped = new Map<PhonePlatform, PhoneCollectedJob[]>();
  for (const job of selectedJobs) {
    const p = job.platform || platform;
    const bucket = grouped.get(p) ?? [];
    bucket.push(job);
    grouped.set(p, bucket);
  }
  const orderedGroups = [...grouped.entries()].sort(([a], [b]) =>
    a === platform ? -1 : b === platform ? 1 : a.localeCompare(b),
  );

  let currentRevision =
    typeof options.expectedRevision === "number"
      ? options.expectedRevision
      : await readJobServiceRevision(endpoint, token, combinedSignal, fetcher);

  const allJobIds: string[] = [];
  const allWarnings = new Set<string>();
  const totals = {
    newJobs: 0,
    updatedJobs: 0,
    unchangedJobs: 0,
    newListings: 0,
    newObservations: 0,
    newSnapshots: 0,
  };

  let batchIndex = 0, skippedStaleCount = 0, conflictCount = 0;
  for (const [provider, providerJobs] of orderedGroups) {
    for (let offset = 0; offset < providerJobs.length; offset += 50) {
      const slice = providerJobs.slice(offset, offset + 50);
      const nowMs = Date.now();
      const cards = slice.map((job) => toPhoneCapturedCardPayload(job, provider, nowMs));
      const capturedAt = options.collectionCommandId
        ? new Date(Math.max(...cards.map(card => Date.parse(card.capturedAt)))).toISOString()
        : new Date(nowMs).toISOString();
      const idempotencyKey =
        batchIndex === 0 && options.idempotencyKey
          ? options.idempotencyKey
          : `${options.idempotencyKey ?? createIdempotencyKey()}-${batchIndex}`;
      batchIndex += 1;

      const executeBatch = async (expectedRevision: number) => {
        const { data: preview } = await callJobServiceJson<PhoneCardsPreviewResponse>(
          endpoint,
          token,
          "/api/v1/jobs/phone-cards/preview",
          {
            method: "POST",
            body: {
              provider,
              capturedAt,
              expectedRevision,
              cards,
            },
            signal: combinedSignal,
            fetcher,
            label: "预览手机采集岗位",
          },
        );

        const resolvedRev =
          typeof preview.expectedRevision === "number" ? preview.expectedRevision : expectedRevision;
        const request = {
          method: "POST" as const, idempotencyKey, signal: combinedSignal, fetcher,
          body: { provider, capturedAt, expectedRevision: resolvedRev, previewFingerprint: preview.previewFingerprint,
            reviewed: true, ...(options.collectionCommandId ? { collectionCommandId: options.collectionCommandId } : {}), cards },
        };
        // A prior attempt may have committed and lost its HTTP reply. Check the
        // exact accepted selection before deciding whether to issue a write.
        if (options.collectionCommandId) {
          const { data } = await callJobServiceJson<{ receipt: PhoneCardsImportReceipt | null }>(
            endpoint, token, "/api/v1/jobs/phone-cards/receipt", { ...request, label: "核对手机采集入库回执" },
          );
          if (data.receipt) return { preview, receipt: data.receipt };
          if (data.receipt !== null) throw new Error("无法核对上次入库结果，请刷新后再试。");
        }
        const { data: receipt } = await callJobServiceJson<PhoneCardsImportReceipt>(
          endpoint, token, "/api/v1/jobs/phone-cards/import", { ...request, label: "导入手机采集岗位" },
        );
        return { preview, receipt };
      };

      let batchOutcome: { preview: PhoneCardsPreviewResponse; receipt: PhoneCardsImportReceipt };
      try {
        batchOutcome = await executeBatch(currentRevision);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === "stale-version" && options.expectedRevision === undefined) {
          currentRevision = await readJobServiceRevision(endpoint, token, combinedSignal, fetcher);
          batchOutcome = await executeBatch(currentRevision);
        } else {
          throw err;
        }
      }

      currentRevision = Math.max(currentRevision, batchOutcome.receipt.revision);
      skippedStaleCount += batchOutcome.receipt.skippedStaleCards?.length ?? 0;
      conflictCount += batchOutcome.receipt.conflicts?.length ?? 0;
      for (const id of batchOutcome.receipt.jobIds ?? []) {
        if (!allJobIds.includes(id)) allJobIds.push(id);
      }
      for (const w of batchOutcome.preview.warnings ?? []) {
        allWarnings.add(w);
      }
      totals.newJobs += batchOutcome.receipt.counts?.newJobs ?? 0;
      totals.updatedJobs += batchOutcome.receipt.counts?.updatedJobs ?? 0;
      totals.unchangedJobs += batchOutcome.receipt.counts?.unchangedJobs ?? 0;
      totals.newListings += batchOutcome.receipt.counts?.newListings ?? 0;
      totals.newObservations += batchOutcome.receipt.counts?.newObservations ?? 0;
      totals.newSnapshots += batchOutcome.receipt.counts?.newSnapshots ?? 0;
    }
  }

  return {
    ok: true,
    revision: currentRevision,
    jobIds: allJobIds,
    importedCount: allJobIds.length,
    skippedStaleCount, conflictCount,
    counts: totals,
    warnings: [...allWarnings],
  };
}

/** Accept the user's selection under the current Host criteria before handing its snapshot to the connected job index. */
export async function importReviewedPhoneSession(sessionId: string, expectedVersion: number, jobIds: string[], fetcher: typeof fetch = fetch) {
  const identity = captureIdentityLease();
  const response = await ownedFetch(`${agentOrigin()}/api/v1/agent/phone-use/collect/import-selection`, {
    method: "POST", headers: { ...agentAuthHeader(), "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, expectedVersion, jobIds }), signal: combineTimeout(30_000, identity.signal),
  }, fetcher);
  const result = await parseAgentJson<Record<string, unknown>>(response, "核对本轮导入条件");
  const selected = new Set(jobIds);
  if (result.sessionId !== sessionId || result.criteriaVersion !== expectedVersion ||
      typeof result.commandId !== "string" || !/^[a-f0-9]{64}$/u.test(result.commandId) || !Array.isArray(result.jobs)) {
    throw new Error("导入回执未对应当前条件，请刷新采集结果。");
  }
  const jobs: PhoneCollectedJob[] = [];
  for (const raw of result.jobs) {
    const job = normalizeCollectedJob(raw);
    if (!job || job.review?.status !== "matched" || job.review.userExcluded || !selected.delete(job.id)) {
      throw new Error("所选岗位已变化，请重新核对。");
    }
    jobs.push(job);
  }
  if (!jobs.length || selected.size) throw new Error("未收到全部所选岗位的核验结果。");
  identity.assert();
  return previewAndImportPhoneJobs(jobs[0]!.platform, jobs, {
    collectionCommandId: result.commandId, idempotencyKey: `phone-collection-${result.commandId}`, signal: identity.signal, fetcher,
  });
}

export async function phoneSearchPreference(change?: { expectedRevision: number; criteria: PhoneSearchPreferences | null }, signal?: AbortSignal) {
  const res = await ownedFetch(`${agentOrigin()}/api/v1/agent/phone-use/search-preference`, {
    method: change ? "POST" : "GET", cache: "no-store", headers: { ...agentAuthHeader(), "Content-Type": "application/json" },
    ...(change ? { body: JSON.stringify(change) } : {}), signal: combineTimeout(10_000, signal),
  });
  if (res.status === 409) throw new Error("preference_version_conflict");
  return PhoneSearchPreferenceSnapshot.parse(await parseAgentJson(res, "读取查岗偏好"));
}
