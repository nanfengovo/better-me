import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { ClaimIssue, FactBase, ResumeView } from "@better-me/core";
import type { AgentTaskSummary, TrainingSummary } from "@better-me/agent-contracts";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Bot,
  Briefcase,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Compass,
  Database,
  FileText,
  GraduationCap,
  Inbox,
  Layers,
  MapPin,
  MessageSquare,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Button, SegmentedControl } from "../design-system";
import { currentPrincipal, privateStorageEvent } from "../lib/identity";
import { buildContinuityInbox, describeOpportunityAction, type OpportunityActionTarget } from "../lib/continuity-inbox";
import { useOpportunityClock } from "../lib/use-opportunity-clock";
import { useInterviewNoteList } from "../lib/use-interview-note-list";
import { resolveUserDisplayName } from "../lib/user-display-name";
import { isStaticPublicPreview } from "../lib/runtime-mode";
import { useReducedMotion, useUiPreferences } from "../lib/ui-preferences";
import {
  OPPORTUNITY_STORAGE_KEY,
  readOpportunityLibrary,
  type Opportunity,
} from "../lib/opportunities";
import { useShellEvent } from "../lib/shell-bus";
import { defaultLearningClient } from "../services/learning-client";
import { EMPTY_AUTOPILOT_TELEMETRY, fetchAutopilotKernelTelemetry, type AutopilotKernelTelemetry } from "./autopilot/autopilot-telemetry";
import type { WorkspacePage } from "../lib/workspace-navigation";
import "./continuity-home.css";

export interface ContinuityHomeWorkspaceProps {
  active: boolean;
  workspaceKey?: string;
  factBase: FactBase;
  activeResume: ResumeView;
  resumeCount: number;
  issues: ClaimIssue[];
  onNavigate: (page: WorkspacePage) => void;
  onOpenResumeDiscovery: () => void;
  onOpenJobSearch: () => void;
  onOpenInventory: () => void;
  onOpenGrowthWorkshop: () => void;
  onAnalyzeOpportunity: (job: Opportunity) => void;
  onOpenOpportunity?: (job: Opportunity, target?: OpportunityActionTarget) => void;
}

type InboxFilter = "all" | "retest" | "task" | "job";

const DEFAULT_INBOX_VISIBLE_LIMIT = 4;

const ATTENTION_STATUSES = new Set<AgentTaskSummary["status"]>([
  "interrupted",
  "awaiting_review",
  "awaiting_answer",
  "paused",
  "budget_exhausted",
]);

function taskKindLabel(kind: AgentTaskSummary["kind"], t: (zh: string, en: string) => string): string {
  switch (kind) {
    case "resume_tailor":
      return t("岗位定制草稿", "Resume tailoring");
    case "project_understanding":
      return t("项目理解取证", "Project evidence");
    case "jd_match":
      return t("JD 匹配评估", "JD match");
    case "mock_interview":
      return t("模拟面试攻防", "Mock interview");
    case "experience_refine":
      return t("经历伴写核实", "Experience writing");
    case "career_coach":
      return t("职业成长规划", "Career coaching");
    case "studio_committee":
      return t("多角色审阅委员会", "Studio committee");
    case "free_chat":
      return t("自由对话", "Free chat");
    case "growth_practice":
      return t("靶向练习", "Targeted practice");
    case "career_inventory":
      return t("近况盘点", "Career inventory");
    case "jd_intake":
      return t("JD 采集解析", "JD intake");
    case "jd_ocr":
      return t("JD 识图解析", "JD OCR");
    case "studio_analysis":
      return t("深度诊断", "Deep analysis");
    default:
      return kind;
  }
}

function taskStatusLabel(status: AgentTaskSummary["status"], t: (zh: string, en: string) => string): string {
  switch (status) {
    case "awaiting_review":
      return t("待逐条审阅", "Awaiting review");
    case "awaiting_answer":
      return t("待本人补充", "Awaiting answer");
    case "interrupted":
      return t("异常中断 · 可恢复", "Interrupted");
    case "paused":
      return t("已暂停", "Paused");
    case "budget_exhausted":
      return t("额度触顶 · 待确认", "Budget paused");
    default:
      return status;
  }
}

function taskDisplayTitle(task: AgentTaskSummary, t: (zh: string, en: string) => string): string {
  const raw = task.title?.trim();
  if (!raw || raw === task.kind) {
    return `${taskKindLabel(task.kind, t)} · ${t("等待继续补充", "Ready to resume")}`;
  }
  return raw;
}

function shortTaskCode(id: string): string {
  const clean = id.replace(/^ct_/, "");
  return `#${clean.slice(-4).toUpperCase()}`;
}

function taskGuidanceHint(status: AgentTaskSummary["status"], t: (zh: string, en: string) => string): string {
  switch (status) {
    case "awaiting_review":
      return t("草稿已就绪，等待逐条审阅确认后写入事实库", "Draft ready for line-by-line review before updating FactBase");
    case "awaiting_answer":
      return t("等待补充关键事实或量化细节后继续执行", "Waiting for your factual details to continue");
    case "interrupted":
      return t("执行意外中断，可回到断点现场直接恢复", "Interrupted mid-run; resume directly from checkpoint");
    case "budget_exhausted":
      return t("已达单次额度保护上限，确认后可继续推进", "Paused at single-run budget cap; confirm to continue");
    case "paused":
    default:
      return t("任务已暂停，随时可回到现场继续处理", "Task paused; pick up right where you left off");
  }
}

function taskActionLabel(status: AgentTaskSummary["status"], t: (zh: string, en: string) => string): string {
  switch (status) {
    case "awaiting_review":
      return t("前往审阅", "Review");
    case "awaiting_answer":
      return t("继续补充", "Reply");
    case "interrupted":
      return t("恢复任务", "Resume");
    default:
      return t("前往处理", "Open");
  }
}

function formatOpportunityLocation(job: Opportunity): string {
  const parts = [job.location.city, job.location.region, job.location.country]
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  const deduped: string[] = [];
  for (const part of parts) {
    if (!deduped.includes(part)) deduped.push(part);
  }
  return deduped.slice(0, 2).join(" · ");
}

function opportunityNextStepHint(
  job: Opportunity,
  t: (zh: string, en: string) => string,
): string {
  switch (job.application.stage) {
    case "saved":
      return job.description.trim()
        ? t("已收藏待评估 · 可发起攻防诊断核对匹配缺口，或在投递单推进阶段", "Saved for review · Run JD diagnostics or advance stage in sheet")
        : t("尚未补充 JD 正文 · 建议打开投递单粘贴职位要求后再做攻防诊断", "No JD text yet · Open sheet to paste job description before diagnostics");
    case "evaluating":
      return t("正在评估匹配度 · 建议核对履历证据缺口并准备针对性简历版本", "Evaluating fit · Verify FactBase evidence gaps and plan tailored resume");
    case "preparing":
      return job.materials.length > 0
        ? t(`已绑定 ${job.materials.length} 份简历快照 · 核对申请渠道后可前往原站投递`, `${job.materials.length} resume snapshot(s) linked · Ready to submit on source site`)
        : t("投递准备中 · 建议打开投递单绑定定制简历快照并确认投递渠道", "Preparing · Link a tailored resume snapshot and confirm channel");
    case "interview":
      return t("面试推进中 · 建议记录实际沟通要点并结合靶向演练准备追问", "Interviewing · Log communications and run targeted follow-up drills");
    default:
      return t("打开投递单查看完整记录与跟进计划", "Open application sheet to review timeline and next steps");
  }
}

export function ContinuityHomeWorkspace(props: ContinuityHomeWorkspaceProps) {
  const {
    active,
    workspaceKey,
    factBase,
    activeResume,
    resumeCount,
    issues,
    onNavigate,
    onOpenResumeDiscovery,
    onOpenJobSearch,
    onOpenInventory,
    onOpenGrowthWorkshop,
    onAnalyzeOpportunity,
    onOpenOpportunity,
  } = props;

  const { t, locale } = useUiPreferences();
  const reducedMotion = useReducedMotion();
  const staticPreview = isStaticPublicPreview();
  const ownerId = currentPrincipal()?.id;

  const [telemetry, setTelemetry] = useState<AutopilotKernelTelemetry>(EMPTY_AUTOPILOT_TELEMETRY);
  const [trainingShelf, setTrainingShelf] = useState<TrainingSummary[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [loading, setLoading] = useState(false);
  const [inboxFilter, setInboxFilter] = useState<InboxFilter>("all");
  const [inboxExpanded, setInboxExpanded] = useState(false);
  const pointerRafMap = useRef<Map<HTMLElement, { rafId: number; x: number; y: number }>>(new Map());

  useEffect(() => {
    const map = pointerRafMap.current;
    return () => {
      for (const entry of map.values()) {
        if (entry.rafId && typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(entry.rafId);
        }
      }
      map.clear();
    };
  }, []);

  const schedulePointerFrame = useCallback(
    (
      el: HTMLElement,
      clientX: number,
      clientY: number,
      apply: (target: HTMLElement, x: number, y: number) => void,
    ) => {
      const map = pointerRafMap.current;
      const existing = map.get(el);
      if (existing) {
        existing.x = clientX;
        existing.y = clientY;
        return;
      }
      const entry = { rafId: 0, x: clientX, y: clientY };
      map.set(el, entry);
      if (typeof requestAnimationFrame !== "function") {
        map.delete(el);
        apply(el, entry.x, entry.y);
        return;
      }
      entry.rafId = requestAnimationFrame(() => {
        map.delete(el);
        apply(el, entry.x, entry.y);
      });
    },
    [],
  );

  const cancelPointerFrame = useCallback((el: HTMLElement) => {
    const map = pointerRafMap.current;
    const existing = map.get(el);
    if (!existing) return;
    if (existing.rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(existing.rafId);
    }
    map.delete(el);
  }, []);

  const handleOpenOpportunity = useCallback(
    (job: Opportunity, target?: OpportunityActionTarget) => {
      if (onOpenOpportunity) {
        onOpenOpportunity(job, target);
      } else {
        onNavigate("opportunities");
      }
    },
    [onNavigate, onOpenOpportunity],
  );

  const handleSpotlightMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (reducedMotion || event.pointerType === "touch") return;
      schedulePointerFrame(event.currentTarget, event.clientX, event.clientY, (target, cx, cy) => {
        const rect = target.getBoundingClientRect();
        target.style.setProperty("--spot-x", `${Math.round(cx - rect.left)}px`);
        target.style.setProperty("--spot-y", `${Math.round(cy - rect.top)}px`);
      });
    },
    [reducedMotion, schedulePointerFrame],
  );

  const handleSpotlightLeave = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      cancelPointerFrame(event.currentTarget);
    },
    [cancelPointerFrame],
  );

  const handleHoloMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (reducedMotion || event.pointerType === "touch") return;
      schedulePointerFrame(event.currentTarget, event.clientX, event.clientY, (target, cx, cy) => {
        const rect = target.getBoundingClientRect();
        const xPct = Math.round(((cx - rect.left) / Math.max(1, rect.width)) * 100);
        const yPct = Math.round(((cy - rect.top) / Math.max(1, rect.height)) * 100);
        target.style.setProperty("--holo-x", `${xPct}%`);
        target.style.setProperty("--holo-y", `${yPct}%`);
        target.style.setProperty("--holo-angle", `${106 + Math.round((xPct - 50) * 0.32)}deg`);
      });
    },
    [reducedMotion, schedulePointerFrame],
  );

  const handleHoloLeave = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      cancelPointerFrame(event.currentTarget);
    },
    [cancelPointerFrame],
  );

  const refreshOpportunities = useCallback(() => {
    setOpportunities(readOpportunityLibrary().library.jobs);
  }, []);
  const interviewNotes = useInterviewNoteList(workspaceKey, active);
  const followupNow = useOpportunityClock(opportunities, active, refreshOpportunities, interviewNotes);

  const refreshAbortRef = useRef<AbortController | null>(null);
  const lastSnapshotFetchRef = useRef<{ ownerId?: string; workspaceKey?: string; at: number } | null>(null);
  const SNAPSHOT_FRESHNESS_MS = 15_000;

  const refreshLocalSnapshots = useCallback(async (force = false) => {
    refreshOpportunities();
    if (!ownerId || staticPreview) {
      refreshAbortRef.current?.abort();
      refreshAbortRef.current = null;
      lastSnapshotFetchRef.current = null;
      setTelemetry(EMPTY_AUTOPILOT_TELEMETRY);
      setTrainingShelf([]);
      return;
    }
    const last = lastSnapshotFetchRef.current;
    if (
      !force &&
      last &&
      last.ownerId === ownerId &&
      last.workspaceKey === workspaceKey &&
      Date.now() - last.at < SNAPSHOT_FRESHNESS_MS
    ) {
      return;
    }
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    setLoading(true);
    try {
      const [kernelSummary, kits] = await Promise.all([
        fetchAutopilotKernelTelemetry(ownerId),
        defaultLearningClient.training.list().catch(() => [] as TrainingSummary[]),
      ]);
      if (controller.signal.aborted) return;
      lastSnapshotFetchRef.current = { ownerId, workspaceKey, at: Date.now() };
      setTelemetry(kernelSummary);
      setTrainingShelf(kits);
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null;
        setLoading(false);
      }
    }
  }, [ownerId, workspaceKey, staticPreview, refreshOpportunities]);

  useEffect(() => {
    if (active) {
      void refreshLocalSnapshots(false);
      return;
    }
    refreshAbortRef.current?.abort();
    refreshAbortRef.current = null;
  }, [active, refreshLocalSnapshots]);

  useEffect(() => () => {
    refreshAbortRef.current?.abort();
    refreshAbortRef.current = null;
  }, []);

  useEffect(() => {
    if (!active) return;
    const onStorage = (event: StorageEvent) => {
      const change = privateStorageEvent(event);
      if (change && (change.key === OPPORTUNITY_STORAGE_KEY || change.key === null)) refreshOpportunities();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [active, refreshOpportunities]);

  useShellEvent("betterme:opportunities-updated", () => {
    if (active) refreshOpportunities();
  });

  const displayName = resolveUserDisplayName(factBase, currentPrincipal(), {
    locale,
    fallback: t("欢迎回来", "Welcome back"),
  });
  const targetRoles = factBase.profile.targetRoles
    .map(role => (locale === "en" ? role.en || role.zh : role.zh).trim())
    .filter(Boolean);
  const resumeLabel = activeResume.name === "Default" ? t("我的简历", "My resume") : activeResume.name;

  const allAttentionTasks = useMemo(
    () =>
      [...telemetry.tasks]
        .filter(task => ATTENTION_STATUSES.has(task.status))
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    [telemetry.tasks],
  );
  const dueRetests = useMemo(() => trainingShelf.filter(kit => kit.stage === "retest"), [trainingShelf]);
  const waitingRetests = useMemo(() => trainingShelf.filter(kit => kit.stage === "waiting"), [trainingShelf]);
  const activePreparationCount = useMemo(
    () => opportunities.filter(job => ["evaluating", "preparing", "interview"].includes(job.application.stage)).length,
    [opportunities],
  );

  const opportunityStageLabel = (stage: Opportunity["application"]["stage"]) => ({
    saved: t("已收藏", "Saved"),
    evaluating: t("评估中", "Evaluating"),
    preparing: t("准备中", "Preparing"),
    applied: t("已投递", "Applied"),
    interview: t("面试中", "Interviewing"),
    offer: "Offer",
    rejected: t("未通过", "Rejected"),
    withdrawn: t("已放弃", "Withdrawn"),
  }[stage] ?? stage);

  const inboxEntries = useMemo(
    () => buildContinuityInbox(opportunities, dueRetests, allAttentionTasks, followupNow, interviewNotes),
    [opportunities, dueRetests, allAttentionTasks, followupNow, interviewNotes],
  );
  const totalInboxCount = inboxEntries.length;
  function inboxCategory(entry: (typeof inboxEntries)[number]) {
    if (entry.kind === "job" && entry.action === "retest" && entry.followupState !== "upcoming") return "retest";
    return entry.kind;
  }
  const retestCount = inboxEntries.filter(entry => inboxCategory(entry) === "retest").length;
  const jobCount = totalInboxCount - retestCount - allAttentionTasks.length;
  const filteredInboxEntries = inboxFilter === "all" ? inboxEntries : inboxEntries.filter(entry => inboxCategory(entry) === inboxFilter);

  const visibleInboxEntries = inboxExpanded
    ? filteredInboxEntries
    : filteredInboxEntries.slice(0, DEFAULT_INBOX_VISIBLE_LIMIT);
  const hiddenInboxCount = Math.max(0, filteredInboxEntries.length - visibleInboxEntries.length);

  const inboxFilterOptions = useMemo(
    () =>
      [
        {
          value: "all" as const,
          label: (
            <span className="continuity-filter-label">
              <span>{t("全部", "All")}</span>
              <b data-nonzero={totalInboxCount > 0 || undefined}>{totalInboxCount}</b>
            </span>
          ),
        },
        {
          value: "retest" as const,
          label: (
            <span className="continuity-filter-label">
              <span>{t("到期复测", "Retests")}</span>
              <b data-nonzero={retestCount > 0 || undefined}>{retestCount}</b>
            </span>
          ),
        },
        {
          value: "task" as const,
          label: (
            <span className="continuity-filter-label">
              <span>{t("Agent 任务", "Tasks")}</span>
              <b data-nonzero={allAttentionTasks.length > 0 || undefined}>{allAttentionTasks.length}</b>
            </span>
          ),
        },
        {
          value: "job" as const,
          label: (
            <span className="continuity-filter-label">
              <span>{t("岗位跟进", "Jobs")}</span>
              <b data-nonzero={jobCount > 0 || undefined}>{jobCount}</b>
            </span>
          ),
        },
      ] as const,
    [t, totalInboxCount, retestCount, allAttentionTasks.length, jobCount],
  );

  // Real local asset counts & readiness telemetry (zero synthetic metrics)
  const expCount = factBase.experiences.filter(item => item.type === "work").length;
  const projectCount = factBase.experiences.filter(item => item.type === "opensource" || Boolean(item.projectName)).length;
  const skillCount = new Set(
    factBase.experiences.flatMap(item => item.techStack).map(s => s.trim()).filter(Boolean),
  ).size;
  const totalFactEntries = factBase.experiences.length;
  const factBulletCount = factBase.experiences.reduce((sum, item) => sum + item.claims.length, 0);
  const verifiedRatio =
    factBulletCount > 0
      ? Math.max(0, Math.min(100, Math.round(((factBulletCount - Math.min(factBulletCount, issues.length)) / factBulletCount) * 100)))
      : 0;
  const hasAnyWorkspaceAsset =
    totalFactEntries > 0 || factBulletCount > 0 || opportunities.length > 0 || trainingShelf.length > 0;
  const readinessScore = hasAnyWorkspaceAsset
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(
            verifiedRatio * 0.55 +
              (totalFactEntries > 0 ? 25 : 0) +
              (opportunities.length > 0 ? 10 : 0) +
              (trainingShelf.length > 0 ? 10 : 0),
          ),
        ),
      )
    : 0;
  const ringRadius = 42;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - readinessScore / 100);

  const stageCounts = {
    saved: opportunities.filter(job => job.application.stage === "saved").length,
    evaluating: opportunities.filter(job => job.application.stage === "evaluating").length,
    preparing: opportunities.filter(job => job.application.stage === "preparing").length,
    interview: opportunities.filter(job => job.application.stage === "interview").length,
  };

  const todayStamp = new Date(followupNow).toLocaleDateString(locale === "en" ? "en-US" : "zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
  });

  if (active === false) {
    return <div className="continuity-home" hidden aria-hidden="true" />;
  }

  return (
    <div className="continuity-home-scroll">
      <div
        className="continuity-home"
        data-reduce-motion={reducedMotion ? "true" : undefined}
        aria-label={t("今日与目标中枢", "Today & Continuity Home")}
      >
        {/* ── 1. Mesh-Gradient + 5% Grain + Soft Backlight Command Hero ── */}
        <header className="continuity-hero bm-card-grain">
          <div className="continuity-hero-backlight" aria-hidden="true" />
          <div className="continuity-hero-mesh" aria-hidden="true" />
          <div className="continuity-hero-copy">
            <div className="continuity-hero-topline">
              <div className="continuity-eyebrow">
                <span className="continuity-live-dot" aria-hidden="true" />
                <ShieldCheck size={13} />
                <span>{t("本地优先 · 零自动模型消耗", "Local-first · Zero auto LLM calls")}</span>
              </div>
              <span className="continuity-date-stamp">{todayStamp}</span>
            </div>

            <h1>{t(`${displayName}，今天推进哪一步？`, `${displayName}, what are we advancing today?`)}</h1>

            {targetRoles.length > 0 ? (
              <div className="continuity-focus-row">
                <span className="continuity-focus-label">{t("当前聚焦方向", "Target focus")}</span>
                <div className="continuity-focus-tags">
                  {targetRoles.map(role => (
                    <span key={role} className="continuity-focus-tag">{role}</span>
                  ))}
                </div>
              </div>
            ) : (
              <p>
                {t("将真实履历、机会线索、靶向练习与隔时复测串联为可核实的个人成长闭环。", "Connect verified experience, job opportunities, targeted practice, and delayed retests in one calm workspace.")}
              </p>
            )}

            <hr className="bm-glow-divider continuity-hero-divider" aria-hidden="true" />

            <div className="continuity-hero-actions">
              <button type="button" className="continuity-cta-primary bm-pill-cta" onClick={() => onNavigate("resume")}>
                <FileText size={15} />
                <span>{t("继续打磨简历", "Open Resume Studio")}</span>
                <ArrowRight size={14} className="continuity-cta-arrow" aria-hidden="true" />
              </button>
              <button type="button" className="continuity-cta-glass" onClick={onOpenResumeDiscovery}>
                <Search size={14} />
                <span>{t("按简历找岗位", "Find matching jobs")}</span>
              </button>
              <button type="button" className="continuity-cta-glass" onClick={onOpenJobSearch}>
                <MessageSquare size={14} />
                <span>{t("对话寻岗", "Job search chat")}</span>
              </button>
              <button
                type="button"
                className="continuity-cta-icon"
                disabled={loading}
                onClick={() => void refreshLocalSnapshots(true)}
                aria-label={t("刷新今日状态", "Refresh status")}
                title={t("刷新本地状态", "Refresh local status")}
              >
                <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
              </button>
            </div>
          </div>

          {/* Right Precision Readiness Dial (Real Data) */}
          <div className="continuity-hero-gauge" aria-label={t("职业资产综合就绪度", "Career asset readiness dial")}>
            <div className="continuity-ring-wrap">
              <svg className="continuity-ring-svg" viewBox="0 0 104 104" aria-hidden="true">
                <circle className="continuity-ring-track" cx="52" cy="52" r={ringRadius} />
                <circle
                  className="continuity-ring-progress"
                  cx="52"
                  cy="52"
                  r={ringRadius}
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringDashOffset}
                  style={
                    {
                      "--ring-circumference": String(ringCircumference),
                      "--ring-target-offset": String(ringDashOffset),
                    } as CSSProperties
                  }
                />
              </svg>
              <div className="continuity-ring-center">
                <strong>{readinessScore}</strong>
                <span>{t("就绪指数", "INDEX")}</span>
              </div>
            </div>
            <dl className="continuity-gauge-stats">
              <div>
                <dt>{t("事实核实率", "Fact verified")}</dt>
                <dd>{verifiedRatio}%</dd>
              </div>
              <div>
                <dt>{t("履历事实条目", "Fact entries")}</dt>
                <dd>{totalFactEntries}</dd>
              </div>
              <div>
                <dt>{t("本地任务总数", "Kernel tasks")}</dt>
                <dd>{telemetry.totalTasks}</dd>
              </div>
            </dl>
          </div>
        </header>

        {/* ── 2. 4-Column Calm Tonal Telemetry Strip (Unified Brand-Tint Icon Wells) ── */}
        <section className="continuity-metrics" aria-label={t("当前职业资产就绪度", "Career asset readiness")}>
          <button type="button" className="continuity-metric-card bm-tonal-card bm-card-pattern-grid" data-tone="accent" title={resumeLabel} onClick={() => onNavigate("resume")}>
            <div className="continuity-metric-top">
              <span className="bm-icon-well continuity-metric-icon" data-size="sm"><FileText size={16} /></span>
              <span className="continuity-metric-label">{t("当前主简历版本", "Active resume")}</span>
              <ArrowUpRight size={14} className="continuity-metric-arrow" aria-hidden="true" />
            </div>
            <strong className="continuity-metric-resume-title" title={resumeLabel}>{resumeLabel}</strong>
            <div className="continuity-metric-bar" aria-hidden="true">
              <span style={{ width: `${Math.min(100, Math.max(25, resumeCount * 34))}%` }} />
            </div>
            <small>{t(`共 ${resumeCount} 份定制视图 · ${activeResume.locale === "en" ? "英文输出" : "中文输出"}`, `${resumeCount} view(s) · ${activeResume.locale.toUpperCase()}`)}</small>
          </button>

          <button type="button" className="continuity-metric-card bm-tonal-card bm-card-pattern-grid" data-tone={issues.length > 0 ? "warning" : "accent"} onClick={() => onNavigate("resume")}>
            <div className="continuity-metric-top">
              <span className="bm-icon-well continuity-metric-icon" data-size="sm">
                {issues.length > 0 ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
              </span>
              <span className="continuity-metric-label">{t("事实与量化核实", "Fact verification")}</span>
              <ArrowUpRight size={14} className="continuity-metric-arrow" aria-hidden="true" />
            </div>
            <strong>{issues.length === 0 ? t("全部已就绪", "All verified") : t(`${issues.length} 项待核对`, `${issues.length} to check`)}</strong>
            <div className="continuity-metric-bar" aria-hidden="true">
              <span style={{ width: `${verifiedRatio}%` }} />
            </div>
            <small>{issues.length === 0 ? t("无待确认量化指标或缺口", "No unconfirmed metrics") : t("点击回到简历逐项核实", "Click to review in editor")}</small>
          </button>

          <button type="button" className="continuity-metric-card bm-tonal-card bm-card-pattern-grid" data-tone="info" onClick={() => onNavigate("opportunities")}>
            <div className="continuity-metric-top">
              <span className="bm-icon-well continuity-metric-icon" data-size="sm"><Briefcase size={16} /></span>
              <span className="continuity-metric-label">{t("在跟进岗位机会", "Tracked opportunities")}</span>
              <ArrowUpRight size={14} className="continuity-metric-arrow" aria-hidden="true" />
            </div>
            <strong>{opportunities.length}</strong>
            <div className="continuity-stage-dots" aria-hidden="true">
              <i data-active={stageCounts.saved > 0 || undefined} title="saved" />
              <i data-active={stageCounts.evaluating > 0 || undefined} title="evaluating" />
              <i data-active={stageCounts.preparing > 0 || undefined} title="preparing" />
              <i data-active={stageCounts.interview > 0 || undefined} title="interview" />
            </div>
            <small>{t(`${activePreparationCount} 个处于评估 / 准备 / 面试阶段`, `${activePreparationCount} in active preparation`)}</small>
          </button>

          <button type="button" className="continuity-metric-card bm-tonal-card bm-card-pattern-grid" data-tone={dueRetests.length > 0 ? "warning" : "neutral"} onClick={onOpenGrowthWorkshop}>
            <div className="continuity-metric-top">
              <span className="bm-icon-well continuity-metric-icon" data-size="sm"><GraduationCap size={16} /></span>
              <span className="continuity-metric-label">{t("靶向训练与隔时复测", "Practice & retests")}</span>
              <ArrowUpRight size={14} className="continuity-metric-arrow" aria-hidden="true" />
            </div>
            <strong>{dueRetests.length > 0 ? t(`${dueRetests.length} 项到期复测`, `${dueRetests.length} due now`) : `${trainingShelf.length}`}</strong>
            <div className="continuity-metric-bar" aria-hidden="true">
              <span style={{ width: `${trainingShelf.length > 0 ? Math.min(100, trainingShelf.length * 25) : 12}%` }} />
            </div>
            <small>
              {waitingRetests.length > 0
                ? t(`${waitingRetests.length} 项等待换题复测窗口开放`, `${waitingRetests.length} waiting for retest window`)
                : t("独立复测通过后可关联岗位要求", "Independent retests link back to JDs")}
            </small>
          </button>
        </section>

        {/* ── 3. Asymmetric Cockpit Split: Continuity Timeline (7fr) + Live Kernel Telemetry (5fr) ── */}
        <div className="continuity-cockpit-split">
          <section className="continuity-inbox bm-bento-card" aria-label={t("待续接队列", "Continuity Inbox")}>
            <div className="continuity-section-head">
              <div className="continuity-section-title">
                <span className="continuity-section-icon" aria-hidden="true"><Inbox size={16} /></span>
                <div>
                  <h2>{t("待续接队列", "Continuity Inbox")}</h2>
                  <small>{t("聚合未完结对话任务、到期换题复测与待推进岗位，回到现场一键续接。", "Resume unfinished tasks, due retests, and active job leads right where you left off.")}</small>
                </div>
              </div>
              <span
                className="continuity-inbox-status-badge"
                data-tone={totalInboxCount > 0 ? "accent" : "neutral"}
              >
                <span className="continuity-inbox-status-dot" aria-hidden="true" />
                <span>
                  {totalInboxCount > 0 ? t(`${totalInboxCount} 项待处理`, `${totalInboxCount} pending`) : t("队列清空", "All clear")}
                </span>
              </span>
            </div>

            <div className="continuity-inbox-toolbar">
              <SegmentedControl
                value={inboxFilter}
                options={inboxFilterOptions}
                onChange={next => {
                  setInboxFilter(next);
                  setInboxExpanded(false);
                }}
                ariaLabel={t("按类型筛选待续接项", "Filter continuity items by category")}
                className="continuity-inbox-segments"
              />
              {inboxFilter === "retest" ? (
                <button type="button" className="continuity-inbox-jump" onClick={onOpenGrowthWorkshop}>
                  <span>{t("成长工坊", "Growth Workshop")}</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              ) : inboxFilter === "task" ? (
                <button type="button" className="continuity-inbox-jump" onClick={() => onNavigate("agent")}>
                  <span>{t("AI 职业顾问", "AI Advisor")}</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              ) : (
                <button type="button" className="continuity-inbox-jump" onClick={() => onNavigate("opportunities")}>
                  <span>{t("全部投递管理", "All opportunities")}</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            {filteredInboxEntries.length === 0 ? (
              <div key={`empty-${inboxFilter}`} className="continuity-empty continuity-inbox-enter bm-border-beam" data-priority="primary">
                <div className="continuity-empty-main">
                  <div className="continuity-empty-copy">
                    <span className="bm-icon-well" data-size="sm" aria-hidden="true">
                      <CheckCircle2 size={17} />
                    </span>
                    <div>
                      <span className="continuity-priority-kicker">
                        {t("下一步首选推荐 · NEXT ACTION", "PRIMARY NEXT STEP")}
                      </span>
                      <strong>
                        {inboxFilter === "all"
                          ? t("当前没有待续接事项", "Your continuity queue is clear")
                          : inboxFilter === "retest"
                            ? t("暂无到期的换题复测", "No retests due right now")
                            : inboxFilter === "task"
                              ? t("暂无待审阅或中断的 Agent 任务", "No paused or awaiting Agent tasks")
                              : t("暂无处于跟进阶段的收藏岗位", "No active saved opportunities")}
                      </strong>
                      <p>
                        {inboxFilter === "all"
                          ? t("未完结的顾问对话、到期复测与收藏岗位会自动汇聚于此，可先去探索新机会或盘点近期经历。", "Unfinished sessions, due retests, and saved roles gather here automatically.")
                          : inboxFilter === "retest"
                            ? t("在成长工坊完成靶向练习后，到达冷静窗口的独立复测会自动提醒。", "Delayed retests appear here automatically once their cooldown window opens.")
                            : inboxFilter === "task"
                              ? t("所有需要你补充事实或逐条审阅确认的任务都会保留断点。", "Tasks awaiting your review or factual input stay bookmarked here.")
                              : t("从 3D 岗位地图或对话寻岗收藏心仪职位后，可在此跟踪评估与投递。", "Save roles from 3D Atlas or Job Search to track evaluation and applications.")}
                      </p>
                    </div>
                  </div>
                  <div className="continuity-empty-actions">
                    {inboxFilter !== "all" && totalInboxCount > 0 && (
                      <Button variant="ghost" size="sm" onClick={() => setInboxFilter("all")}>
                        {t(`查看全部 (${totalInboxCount})`, `Show all (${totalInboxCount})`)}
                      </Button>
                    )}
                    {inboxFilter === "retest" ? (
                      <Button variant="secondary" size="sm" onClick={onOpenGrowthWorkshop}>
                        {t("前往成长工坊", "Open Growth Workshop")}
                        <ArrowRight size={13} />
                      </Button>
                    ) : inboxFilter === "task" ? (
                      <Button variant="secondary" size="sm" onClick={() => onNavigate("agent")}>
                        {t("打开 AI 顾问", "Open AI Advisor")}
                        <ArrowRight size={13} />
                      </Button>
                    ) : (
                      <>
                        <Button variant="tinted" size="sm" onClick={() => onNavigate("atlas")}>
                          <Compass size={13} />
                          {t("探索 3D 岗位地图", "Explore 3D Atlas")}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={onOpenInventory}>
                          {t("盘点近期变化", "Career Inventory")}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                <dl className="continuity-empty-readiness" aria-label={t("当前工作台就绪快照", "Workspace readiness snapshot")}>
                  <div>
                    <dt>{t("主简历视图", "Active resume")}</dt>
                    <dd>{resumeLabel} · {activeResume.locale === "en" ? t("英文输出", "EN") : t("中文输出", "ZH")}</dd>
                  </div>
                  <div>
                    <dt>{t("事实库核实度", "FactBase verified")}</dt>
                    <dd>
                      {verifiedRatio}% · {issues.length === 0
                        ? t(`${factBulletCount} 条要点就绪`, `${factBulletCount} bullets ready`)
                        : t(`${issues.length} 项待核实`, `${issues.length} to check`)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("机会与复测储备", "Pipeline & drills")}</dt>
                    <dd>{t(`${opportunities.length} 个岗位 · ${trainingShelf.length} 组训练`, `${opportunities.length} role(s) · ${trainingShelf.length} drill(s)`)}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <>
                <div key={`list-${inboxFilter}`} className="continuity-inbox-list continuity-inbox-enter">
                  {visibleInboxEntries.map((entry, index) => {
                    const isPrimaryAction = index === 0;
                    const itemClass = `continuity-inbox-item${isPrimaryAction ? " bm-border-beam is-primary-next" : ""}`;
                    if (entry.kind === "retest") {
                      const { kit } = entry;
                      return (
                        <article key={entry.key} className={itemClass} data-kind="retest" data-priority={isPrimaryAction ? "primary" : undefined}>
                          <span className="bm-icon-well continuity-inbox-glyph" data-kind="retest" aria-hidden="true">
                            <GraduationCap size={18} />
                          </span>
                          <div className="continuity-inbox-main">
                            <div className="continuity-inbox-meta-row">
                              {isPrimaryAction && <span className="continuity-tag priority">{t("首选推进", "Top priority")}</span>}
                              <span className="continuity-tag retest">{t("到期复测", "Retest Due")}</span>
                              <span className="continuity-meta-chip">{t("独立换题验证", "Fresh-prompt check")}</span>
                            </div>
                            <strong className="continuity-inbox-title">{kit.title}</strong>
                            <p className="continuity-inbox-hint">
                              {kit.mockInterviewSource
                                ? t(`源自模拟面试漏洞：${kit.mockInterviewSource.gapItem}`, `From mock interview: ${kit.mockInterviewSource.gapItem}`)
                                : t("隔时复测窗口已开放，完成独立作答后可关联更新岗位核验依据", "Retest window is open; complete independent answer to verify mastery")}
                            </p>
                          </div>
                          <div className="continuity-inbox-btns">
                            <Button variant="tinted" size="sm" onClick={onOpenGrowthWorkshop}>
                              {t("开始换题复测", "Start retest")}
                              <ArrowRight size={13} />
                            </Button>
                          </div>
                        </article>
                      );
                    }

                    if (entry.kind === "task") {
                      const { task } = entry;
                      const isResumeTask = task.kind === "resume_tailor" || task.kind === "experience_refine";
                      return (
                        <article key={entry.key} className={itemClass} data-kind="task" data-priority={isPrimaryAction ? "primary" : undefined}>
                          <span className="bm-icon-well continuity-inbox-glyph" data-kind="task" aria-hidden="true">
                            {isResumeTask ? <FileText size={18} /> : <Bot size={18} />}
                          </span>
                          <div className="continuity-inbox-main">
                            <div className="continuity-inbox-meta-row">
                              {isPrimaryAction && <span className="continuity-tag priority">{t("首选推进", "Top priority")}</span>}
                              <span className="continuity-tag task">
                                {taskKindLabel(task.kind, t)} · {taskStatusLabel(task.status, t)}
                              </span>
                              <code className="continuity-task-id">{shortTaskCode(task.id)}</code>
                              <span className="continuity-meta-time">
                                <Clock size={11} aria-hidden="true" />
                                {new Date(task.updatedAt).toLocaleString(locale === "en" ? "en-US" : "zh-CN", {
                                  month: "short",
                                  day: "numeric",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </div>
                            <strong className="continuity-inbox-title">{taskDisplayTitle(task, t)}</strong>
                            <p className="continuity-inbox-hint">{taskGuidanceHint(task.status, t)}</p>
                          </div>
                          <div className="continuity-inbox-btns">
                            <Button
                              variant="tinted"
                              size="sm"
                              onClick={() => onNavigate(isResumeTask ? "resume" : "agent")}
                            >
                              {taskActionLabel(task.status, t)}
                              <ArrowRight size={13} />
                            </Button>
                          </div>
                        </article>
                      );
                    }

                    const { job, followupState } = entry;
                    const action = entry.action ? describeOpportunityAction(entry, t) : undefined;
                    const openAction = () => handleOpenOpportunity(job, entry.target);
                    const locationLabel = formatOpportunityLocation(job);
                    const hasSalary = Boolean(job.salaryText.trim());
                    const hasDecisions = (job.decisions?.length ?? 0) > 0;
                    const materialCount = job.materials.length;

                    return (
                      <article
                        key={entry.key}
                        className={itemClass}
                        data-kind="job"
                        data-action={entry.action}
                        data-priority={isPrimaryAction ? "primary" : undefined}
                        data-urgent={followupState === "overdue" || entry.action === "verify" ? "true" : undefined}
                      >
                        <span className="bm-icon-well continuity-inbox-glyph" data-kind="job" aria-hidden="true">
                          {followupState === "overdue" ? <CalendarClock size={18} /> : <Briefcase size={18} />}
                        </span>
                        <div className="continuity-inbox-main">
                          <div className="continuity-inbox-meta-row">
                            {isPrimaryAction && <span className="continuity-tag priority">{t("首选推进", "Top priority")}</span>}
                            <span className="continuity-tag job">
                              {entry.target?.section === "review" ? t("面试复盘", "Debrief") : t("岗位跟进", "Opportunity")} · {opportunityStageLabel(job.application.stage)}
                            </span>
                            {followupState === "overdue" && (
                              <span className="continuity-tag urgent">{entry.action === "deadline" ? t("截止日已过", "Deadline passed") : t("逾期跟进", "Overdue")}</span>
                            )}
                            {followupState === "today" && (
                              <span className="continuity-tag today">{t("今日待办", "Due today")}</span>
                            )}
                            {locationLabel && (
                              <span className="continuity-meta-chip">
                                <MapPin size={11} aria-hidden="true" />
                                {locationLabel}
                              </span>
                            )}
                            {hasSalary && <span className="continuity-meta-chip is-Strong">{job.salaryText.trim()}</span>}
                            {hasDecisions && <span className="continuity-meta-chip">{t("已留存评估", "Assessed")}</span>}
                            {!hasDecisions && materialCount > 0 && (
                              <span className="continuity-meta-chip">
                                {t(`${materialCount} 份简历快照`, `${materialCount} snapshot(s)`)}
                              </span>
                            )}
                            {!locationLabel && !hasSalary && job.sourcePlatform && (
                              <span className="continuity-meta-chip">{job.sourcePlatform}</span>
                            )}
                          </div>

                          <button
                            type="button"
                            className="continuity-inbox-title-btn"
                            onClick={openAction}
                            title={t(`打开《${job.company} · ${job.title}》投递单`, `Open ${job.company} · ${job.title}`)}
                          >
                            <span className="continuity-inbox-company">{job.company}</span>
                            <span className="continuity-inbox-sep" aria-hidden="true">·</span>
                            <strong className="continuity-inbox-role">{job.title}</strong>
                          </button>

                          <button type="button" className="continuity-inbox-hint" onClick={openAction}>
                            {action ? <>{action.label}{action.time && <> · <time dateTime={entry.at}>{action.time}</time></>}</> : opportunityNextStepHint(job, t)}
                          </button>
                        </div>
                        <div className="continuity-inbox-btns">
                          {(!entry.action || entry.action === "followup") && <Button variant="tinted" size="sm" onClick={() => onAnalyzeOpportunity(job)}>
                            <Sparkles size={13} />
                            {t("攻防诊断", "Analyze")}
                          </Button>}
                          <Button variant={entry.action && entry.action !== "followup" ? "tinted" : "secondary"} size="sm" onClick={openAction}>
                            {action?.button ?? t("打开投递单", "Open")}
                            <ArrowUpRight size={13} />
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>

                {(inboxExpanded || hiddenInboxCount > 0) && (
                  <button
                    type="button"
                    className="continuity-inbox-more"
                    aria-expanded={inboxExpanded}
                    onClick={() => setInboxExpanded(prev => !prev)}
                  >
                    <ChevronDown
                      size={14}
                      className="continuity-inbox-more-chevron"
                      data-expanded={inboxExpanded || undefined}
                      aria-hidden="true"
                    />
                    <span>
                      {inboxExpanded
                        ? t("收起列表", "Show fewer")
                        : t(`展开其余 ${hiddenInboxCount} 项待处理`, `Show ${hiddenInboxCount} more pending`)}
                    </span>
                  </button>
                )}
              </>
            )}
          </section>

          <aside className="continuity-side-stack" aria-label={t("本地资产与内核遥测", "Local asset and kernel telemetry")}>
            {/* Keyword 03: Collectible Holographic FactBase Verified Credential Card */}
            <section
              className="continuity-credential-card bm-holo-card bm-card-grain"
              onPointerMove={handleHoloMove}
              onPointerLeave={handleHoloLeave}
              aria-label={t("FactBase 实证徽章通行证", "FactBase verified credential pass")}
            >
              <div className="continuity-credential-head">
                <span className="bm-icon-well" data-size="sm" aria-hidden="true">
                  <ShieldCheck size={17} />
                </span>
                <div className="continuity-credential-heading">
                  <span className="continuity-credential-kicker">FACTBASE · VERIFIED PASS</span>
                  <h3>{t("本机可溯源履历实证卡", "Verified Career Evidence Pass")}</h3>
                </div>
                <code className="continuity-credential-serial">#{String(factBulletCount).padStart(3, "0")}</code>
              </div>

              <hr className="bm-glow-divider" aria-hidden="true" />

              <div className="continuity-telemetry-label">
                <span>{t("FactBase 履历结构", "FactBase composition")}</span>
                <strong>{verifiedRatio}% {t("已核实", "verified")} · {factBulletCount} {t("条要点", "bullets")}</strong>
              </div>
              <ul className="continuity-asset-bars">
                <li>
                  <span>{t("工作与实习经历", "Experiences")}</span>
                  <div className="continuity-asset-track"><i style={{ width: `${Math.min(100, Math.max(12, expCount * 22))}%` }} /></div>
                  <b>{expCount}</b>
                </li>
                <li>
                  <span>{t("核心代表项目", "Projects")}</span>
                  <div className="continuity-asset-track"><i style={{ width: `${Math.min(100, Math.max(12, projectCount * 22))}%` }} /></div>
                  <b>{projectCount}</b>
                </li>
                <li>
                  <span>{t("结构化技能组", "Skill groups")}</span>
                  <div className="continuity-asset-track"><i style={{ width: `${Math.min(100, Math.max(12, skillCount * 16))}%` }} /></div>
                  <b>{skillCount}</b>
                </li>
              </ul>
            </section>

            <div className="continuity-telemetry-panel bm-bento-card bm-card-pattern-grid">
              <div className="continuity-telemetry-head">
                <div className="continuity-telemetry-title">
                  <Activity size={15} />
                  <h3>{t("本机实时遥测", "Live Local Telemetry")}</h3>
                </div>
                <span className="continuity-telemetry-pill">
                  {telemetry.authenticated ? t("内核已连通", "Host Live") : t("离线快照", "Offline")}
                </span>
              </div>

              <div className="continuity-telemetry-block">
                <div className="continuity-telemetry-label">
                  <span>{t("Agent 内核任务态分布", "Agent kernel task distribution")}</span>
                  <strong>{telemetry.totalTasks} {t("总计", "total")}</strong>
                </div>
                {(() => {
                  const nonReadySum =
                    telemetry.awaitingCount +
                    telemetry.completedCount +
                    telemetry.runningCount +
                    telemetry.pausedCount +
                    telemetry.failedCount;
                  const readyBucketCount = Math.max(telemetry.readyCount, telemetry.totalTasks - nonReadySum);
                  const pausedOrFailedCount = telemetry.pausedCount + telemetry.failedCount;
                  return (
                    <div className="continuity-kernel-grid">
                      <div className="continuity-kernel-cell">
                        <span>{t("待补充/审阅", "Awaiting")}</span>
                        <strong data-tone="info">{telemetry.awaitingCount}</strong>
                      </div>
                      <div className="continuity-kernel-cell">
                        <span>{t("待启动/就绪", "Ready")}</span>
                        <strong>{readyBucketCount}</strong>
                      </div>
                      <div className="continuity-kernel-cell">
                        <span>{t("已完成", "Completed")}</span>
                        <strong data-tone="accent">{telemetry.completedCount}</strong>
                      </div>
                      <div className="continuity-kernel-cell">
                        <span>{t("运行中", "Running")}</span>
                        <strong>{telemetry.runningCount}</strong>
                      </div>
                      <div className="continuity-kernel-cell continuity-kernel-cell-wide">
                        <span>{t("暂停/异常", "Paused/Err")}</span>
                        <strong data-tone={pausedOrFailedCount > 0 ? "warning" : undefined}>
                          {pausedOrFailedCount}
                        </strong>
                      </div>
                    </div>
                  );
                })()}
              </div>

              <button type="button" className="continuity-telemetry-foot" onClick={() => onNavigate("autopilot")}>
                <Layers size={14} />
                <span>{t("查看 20-Node 自动化拓扑与执行记录", "Inspect 20-Node Autopilot Topology")}</span>
                <ArrowUpRight size={14} />
              </button>
            </div>
          </aside>
        </div>

        {/* ── 4. Equal-Height Spotlight Workflow Pillars (Keywords 08, 14-17, 21-23) ── */}
        <section className="continuity-pillars-wrap" aria-label={t("四大核心工作流", "Core OS Workflows")}>
          <div className="continuity-pillars-header">
            <div>
              <span className="continuity-pillars-kicker">WORKSPACE ARCHITECTURE</span>
              <h2>{t("核心工作流模块", "Core Workflows")}</h2>
            </div>
            <p>{t("四个独立工作空间共享同一份本机 FactBase，按求职阶段无缝穿梭", "Four specialized workspaces backed by one local-first FactBase")}</p>
          </div>

          <div className="continuity-pillars">
            {/* 01 · Resume & Fact Studio */}
            <article
              className="continuity-pillar-card bm-spotlight-card bm-card-pattern-dots bm-card-elevated"
              data-pillar="resume"
              onPointerMove={handleSpotlightMove}
              onPointerLeave={handleSpotlightLeave}
            >
              <div className="continuity-pillar-top">
                <span className="bm-icon-well" aria-hidden="true"><FileText size={20} /></span>
                <span className="continuity-pillar-chip">01 · {t("事实单一真源", "FactBase")}</span>
              </div>
              <h3>{t("履历资产与双语精修", "Resume & Fact Studio")}</h3>
              <p className="bm-card-clamp-2">{t("维护单一可信事实库（FactBase），按目标岗位派生多份中英双语简历版本，每一条量化表达均可回溯核实。", "Maintain one verified FactBase and project tailored bilingual resume editions with traceable evidence.")}</p>
              <hr className="bm-glow-divider" aria-hidden="true" />
              <div className="continuity-pillar-links bm-card-footer-pin">
                <button type="button" className="is-featured" onClick={() => onNavigate("resume")}>
                  {t("内容与版式工作台", "Resume Studio")}
                  <ArrowRight size={13} />
                </button>
                <button type="button" onClick={onOpenInventory}>{t("盘点近期变化", "Career Inventory")}</button>
              </div>
            </article>

            {/* 02 · Job Discovery & 3D Atlas */}
            <article
              className="continuity-pillar-card bm-spotlight-card bm-card-pattern-dots bm-card-elevated"
              data-pillar="atlas"
              onPointerMove={handleSpotlightMove}
              onPointerLeave={handleSpotlightLeave}
            >
              <div className="continuity-pillar-top">
                <span className="bm-icon-well" aria-hidden="true"><Compass size={20} /></span>
                <span className="continuity-pillar-chip">02 · 3D GLOBE</span>
              </div>
              <h3>{t("寻岗雷达与 3D 岗位地图", "Job Discovery & 3D Atlas")}</h3>
              <p className="bm-card-clamp-2">{t("从自然语言对话寻岗、全球 3D 地图探索到投递状态闭环跟踪。", "Discover roles via conversational ranking, explore the 3D globe, and track applications.")}</p>
              <hr className="bm-glow-divider" aria-hidden="true" />
              <div className="continuity-pillar-links bm-card-footer-pin">
                <button type="button" className="is-featured" onClick={() => onNavigate("atlas")}>
                  {t("打开 3D 岗位地图", "3D Atlas")}
                  <ArrowRight size={13} />
                </button>
                <button type="button" onClick={() => onNavigate("opportunities")}>{t("岗位与投递管理", "Opportunities")}</button>
              </div>
            </article>

            {/* 03 · Interview & Growth Studio */}
            <article
              className="continuity-pillar-card bm-spotlight-card bm-card-pattern-dots bm-card-elevated"
              data-pillar="growth"
              onPointerMove={handleSpotlightMove}
              onPointerLeave={handleSpotlightLeave}
            >
              <div className="continuity-pillar-top">
                <span className="bm-icon-well" aria-hidden="true"><GraduationCap size={20} /></span>
                <span className="continuity-pillar-chip">03 · {t("隔时换题复测", "Retest Loop")}</span>
              </div>
              <h3>{t("面试攻防与靶向训练工坊", "Interview & Growth Studio")}</h3>
              <p className="bm-card-clamp-2">{t("在 AI 顾问中进行技术追问演练，将暴露的原答缺口直接转化为双情境练习与隔时复测。", "Run grounded mock interviews and turn answer gaps into dual-scenario exercises and delayed retests.")}</p>
              <hr className="bm-glow-divider" aria-hidden="true" />
              <div className="continuity-pillar-links bm-card-footer-pin">
                <button type="button" className="is-featured" onClick={onOpenGrowthWorkshop}>
                  {t("进入成长工坊", "Growth Workshop")}
                  <ArrowRight size={13} />
                </button>
                <button type="button" onClick={() => onNavigate("agent")}><Bot size={13} />{t("AI 职业顾问", "AI Advisor")}</button>
              </div>
            </article>

            {/* 04 · Knowledge & Evidence Hub */}
            <article
              className="continuity-pillar-card bm-spotlight-card bm-card-pattern-dots bm-card-elevated"
              data-pillar="resources"
              onPointerMove={handleSpotlightMove}
              onPointerLeave={handleSpotlightLeave}
            >
              <div className="continuity-pillar-top">
                <span className="bm-icon-well" aria-hidden="true"><Database size={20} /></span>
                <span className="continuity-pillar-chip">04 · {t("私有内容不出境", "Local Egress")}</span>
              </div>
              <h3>{t("多源知识与隐私取证库", "Knowledge & Evidence Hub")}</h3>
              <p className="bm-card-clamp-2">{t("管理 GitHub / GitLab / 云文档只读取证来源与本机加密凭据，严格执行私有内容不出境策略与只读沙箱隔离。", "Manage read-only code/doc sources with OS-encrypted credentials and local-only egress guards.")}</p>
              <hr className="bm-glow-divider" aria-hidden="true" />
              <div className="continuity-pillar-links bm-card-footer-pin">
                <button type="button" className="is-featured" onClick={() => onNavigate("resources")}>
                  {t("打开知识与来源中心", "Knowledge Hub")}
                  <ArrowRight size={13} />
                </button>
                <button type="button" onClick={() => onNavigate("autopilot")}><Radar size={13} />{t("自动化工坊", "Autopilot")}</button>
              </div>
            </article>
          </div>
        </section>
      </div>
    </div>
  );
}
