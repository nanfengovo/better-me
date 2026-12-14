export type PhonePlatform = "boss" | "51job" | "liepin" | "linkedin" | "zhaopin";

export type PhonePlatformName = "BOSS直聘" | "51JOB" | "猎聘" | "LinkedIn" | "智联招聘";

export const PHONE_PLATFORMS: readonly PhonePlatform[] = [
  "boss",
  "51job",
  "liepin",
  "linkedin",
  "zhaopin",
] as const;

export const PHONE_PLATFORM_NAMES: Readonly<Record<PhonePlatform, PhonePlatformName>> = {
  boss: "BOSS直聘",
  "51job": "51JOB",
  liepin: "猎聘",
  linkedin: "LinkedIn",
  zhaopin: "智联招聘",
};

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

export type PhoneAppDiscoveryStrategy = "auto" | "fast" | "spotlight" | "homescreen";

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

export interface PhoneVisionModelSettings {
  provider?: "openai-compatible" | "gemini" | "ollama" | "custom";
  baseUrl?: string;
  model: string;
  apiKey?: string;
  consent?: boolean;
}

export interface PhoneAppDiscoveryOptions {
  strategy?: PhoneAppDiscoveryStrategy;
  platforms?: PhonePlatform[];
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionModel?: PhoneVisionModelSettings;
}

export interface PhoneAppDiscoveryResult {
  ok: boolean;
  error?: string;
  deviceType?: PhoneDeviceType;
  strategy: PhoneAppDiscoveryStrategy;
  elapsedMs: number;
  apps: PhoneDiscoveredApp[];
  activePlatform: PhonePlatform | null;
  screenState: PhoneScreenState;
  humanGate: PhoneHumanGate | null;
  trace: PhoneActionTraceEntry[];
}

export interface PhoneAppLaunchOptions {
  platform: PhonePlatform;
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionModel?: PhoneVisionModelSettings;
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

export interface PhoneAppSearchOptions {
  platform: PhonePlatform;
  keyword: string;
  city?: string;
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionModel?: PhoneVisionModelSettings;
}

export interface PhoneAppSearchResult {
  ok: boolean;
  platform: PhonePlatform;
  keyword: string;
  appliedSearchText?: string;
  city?: string;
  screenState: PhoneScreenState;
  cards: PhoneCollectedJob[];
  humanGate: PhoneHumanGate | null;
  trace: PhoneActionTraceEntry[];
  error?: string;
  message?: string;
}

export type PhoneHumanGateReason =
  | "login"
  | "captcha"
  | "risk_control"
  | "device_locked"
  | "confirm_action";

export interface PhoneHumanGate {
  reason: PhoneHumanGateReason;
  matchedText: string;
  confidence: number;
}

export interface PhoneOcrBlock {
  id: number;
  text: string;
  confidence: number;
  /** Normalized [x0, y0, x1, y1] in [0, 1] top-left origin. */
  bbox: [number, number, number, number];
  /** Normalized [cx, cy] in [0, 1] top-left origin. */
  center: [number, number];
}

export interface PhoneSegmentedCard {
  index: number;
  bbox: [number, number, number, number];
  tapCenter: [number, number];
  ocrLines: string[];
  blocks: PhoneOcrBlock[];
}

export type PhoneJobReviewStatus = "matched" | "pending" | "excluded";

export interface PhoneJobReview {
  procedureVersion?: number;
  status: PhoneJobReviewStatus;
  criteria: Array<{ label: string; status: PhoneJobReviewStatus; quote?: string; reason: string }>;
  userExcluded?: true;
}

export interface PhoneCollectedJob {
  id: string;
  platform: PhonePlatform;
  platformName: PhonePlatformName;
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
  review?: PhoneJobReview;
  listScreenshotHash?: string;
  screenshotHash: string;
  capturedAt: string;
  bbox?: [number, number, number, number];
  tapCenter?: [number, number];
}

export interface PhoneUseStatus {
  inventoryCheckedAt?: number;
  ok: boolean;
  platform: string;
  activeDeviceType: PhoneDeviceType | null;
  appleVisionAvailable: boolean;
  opencvAvailable: boolean;
  opencvVersion?: string;
  visionModelAvailable?: boolean;
  visionModelName?: string;
  ready: boolean;
  permissions: {
    screenRecording: "granted" | "denied" | "unknown";
    accessibility: "granted" | "denied" | "unknown";
  };
  iosWindowFound: boolean;
  androidDevices: Array<{
    serial: string;
    state: string;
    model?: string;
    transport: "usb" | "wifi";
  }>;
  discoveredApps?: PhoneDiscoveredApp[];
  activePlatform?: PhonePlatform | null;
  lastDiscoveryAt?: string;
}

export interface PhoneObserveOptions {
  platform?: PhonePlatform;
  deviceType?: PhoneDeviceType;
  serial?: string;
  renderSom?: boolean;
  fast?: boolean;
}

export interface PhoneObserveResult {
  ok: boolean;
  error?: string;
  deviceType?: PhoneDeviceType;
  elapsedMs: number;
  width: number;
  height: number;
  sha256: string;
  imagePath?: string;
  ocrEngine: string;
  blocks: PhoneOcrBlock[];
  segmentedCards?: PhoneSegmentedCard[];
  cards: PhoneCollectedJob[];
  humanGate: PhoneHumanGate | null;
  somPngBase64?: string;
  screenState?: PhoneScreenState;
  detectedPlatform?: PhonePlatform | null;
}

export interface PhoneTapOptions {
  x?: number;
  y?: number;
  targetText?: string;
  index?: number;
  deviceType?: PhoneDeviceType;
  serial?: string;
  /** Internal testing seam only; never exposed on HTTP routes. */
  allowWriteAction?: boolean;
}

export interface PhoneSwipeOptions {
  from: [number, number];
  to: [number, number];
  durationMs?: number;
  deviceType?: PhoneDeviceType;
  serial?: string;
}

export interface PhoneTypeOptions {
  text: string;
  submit?: boolean;
  mode?: "paste" | "unicode";
  deviceType?: PhoneDeviceType;
  serial?: string;
}

export interface PhoneKeyOptions {
  key: PhoneNavigationKey;
  deviceType?: PhoneDeviceType;
  serial?: string;
}

export interface PhoneActionResult {
  ok: boolean;
  blockedBySafety?: boolean;
  reason?: PhoneHumanGateReason;
  matchedBlock?: PhoneOcrBlock;
  error?: string;
}

export type PhoneCollectSessionStatus =
  | "running"
  | "paused_for_human"
  | "completed"
  | "stopped"
  | "error";

export interface PhoneCollectStartOptions {
  requestId?: string;
  minMonthlyCny?: number;
  preferredStack?: import("@better-me/agent-contracts").PhoneSearchStack;
  platform: PhonePlatform;
  allApps?: boolean;
  platforms?: PhonePlatform[];
  maxJobs?: number;
  openDetail?: boolean;
  maxScrolls?: number;
  autoRun?: boolean;
  keyword?: string;
  city?: string;
  autoNavigate?: boolean;
  deviceType?: PhoneDeviceType;
  serial?: string;
  visionModel?: PhoneVisionModelSettings;
}

export interface PhoneCollectionEpisode {
  allApps?: boolean;
  sessionId: string;
  finishedAt: string;
  platform: PhonePlatform;
  matched: number;
  reviewed: number;
  outcome: "completed" | "stopped" | "error";
  userExcludedCount?: number;
  keyword?: string;
  city?: string;
  minMonthlyCny?: number;
}

export interface PhoneCollectSessionState {
  criteriaVersion?: number;
  procedureVersion?: number;
  minMonthlyCny?: number;
  recoveryPending?: boolean;
  pendingDetailJobId?: string;
  recalledEpisodes?: PhoneCollectionEpisode[];
  preferredStack?: import("@better-me/agent-contracts").PhoneSearchStack;
  sessionId: string;
  ownerId: string;
  platform: PhonePlatform;
  platformName: PhonePlatformName;
  allApps?: boolean;
  targetPlatforms?: PhonePlatform[];
  completedPlatforms?: PhonePlatform[];
  skippedPlatforms?: Array<{ platform: PhonePlatform; reason: string }>;
  currentPlatformIndex?: number;
  perPlatformMaxJobs?: number;
  deviceType?: PhoneDeviceType;
  serial?: string;
  status: PhoneCollectSessionStatus;
  maxJobs: number;
  openDetail: boolean;
  maxScrolls: number;
  /** Present only when the Host may grant another batch of read-only scrolls. */
  adaptiveScrollLimit?: number;
  autoRun: boolean;
  keyword?: string;
  city?: string;
  autoNavigate: boolean;
  phase: PhoneCollectPhase;
  screenState?: PhoneScreenState;
  trace: PhoneActionTraceEntry[];
  scrollCount: number;
  stepCount: number;
  consecutiveBottomCount: number;
  jobs: PhoneCollectedJob[];
  reviewedJobs?: PhoneCollectedJob[];
  humanGate: PhoneHumanGate | null;
  pauseReason?: PhoneHumanGateReason;
  pauseMessage?: string;
  lastError?: string;
  lastScreenshotHash?: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export class PhoneUseError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 400, message?: string) {
    super(message ?? code);
    this.name = "PhoneUseError";
    this.code = code;
    this.status = status;
  }
}
