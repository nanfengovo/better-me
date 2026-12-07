import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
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
import { privateStorage, subscribeIdentityChange } from "../../lib/identity";
import { useUiPreferences } from "../../lib/ui-preferences";
import {
  PHONE_PLATFORM_OPTIONS,
  PHONE_USE_VISION_CLOUD_CONSENT_KEY,
  buildPhoneJobDedupKey,
  describeHumanGateReason,
  describePhoneCollectPhase,
  describePhoneScreenState,
  discoverPhoneApps,
  getPhoneCollectionStatus,
  getPhoneUseStatus,
  launchPhoneApp,
  observePhoneScreen,
  previewAndImportPhoneJobs,
  resumePhoneCollection,
  startPhoneCollect,
  stopPhoneCollection,
  type PhoneActionTraceEntry,
  type PhoneAppInstallState,
  type PhoneCollectPhase,
  type PhoneCollectSessionState,
  type PhoneCollectedJob,
  type PhoneDiscoveredApp,
  type PhoneHumanGate,
  type PhonePlatform,
  type PhoneScreenState,
  type PhoneUseStatus,
} from "../../services/phone-use-client";
import type { DesktopPage } from "./DesktopDock";
import { dispatchGlassToast } from "./DesktopToastStack";
import "./phone-use-collector.css";

const TARGET_COUNTS = [15, 25, 40] as const;
const POLL_INTERVAL_MS = 1100;

export interface PhoneUseCollectorDrawerProps {
  open: boolean;
  anchorRef?: RefObject<HTMLElement | null>;
  anchorLayoutKey?: string;
  onDragPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerMove?: (event: ReactPointerEvent<HTMLElement>) => void;
  onDragPointerUp?: (event: ReactPointerEvent<HTMLElement>) => void;
  onResetPosition?: () => void;
  onClose: () => void;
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
    lines.push("", `${t("完整 JD 职位描述", "Full JD")}:`, job.jdText.trim());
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
    anchorRef,
    anchorLayoutKey,
    onDragPointerDown,
    onDragPointerMove,
    onDragPointerUp,
    onResetPosition,
    onClose,
    onNavigate,
  } = props;
  const { t } = useUiPreferences();

  const [wingSide, setWingSide] = useState<"left" | "right">("left");
  const [engineStatus, setEngineStatus] = useState<PhoneUseStatus | null>(null);
  const [discoveredApps, setDiscoveredApps] = useState<PhoneDiscoveredApp[]>([]);
  const [activePlatform, setActivePlatform] = useState<PhonePlatform | null>(null);
  const [screenState, setScreenState] = useState<PhoneScreenState | null>(null);
  const [detectedPlatform, setDetectedPlatform] = useState<PhonePlatform | null>(null);

  const [platform, setPlatform] = useState<PhonePlatform>("boss");
  const [keyword, setKeyword] = useState<string>("");
  const [city, setCity] = useState<string>("");
  const [maxJobs, setMaxJobs] = useState<number>(25);
  const [openDetail, setOpenDetail] = useState<boolean>(false);
  const [visionCloudConsent, setVisionCloudConsent] = useState<boolean>(
    () => typeof window !== "undefined" && privateStorage.getItem(PHONE_USE_VISION_CLOUD_CONSENT_KEY) === "true",
  );

  const [discovering, setDiscovering] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [observing, setObserving] = useState(false);
  const [startingOrStopping, setStartingOrStopping] = useState(false);
  const [resuming, setResuming] = useState(false);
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
  const { jobs, selectedIds } = jobListState;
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
  const userSelectedPlatformRef = useRef(false);
  const copyResetTimerRef = useRef<number | null>(null);
  const runningSessionRef = useRef<{ running: boolean; sessionId?: string }>({ running: false });
  const abortedSessionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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
    void getPhoneUseStatus(controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        setEngineStatus(res);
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
  }, [open]);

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
          nextJobs.push(candidate);
          nextSelected.add(candidate.id);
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
      setSession(nextSession);
      setTraceSource("session");
      if (nextSession.screenState) {
        setScreenState(nextSession.screenState);
        if (nextSession.screenState.startsWith("target_app_")) {
          updatePlatformAppState(nextSession.platform, { installState: "installed", active: true });
          setActivePlatform(nextSession.platform);
          setDetectedPlatform(nextSession.platform);
        }
      }
      if (nextSession.jobs.length > 0) {
        mergeIncomingJobs(nextSession.jobs);
      }
      if (nextSession.humanGate) {
        setObserveGate(null);
        setActionGate(null);
      }
      if (nextSession.status === "failed" && nextSession.error) {
        setErrorBanner(nextSession.error);
      }
    },
    [mergeIncomingJobs, updatePlatformAppState],
  );

  const isRunning = session?.status === "running";
  const activeSessionId = session?.sessionId;
  runningSessionRef.current = { running: isRunning, sessionId: activeSessionId };

  const abortRunningCollection = useCallback(() => {
    const current = runningSessionRef.current;
    if (!current.running) return;
    const sessionKey = current.sessionId ?? "__active__";
    if (abortedSessionKeyRef.current === sessionKey) return;
    abortedSessionKeyRef.current = sessionKey;
    runningSessionRef.current = { running: false, sessionId: current.sessionId };
    void stopPhoneCollection({ sessionId: current.sessionId })
      .then((stopped) => {
        if (mountedRef.current && stopped) {
          syncSessionSnapshot(stopped);
        }
      })
      .catch(() => {
        /* Best-effort backend hardware abort when drawer closes or unmounts. */
      });
  }, [syncSessionSnapshot]);

  // Abort headless phone swipes whenever the drawer closes (open: true -> false) or unmounts
  const prevOpenRef = useRef(open);
  useEffect(() => {
    if (prevOpenRef.current && !open) {
      abortRunningCollection();
    }
    prevOpenRef.current = open;
  }, [abortRunningCollection, open]);

  useEffect(() => {
    return () => {
      const current = runningSessionRef.current;
      const sessionKey = current.sessionId ?? "__active__";
      if (current.running && abortedSessionKeyRef.current !== sessionKey) {
        abortedSessionKeyRef.current = sessionKey;
        runningSessionRef.current = { running: false, sessionId: current.sessionId };
        void stopPhoneCollection({ sessionId: current.sessionId }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    return subscribeIdentityChange(() => {
      abortRunningCollection();
      setSession(null);
      setJobListState({ jobs: [], selectedIds: new Set() });
      setImportedReceipt(null);
      setVisionCloudConsent(
        typeof window !== "undefined" && privateStorage.getItem(PHONE_USE_VISION_CLOUD_CONSENT_KEY) === "true",
      );
    });
  }, [abortRunningCollection]);

  // Poll collection progress every 1100ms while session.status === "running"
  useEffect(() => {
    if (!open || !isRunning) return;
    let cancelled = false;
    let inFlight = false;

    const tick = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const latest = await getPhoneCollectionStatus(activeSessionId);
        if (!cancelled && mountedRef.current && latest) {
          syncSessionSnapshot(latest);
        }
      } catch {
        /* Transient poll errors retry cleanly on next interval */
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => {
      void tick();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeSessionId, isRunning, open, syncSessionSnapshot]);

  const handleSelectPlatform = useCallback((nextPlatform: PhonePlatform) => {
    userSelectedPlatformRef.current = true;
    setPlatform(nextPlatform);
    setErrorBanner(null);
  }, []);

  const handleDiscoverApps = useCallback(async () => {
    if (discovering || isRunning || launching) return;
    setErrorBanner(null);
    setActionGate(null);
    setDiscovering(true);
    setTraceSource("action");
    setActionPhase("discovering");
    try {
      const res = await discoverPhoneApps({ strategy: "auto", ...(visionCloudConsent ? { visionConsent: true } : {}) });
      if (!mountedRef.current) return;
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
        setErrorBanner(res.error || t("扫描手机 App 失败", "Failed to scan phone apps"));
      } else {
        setActionPhase("completed");
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setActionPhase("error");
      setErrorBanner(err instanceof Error ? err.message : t("扫描手机 App 失败", "Failed to scan phone apps"));
    } finally {
      if (mountedRef.current) setDiscovering(false);
    }
  }, [discovering, isRunning, launching, t, visionCloudConsent]);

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
        setErrorBanner(res.message || res.error || t("启动目标 App 失败", "Failed to launch target app"));
      } else {
        setActionPhase("completed");
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setActionPhase("error");
      setErrorBanner(err instanceof Error ? err.message : t("启动目标 App 失败", "Failed to launch target app"));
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
      setErrorBanner(err instanceof Error ? err.message : t("识别当前屏幕失败", "Failed to observe screen"));
    } finally {
      if (mountedRef.current) setObserving(false);
    }
  }, [mergeIncomingJobs, platform, t, updatePlatformAppState]);

  const handleToggleAutoCollect = useCallback(async () => {
    setErrorBanner(null);
    setStartingOrStopping(true);
    try {
      if (isRunning) {
        const stopped = await stopPhoneCollection({ sessionId: session?.sessionId });
        if (!mountedRef.current) return;
        syncSessionSnapshot(stopped);
      } else {
        abortedSessionKeyRef.current = null;
        setObserveGate(null);
        setActionGate(null);
        const trimmedKeyword = keyword.trim();
        const trimmedCity = city.trim();
        const started = await startPhoneCollect({
          platform,
          keyword: trimmedKeyword || undefined,
          city: trimmedCity || undefined,
          autoNavigate: true,
          maxJobs,
          openDetail,
          autoRun: true,
          ...(visionCloudConsent ? { visionConsent: true } : {}),
        });
        if (!mountedRef.current) return;
        syncSessionSnapshot(started);
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setErrorBanner(err instanceof Error ? err.message : t("采集控制请求失败", "Collection request failed"));
    } finally {
      if (mountedRef.current) setStartingOrStopping(false);
    }
  }, [city, isRunning, keyword, maxJobs, openDetail, platform, session?.sessionId, syncSessionSnapshot, t, visionCloudConsent]);

  const activeHumanGate: PhoneHumanGate | null = useMemo(() => {
    if (session?.humanGate) return session.humanGate;
    if (session?.status === "paused_for_human") {
      return {
        reason: session.pauseReason ?? "captcha",
        ...(session.pauseMessage ? { matchedText: session.pauseMessage } : {}),
      };
    }
    return actionGate ?? observeGate;
  }, [actionGate, observeGate, session]);

  const handleResumeAfterHumanGate = useCallback(async () => {
    setErrorBanner(null);
    setResuming(true);
    try {
      if (session && session.status === "paused_for_human") {
        abortedSessionKeyRef.current = null;
        const resumed = await resumePhoneCollection({ sessionId: session.sessionId });
        if (!mountedRef.current) return;
        setObserveGate(null);
        setActionGate(null);
        syncSessionSnapshot(resumed);
      } else {
        const res = await observePhoneScreen({ platform });
        if (!mountedRef.current) return;
        setLastObserveStats({ elapsedMs: res.elapsedMs, cardCount: res.cards.length });
        setActionGate(null);
        setObserveGate(res.humanGate);
        if (res.screenState) setScreenState(res.screenState);
        if (res.detectedPlatform !== undefined) setDetectedPlatform(res.detectedPlatform);
        if (res.cards.length > 0) mergeIncomingJobs(res.cards);
        if (!res.humanGate && actionPhase === "paused_for_human") {
          setActionPhase("completed");
        }
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setErrorBanner(err instanceof Error ? err.message : t("继续采集失败", "Failed to resume collection"));
    } finally {
      if (mountedRef.current) setResuming(false);
    }
  }, [actionPhase, mergeIncomingJobs, platform, session, syncSessionSnapshot, t]);

  const selectedJobs = useMemo(
    () => jobs.filter((job) => selectedIds.has(job.id)),
    [jobs, selectedIds],
  );

  const toggleJobSelected = useCallback((jobId: string) => {
    setJobListState((prev) => {
      const next = new Set(prev.selectedIds);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return { ...prev, selectedIds: next };
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setJobListState((prev) => {
      const allChecked = prev.jobs.length > 0 && prev.jobs.every((j) => prev.selectedIds.has(j.id));
      return {
        ...prev,
        selectedIds: allChecked ? new Set() : new Set(prev.jobs.map((j) => j.id)),
      };
    });
  }, []);

  const handleClearJobs = useCallback(() => {
    setJobListState({ jobs: [], selectedIds: new Set() });
    setImportedReceipt(null);
    setLastObserveStats(null);
    setExpandedInspector(false);
    setInspectedJobId(null);
    setControlsExpandedInInspector(false);
    setFilterQuery("");
    setCopiedJobId(null);
  }, []);

  const isInspectorExpanded = expandedInspector && jobs.length > 0;

  const filteredJobs = useMemo(
    () => (filterQuery.trim() ? jobs.filter((job) => matchesJobFilter(job, filterQuery)) : jobs),
    [filterQuery, jobs],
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
    if (jobs.length === 0) return;
    setInspectedJobId((prev) => (prev && jobs.some((j) => j.id === prev) ? prev : jobs[0]!.id));
    setExpandedInspector(true);
    setControlsExpandedInInspector(false);
  }, [isInspectorExpanded, jobs]);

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
    if (selectedJobs.length === 0 || importing) return;
    setErrorBanner(null);
    setImporting(true);
    try {
      const result = await previewAndImportPhoneJobs(platform, selectedJobs);
      if (!mountedRef.current) return;
      setImportedReceipt({ count: result.importedCount, revision: result.revision });
      dispatchGlassToast({
        id: "phone-use-import-success",
        title: t(`已入库 ${result.importedCount} 条真实岗位`, `Imported ${result.importedCount} verified jobs`),
        body: t(
          `已附带真机截屏哈希写入岗位索引（版本 r${result.revision}）。`,
          `Saved to job index with screenshot evidence hashes (r${result.revision}).`,
        ),
        badge: "✓ phone-use",
        tone: "emerald",
      });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : t("导入岗位库失败", "Failed to import jobs");
      setErrorBanner(msg);
      dispatchGlassToast({
        id: "phone-use-import-error",
        title: t("导入岗位库失败", "Job Import Failed"),
        body: msg,
        tone: "rose",
      });
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }, [importing, platform, selectedJobs, t]);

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

  if (!open) return null;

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
            onClick={() => {
              abortRunningCollection();
              onClose();
            }}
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
                  <span>{screenChipLabel}</span>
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
                disabled={discovering || isRunning || launching}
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
              {t(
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
                  disabled={isRunning}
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

          {/* Autonomous Goal Inputs: Keyword + City */}
          <div className="os-phone-collector-goal-row">
            <input
              type="text"
              className="os-phone-collector-input os-phone-collector-keyword-input"
              aria-label={t("目标岗位关键词", "Target job keyword")}
              placeholder={t("关键词，如 .NET / AI Agent", "Keyword, e.g. .NET / AI Agent")}
              value={keyword}
              disabled={isRunning}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <input
              type="text"
              className="os-phone-collector-input os-phone-collector-city-input"
              aria-label={t("目标城市", "Target city")}
              placeholder={t("城市", "City")}
              value={city}
              disabled={isRunning}
              onChange={(e) => setCity(e.target.value)}
            />
          </div>

          {/* Action Bar */}
          <div className="os-phone-collector-action-stack">
            <div className="os-phone-collector-action-row">
              <button
                type="button"
                className="os-phone-collector-btn"
                aria-label={t("启动当前平台 App", "Launch current platform app")}
                disabled={launching || discovering || isRunning}
                onClick={() => void handleLaunchApp()}
              >
                {launching ? <Loader2 size={12} className="is-spinning" /> : <ExternalLink size={12} />}
                <span>{launching ? t("启动中…", "Launching…") : t("启动 App", "Launch App")}</span>
              </button>

              <button
                type="button"
                className="os-phone-collector-btn"
                disabled={observing || isRunning}
                onClick={() => void handleObserveCurrentScreen()}
              >
                {observing ? <Loader2 size={12} className="is-spinning" /> : <ScanSearch size={12} />}
                <span>{t("识别当前屏", "Scan Screen")}</span>
              </button>
            </div>

            <button
              type="button"
              className={`os-phone-collector-btn os-phone-collector-primary-cta ${isRunning ? "is-stop" : "is-primary"}`}
              disabled={startingOrStopping || observing || discovering}
              onClick={() => void handleToggleAutoCollect()}
            >
              {startingOrStopping ? (
                <Loader2 size={12} className="is-spinning" />
              ) : isRunning ? (
                <Square size={11} />
              ) : (
                <Play size={11.5} />
              )}
              <span>{isRunning ? t("停止采集", "Stop Collect") : t("全自动采集", "Auto Collect")}</span>
            </button>
          </div>

          <div className="os-phone-collector-options">
            <div className="os-phone-collector-target-group" role="group" aria-label={t("目标采集岗位数", "Target job count")}>
              <span className="os-phone-collector-opt-label">{t("目标", "Max")}</span>
              <div className="os-phone-collector-count-pills">
                {TARGET_COUNTS.map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    className="os-phone-collector-count-btn"
                    aria-pressed={maxJobs === cnt}
                    disabled={isRunning}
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
                disabled={isRunning}
                onChange={(e) => setOpenDetail(e.target.checked)}
              />
              <span>{t("详情页补全 JD", "Fetch Full JD")}</span>
            </label>

            <label className="os-phone-collector-detail-toggle">
              <input
                type="checkbox"
                checked={visionCloudConsent}
                disabled={isRunning}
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

          {(session || lastObserveStats) && (
            <div className="os-phone-collector-telemetry" data-running={isRunning ? "true" : undefined} role="status">
              {session ? (
                <span>
                  {t(
                    `已采集 ${session.jobs.length} / ${session.maxJobs} 岗 · 第 ${session.screenNumber} 屏`,
                    `Collected ${session.jobs.length} / ${session.maxJobs} · Screen ${session.screenNumber}`,
                  )}
                </span>
              ) : (
                <span>
                  {t(
                    `本屏检出 ${lastObserveStats!.cardCount} 个岗位卡片`,
                    `Detected ${lastObserveStats!.cardCount} job cards`,
                  )}
                </span>
              )}
              {(lastObserveStats?.elapsedMs ?? session?.lastElapsedMs) !== undefined && (
                <span className="os-phone-collector-latency">
                  {`${lastObserveStats?.elapsedMs ?? session?.lastElapsedMs ?? 0}ms`}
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
                {compactTraceMode && !traceExpanded && latestTraceEntry && (
                  <span className="os-phone-collector-trace-inline" title={latestTraceEntry.detail}>
                    {latestTraceEntry.detail}
                  </span>
                )}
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
            disabled={resuming}
            onClick={() => void handleResumeAfterHumanGate()}
          >
            {resuming ? <Loader2 size={12} className="is-spinning" /> : <CheckCircle2 size={12} />}
            <span>{t("我已完成，继续采集", "Done, Resume Collection")}</span>
          </button>
        </div>
      )}

      {/* 5. Reviewable Job Cards List / Master-Detail Job Inspector */}
      <div className="os-phone-collector-body" data-expanded={isInspectorExpanded ? "true" : "false"}>
        {errorBanner && (
          <div className="os-phone-collector-error" role="alert">
            {errorBanner}
          </div>
        )}

        {jobs.length > 0 ? (
          <>
            <div className="os-phone-collector-list-bar">
              <span>
                {t(
                  `已勾选 ${selectedJobs.length} / ${jobs.length} 岗`,
                  `Selected ${selectedJobs.length} / ${jobs.length}`,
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
                  onClick={handleToggleInspector}
                >
                  {isInspectorExpanded ? (
                    <Minimize2 size={11} aria-hidden="true" />
                  ) : (
                    <Maximize2 size={11} aria-hidden="true" />
                  )}
                  <span>{isInspectorExpanded ? t("收起详情", "Collapse") : t("展开查看", "Inspect")}</span>
                </button>
                <button type="button" className="os-phone-collector-text-btn" onClick={handleToggleSelectAll}>
                  {selectedJobs.length === jobs.length ? t("取消全选", "Clear All") : t("全选", "Select All")}
                </button>
                <button
                  type="button"
                  className="os-phone-collector-text-btn is-muted"
                  onClick={handleClearJobs}
                >
                  {t("清空", "Reset")}
                </button>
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
                        {t(`未找到匹配「${filterQuery.trim()}」的岗位`, `No jobs match "${filterQuery.trim()}"`)}
                      </span>
                      <button
                        type="button"
                        className="os-phone-collector-text-btn"
                        onClick={() => setFilterQuery("")}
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
                                ? t("完整 JD", "Full JD")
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
                            {t("完整 JD 职位描述", "Full JD Description")}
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
                {jobs.map((job) => {
                  const checked = selectedIds.has(job.id);
                  const hasFullJd = Boolean(job.jdText?.trim());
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
                          <span className="os-phone-collector-jd-pill" data-full={hasFullJd ? "true" : undefined}>
                            {hasFullJd ? t("完整 JD", "Full JD") : t("列表摘要", "Card Excerpt")}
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
                              <span>{t("查看详情", "Details")}</span>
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
              {t(
                "输入目标关键词后点击「全自动采集」，或先「扫描手机 App」并「启动 App」直接从当前屏幕采集，审阅后写入本地岗位库。",
                "Enter a keyword and click Auto Collect, or scan apps and launch a platform to collect and review real jobs.",
              )}
            </span>
          </div>
        )}
      </div>

      {/* 6. Footer Import Action */}
      <footer className="os-phone-collector-footer">
        <button
          type="button"
          className="os-phone-collector-import-btn"
          disabled={selectedJobs.length === 0 || importing}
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
