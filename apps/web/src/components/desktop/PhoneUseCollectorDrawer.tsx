import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Database,
  ExternalLink,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Radar,
  ScanSearch,
  Search,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { SelectMenu } from "../../design-system/components/SelectMenu";
import { identityGenerationSnapshot, privateStorage, subscribeIdentityChange } from "../../lib/identity";
import { PAUSED_COLLECTION_REFRESH_MS, usePhoneCollectionPanel, trackPhoneCollection } from "../../lib/phone-collection-notice";
import { useUiPreferences } from "../../lib/ui-preferences";
import {
  PHONE_PLATFORM_OPTIONS,
  PHONE_USE_VISION_CLOUD_CONSENT_KEY,
  buildPhoneJobDedupKey,
  canImportPhoneJob,
  describeHumanGateReason,
  describePhoneCollectPhase,
  describePhoneScreenState,
  discoverPhoneApps,
  formatPhoneUseErrorMessage,
  getPhoneCollectionStatus,
  getPhoneUseStatus,
  launchPhoneApp,
  observePhoneScreen,
  pausePhoneCollection,
  previewAndImportPhoneJobs,
  importReviewedPhoneSession,
  resumePhoneCollection,
  reviewPhoneCollectionJob,
  startPhoneCollect,
  stopPhoneCollection,
  updatePhoneCollectionCriteria,
  type PhoneActionTraceEntry,
  type PhoneAppInstallState,
  type PhoneCollectPhase,
  type PhoneCollectSessionState,
  type PhoneCollectedJob,
  type PhoneDiscoveredApp,
  type PhoneHumanGate,
  type PhoneJobReviewStatus,
  type PhonePlatform,
  type PhoneScreenState,
  type PhoneUseStatus,
} from "../../services/phone-use-client";
import type { DesktopPage } from "./DesktopDock";
import { dispatchGlassToast } from "./DesktopToastStack";
import {
  PHONE_CITY_OPTIONS,
  matchPhoneRoleSuggestions,
} from "./phone-use-presets";
import { PhoneCollectionMemory, phoneReviewChanges, type PhoneReviewChange } from "./PhoneCollectionMemory";
import { PhoneSearchPreferenceControl } from "./PhoneSearchPreferenceControl";
import { PhoneJobReviewBadge, PhoneJobReviewEvidence, PhoneJobReviewFilter } from "./PhoneJobReview";
import { compatiblePhoneStack, PhoneResumeStackControl, rankPhoneJobsForResume, type PhoneResumeStack } from "./PhoneResumeStackControl";
import "./phone-use-collector.css";

const TARGET_COUNTS = [15, 25, 30, 40, 60, 100] as const;
const DEFAULT_TARGET_COUNT = 25;
const reviewOrder: Record<PhoneJobReviewStatus, number> = { matched: 0, pending: 1, excluded: 2 };
const POLL_INTERVAL_MS = 1100;

export interface PhoneUseCollectorDrawerProps {
  open: boolean;
  suggestedRole?: string;
  resumeStack?: PhoneResumeStack;
  anchorRef?: RefObject<HTMLElement | null>;
  anchorLayoutKey?: string;
  onDragPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onResetPosition?: () => void;
  onClose: () => void;
  backgroundTarget?: HTMLElement | null;
  onReveal?: () => void;
  onNavigate: (page: DesktopPage) => void;
}

function formatOpenCvLabel(version?: string | null): string {
  if (!version) return "OpenCV 5.0";
  const match = /^(\d+\.\d+)/.exec(version.trim());
  return match ? `OpenCV ${match[1]}` : `OpenCV ${version.trim()}`;
}

function getPlatformLabel(platform: PhonePlatform): string {
  return PHONE_PLATFORM_OPTIONS.find((item) => item.id === platform)?.label ?? platform;
}

function formatCapturedAt(raw: string): string {
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return raw;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildJobCopyText(
  job: PhoneCollectedJob,
  t: (zh: string, en: string) => string,
): string {
  const lines: string[] = [
    `${t("职位", "Title")}: ${job.title}`,
    `${t("公司", "Company")}: ${job.company}`,
    `${t("平台", "Platform")}: ${getPlatformLabel(job.platform)}`,
  ];
  if (job.salaryText) lines.push(`${t("薪资", "Salary")}: ${job.salaryText}`);
  if (job.locationText) lines.push(`${t("地点", "Location")}: ${job.locationText}`);
  if (job.experienceText) lines.push(`${t("经验", "Experience")}: ${job.experienceText}`);
  if (job.educationText) lines.push(`${t("学历", "Education")}: ${job.educationText}`);
  if (job.recruiterText) lines.push(`${t("招聘者", "Recruiter")}: ${job.recruiterText}`);
  if (job.tags.length > 0) lines.push(`${t("标签", "Tags")}: ${job.tags.join(" / ")}`);
  if (job.jdText?.trim()) {
    lines.push("", `${t("详情摘录", "JD excerpt")}:`, job.jdText.trim());
  }
  if (job.cardText?.trim()) {
    lines.push("", `${t("原始卡片识别摘要", "Card Summary")}:`, job.cardText.trim());
  }
  if (job.screenshotHash) {
    lines.push("", `${t("真机截屏指纹", "Screenshot Hash")}: #${job.screenshotHash.slice(0, 12)}`);
  }
  return lines.join("\n");
}

function matchesJobFilter(job: PhoneCollectedJob, rawQuery: string): boolean {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = [
    job.title,
    job.company,
    job.locationText,
    job.salaryText,
    job.experienceText,
    job.educationText,
    job.recruiterText,
    getPlatformLabel(job.platform),
    ...job.tags,
    job.cardText,
    job.jdText,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function inferPhaseFromSession(session: PhoneCollectSessionState): PhoneCollectPhase {
  if (session.status === "failed") return "error";
  if (session.phase) return session.phase;
  switch (session.status) {
    case "running":
      return "collecting";
    case "paused_for_human":
      return "paused_for_human";
    case "completed":
      return "completed";
    case "stopped":
      return "stopped";
    default:
      return "idle";
  }
}

function collectionEndReason(session: PhoneCollectSessionState, t: (zh: string, en: string) => string) {
  if (session.status === "stopped") return t("已停止", "Stopped");
  if (session.status !== "completed") return;
  if (session.jobs.length >= session.maxJobs) return t("已达到本轮目标", "Target reached");
  switch (session.trace?.slice().reverse().find(entry => entry.phase === "completed")?.action) {
    case "review_limit_reached": return t("已达到候选核验上限", "Review limit reached");
    case "max_scrolls_reached": return t("已达到翻页上限", "Scroll limit reached");
    case "search_stalled": return t("连续多屏没有新岗位", "No new jobs across several screens");
    case "search_low_yield": return t("新增岗位过少，已提前结束", "Stopped early after few new results");
    case "reached_list_bottom": return t("当前列表已到底", "End of the current list");
    case "all_apps_completed": return t("已完成本轮应用搜索", "App search finished");
    default: return t("本轮结束，未达到目标", "Search ended below target");
  }
}

function formatScreenChipLabel(
  screenState: PhoneScreenState | null,
  detectedPlatform: PhonePlatform | null,
  activePlatform: PhonePlatform | null,
  t: (zh: string, en: string) => string,
): string | null {
  if (!screenState || screenState === "unknown") return null;
  if (screenState === "device_locked") return t("待解锁", "Locked");
  if (screenState === "home_screen") return t("主屏幕", "Home Screen");
  if (screenState === "spotlight_search") return t("Spotlight 搜索", "Spotlight");
  if (screenState === "human_gate") return t("需人工验证", "Human Check");
  if (screenState === "benign_popup") return t("启动弹窗", "Popup");

  const plat = detectedPlatform ?? activePlatform;
  if (plat && screenState.startsWith("target_app_")) {
    const label = getPlatformLabel(plat);
    if (screenState === "target_app_wrong_tab") return `${label} · ${t("非职位页", "Other Tab")}`;
    if (screenState === "target_app_search_input") return `${label} · ${t("搜索", "Search")}`;
    if (screenState === "target_app_job_detail") return `${label} · ${t("详情", "Detail")}`;
    return label;
  }
  if (screenState === "other_app" && detectedPlatform) {
    return getPlatformLabel(detectedPlatform);
  }
  return describePhoneScreenState(screenState, t);
}

export function PhoneUseCollectorDrawer(props: PhoneUseCollectorDrawerProps): JSX.Element | null {
  const {
    open,
    suggestedRole,
    resumeStack,
    anchorRef,
    anchorLayoutKey,
    onDragPointerDown,
    onDragPointerMove,
    onDragPointerUp,
    onResetPosition,
    onClose,
    backgroundTarget,
    onReveal,
    onNavigate,
  } = props;
  const { t } = useUiPreferences();
  const roleListboxId = useId();

  const [wingSide, setWingSide] = useState<"left" | "right">("left");
  const [statusIdentity, setStatusIdentity] = useState(identityGenerationSnapshot);
  const [engineStatus, setEngineStatus] = useState<PhoneUseStatus | null>(null);
  const [discoveredApps, setDiscoveredApps] = useState<PhoneDiscoveredApp[]>([]);
  const [activePlatform, setActivePlatform] = useState<PhonePlatform | null>(null);
  const [screenState, setScreenState] = useState<PhoneScreenState | null>(null);
  const [detectedPlatform, setDetectedPlatform] = useState<PhonePlatform | null>(null);

  const [platform, setPlatform] = useState<PhonePlatform>("boss");
  const [keyword, setKeyword] = useState<string>("");
  const [selectedEvidence, setSelectedEvidence] = useState<string | null>(null);
  const suggestedStack = compatiblePhoneStack(resumeStack, keyword);
  const stackOption = resumeStack?.options.find(option => option.preference === suggestedStack);
  // User consent is local to the evidence shown on this exact résumé edition.
  const evidenceKey = stackOption ? JSON.stringify([resumeStack?.resumeId, stackOption.preference, stackOption.evidence, stackOption.source]) : null;
  const preferredStack = selectedEvidence && selectedEvidence === evidenceKey ? suggestedStack : undefined;
  const [city, setCity] = useState<string>("");
  const [newSalary, setNewSalary] = useState("");
  const [salaryEdit, setSalaryEdit] = useState<{ sessionId: string; expectedVersion: number; raw: string } | null>(null);
  const [changingCriteria, setChangingCriteria] = useState(false);
  const [reviewChanges, setReviewChanges] = useState<PhoneReviewChange[] | null>(null);
  const acceptedSession = useRef<PhoneCollectSessionState | null>(null);
  const cityOptions = useMemo(() => PHONE_CITY_OPTIONS.map((opt) => ({
    value: opt.value,
    label: t(opt.labelZh, opt.labelEn),
  })), [t]);
  const [roleMenuOpen, setRoleMenuOpen] = useState<boolean>(false);
  const [highlightedRoleIdx, setHighlightedRoleIdx] = useState<number>(-1);
  const [maxJobs, setMaxJobs] = useState<number>(DEFAULT_TARGET_COUNT);
  const [openDetail, setOpenDetail] = useState<boolean>(false);
  const [visionCloudConsent, setVisionCloudConsent] = useState<boolean>(
    () => typeof window !== "undefined" && privateStorage.getItem(PHONE_USE_VISION_CLOUD_CONSENT_KEY) === "true",
  );

  const [discovering, setDiscovering] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [observing, setObserving] = useState(false);
  const [startingOrStopping, setStartingOrStopping] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const activeReviewRequest = useRef(false);
  const snapshotGeneration = useRef(0);
  const currentSessionId = useRef<string | null>(null);
  const [reviewFilter, setReviewFilter] = useState<PhoneJobReviewStatus | "all">("all");
  const [importing, setImporting] = useState(false);

  const [actionPhase, setActionPhase] = useState<PhoneCollectPhase | null>(null);
  const [actionTrace, setActionTrace] = useState<PhoneActionTraceEntry[]>([]);
  const [traceSource, setTraceSource] = useState<"action" | "session">("action");
  const [traceExpanded, setTraceExpanded] = useState(false);

  const [lastObserveStats, setLastObserveStats] = useState<{
    elapsedMs: number;
    cardCount: number;
  } | null>(null);
  const [session, setSession] = useState<PhoneCollectSessionState | null>(null);
  const [observeGate, setObserveGate] = useState<PhoneHumanGate | null>(null);
  const [actionGate, setActionGate] = useState<PhoneHumanGate | null>(null);
  const [jobListState, setJobListState] = useState<{
    jobs: PhoneCollectedJob[];
    selectedIds: Set<string>;
  }>(() => ({ jobs: [], selectedIds: new Set() }));
  const [targetedReview, setTargetedReview] = useState<{
    sessionId: string;
    criteriaVersion?: number;
    jobs: PhoneCollectedJob[];
    selectedIds: Set<string>;
  } | null>(null);
  const [showTargetedReview, setShowTargetedReview] = useState(false);
  const showTargetResults = showTargetedReview && targetedReview !== null;
  const { jobs, selectedIds } = showTargetResults ? targetedReview : jobListState;
  const updateVisibleReview = useCallback((update: (prev: typeof jobListState) => typeof jobListState) => {
    if (showTargetResults) {
      setTargetedReview((prev) => prev ? { ...prev, ...update(prev) } : null);
    } else {
      setJobListState(update);
    }
  }, [showTargetResults]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [importedReceipt, setImportedReceipt] = useState<{
    count: number;
    revision: number;
  } | null>(null);
  const [expandedInspector, setExpandedInspector] = useState(false);
  const [inspectedJobId, setInspectedJobId] = useState<string | null>(null);
  const [controlsExpandedInInspector, setControlsExpandedInInspector] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [copiedJobId, setCopiedJobId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const discoveryRef = useRef<AbortController | null>(null);
  const discoveryGeneration = useRef(0);
  const userSelectedPlatformRef = useRef(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const hydratedIdentityRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discoveryRef.current?.abort();
      if (copyResetTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
    };
  }, []);

  // Flip cleanly to the right side if the mirror window sits near the left edge of the viewport
  useEffect(() => {
    if (!open) return;
    const updateSide = () => {
      const anchorEl = anchorRef?.current;
      if (!anchorEl || typeof window === "undefined") return;
      const rect = anchorEl.getBoundingClientRect();
      if (rect.width <= 0) {
        setWingSide("left");
        return;
      }
      const spaceLeft = rect.left;
      const spaceRight = window.innerWidth - rect.right;
      setWingSide(spaceLeft < 352 && spaceRight > spaceLeft ? "right" : "left");
    };
    updateSide();
    window.addEventListener("resize", updateSide);
    return () => window.removeEventListener("resize", updateSide);
  }, [anchorLayoutKey, anchorRef, open]);

  // Probe engine capabilities & hydrate discovered apps when opened
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const generation = discoveryGeneration.current;
    void getPhoneUseStatus(controller.signal, undefined, "cached")
      .then((res) => {
        if (controller.signal.aborted || !mountedRef.current || statusIdentity !== identityGenerationSnapshot()) return;
        setEngineStatus(res);
        if (generation !== discoveryGeneration.current) return;
        if (res.discoveredApps && res.discoveredApps.length > 0) {
          setDiscoveredApps(res.discoveredApps);
        }
        if (res.activePlatform !== undefined) {
          setActivePlatform(res.activePlatform);
          setDetectedPlatform(res.activePlatform);
          if (res.activePlatform && !userSelectedPlatformRef.current) {
            setPlatform(res.activePlatform);
          }
        }
      })
      .catch(() => {
        /* Degrade silently when backend status probe is offline */
      });
    return () => controller.abort();
  }, [open, statusIdentity]);

  const discoveredByPlatform = useMemo(() => {
    const map = new Map<PhonePlatform, PhoneDiscoveredApp>();
    for (const app of discoveredApps) {
      map.set(app.platform, app);
    }
    return map;
  }, [discoveredApps]);

  const installedCount = useMemo(
    () => discoveredApps.filter((app) => app.installState === "installed").length,
    [discoveredApps],
  );

  const notInstalledCount = useMemo(
    () => discoveredApps.filter((app) => app.installState === "not_installed").length,
    [discoveredApps],
  );

  const installedPlatforms = useMemo(
    () => discoveredApps.filter((app) => app.installState === "installed").map((app) => app.platform),
    [discoveredApps],
  );

  const roleMatch = useMemo(
    () => matchPhoneRoleSuggestions(keyword, suggestedRole),
    [keyword, suggestedRole],
  );

  const keywordWrapRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open || !roleMenuOpen || typeof window === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      if (!keywordWrapRef.current?.contains(event.target as Node)) {
        setRoleMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, roleMenuOpen]);

  const updatePlatformAppState = useCallback(
    (
      targetPlatform: PhonePlatform,
      patch: Partial<Pick<PhoneDiscoveredApp, "installState" | "active">>,
    ) => {
      setDiscoveredApps((prev) => {
        const now = new Date().toISOString();
        const existingIdx = prev.findIndex((item) => item.platform === targetPlatform);
        const nextList = prev.map((item) =>
          patch.active ? { ...item, active: item.platform === targetPlatform } : { ...item },
        );
        if (existingIdx >= 0) {
          nextList[existingIdx] = {
            ...nextList[existingIdx]!,
            ...patch,
            checkedAt: now,
          };
          return nextList;
        }
        const opt = PHONE_PLATFORM_OPTIONS.find((item) => item.id === targetPlatform);
        return [
          ...nextList,
          {
            platform: targetPlatform,
            platformName: opt?.fullName ?? "BOSS直聘",
            installState: patch.installState ?? "unknown",
            active: Boolean(patch.active),
            discoveryMethod: "foreground-ocr",
            checkedAt: now,
          },
        ];
      });
    },
    [],
  );

  const mergeIncomingJobs = useCallback((incoming: readonly PhoneCollectedJob[]) => {
    if (incoming.length === 0) return;
    setJobListState((prev) => {
      const nextJobs = [...prev.jobs];
      const nextSelected = new Set(prev.selectedIds);
      const indexByKey = new Map<string, number>();
      nextJobs.forEach((item, idx) => {
        indexByKey.set(buildPhoneJobDedupKey(item), idx);
      });

      for (const candidate of incoming) {
        const key = buildPhoneJobDedupKey(candidate);
        const existingIdx = indexByKey.get(key);
        if (existingIdx === undefined) {
          indexByKey.set(key, nextJobs.length);
          // Manual captures can reuse a per-frame ID. Keep selection and
          // inspection keyed to the same identity as the merged row.
          nextJobs.push({ ...candidate, id: key });
          nextSelected.add(key);
        } else {
          const prevJob = nextJobs[existingIdx]!;
          nextJobs[existingIdx] = {
            ...prevJob,
            ...candidate,
            id: prevJob.id,
            jdText: candidate.jdText?.trim() || prevJob.jdText,
            salaryText: candidate.salaryText?.trim() || prevJob.salaryText,
            locationText: candidate.locationText?.trim() || prevJob.locationText,
            experienceText: candidate.experienceText?.trim() || prevJob.experienceText,
            educationText: candidate.educationText?.trim() || prevJob.educationText,
            recruiterText: candidate.recruiterText?.trim() || prevJob.recruiterText,
            tags: candidate.tags.length > 0 ? candidate.tags : prevJob.tags,
          };
        }
      }
      return { jobs: nextJobs, selectedIds: nextSelected };
    });
  }, []);

  const syncSessionSnapshot = useCallback(
    (nextSession: PhoneCollectSessionState | null) => {
      if (!nextSession) return;
      hydratedIdentityRef.current = identityGenerationSnapshot();
      const previous = acceptedSession.current;
      if (previous?.sessionId === nextSession.sessionId && previous.criteriaVersion !== undefined
        && (nextSession.criteriaVersion ?? 0) < previous.criteriaVersion) return;
      const changedVersion = previous?.sessionId === nextSession.sessionId && previous.criteriaVersion !== nextSession.criteriaVersion;
      if (currentSessionId.current !== nextSession.sessionId) {
        setReviewFilter("all");
        setReviewChanges(null);
        setSalaryEdit(null);
        if (nextSession.status === "running" || nextSession.status === "paused_for_human") {
          setKeyword(nextSession.keyword ?? "");
          setCity(nextSession.city ?? "");
          setOpenDetail(nextSession.openDetail);
          setMaxJobs(nextSession.maxJobs);
        }
      } else if (changedVersion && previous) {
        setReviewChanges(phoneReviewChanges(previous, nextSession));
        setSalaryEdit(null);
      }
      acceptedSession.current = nextSession;
      currentSessionId.current = nextSession.sessionId;
      setSession(nextSession);
      setTraceSource("session");
      if (nextSession.screenState) {
        setScreenState(nextSession.screenState);
        if (nextSession.screenState.startsWith("target_app_")) {
          updatePlatformAppState(nextSession.platform, { installState: "installed", active: true });
          setActivePlatform(nextSession.platform);
          setDetectedPlatform(nextSession.platform);
        }
      } else if (nextSession.allApps && nextSession.status === "running") {
        updatePlatformAppState(nextSession.platform, { installState: "installed", active: true });
        setActivePlatform(nextSession.platform);
      }
      if (nextSession.reviewedJobs || nextSession.keyword || nextSession.city) {
        setShowTargetedReview(true);
        setTargetedReview((prev) => {
          const sameRun = prev?.sessionId === nextSession.sessionId;
          const oldEligible = new Set(sameRun ? prev.jobs.filter(canImportPhoneJob).map((job) => job.id) : []);
          const reviewed = nextSession.reviewedJobs ?? nextSession.jobs;
          const selectedIds = new Set(reviewed.filter((job) => canImportPhoneJob(job) && (
            (!changedVersion && !oldEligible.has(job.id)) || prev?.selectedIds.has(job.id)
          )).map((job) => job.id));
          return { sessionId: nextSession.sessionId, criteriaVersion: nextSession.criteriaVersion, jobs: reviewed, selectedIds };
        });
      } else {
        setShowTargetedReview(false);
        setLastObserveStats(null);
        if (nextSession.jobs.length > 0) mergeIncomingJobs(nextSession.jobs);
      }
      if (nextSession.humanGate) {
        setObserveGate(null);
        setActionGate(null);
      }
      if (nextSession.status === "failed") {
        setErrorBanner(
          formatPhoneUseErrorMessage(
            nextSession.error,
            t,
            t("自动采集出错，请重试", "Auto collection failed, please retry"),
          ),
        );
      }
    },
    [mergeIncomingJobs, t, updatePlatformAppState],
  );

  const isRunning = session?.status === "running";
  const canStop = isRunning || session?.status === "paused_for_human";
  const editingRun = canStop && session?.criteriaVersion !== undefined;
  const salaryDraft = editingRun ? salaryEdit?.raw ?? String(session.minMonthlyCny ?? "") : newSalary;
  const parsedSalary = salaryDraft.trim() ? Number(salaryDraft.trim()) : undefined;
  const validSalary = parsedSalary === undefined || (/^\d+$/.test(salaryDraft.trim()) && Number.isSafeInteger(parsedSalary) && parsedSalary > 0);
  const hasSalaryEdit = Boolean(editingRun && salaryEdit && (!validSalary || parsedSalary !== session?.minMonthlyCny));
  const activeSessionId = session?.sessionId;
  const [reviewTarget, setReviewTarget] = useState<string | null>(null);
  const reviewRegion = useRef<HTMLDivElement>(null);
  const panel = usePhoneCollectionPanel();
  const requested = panel?.request;
  const abortDiscovery = useCallback(() => {
    if (!discoveryRef.current) return;
    discoveryRef.current.abort();
    discoveryRef.current = null;
    setDiscovering(false);
    setActionPhase(prev => prev === "discovering" ? null : prev);
  }, []);

  useEffect(() => {
    return subscribeIdentityChange(() => {
      discoveryGeneration.current++;
      setStatusIdentity(identityGenerationSnapshot());
      abortDiscovery();
      setEngineStatus(null);
      setDiscoveredApps([]);
      setActivePlatform(null);
      setDetectedPlatform(null);
      setScreenState(null);
      setActionTrace([]);
      setActionPhase(null);
      setActionGate(null);
      setObserveGate(null);
      setErrorBanner(null);
      currentSessionId.current = null;
      acceptedSession.current = null;
      setSalaryEdit(null);
      setNewSalary("");
      setLastObserveStats(null);
      setMaxJobs(DEFAULT_TARGET_COUNT);
      setCity("");
      setKeyword("");
      setChangingCriteria(false);
      setImporting(false);
      setReviewChanges(null);
      snapshotGeneration.current++;
      activeReviewRequest.current = false;
      setReviewing(false);
      setReviewFilter("all");
      setSelectedEvidence(null);
      setSession(null);
      setReviewTarget(null);
      setTargetedReview(null);
      setShowTargetedReview(false);
      setStartingOrStopping(false);
      setResuming(false);
      setJobListState({ jobs: [], selectedIds: new Set() });
      setImportedReceipt(null);
      setVisionCloudConsent(
        typeof window !== "undefined" && privateStorage.getItem(PHONE_USE_VISION_CLOUD_CONSENT_KEY) === "true",
      );
    });
  }, [abortDiscovery]);

  useEffect(() => {
    if (!open || requested || hydratedIdentityRef.current === statusIdentity || session || startingOrStopping) return;
    const controller = new AbortController();
    void getPhoneCollectionStatus(undefined, controller.signal).then((latest) => {
      if (controller.signal.aborted || statusIdentity !== identityGenerationSnapshot()) return;
      hydratedIdentityRef.current = statusIdentity;
      syncSessionSnapshot(latest);
    }).catch(() => {});
    return () => controller.abort();
  }, [open, requested, session, startingOrStopping, statusIdentity, syncSessionSnapshot]);

  useEffect(() => {
    if (!open || !panel || !requested || requested.identity !== statusIdentity) return;
    const controller = new AbortController();
    const valid = () => !controller.signal.aborted && statusIdentity === identityGenerationSnapshot();
    const id = requested.sessionId;
    snapshotGeneration.current++;
    // Hide unrelated results immediately, even if this particular run has expired.
    if (currentSessionId.current !== id) {
      currentSessionId.current = null;
      acceptedSession.current = null;
      setSession(null);
      setTargetedReview(null);
      setSelectedEvidence(null);
      setImportedReceipt(null);
      setJobListState({ jobs: [], selectedIds: new Set() });
    }
    hydratedIdentityRef.current = statusIdentity;
    setErrorBanner(null);
    void getPhoneCollectionStatus(id, controller.signal).then(latest => {
      if (!valid()) return;
      if (!latest || latest.sessionId !== id) throw Error("collect_session_not_found");
      setPlatform(latest.platform);
      setKeyword(latest.keyword ?? "");
      setCity(latest.city ?? "");
      setMaxJobs(latest.maxJobs);
      setNewSalary(String(latest.minMonthlyCny ?? ""));
      syncSessionSnapshot(latest);
      setReviewFilter("all");
      setReviewTarget(id);
    }).catch(() => {
      if (valid()) setErrorBanner(t("无法载入这轮查岗，请从原任务重试。", "Cannot load this search. Retry from its original task."));
    }).finally(() => { if (valid()) panel.consumed(requested); });
    return () => controller.abort();
  }, [open, panel, requested, statusIdentity, syncSessionSnapshot, t]);

  useEffect(() => {
    if (open && panel && session && !requested && statusIdentity === identityGenerationSnapshot()) {
      panel.display(session);
      return () => panel.display(null);
    }
  }, [open, panel, requested, session, statusIdentity]);

  // The Agent Host keeps running while the preview and collector are hidden.
  useEffect(() => {
    if (!canStop || !activeSessionId || requested || (!open && panel)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let inFlight = false;
    const isCurrent = () => !signal.aborted && currentSessionId.current === activeSessionId
      && statusIdentity === identityGenerationSnapshot();

    const tick = async () => {
      if (!isCurrent() || inFlight || activeReviewRequest.current) return;
      const generation = snapshotGeneration.current;
      inFlight = true;
      try {
        const latest = await getPhoneCollectionStatus(activeSessionId, signal);
        if (isCurrent() && generation === snapshotGeneration.current && latest) {
          syncSessionSnapshot(latest);
        }
      } catch {
        /* Transient poll errors retry cleanly on next interval */
      } finally {
        inFlight = false;
      }
    };

    if (open && panel) void tick();
    const timer = setInterval(() => void tick(), isRunning ? POLL_INTERVAL_MS : PAUSED_COLLECTION_REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [activeSessionId, canStop, isRunning, open, panel, requested, statusIdentity, syncSessionSnapshot]);

  useEffect(() => {
    if (!reviewTarget || !open || reviewTarget !== activeSessionId || !reviewRegion.current) return;
    reviewRegion.current.focus({ preventScroll: true });
    reviewRegion.current.scrollIntoView?.({ block: "nearest" });
    setReviewTarget(null);
  }, [activeSessionId, open, reviewTarget]);

  const handleSelectPlatform = useCallback((nextPlatform: PhonePlatform) => {
    userSelectedPlatformRef.current = true;
    setPlatform(nextPlatform);
    setErrorBanner(null);
    setActionPhase((prev) => (prev === "error" ? null : prev));
  }, []);

  const handleDiscoverApps = useCallback(async () => {
    if (discoveryRef.current || isRunning || launching) return;
    const controller = new AbortController();
    discoveryRef.current = controller;
    discoveryGeneration.current++;
    setErrorBanner(null);
    setActionGate(null);
    setDiscovering(true);
    setTraceSource("action");
    setActionPhase("discovering");
    try {
      const res = await discoverPhoneApps({ strategy: "auto", ...(visionCloudConsent ? { visionConsent: true } : {}) }, controller.signal);
      if (controller.signal.aborted || !mountedRef.current) return;
      if (res.apps.length > 0) {
        setDiscoveredApps(res.apps);
      }
      setActivePlatform(res.activePlatform);
      setDetectedPlatform(res.activePlatform);
      setScreenState(res.screenState);
      setActionTrace(res.trace);
      if (res.activePlatform && !userSelectedPlatformRef.current) {
        setPlatform(res.activePlatform);
      }
      const resolvedGate =
        res.humanGate ??
        (res.screenState === "device_locked" || res.error === "device_locked"
          ? { reason: "device_locked" as const, matchedText: res.error || "iPhone 使用中" }
          : null);
      const allUnknown =
        res.apps.length > 0 && res.apps.every((app) => app.installState === "unknown");
      if (resolvedGate) {
        setActionGate(resolvedGate);
        setActionPhase("paused_for_human");
      } else if (allUnknown) {
        setActionPhase("error");
        setErrorBanner(
          res.screenState === "home_screen"
            ? t(
                "未能确认手机上的招聘 App（聚焦搜索未响应且当前桌面页未扫到招聘图标），请稍候重试或直接翻到招聘 App 所在桌面页再点扫描。",
                "Could not confirm installed apps (Spotlight did not respond and no job icons on this Home page). Retry or swipe to the page with job apps.",
              )
            : t(
                "未能确认手机上的招聘 App（画面未打开聚焦搜索或未扫到图标），请确保手机已解锁停留在桌面后重试。",
                "Could not confirm installed apps. Unlock the phone to the Home Screen and retry.",
              ),
        );
      } else if (!res.ok) {
        setActionPhase("error");
        setErrorBanner(
          formatPhoneUseErrorMessage(
            res.error,
            t,
            t("扫描手机 App 失败，请确认镜像连接后重试", "Failed to scan phone apps. Check phone mirror and retry."),
          ),
        );
      } else {
        setActionPhase("completed");
      }
    } catch (err: unknown) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setActionPhase("error");
      setErrorBanner(
        formatPhoneUseErrorMessage(
          err instanceof Error ? err.message : undefined,
          t,
          t("扫描手机 App 失败", "Failed to scan phone apps"),
        ),
      );
    } finally {
      if (discoveryRef.current === controller) {
        discoveryRef.current = null;
        if (mountedRef.current) setDiscovering(false);
      }
    }
  }, [isRunning, launching, t, visionCloudConsent]);

  const handleLaunchApp = useCallback(async () => {
    if (launching || isRunning || discovering) return;
    setErrorBanner(null);
    setActionGate(null);
    setObserveGate(null);
    setLaunching(true);
    setTraceSource("action");
    setActionPhase("launching_app");
    try {
      const res = await launchPhoneApp({ platform, ...(visionCloudConsent ? { visionConsent: true } : {}) });
      if (!mountedRef.current) return;
      setScreenState(res.screenState);
      if (res.trace.length > 0) {
        setActionTrace(res.trace);
      }
      if (res.installed === false || res.error === "app_not_installed") {
        updatePlatformAppState(platform, { installState: "not_installed", active: false });
        if (activePlatform === platform) setActivePlatform(null);
        setDetectedPlatform((prev) => (prev === platform ? null : prev));
        setActionPhase("error");
        setErrorBanner(
          res.message ||
            t(
              `手机未安装 ${getPlatformLabel(platform)}，请先安装或切换到其他已安装平台。`,
              `${getPlatformLabel(platform)} is not installed on the phone.`,
            ),
        );
        return;
      }
      if (res.humanGate) {
        setActionGate(res.humanGate);
        setActionPhase("paused_for_human");
        return;
      }
      if (res.ok && (res.launched || res.alreadyForeground)) {
        updatePlatformAppState(platform, { installState: "installed", active: true });
        setActivePlatform(platform);
        setDetectedPlatform(platform);
        setActionPhase("completed");
      } else if (!res.ok) {
        updatePlatformAppState(platform, { active: false });
        if (activePlatform === platform) setActivePlatform(null);
        setDetectedPlatform((prev) => (prev === platform ? null : prev));
        setActionPhase("error");
        setErrorBanner(
          formatPhoneUseErrorMessage(
            res.message || res.error,
            t,
            t("启动目标 App 失败", "Failed to launch target app"),
          ),
        );
      } else {
        setActionPhase("completed");
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setActionPhase("error");
      setErrorBanner(
        formatPhoneUseErrorMessage(
          err instanceof Error ? err.message : undefined,
          t,
          t("启动目标 App 失败", "Failed to launch target app"),
        ),
      );
    } finally {
      if (mountedRef.current) setLaunching(false);
    }
  }, [activePlatform, discovering, isRunning, launching, platform, t, updatePlatformAppState, visionCloudConsent]);

  const handleObserveCurrentScreen = useCallback(async () => {
    setErrorBanner(null);
    setActionGate(null);
    setObserving(true);
    try {
      const res = await observePhoneScreen({ platform });
      if (!mountedRef.current) return;
      setLastObserveStats({ elapsedMs: res.elapsedMs, cardCount: res.cards.length });
      setObserveGate(res.humanGate);
      if (res.screenState) setScreenState(res.screenState);
      if (res.detectedPlatform !== undefined) {
        setDetectedPlatform(res.detectedPlatform);
        if (res.detectedPlatform) {
          setActivePlatform(res.detectedPlatform);
          updatePlatformAppState(res.detectedPlatform, { installState: "installed", active: true });
        } else {
          setActivePlatform(null);
          setDiscoveredApps((prev) => prev.map((app) => (app.active ? { ...app, active: false } : app)));
        }
      }
      if (res.cards.length > 0) {
        setShowTargetedReview(false);
        mergeIncomingJobs(res.cards);
      } else if (!res.humanGate && res.detectedPlatform !== platform) {
        setErrorBanner(
          t(
            `当前画面为「${describePhoneScreenState(res.screenState ?? "other_app", t)}」，未检测到 ${getPlatformLabel(platform)} 职位列表，未采集任何数据。`,
            `Current screen is not ${getPlatformLabel(platform)} job list; 0 cards collected.`,
          ),
        );
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setErrorBanner(
        formatPhoneUseErrorMessage(
          err instanceof Error ? err.message : undefined,
          t,
          t("识别当前屏幕失败", "Failed to observe screen"),
        ),
      );
    } finally {
      if (mountedRef.current) setObserving(false);
    }
  }, [mergeIncomingJobs, platform, t, updatePlatformAppState]);

  const handleToggleAutoCollect = useCallback(async () => {
    if (activeReviewRequest.current || (!canStop && !validSalary)) return;
    setErrorBanner(null);
    setStartingOrStopping(true);
    setRoleMenuOpen(false);
    const identity = identityGenerationSnapshot();
    try {
      if (isRunning || session?.status === "paused_for_human") {
        const stopped = await stopPhoneCollection({ sessionId: session?.sessionId });
        if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
        syncSessionSnapshot(stopped);
      } else {
        setObserveGate(null);
        setActionGate(null);
        const trimmedKeyword = keyword.trim();
        const trimmedCity = city.trim();
        const started = await startPhoneCollect({
          platform,
          ...(engineStatus?.activeDeviceType ? { deviceType: engineStatus.activeDeviceType } : {}),
          keyword: trimmedKeyword || undefined,
          ...(preferredStack ? { preferredStack } : {}),
          city: trimmedCity || undefined,
          minMonthlyCny: parsedSalary,
          autoNavigate: true,
          maxJobs,
          openDetail,
          autoRun: true,
          ...(visionCloudConsent ? { visionConsent: true } : {}),
        });
        if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
        setImportedReceipt(null);
        trackPhoneCollection(started.sessionId);
        syncSessionSnapshot(started);
      }
    } catch (err: unknown) {
      if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
      setErrorBanner(
        formatPhoneUseErrorMessage(
          err instanceof Error ? err.message : undefined,
          t,
          t("采集控制请求失败", "Collection request failed"),
        ),
      );
    } finally {
      if (mountedRef.current && identity === identityGenerationSnapshot()) setStartingOrStopping(false);
    }
  }, [canStop, city, engineStatus?.activeDeviceType, isRunning, keyword, maxJobs, openDetail, parsedSalary, validSalary, platform, preferredStack, session?.sessionId, session?.status, syncSessionSnapshot, t, visionCloudConsent]);

  const handleStartAllAppsCollect = useCallback(async () => {
    if (activeReviewRequest.current || !validSalary || canStop || startingOrStopping || observing || discovering || launching) return;
    setErrorBanner(null);
    setStartingOrStopping(true);
    setRoleMenuOpen(false);
    const identity = identityGenerationSnapshot();
    try {
      setObserveGate(null);
      setActionGate(null);
      const trimmedKeyword = keyword.trim();
      const trimmedCity = city.trim();
      const orderedInstalled =
        installedPlatforms.length > 0
          ? installedPlatforms.includes(platform)
            ? [platform, ...installedPlatforms.filter((p) => p !== platform)]
            : installedPlatforms
          : undefined;
      const entryPlatform = orderedInstalled?.[0] ?? platform;
      const started = await startPhoneCollect({
        platform: entryPlatform,
        allApps: true,
        ...(orderedInstalled ? { platforms: orderedInstalled } : {}),
        ...(preferredStack ? { preferredStack } : {}),
        keyword: trimmedKeyword || undefined,
        city: trimmedCity || undefined,
        minMonthlyCny: parsedSalary,
        autoNavigate: true,
        maxJobs,
        openDetail,
        autoRun: true,
        ...(visionCloudConsent ? { visionConsent: true } : {}),
      });
      if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
      setImportedReceipt(null);
      trackPhoneCollection(started.sessionId);
      syncSessionSnapshot(started);
    } catch (err: unknown) {
      if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
      setErrorBanner(
        formatPhoneUseErrorMessage(
          err instanceof Error ? err.message : undefined,
          t,
          t("全 App 自动采集启动失败", "Failed to start all-app auto collection"),
        ),
      );
    } finally {
      if (mountedRef.current && identity === identityGenerationSnapshot()) setStartingOrStopping(false);
    }
  }, [
    city, parsedSalary, validSalary,
    discovering,
    installedPlatforms,
    preferredStack,
    canStop,
    keyword,
    launching,
    maxJobs,
    observing,
    openDetail,
    platform,
    startingOrStopping,
    syncSessionSnapshot,
    t,
    visionCloudConsent,
  ]);

  const activeHumanGate: PhoneHumanGate | null = useMemo(() => {
    if (session?.recoveryPending || (session?.status === "running" && session.pauseReason === "device_locked")) return null;
    if (session?.humanGate) return session.humanGate;
    if (session?.status === "paused_for_human") return null;
    return actionGate ?? observeGate;
  }, [actionGate, observeGate, session]);

  const handlePause = async () => {
    if (!activeSessionId || !isRunning || startingOrStopping) return;
    setStartingOrStopping(true);
    snapshotGeneration.current++;
    const current = () => mountedRef.current && statusIdentity === identityGenerationSnapshot()
      && currentSessionId.current === activeSessionId;
    try {
      const paused = await pausePhoneCollection({ sessionId: activeSessionId });
      if (current()) syncSessionSnapshot(paused);
    } catch (error) {
      if (current()) setErrorBanner(formatPhoneUseErrorMessage(error instanceof Error ? error.message : undefined, t));
    } finally {
      if (current()) setStartingOrStopping(false);
    }
  };

  const handleResumeAfterHumanGate = useCallback(async () => {
    if (activeReviewRequest.current) return;
    setErrorBanner(null);
    setResuming(true);
    const identity = identityGenerationSnapshot();
    try {
      if (session && (session.status === "paused_for_human" || session.status === "failed")) {
        const resumed = await resumePhoneCollection({ sessionId: session.sessionId });
        if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
        setObserveGate(null);
        setActionGate(null);
        trackPhoneCollection(resumed.sessionId);
        syncSessionSnapshot(resumed);
      } else {
        const res = await observePhoneScreen({ platform });
        if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
        setLastObserveStats({ elapsedMs: res.elapsedMs, cardCount: res.cards.length });
        setActionGate(null);
        setObserveGate(res.humanGate);
        if (res.screenState) setScreenState(res.screenState);
        if (res.detectedPlatform !== undefined) setDetectedPlatform(res.detectedPlatform);
        if (res.cards.length > 0) {
          setShowTargetedReview(false);
          mergeIncomingJobs(res.cards);
        }
        if (!res.humanGate && actionPhase === "paused_for_human") {
          setActionPhase("completed");
        }
      }
    } catch (err: unknown) {
      if (!mountedRef.current || identity !== identityGenerationSnapshot()) return;
      setErrorBanner(
        formatPhoneUseErrorMessage(
          err instanceof Error ? err.message : undefined,
          t,
          t("继续采集失败", "Failed to resume collection"),
        ),
      );
    } finally {
      if (mountedRef.current && identity === identityGenerationSnapshot()) setResuming(false);
    }
  }, [actionPhase, mergeIncomingJobs, platform, session, syncSessionSnapshot, t]);

  const eligibleJobs = useMemo(() => jobs.filter(canImportPhoneJob), [jobs]);
  const hasReviewedJobs = showTargetResults && Boolean(session?.reviewedJobs);
  const selectedJobs = useMemo(
    () => eligibleJobs.filter((job) => selectedIds.has(job.id)),
    [eligibleJobs, selectedIds],
  );

  const toggleJobSelected = useCallback((jobId: string) => {
    updateVisibleReview((prev) => {
      const next = new Set(prev.selectedIds);
      if (next.has(jobId)) next.delete(jobId);
      else if (prev.jobs.some((job) => job.id === jobId && canImportPhoneJob(job))) next.add(jobId);
      return { ...prev, selectedIds: next };
    });
  }, [updateVisibleReview]);

  const handleToggleSelectAll = useCallback(() => {
    updateVisibleReview((prev) => {
      const eligible = prev.jobs.filter(canImportPhoneJob);
      const allChecked = eligible.length > 0 && eligible.every((j) => prev.selectedIds.has(j.id));
      return {
        ...prev,
        selectedIds: allChecked ? new Set() : new Set(eligible.map((j) => j.id)),
      };
    });
  }, [updateVisibleReview]);

  const handleClearJobs = useCallback(() => {
    updateVisibleReview(() => ({ jobs: [], selectedIds: new Set() }));
    setImportedReceipt(null);
    setLastObserveStats(null);
    setExpandedInspector(false);
    setInspectedJobId(null);
    setControlsExpandedInInspector(false);
    setFilterQuery("");
    setCopiedJobId(null);
  }, [updateVisibleReview]);

  const handleUpdateCriteria = useCallback(async () => {
    if (!hasSalaryEdit || !validSalary || !salaryEdit || activeReviewRequest.current || importing || resuming || startingOrStopping) return;
    const { sessionId, expectedVersion } = salaryEdit;
    const identity = identityGenerationSnapshot();
    const isCurrent = () => mountedRef.current && identity === identityGenerationSnapshot() && currentSessionId.current === sessionId;
    activeReviewRequest.current = true;
    snapshotGeneration.current++;
    setChangingCriteria(true);
    setErrorBanner(null);
    try {
      const next = await updatePhoneCollectionCriteria({ sessionId, expectedVersion, minMonthlyCny: parsedSalary ?? null });
      if (isCurrent()) {
        syncSessionSnapshot(next);
        setSalaryEdit(null);
      }
    } catch (error) {
      if (!isCurrent()) return;
      setErrorBanner(formatPhoneUseErrorMessage(error instanceof Error ? error.message : undefined, t,
        t("条件更新失败，请核对当前版本。", "Check the current criteria and try again.")));
      const latest = await getPhoneCollectionStatus(sessionId).catch(() => null);
      if (isCurrent() && latest) syncSessionSnapshot(latest);
    } finally {
      if (mountedRef.current && identity === identityGenerationSnapshot()) {
        activeReviewRequest.current = false;
        setChangingCriteria(false);
      }
    }
  }, [hasSalaryEdit, validSalary, salaryEdit, importing, resuming, startingOrStopping, parsedSalary, syncSessionSnapshot, t]);

  const handleCorrectJob = useCallback(async (job: PhoneCollectedJob) => {
    if (!session?.reviewedJobs || !job.review || activeReviewRequest.current || importing || resuming || startingOrStopping) return;
    const sessionId = session.sessionId;
    const identity = identityGenerationSnapshot();
    activeReviewRequest.current = true;
    snapshotGeneration.current++;
    setReviewing(true);
    setErrorBanner(null);
    try {
      const next = await reviewPhoneCollectionJob({ sessionId, jobId: job.id, action: job.review.userExcluded ? "restore" : "exclude" });
      if (!mountedRef.current || identity !== identityGenerationSnapshot() || currentSessionId.current !== sessionId) return;
      syncSessionSnapshot(next);
      setInspectedJobId(job.id);
      setReviewFilter("all");
    } catch (err) {
      if (mountedRef.current && identity === identityGenerationSnapshot() && currentSessionId.current === sessionId) {
        setErrorBanner(formatPhoneUseErrorMessage(err instanceof Error ? err.message : undefined, t,
          t("未能更新此岗位的核验结果。", "Could not update this job's review.")));
      }
    } finally {
      if (mountedRef.current && identity === identityGenerationSnapshot()) {
        activeReviewRequest.current = false;
        setReviewing(false);
      }
    }
  }, [importing, resuming, session, startingOrStopping, syncSessionSnapshot, t]);

  const isInspectorExpanded = expandedInspector && jobs.length > 0;

  const filteredJobs = useMemo(
    () => {
      const pool = hasReviewedJobs && reviewFilter !== "all"
        ? jobs.filter((job) => job.review?.status === reviewFilter)
        : jobs;
      const ranked = showTargetResults && session?.preferredStack ? rankPhoneJobsForResume(pool, session.preferredStack) : pool;
      const ordered = hasReviewedJobs && reviewFilter === "all"
        ? [...ranked].sort((a, b) => reviewOrder[a.review?.status ?? "pending"] - reviewOrder[b.review?.status ?? "pending"])
        : ranked;
      return isInspectorExpanded && filterQuery.trim() ? ordered.filter((job) => matchesJobFilter(job, filterQuery)) : ordered;
    },
    [filterQuery, hasReviewedJobs, isInspectorExpanded, jobs, reviewFilter, session?.preferredStack, showTargetResults],
  );

  const activeInspectedJob = useMemo(() => {
    const pool = isInspectorExpanded ? filteredJobs : jobs;
    if (pool.length === 0) return null;
    if (inspectedJobId) {
      const found = pool.find((job) => job.id === inspectedJobId);
      if (found) return found;
    }
    return pool[0] ?? null;
  }, [filteredJobs, inspectedJobId, isInspectorExpanded, jobs]);

  const handleInspectJob = useCallback(
    (jobId: string) => {
      setInspectedJobId(jobId);
      if (!expandedInspector) {
        setExpandedInspector(true);
        setControlsExpandedInInspector(false);
      }
    },
    [expandedInspector],
  );

  const handleToggleInspector = useCallback(() => {
    if (isInspectorExpanded) {
      setExpandedInspector(false);
      setControlsExpandedInInspector(false);
      return;
    }
    if (filteredJobs.length === 0) return;
    setInspectedJobId((prev) => (prev && filteredJobs.some((job) => job.id === prev) ? prev : filteredJobs[0]!.id));
    setExpandedInspector(true);
    setControlsExpandedInInspector(false);
  }, [filteredJobs, isInspectorExpanded]);

  const handleCopyJobDetails = useCallback(
    async (job: PhoneCollectedJob) => {
      const text = buildJobCopyText(job, t);
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        }
      } catch {
        /* Clipboard write may be unavailable in restricted contexts */
      }
      if (!mountedRef.current) return;
      setCopiedJobId(job.id);
      if (copyResetTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(copyResetTimerRef.current);
      }
      if (typeof window !== "undefined") {
        copyResetTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) {
            setCopiedJobId((prev) => (prev === job.id ? null : prev));
          }
          copyResetTimerRef.current = null;
        }, 1800);
      }
    },
    [t],
  );

  const handleImportSelected = useCallback(async () => {
    if (selectedJobs.length === 0 || importing || activeReviewRequest.current || (showTargetResults && hasSalaryEdit)) return;
    const run = showTargetResults ? targetedReview : null;
    if (run && (run.sessionId !== session?.sessionId || run.criteriaVersion !== session.criteriaVersion)) return;
    const identity = identityGenerationSnapshot();
    const isCurrent = () => mountedRef.current && identity === identityGenerationSnapshot()
      && (!run || currentSessionId.current === run.sessionId);
    setErrorBanner(null);
    setImporting(true);
    try {
      const result = run?.criteriaVersion !== undefined
        ? await importReviewedPhoneSession(run.sessionId, run.criteriaVersion, selectedJobs.map(job => job.id))
        : await previewAndImportPhoneJobs(platform, selectedJobs);
      if (!isCurrent()) return;
      const { importedCount: count, skippedStaleCount: stale, conflictCount: conflicts, revision } = result;
      const skipped = stale + conflicts;
      setImportedReceipt(count ? { count, revision } : null);
      dispatchGlassToast({
        id: "phone-use-import-success",
        title: count ? t(`已入库 ${count} 条真实岗位`, `Imported ${count} verified jobs`)
          : t("本次没有新写入的岗位", "No jobs were written"),
        body: skipped ? t(`跳过 ${stale} 条旧记录，${conflicts} 条公司归属冲突。请核对岗位库。`,
          `Skipped ${stale} older records and ${conflicts} company conflicts. Review the job index.`)
          : count ? t(`已附带真机截屏哈希写入岗位索引（版本 r${revision}）。`,
            `Saved to job index with screenshot evidence hashes (r${revision}).`)
          : t("请核对已有岗位和采集时间。", "Check existing jobs and capture times."),
        badge: count && !skipped ? "✓ phone-use" : "phone-use",
        tone: count && !skipped ? "emerald" : "amber",
      });
    } catch (err: unknown) {
      if (!isCurrent()) return;
      const msg = formatPhoneUseErrorMessage(
        err instanceof Error ? err.message : undefined,
        t,
        t("导入岗位库失败", "Failed to import jobs"),
      );
      if (run && err instanceof Error && /criteria_version_conflict|collect_job_not_matched/.test(err.message)) {
        const latest = await getPhoneCollectionStatus(run.sessionId).catch(() => null);
        if (!isCurrent()) return;
        if (latest) syncSessionSnapshot(latest);
      }
      setErrorBanner(msg);
      dispatchGlassToast({
        id: "phone-use-import-error",
        title: t("导入岗位库失败", "Job Import Failed"),
        body: msg,
        tone: "rose",
      });
    } finally {
      if (mountedRef.current && identity === identityGenerationSnapshot()) setImporting(false);
    }
  }, [hasSalaryEdit, importing, platform, selectedJobs, session, showTargetResults, syncSessionSnapshot, targetedReview, t]);

  const screenChipLabel = useMemo(
    () => formatScreenChipLabel(screenState, detectedPlatform, activePlatform, t),
    [activePlatform, detectedPlatform, screenState, t],
  );

  const displayedPhase: PhoneCollectPhase | null = useMemo(() => {
    if (discovering) return "discovering";
    if (launching) return "launching_app";
    if (traceSource === "action" && actionPhase) return actionPhase;
    if (session) return inferPhaseFromSession(session);
    return actionPhase;
  }, [actionPhase, discovering, launching, session, traceSource]);

  const displayedTrace: PhoneActionTraceEntry[] = useMemo(() => {
    if (traceSource === "action" && actionTrace.length > 0) return actionTrace;
    if (session?.trace && session.trace.length > 0) return session.trace;
    return actionTrace;
  }, [actionTrace, session?.trace, traceSource]);

  const compactTraceMode = jobs.length > 0 && !discovering && !launching && !isRunning;

  const visibleTraceEntries = useMemo(
    () => (traceExpanded ? displayedTrace : compactTraceMode ? [] : displayedTrace.slice(-3)),
    [compactTraceMode, displayedTrace, traceExpanded],
  );

  const latestTraceEntry = displayedTrace.length > 0 ? displayedTrace[displayedTrace.length - 1] : null;

  const showTraceStrip = Boolean(
    discovering ||
      launching ||
      displayedTrace.length > 0 ||
      (displayedPhase && displayedPhase !== "idle"),
  );

  const showUpperControls = !isInspectorExpanded || controlsExpandedInInspector;

  const detailMetaItems = useMemo(() => {
    if (!activeInspectedJob) return [];
    const items: Array<{ label: string; value: string }> = [
      { label: t("公司名称", "Company"), value: activeInspectedJob.company },
    ];
    if (activeInspectedJob.locationText?.trim()) {
      items.push({ label: t("工作地点", "Location"), value: activeInspectedJob.locationText.trim() });
    }
    if (activeInspectedJob.experienceText?.trim()) {
      items.push({ label: t("经验要求", "Experience"), value: activeInspectedJob.experienceText.trim() });
    }
    if (activeInspectedJob.educationText?.trim()) {
      items.push({ label: t("学历要求", "Education"), value: activeInspectedJob.educationText.trim() });
    }
    if (activeInspectedJob.recruiterText?.trim()) {
      items.push({ label: t("招聘者信息", "Recruiter"), value: activeInspectedJob.recruiterText.trim() });
    }
    return items;
  }, [activeInspectedJob, t]);

  const detailTags = useMemo(() => {
    if (!activeInspectedJob) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of activeInspectedJob.tags) {
      const tag = raw.trim();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
    }
    return out;
  }, [activeInspectedJob]);

  const matchProgress = session?.reviewedJobs && t(
    `符合 ${session.jobs.length} / ${session.maxJobs}`,
    `Matched ${session.jobs.length} / ${session.maxJobs}`,
  );
  const endReason = session && collectionEndReason(session, t);
  const manualStats = !canStop && !showTargetResults ? lastObserveStats : null;
  const elapsedMs = manualStats ? manualStats.elapsedMs : session?.lastElapsedMs;

  if (!open) {
    const paused = session?.status === "paused_for_human";
    const pending = discovering || launching || observing || startingOrStopping || resuming;
    // The always-mounted Agent owns the task shortcut when present.
    if ((panel && session) || !backgroundTarget || !onReveal || (!session && !pending && jobs.length === 0 && !errorBanner)) return null;
    return createPortal(
      <div className="os-phone-background-task">
        <button type="button" onClick={onReveal}>
          {session?.status === "failed" ? t("手机查岗中断 · 查看原因", "Search interrupted · View reason")
            : paused
            ? t("手机采集 · 等待接管", "Phone collection · Needs attention")
            : isRunning || pending
              ? t("手机采集 · 后台运行中", "Phone collection · Running")
              : t("查看手机采集结果", "View phone collection results")}
          {session?.status !== "failed" && matchProgress && <span className="os-phone-background-progress">{matchProgress}</span>}
        </button>
        {(isRunning || paused) && (
          <button type="button" disabled={changingCriteria || reviewing || startingOrStopping || resuming} onClick={() => void handleToggleAutoCollect()}>
            {t("停止采集", "Stop collection")}
          </button>
        )}
      </div>,
      backgroundTarget,
    );
  }

  return (
    <aside
      className="os-phone-collector-wing os-phone-collector-drawer no-print"
      data-side={wingSide}
      data-expanded={isInspectorExpanded ? "true" : "false"}
      data-has-jobs={jobs.length > 0 ? "true" : undefined}
      aria-label={t("视觉岗位采集面板", "Visual Job Collector Panel")}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {/* 1. Header & App Discovery Strip */}
      <header className="os-phone-collector-header" data-compact={isInspectorExpanded && !controlsExpandedInInspector ? "true" : undefined}>
        <div
          className="os-phone-collector-title-row"
          data-draggable={onDragPointerDown ? "true" : undefined}
          onPointerDown={onDragPointerDown}
          onPointerMove={onDragPointerMove}
          onPointerUp={onDragPointerUp}
          onPointerCancel={onDragPointerUp}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement | null)?.closest("button")) return;
            onResetPosition?.();
          }}
        >
          <div className="os-phone-collector-title-wrap">
            <ScanSearch size={14} className="os-phone-collector-title-icon" aria-hidden="true" />
            <h3 className="os-phone-collector-title">
              {t("视觉岗位采集 · phone-use", "Visual Job Collector · phone-use")}
            </h3>
          </div>
          <button
            type="button"
            className="os-phone-collector-close"
            aria-label={t("关闭岗位采集面板", "Close job collector")}
            onClick={onClose}
          >
            <X size={12} />
          </button>
        </div>

        {showUpperControls && (
          <>
            <div className="os-phone-collector-chips">
              {engineStatus?.appleVisionAvailable && (
                <span className="os-phone-collector-chip">
                  <span className="os-phone-collector-chip-dot" aria-hidden="true" />
                  <span>Apple Vision</span>
                </span>
              )}
              {engineStatus?.opencvAvailable && (
                <span className="os-phone-collector-chip is-emerald">
                  <span className="os-phone-collector-chip-dot" aria-hidden="true" />
                  <span>{formatOpenCvLabel(engineStatus.opencvVersion)}</span>
                </span>
              )}
              {engineStatus?.visionModelAvailable && (
                <span
                  className="os-phone-collector-chip is-amber"
                  title={
                    engineStatus.visionModelName
                      ? t(
                          `多模态视觉模型已就绪（${engineStatus.visionModelName}）`,
                          `Multimodal Vision Model ready (${engineStatus.visionModelName})`,
                        )
                      : t("多模态视觉模型已就绪", "Multimodal Vision Model ready")
                  }
                >
                  <span className="os-phone-collector-chip-dot" aria-hidden="true" />
                  <span>
                    {engineStatus.visionModelName
                      ? `VLM · ${engineStatus.visionModelName.split(":")[0]}`
                      : "Vision VLM"}
                  </span>
                </span>
              )}
              {!engineStatus?.appleVisionAvailable && !engineStatus?.opencvAvailable && (
                <span className="os-phone-collector-chip is-muted">
                  <span>{t("本地只读视觉核验", "Local Read-Only OCR")}</span>
                </span>
              )}
              {screenChipLabel && (
                <span className="os-phone-collector-chip is-screen" title={t("当前手机屏幕状态", "Current phone screen")}>
                  <span>{session?.recoveryPending ? t("等待核对画面", "Awaiting screen check") : screenChipLabel}</span>
                </span>
              )}
            </div>

            <div className="os-phone-collector-discovery-strip">
              <span
                className="os-phone-collector-discovery-summary"
                data-state={
                  discoveredApps.length > 0 && installedCount === 0 && notInstalledCount === 0
                    ? "unconfirmed"
                    : undefined
                }
              >
                {discoveredApps.length === 0
                  ? t("未扫描 · 点击右侧扫描已装 App", "Not scanned · Scan installed apps")
                  : installedCount === 0 && notInstalledCount === 0
                    ? t(
                        "未能确认已装 App · 请解锁桌面后重试",
                        "Could not confirm apps · Retry on Home Screen",
                      )
                    : notInstalledCount > 0
                      ? t(
                          `已安装 ${installedCount}/${PHONE_PLATFORM_OPTIONS.length} · 未安装 ${notInstalledCount}`,
                          `Installed ${installedCount}/${PHONE_PLATFORM_OPTIONS.length} · Missing ${notInstalledCount}`,
                        )
                      : t(
                          `已发现 ${installedCount}/${PHONE_PLATFORM_OPTIONS.length} 个招聘 App`,
                          `Found ${installedCount}/${PHONE_PLATFORM_OPTIONS.length} job apps`,
                        )}
              </span>
              <button
                type="button"
                className="os-phone-collector-discover-btn"
                aria-label={t("扫描手机 App", "Scan phone apps")}
                disabled={discovering || canStop || launching}
                onClick={() => void handleDiscoverApps()}
              >
                {discovering ? <Loader2 size={11} className="is-spinning" /> : <Radar size={11} />}
                <span>{discovering ? t("扫描中…", "Scanning…") : t("扫描手机 App", "Scan Apps")}</span>
              </button>
            </div>
          </>
        )}
      </header>

      {/* 2 & 3. 5-Platform Tabs with Discovery Badges + Autonomous Controls (or 1-line summary bar when inspector expanded) */}
      {!showUpperControls ? (
        <div className="os-phone-collector-collapsed-bar">
          <span className="os-phone-collector-collapsed-summary">
            {isRunning && <Loader2 size={11} className="is-spinning" aria-hidden="true" />}
            <span>
              {hasReviewedJobs
                ? [session?.keyword, session?.city, matchProgress].filter(Boolean).join(" · ")
                : t(
                `控制栏已收起 · 共采集 ${jobs.length} 条岗位`,
                `Controls collapsed · ${jobs.length} jobs collected`,
              )}
            </span>
          </span>
          <button
            type="button"
            className="os-phone-collector-collapsed-toggle"
            onClick={() => setControlsExpandedInInspector(true)}
          >
            <SlidersHorizontal size={11} aria-hidden="true" />
            <span>{t("显示采集控制", "Show Controls")}</span>
          </button>
        </div>
      ) : (
        <div className="os-phone-collector-controls">
          {isInspectorExpanded && (
            <div className="os-phone-collector-controls-collapse-row">
              <span className="os-phone-collector-opt-label">
                {t("采集控制栏", "Capture Controls")}
              </span>
              <button
                type="button"
                className="os-phone-collector-collapsed-toggle"
                onClick={() => setControlsExpandedInInspector(false)}
              >
                <ChevronUp size={11} aria-hidden="true" />
                <span>{t("收起采集控制", "Hide Controls")}</span>
              </button>
            </div>
          )}

          <div
            className="os-phone-collector-platforms"
            role="tablist"
            aria-label={t("招聘平台选择", "Select recruitment platform")}
          >
            {PHONE_PLATFORM_OPTIONS.map((opt) => {
              const appInfo = discoveredByPlatform.get(opt.id);
              const installState: PhoneAppInstallState = appInfo?.installState ?? "unknown";
              const isActiveApp = Boolean(appInfo?.active || activePlatform === opt.id);
              const badgeText = isActiveApp
                ? t("运行中", "Live")
                : installState === "not_installed"
                  ? t("未安装", "Missing")
                  : null;

              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  className="os-phone-collector-plat-btn"
                  aria-label={opt.label}
                  aria-selected={platform === opt.id}
                  data-install-state={installState}
                  data-active-app={isActiveApp ? "true" : "false"}
                  disabled={canStop}
                  onClick={() => handleSelectPlatform(opt.id)}
                >
                  <span className="os-phone-collector-plat-top">
                    {(isActiveApp || installState === "installed") && (
                      <span
                        className={`os-phone-collector-plat-dot ${isActiveApp ? "is-active" : "is-installed"}`}
                        aria-hidden="true"
                      />
                    )}
                    <span className="os-phone-collector-plat-name">{opt.label}</span>
                  </span>
                  {badgeText && (
                    <span
                      className={`os-phone-collector-plat-badge ${isActiveApp ? "is-active" : "is-missing"}`}
                    >
                      {badgeText}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Autonomous Goal Inputs: Smart Role Keyword + City Dropdown */}
          <div className="os-phone-collector-goal-row">
            <div ref={keywordWrapRef} className="os-phone-collector-keyword-wrap">
              <input
                type="text"
                role="combobox"
                aria-expanded={roleMenuOpen}
                aria-autocomplete="list"
                aria-controls={roleMenuOpen ? roleListboxId : undefined}
                className="os-phone-collector-input os-phone-collector-keyword-input"
                aria-label={t("目标岗位关键词", "Target job keyword")}
                placeholder={t("输入或选择标准岗位，如全栈 / AI Agent", "Pick or type job title, e.g. AI Agent")}
                value={keyword}
                disabled={canStop}
                onFocus={() => {
                  if (!canStop) {
                    setRoleMenuOpen(true);
                    setHighlightedRoleIdx(-1);
                  }
                }}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setRoleMenuOpen(true);
                  setHighlightedRoleIdx(-1);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setRoleMenuOpen(true);
                    setHighlightedRoleIdx((prev) =>
                      roleMatch.suggestions.length > 0 ? (prev + 1) % roleMatch.suggestions.length : -1,
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setRoleMenuOpen(true);
                    setHighlightedRoleIdx((prev) =>
                      roleMatch.suggestions.length > 0
                        ? (prev - 1 + roleMatch.suggestions.length) % roleMatch.suggestions.length
                        : -1,
                    );
                  } else if (e.key === "Enter" && roleMenuOpen && highlightedRoleIdx >= 0) {
                    const chosen = roleMatch.suggestions[highlightedRoleIdx];
                    if (chosen) {
                      e.preventDefault();
                      setKeyword(chosen.value);
                      setRoleMenuOpen(false);
                      setHighlightedRoleIdx(-1);
                    }
                  } else if (e.key === "Escape" && roleMenuOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    setRoleMenuOpen(false);
                  }
                }}
                onBlur={() => {
                  setRoleMenuOpen(false);
                }}
              />

              {roleMenuOpen && !canStop && (
                <div
                  id={roleListboxId}
                  role="listbox"
                  aria-label={t("标准岗位智能建议", "Standard role suggestions")}
                  className="os-phone-collector-role-suggest"
                >
                  {roleMatch.validationHintZh && (
                    <div className="os-phone-collector-role-hint" role="note">
                      <AlertTriangle size={11} aria-hidden="true" />
                      <span>{t(roleMatch.validationHintZh, roleMatch.validationHintEn ?? roleMatch.validationHintZh)}</span>
                    </div>
                  )}
                  {roleMatch.suggestions.map((item, idx) => {
                    const active = idx === highlightedRoleIdx;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        role="option"
                        aria-selected={keyword.trim() === item.value || active}
                        className={`os-phone-collector-role-option ${active ? "is-highlighted" : ""}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setKeyword(item.value);
                          setRoleMenuOpen(false);
                          setHighlightedRoleIdx(-1);
                        }}
                      >
                        <span className="os-phone-collector-role-name">{item.value}</span>
                        <span className={`os-phone-collector-role-badge ${item.fromResume ? "is-resume" : ""}`}>
                          {t(item.categoryZh, item.categoryEn)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <SelectMenu
              className="os-phone-collector-city-wrap"
              triggerClassName="os-phone-collector-city-select"
              ariaLabel={t("目标城市", "Target city")}
              value={city}
              options={cityOptions}
              disabled={canStop}
              onChange={setCity}
              align="right"
              fullWidth
            />
          </div>

          <div className="os-phone-monthly-salary">
            <label>
              {t("公布月薪下限（元/月）", "Published monthly minimum (CNY)")}
              <input type="text" inputMode="numeric" placeholder={t("不限", "Any")} value={salaryDraft}
                aria-invalid={!validSalary} disabled={changingCriteria || startingOrStopping || (canStop && !editingRun)}
                onChange={(event) => editingRun
                  ? setSalaryEdit({ sessionId: session.sessionId, expectedVersion: salaryEdit?.expectedVersion ?? session.criteriaVersion!, raw: event.target.value })
                  : setNewSalary(event.target.value)} />
            </label>
            {editingRun && hasSalaryEdit && <button type="button" className="os-phone-collector-text-btn"
              disabled={!validSalary || changingCriteria || reviewing || importing || resuming || startingOrStopping}
              onClick={() => void handleUpdateCriteria()}>{changingCriteria ? t("重算中…", "Rechecking…") : t("更新本轮条件", "Apply to this run")}</button>}
            {!validSalary && <small role="alert">{t("请输入大于零的整数，或留空。", "Enter a positive integer or leave blank.")}</small>}
          </div>
          {!canStop && <PhoneSearchPreferenceControl city={city} minMonthlyCny={validSalary ? parsedSalary : undefined}
            disabled={startingOrStopping || !validSalary} onApply={(value) => {
              setCity(value.city);
              setNewSalary(String(value.minMonthlyCny ?? ""));
            }} />}
          {!canStop && <PhoneResumeStackControl stack={resumeStack} keyword={keyword} enabled={Boolean(preferredStack)}
            disabled={canStop} onToggle={(enabled) => setSelectedEvidence(enabled ? evidenceKey : null)} />}

          {/* Action Bar */}
          <div className="os-phone-collector-action-stack">
            <div className="os-phone-collector-action-row">
              <button
                type="button"
                className="os-phone-collector-btn"
                aria-label={t("启动当前平台 App", "Launch current platform app")}
                disabled={launching || discovering || canStop}
                onClick={() => void handleLaunchApp()}
              >
                {launching ? <Loader2 size={12} className="is-spinning" /> : <ExternalLink size={12} />}
                <span>{launching ? t("启动中…", "Launching…") : t("启动 App", "Launch App")}</span>
              </button>

              <button
                type="button"
                className="os-phone-collector-btn"
                disabled={observing || canStop}
                onClick={() => void handleObserveCurrentScreen()}
              >
                {observing ? <Loader2 size={12} className="is-spinning" /> : <ScanSearch size={12} />}
                <span>{t("识别当前屏", "Scan Screen")}</span>
              </button>
            </div>

            <div className="os-phone-collector-cta-row" data-running={isRunning ? "true" : undefined}>
              <button
                type="button"
                className={`os-phone-collector-btn os-phone-collector-primary-cta ${canStop ? "is-stop" : "is-primary"}`}
                disabled={(!canStop && !validSalary) || changingCriteria || reviewing || startingOrStopping || resuming || observing || discovering || launching}
                onClick={() => void handleToggleAutoCollect()}
              >
                {startingOrStopping ? (
                  <Loader2 size={12} className="is-spinning" />
                ) : canStop ? (
                  <Square size={11} />
                ) : (
                  <Play size={11.5} />
                )}
                <span>{canStop ? t("停止采集", "Stop Collect") : t("全自动采集", "Auto Collect")}</span>
              </button>

              {isRunning && (
                <button type="button" className="os-phone-collector-btn"
                  disabled={changingCriteria || reviewing || resuming || startingOrStopping}
                  onClick={() => void handlePause()}>{t("暂停查岗", "Pause")}</button>
              )}
              {!canStop && (
                <button
                  type="button"
                  className="os-phone-collector-btn os-phone-collector-all-apps-cta"
                  aria-label={t("全 App 自动采集", "Auto collect all installed apps")}
                  disabled={!validSalary || changingCriteria || reviewing || startingOrStopping || observing || discovering || launching}
                  onClick={() => void handleStartAllAppsCollect()}
                >
                  <Layers size={11.5} />
                  <span>
                    {installedPlatforms.length > 0
                      ? t(`全 App 自动采集 (${installedPlatforms.length})`, `All Apps (${installedPlatforms.length})`)
                      : t("全 App 自动采集", "All Apps Collect")}
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="os-phone-collector-options" style={{ flexWrap: "wrap" }}>
            <div className="os-phone-collector-target-group" role="group" aria-label={t("目标采集岗位数", "Target job count")}>
              <span className="os-phone-collector-opt-label">{t("本轮上限", "Run limit")}</span>
              <div className="os-phone-collector-count-pills">
                {TARGET_COUNTS.map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    className="os-phone-collector-count-btn"
                    aria-pressed={maxJobs === cnt}
                    disabled={canStop}
                    onClick={() => setMaxJobs(cnt)}
                  >
                    {cnt}
                  </button>
                ))}
              </div>
            </div>

            <label className="os-phone-collector-detail-toggle">
              <input
                type="checkbox"
                checked={openDetail}
                disabled={canStop}
                onChange={(e) => setOpenDetail(e.target.checked)}
              />
              <span>{t("采集详情摘录", "Capture JD excerpts")}</span>
            </label>

            <label className="os-phone-collector-detail-toggle">
              <input
                type="checkbox"
                checked={visionCloudConsent}
                disabled={canStop}
                onChange={(e) => {
                  const next = e.target.checked;
                  setVisionCloudConsent(next);
                  if (next) privateStorage.setItem(PHONE_USE_VISION_CLOUD_CONSENT_KEY, "true");
                  else privateStorage.removeItem(PHONE_USE_VISION_CLOUD_CONSENT_KEY);
                }}
              />
              <span>{t("允许云端视觉模型", "Cloud Vision VLM")}</span>
            </label>
          </div>

          {maxJobs > 40 && !canStop && (
            <span className="os-phone-collector-opt-label" role="note">
              {t(`单个应用按关键词搜索最多翻页 ${maxJobs} 次，翻过 30 次后仅在近期仍有新增匹配时继续。其他模式每个应用最多 12 次。`,
                `Up to ${maxJobs} scrolls for a keyword in one app. After 30, only recent new matches extend the search. Other modes allow up to 12 per app.`)}
            </span>
          )}

          {(session || manualStats) && (
            <div className="os-phone-collector-telemetry" data-running={isRunning ? "true" : undefined} role="status">
              {session && !manualStats ? (
                <span>
                  {(session.keyword || session.city) && (
                    <span className="os-phone-collector-run-goal">
                      {[session.keyword, session.city].filter(Boolean).join(" · ")}
                    </span>
                  )}
                  {session.allApps && session.targetPlatforms && session.targetPlatforms.length > 0 &&
                    t(`全 App (${(session.currentPlatformIndex ?? 0) + 1}/${session.targetPlatforms.length} · ${getPlatformLabel(session.platform)}) · `,
                      `All Apps (${(session.currentPlatformIndex ?? 0) + 1}/${session.targetPlatforms.length} · ${getPlatformLabel(session.platform)}) · `)}
                  {matchProgress ?? t(`已采集 ${session.jobs.length} / ${session.maxJobs} 岗`, `Collected ${session.jobs.length} / ${session.maxJobs}`)}
                  {session.adaptiveScrollLimit
                    ? t(` · 已翻 ${session.scrollCount} 次，最多 ${session.adaptiveScrollLimit} 次`,
                      ` · ${session.scrollCount} of up to ${session.adaptiveScrollLimit} scrolls`)
                    : t(` · 第 ${session.screenNumber} 屏`, ` · Screen ${session.screenNumber}`)}
                  {endReason && <strong> · {endReason}</strong>}
                  {session.preferredStack && <span className="os-phone-collector-run-goal">
                    {t("简历偏好", "Résumé preference")} · {session.preferredStack.backend} + {session.preferredStack.frontend}
                  </span>}
                </span>
              ) : (
                <span>
                  {t(
                    `本屏检出 ${manualStats!.cardCount} 个岗位卡片`,
                    `Detected ${manualStats!.cardCount} job cards`,
                  )}
                </span>
              )}
              {elapsedMs !== undefined && (
                <span className="os-phone-collector-latency">
                  {`${elapsedMs}ms`}
                </span>
              )}
            </div>
          )}

          {/* Live Autonomous Phase & Execution Trace Strip */}
          {showTraceStrip && displayedPhase && (
            <div
              className="os-phone-collector-trace-strip"
              data-compact={compactTraceMode && !traceExpanded ? "true" : undefined}
              aria-live="polite"
            >
              <div className="os-phone-collector-trace-head">
                <span className="os-phone-collector-phase-pill" data-phase={displayedPhase}>
                  {(discovering || launching || isRunning) && (
                    <Loader2 size={10} className="is-spinning" aria-hidden="true" />
                  )}
                  <span>{describePhoneCollectPhase(displayedPhase, t)}</span>
                </span>
                {compactTraceMode && !traceExpanded && latestTraceEntry ? (
                  <span className="os-phone-collector-trace-inline" title={latestTraceEntry.detail}>
                    {latestTraceEntry.detail}
                  </span>
                ) : displayedPhase === "error" && visibleTraceEntries.length === 0 && errorBanner ? (
                  <span className="os-phone-collector-trace-inline is-error" title={errorBanner}>
                    {errorBanner}
                  </span>
                ) : null}
                {compactTraceMode && !traceExpanded && displayedTrace.length > 0 ? (
                  <button
                    type="button"
                    className="os-phone-collector-trace-toggle"
                    onClick={() => setTraceExpanded(true)}
                  >
                    <span>{t("展开步骤", "Expand Steps")}</span>
                    <ChevronDown size={10} />
                  </button>
                ) : (compactTraceMode && traceExpanded && displayedTrace.length > 0) || displayedTrace.length > 3 ? (
                  <button
                    type="button"
                    className="os-phone-collector-trace-toggle"
                    onClick={() => setTraceExpanded((prev) => !prev)}
                  >
                    <span>
                      {traceExpanded
                        ? t("收起步骤", "Collapse")
                        : t(`全部 (${displayedTrace.length})`, `All (${displayedTrace.length})`)}
                    </span>
                    {traceExpanded ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                  </button>
                ) : null}
              </div>

              {visibleTraceEntries.length > 0 ? (
                <ul className="os-phone-collector-trace-list">
                  {visibleTraceEntries.map((entry, idx) => (
                    <li
                      key={`${entry.at}-${entry.action}-${idx}`}
                      className="os-phone-collector-trace-item"
                      data-ok={entry.ok ? "true" : "false"}
                    >
                      <span className="os-phone-collector-trace-dot" aria-hidden="true" />
                      <span className="os-phone-collector-trace-detail" title={entry.detail}>
                        {entry.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : discovering || launching || isRunning ? (
                <div className="os-phone-collector-trace-pending">
                  {discovering
                    ? t("正在探测手机中安装的招聘 App…", "Detecting installed recruitment apps…")
                    : launching
                      ? t(`正在启动 ${getPlatformLabel(platform)}…`, `Launching ${getPlatformLabel(platform)}…`)
                      : t("正在准备自主导航…", "Preparing autonomous navigation…")}
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}

      {session?.status === "running" && session.pauseReason === "device_locked" && (
        <div className="os-phone-collector-gate" role="status">
          {t("等待 iPhone 锁屏，连接恢复后将自动继续", "Waiting for iPhone lock. Search will resume when reconnected.")}
        </div>
      )}
      {session && (session.recoveryPending || (session.status === "paused_for_human" && !activeHumanGate)) && <div className="os-phone-collector-gate" role="status">
        <strong>{session.recoveryPending ? t("已恢复采集记录", "Collection checkpoint restored") : t("查岗已暂停", "Search paused")}</strong>
        <p>{session.pauseMessage || t("继续前将重新核对当前设备和手机画面。", "The phone and current screen will be checked before continuing.")}</p>
        <button type="button" className="os-phone-collector-gate-resume" disabled={resuming || changingCriteria || reviewing || startingOrStopping}
          onClick={() => void handleResumeAfterHumanGate()}>{t("核对画面并继续", "Verify screen and resume")}</button>
      </div>}

      {/* 4. Mandatory HITL Human-Gate Alert Banner */}
      {activeHumanGate && (
        <div className="os-phone-collector-gate" role="alert">
          <div className="os-phone-collector-gate-head">
            <AlertTriangle size={13} aria-hidden="true" />
            <span>
              {t("需人工介入：", "Human Check: ")}
              {describeHumanGateReason(activeHumanGate.reason, t)}
            </span>
          </div>
          {activeHumanGate.matchedText && (
            <p className="os-phone-collector-gate-clue">{activeHumanGate.matchedText}</p>
          )}
          <p className="os-phone-collector-gate-desc">
            {activeHumanGate.reason === "device_locked"
              ? t(
                  "请锁定物理 iPhone 并在镜像窗口点击「连接」后重新扫描或继续采集",
                  "Lock your physical iPhone, click Connect in the mirror window, then re-scan or resume.",
                )
              : t(
                  "请在右侧手机镜像内手动完成，绝不自动绕过验证码",
                  "Complete manually inside the phone mirror on the right. Verification is never bypassed automatically.",
                )}
          </p>
          <button
            type="button"
            className="os-phone-collector-gate-resume"
            disabled={resuming || changingCriteria || reviewing}
            onClick={() => void handleResumeAfterHumanGate()}
          >
            {resuming ? <Loader2 size={12} className="is-spinning" /> : <CheckCircle2 size={12} />}
            <span>{t("我已完成，继续采集", "Done, Resume Collection")}</span>
          </button>
        </div>
      )}

      {/* 5. Reviewable Job Cards List / Master-Detail Job Inspector */}
      <div ref={reviewRegion} tabIndex={-1} role="region" aria-label={t("本轮查岗结果", "Current phone search results")}
        className="os-phone-collector-body" data-expanded={isInspectorExpanded ? "true" : "false"}>
        {session && showTargetResults && <PhoneCollectionMemory session={session} changes={reviewChanges} />}
        {errorBanner && (
          <div className="os-phone-collector-error" role="alert">
            {errorBanner}
            {session?.status === "failed" && <button type="button" className="os-phone-collector-gate-resume"
              disabled={resuming || changingCriteria || reviewing || startingOrStopping}
              onClick={() => void handleResumeAfterHumanGate()}>{t("重试本轮", "Retry this search")}</button>}
          </div>
        )}

        {targetedReview && jobListState.jobs.length > 0 && !canStop && (
          <div className="os-phone-review-filters" role="group" aria-label={t("结果来源", "Result source")}>
            <button type="button" aria-pressed={showTargetResults} onClick={() => setShowTargetedReview(true)}>
              {t("本轮采集", "Collection results")}
            </button>
            <button type="button" aria-pressed={!showTargetResults} onClick={() => setShowTargetedReview(false)}>
              {t("手动识屏", "Manual captures")}
            </button>
          </div>
        )}
        {hasReviewedJobs && (
          <PhoneJobReviewFilter jobs={jobs} value={reviewFilter} onChange={setReviewFilter} />
        )}

        {jobs.length > 0 ? (
          <>
            <div className="os-phone-collector-list-bar">
              <span>
                {t(
                  `已勾选 ${selectedJobs.length} / ${eligibleJobs.length} 岗`,
                  `Selected ${selectedJobs.length} / ${eligibleJobs.length}`,
                )}
              </span>
              <div className="os-phone-collector-list-actions">
                <button
                  type="button"
                  className={`os-phone-collector-expand-btn ${isInspectorExpanded ? "is-active" : ""}`}
                  aria-label={
                    isInspectorExpanded
                      ? t("收起岗位详情", "Collapse job details")
                      : t("展开查看岗位详情", "Expand job inspector")
                  }
                  aria-expanded={isInspectorExpanded}
                  disabled={!isInspectorExpanded && !filteredJobs.length}
                  onClick={handleToggleInspector}
                >
                  {isInspectorExpanded ? (
                    <Minimize2 size={11} aria-hidden="true" />
                  ) : (
                    <Maximize2 size={11} aria-hidden="true" />
                  )}
                  <span>{isInspectorExpanded ? t("收起详情", "Collapse") : t("展开查看", "Inspect")}</span>
                </button>
                <button type="button" className="os-phone-collector-text-btn" disabled={!eligibleJobs.length} onClick={handleToggleSelectAll}>
                  {selectedJobs.length === eligibleJobs.length && eligibleJobs.length > 0 ? t("取消全选", "Clear All") : t("全选", "Select All")}
                </button>
                {!hasReviewedJobs && (
                  <button type="button" className="os-phone-collector-text-btn is-muted" onClick={handleClearJobs}>
                    {t("清空", "Reset")}
                  </button>
                )}
              </div>
            </div>

            {isInspectorExpanded ? (
              <div className="os-phone-collector-inspector-split">
                {/* Left Column: Search Filter + Spacious Master Job List */}
                <div className="os-phone-collector-master-col">
                  <div className="os-phone-collector-filter-wrap">
                    <Search size={12} className="os-phone-collector-filter-icon" aria-hidden="true" />
                    <input
                      type="search"
                      className="os-phone-collector-input os-phone-collector-filter-input"
                      aria-label={t("筛选已采集岗位", "Filter collected jobs")}
                      placeholder={t("筛选职位 / 公司 / 地点", "Filter title / company / location")}
                      value={filterQuery}
                      onChange={(e) => setFilterQuery(e.target.value)}
                    />
                    {filterQuery && (
                      <button
                        type="button"
                        className="os-phone-collector-filter-clear"
                        aria-label={t("清除筛选", "Clear filter")}
                        onClick={() => setFilterQuery("")}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>

                  {filteredJobs.length > 0 ? (
                    <ul className="os-phone-collector-cards os-phone-collector-master-list">
                      {filteredJobs.map((job) => {
                        const checked = selectedIds.has(job.id);
                        const isInspected = activeInspectedJob?.id === job.id;
                        return (
                          <li
                            key={job.id}
                            className="os-phone-collector-card is-master"
                            data-selected={checked ? "true" : undefined}
                            data-inspected={isInspected ? "true" : undefined}
                          >
                            <div className="os-phone-collector-card-check">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!canImportPhoneJob(job)}
                                aria-label={`${job.title} - ${job.company}`}
                                onChange={() => toggleJobSelected(job.id)}
                              />
                            </div>
                            <div
                              className="os-phone-collector-card-main"
                              role="button"
                              tabIndex={0}
                              aria-pressed={isInspected}
                              onClick={() => handleInspectJob(job.id)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  handleInspectJob(job.id);
                                }
                              }}
                            >
                              <div className="os-phone-collector-card-top">
                                <span className="os-phone-collector-job-title">{job.title}</span>
                                {job.salaryText && (
                                  <span className="os-phone-collector-salary">{job.salaryText}</span>
                                )}
                              </div>
                              {job.review && <PhoneJobReviewBadge status={job.review.status} />}
                              <div className="os-phone-collector-company-row">
                                <span className="os-phone-collector-company">{job.company}</span>
                                {job.locationText && (
                                  <span className="os-phone-collector-location">{job.locationText}</span>
                                )}
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="os-phone-collector-filter-empty">
                      <span>
                        {filterQuery.trim()
                          ? t(`未找到匹配「${filterQuery.trim()}」的岗位`, `No jobs match “${filterQuery.trim()}”`)
                          : t("当前筛选下没有岗位", "No jobs for these filters")}
                      </span>
                      <button
                        type="button"
                        className="os-phone-collector-text-btn"
                        onClick={() => { setFilterQuery(""); setReviewFilter("all"); }}
                      >
                        {t("清除筛选", "Clear filter")}
                      </button>
                    </div>
                  )}
                </div>

                {/* Right Column: Full Untruncated Job Detail Reader */}
                <section
                  className="os-phone-collector-detail-col"
                  aria-label={t("岗位完整详情", "Job Full Details")}
                >
                  {activeInspectedJob ? (
                    <div className="os-phone-collector-detail-content">
                      <div className="os-phone-collector-detail-header">
                        <div className="os-phone-collector-detail-top-bar">
                          <div className="os-phone-collector-detail-badges">
                            <span className="os-phone-collector-platform-chip">
                              {getPlatformLabel(activeInspectedJob.platform)}
                            </span>
                            <span
                              className="os-phone-collector-jd-pill"
                              data-full={activeInspectedJob.jdText?.trim() ? "true" : undefined}
                            >
                              {activeInspectedJob.jdText?.trim()
                                ? t("详情摘录", "JD excerpt")
                                : t("列表摘要", "Card Excerpt")}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="os-phone-collector-copy-btn"
                            aria-label={t("复制岗位详情", "Copy job details")}
                            data-copied={copiedJobId === activeInspectedJob.id ? "true" : undefined}
                            onClick={() => void handleCopyJobDetails(activeInspectedJob)}
                          >
                            {copiedJobId === activeInspectedJob.id ? (
                              <Check size={11} aria-hidden="true" />
                            ) : (
                              <Copy size={11} aria-hidden="true" />
                            )}
                            <span>
                              {copiedJobId === activeInspectedJob.id
                                ? t("已复制", "Copied")
                                : t("复制详情", "Copy")}
                            </span>
                          </button>
                        </div>

                        <h4 className="os-phone-collector-detail-title">{activeInspectedJob.title}</h4>

                        {activeInspectedJob.salaryText && (
                          <div className="os-phone-collector-detail-salary-row">
                            <span className="os-phone-collector-detail-salary">
                              {activeInspectedJob.salaryText}
                            </span>
                          </div>
                        )}
                      </div>

                      <PhoneJobReviewEvidence job={activeInspectedJob} canCorrect={hasReviewedJobs}
                        busy={changingCriteria || reviewing || importing || resuming || startingOrStopping}
                        onCorrect={() => void handleCorrectJob(activeInspectedJob)} />

                      {detailMetaItems.length > 0 && (
                        <dl className="os-phone-collector-detail-meta-grid">
                          {detailMetaItems.map((item) => (
                            <div key={item.label} className="os-phone-collector-detail-meta-item">
                              <dt className="os-phone-collector-detail-meta-label">{item.label}</dt>
                              <dd className="os-phone-collector-detail-meta-value">{item.value}</dd>
                            </div>
                          ))}
                        </dl>
                      )}

                      {detailTags.length > 0 && (
                        <div className="os-phone-collector-detail-section">
                          <div className="os-phone-collector-detail-section-title">
                            {t("全部标签", "Tags")}
                          </div>
                          <div className="os-phone-collector-detail-tags">
                            {detailTags.map((tag, idx) => (
                              <span key={`${activeInspectedJob.id}-dtag-${idx}`} className="os-phone-collector-detail-tag">
                                {tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {activeInspectedJob.jdText?.trim() && (
                        <div className="os-phone-collector-detail-section">
                          <div className="os-phone-collector-detail-section-title">
                            {t("详情摘录", "JD excerpt")}
                          </div>
                          <div className="os-phone-collector-detail-text is-jd">
                            {activeInspectedJob.jdText.trim()}
                          </div>
                        </div>
                      )}

                      {activeInspectedJob.cardText?.trim() && (
                        <div className="os-phone-collector-detail-section">
                          <div className="os-phone-collector-detail-section-title">
                            {t("原始卡片识别摘要", "Captured Card Summary")}
                          </div>
                          <div className="os-phone-collector-detail-text is-card">
                            {activeInspectedJob.cardText.trim()}
                          </div>
                        </div>
                      )}

                      <div className="os-phone-collector-detail-evidence">
                        <div className="os-phone-collector-detail-evidence-meta">
                          <span>
                            {t("采集时间", "Captured")}: {formatCapturedAt(activeInspectedJob.capturedAt)}
                          </span>
                          <span
                            className="os-phone-collector-hash"
                            title={activeInspectedJob.screenshotHash}
                          >
                            {t("真机截屏指纹", "Screenshot Hash")} #
                            {(activeInspectedJob.screenshotHash || "").slice(0, 12)}
                          </span>
                        </div>
                        <label className="os-phone-collector-detail-check">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(activeInspectedJob.id)}
                            disabled={!canImportPhoneJob(activeInspectedJob)}
                            onChange={() => toggleJobSelected(activeInspectedJob.id)}
                          />
                          <span>{t("勾选此岗位导入", "Include in import")}</span>
                        </label>
                      </div>
                    </div>
                  ) : (
                    <div className="os-phone-collector-detail-empty">
                      <span>{t("暂无可查看的匹配岗位", "No matching job selected")}</span>
                    </div>
                  )}
                </section>
              </div>
            ) : (
              <ul className="os-phone-collector-cards">
                {filteredJobs.length === 0 && <li className="os-phone-collector-filter-empty">{t("当前筛选下没有岗位", "No jobs for these filters")}</li>}
                {filteredJobs.map((job) => {
                  const checked = selectedIds.has(job.id);
                  const hasDetailExcerpt = Boolean(job.jdText?.trim());
                  const shortHash = `#${(job.screenshotHash || "").slice(0, 8)}`;
                  const displayTags = [
                    ...(job.experienceText && !job.tags.includes(job.experienceText) ? [job.experienceText] : []),
                    ...(job.educationText && !job.tags.includes(job.educationText) ? [job.educationText] : []),
                    ...job.tags,
                  ].slice(0, 4);

                  return (
                    <li
                      key={job.id}
                      className="os-phone-collector-card"
                      data-selected={checked ? "true" : undefined}
                      data-inspected={inspectedJobId === job.id ? "true" : undefined}
                    >
                      <div className="os-phone-collector-card-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!canImportPhoneJob(job)}
                          aria-label={`${job.title} - ${job.company}`}
                          onChange={() => toggleJobSelected(job.id)}
                        />
                      </div>
                      <div
                        className="os-phone-collector-card-main"
                        role="button"
                        tabIndex={0}
                        onClick={() => handleInspectJob(job.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            handleInspectJob(job.id);
                          }
                        }}
                      >
                        <div className="os-phone-collector-card-top">
                          <span className="os-phone-collector-job-title">{job.title}</span>
                          {job.salaryText && (
                            <span className="os-phone-collector-salary">{job.salaryText}</span>
                          )}
                        </div>

                        <div className="os-phone-collector-company-row">
                          <span className="os-phone-collector-company">{job.company}</span>
                          {job.locationText && (
                            <span className="os-phone-collector-location">{job.locationText}</span>
                          )}
                        </div>

                        {displayTags.length > 0 && (
                          <div className="os-phone-collector-tags">
                            {displayTags.map((tag, idx) => (
                              <span key={`${job.id}-tag-${idx}`} className="os-phone-collector-tag">
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="os-phone-collector-card-meta">
                          {job.review && <PhoneJobReviewBadge status={job.review.status} />}
                          <span className="os-phone-collector-jd-pill" data-full={hasDetailExcerpt ? "true" : undefined}>
                            {hasDetailExcerpt ? t("详情摘录", "JD excerpt") : t("列表摘要", "Card Excerpt")}
                          </span>
                          <div className="os-phone-collector-card-meta-right">
                            <span className="os-phone-collector-hash" title={job.screenshotHash}>
                              {shortHash}
                            </span>
                            <button
                              type="button"
                              className="os-phone-collector-card-detail-btn"
                              aria-label={t(`查看 ${job.title} 详情`, `Inspect ${job.title}`)}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleInspectJob(job.id);
                              }}
                            >
                              <span>{job.review ? t("查看依据", "Evidence") : t("查看详情", "Details")}</span>
                              <ChevronRight size={10} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : (
          <div className="os-phone-collector-empty">
            <ScanSearch size={18} aria-hidden="true" />
            <span>
              {showTargetResults && session?.status === "completed" && session.jobs.length === 0
                ? t("本轮未找到符合目标的岗位。", "This search found no jobs matching your target.")
                : showTargetResults && isRunning
                  ? t("正在查找符合目标的岗位…", "Looking for jobs matching your target…")
                  : t("输入目标岗位后开始采集，或直接识别当前屏幕。", "Enter a target role or scan the current screen.")}
            </span>
          </div>
        )}
      </div>

      {/* 6. Footer Import Action */}
      <footer className="os-phone-collector-footer">
        <button
          type="button"
          className="os-phone-collector-import-btn"
          disabled={selectedJobs.length === 0 || importing || changingCriteria || (showTargetResults && hasSalaryEdit) || reviewing || startingOrStopping}
          onClick={() => void handleImportSelected()}
        >
          {importing ? <Loader2 size={13} className="is-spinning" /> : <Database size={13} />}
          <span>
            {importing
              ? t("正在校验并入库…", "Importing…")
              : t(`导入岗位库 (${selectedJobs.length})`, `Import Jobs (${selectedJobs.length})`)}
          </span>
        </button>

        {importedReceipt && (
          <button
            type="button"
            className="os-phone-collector-atlas-btn"
            onClick={() => onNavigate("atlas")}
          >
            <span>{t("前往岗位地图", "Open Job Atlas")}</span>
            <ArrowUpRight size={12} />
          </button>
        )}
      </footer>
    </aside>
  );
}
