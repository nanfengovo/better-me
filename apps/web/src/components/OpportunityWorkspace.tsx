import { useUiPreferences } from "../lib/ui-preferences";
import { useAgentSidebar } from "./agent-sidebar-context";
import { memo, startTransition, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDownToLine, ArrowUpRight, BriefcaseBusiness, CalendarClock, Check, ChevronRight, ExternalLink, FileText, Globe2, LayoutList, MapPin, Plus, Search, SlidersHorizontal, Upload, X } from "lucide-react";
import {
  addOpportunity, deleteApplicationCommunication, deleteOpportunity, deleteOpportunityMaterial, emptyOpportunityLibrary, exportOpportunitiesCsv, exportOpportunityJson, OPPORTUNITY_STORAGE_KEY,
  freezeOpportunityJd, importOpportunityJson, mergeOpportunityLibraries, normalizeOpportunityUrl, queryOpportunities, readOpportunityLibrary, setOpportunityStarred,
  opportunityDateTimeInput, parseOpportunityDateTimeInput, recordApplicationCommunication, recordOpportunityMaterial, replaceCorruptOpportunityLibrary, saveOpportunityLibrary, summarizeOpportunities, updateApplication, updateOpportunity,
  prepareOpportunityDelivery, commandOpportunityDelivery, reviewOpportunityEvent, captureOpportunityDecision, opportunityDecisionSnapshotJob, recordOpportunityDecisionAction, recordOpportunityEvaluation, consentedOpportunityEvaluation, consentedOpportunityEvaluations, exportOpportunityEvaluations,
  type Opportunity, type OpportunityFilters, type OpportunityInput, type OpportunityLibrary, type OpportunityMaterial, type OpportunityDecisionEvidence,
} from "../lib/opportunities";
import "./opportunities.css";
import "./opportunity-form.css";
import { OpportunitySourcePanel } from "./OpportunitySourcePanel";
import { ApplicationCommunicationLog, ApplicationFollowups } from "./ApplicationFollowups";
import { DomesticDeliveryPanel } from "./DomesticDeliveryPanel";
import { InterviewNoteFocus, InterviewNoteWriteStatus, OpportunityActivity, localOpportunityZone, type ActivityEditor } from "./OpportunityActivity";
import type { OpportunityActionTarget } from "../lib/continuity-inbox";
import { hasInterviewNotesForJob } from "../lib/interview-notes";
import { useConfirm } from "./ConfirmationDialog";
import { SourcePublicationBadges } from "./atlas/JobSourceBadges";
import { OpportunityEventReviewPanel } from "./OpportunityEventReview";
import { summarizeOpportunityEvaluations } from "../lib/opportunity-evaluation";
import { captureIdentityLease, privateStorageEvent } from "../lib/identity";
import {
  patchSessionContinuity,
  readSessionContinuity,
  subscribeSessionContinuityHydrated,
} from "../lib/session-continuity";
import { emitShellEvent, subscribeShellEvent } from "../lib/shell-bus";
import { OpportunityCard3D } from "./OpportunityCard3D";
import { pinnedMaterial, rememberMaterial } from "../lib/job-journey";
import { Button, EmptyState, FilterBar, PageHeader, SelectMenu, StatusPill } from "../design-system";

export type OpportunitySeed = { token: string; title?: string; description: string; sourceUrl?: string; sourcePlatform?: string; sourceJobId?: string; company?: string; collectedAt?: string; sourcePublishedAt?: string; sourcePublishedText?: string };
type Props = {
  active?: boolean;
  workspaceKey?: string;
  seed?: OpportunitySeed | null;
  onSeedConsumed: () => void;
  focusOpportunityId?: string | null;
  focusAction?: OpportunityActionTarget | null;
  onFocusOpportunityConsumed?: () => void;
  onOpenJd: () => void;
  onOpenNetworkSettings: () => void;
  getCurrentResumeMaterial: () => Omit<OpportunityMaterial, "id" | "createdAt"> | Promise<Omit<OpportunityMaterial, "id" | "createdAt">>;
  getDecisionEvidence?: (job: Opportunity) => OpportunityDecisionEvidence | Promise<OpportunityDecisionEvidence>;
  getDecisionContext?: (job: Opportunity) => Promise<{ evidence: OpportunityDecisionEvidence; officialVersion?: OpportunityMaterial["officialVersion"] }>;
  onAnalyze: (job: Opportunity) => void;
  onOpenAtlas?: (opportunityId: string) => void;
  onCreateResume: (job: Opportunity) => void;
  onPrepare?: (job: Opportunity, description: string, snapshotId: string) => void;
  hasPreparation?: (job: Opportunity) => boolean;
  renderInterviewNotes?: (job: Opportunity) => ReactNode;
  renderResumeActions?: (job: Opportunity, pin: (material: Omit<OpportunityMaterial, "id" | "createdAt">, existingMaterialId?: string) => boolean, applicationPending: boolean) => ReactNode;
  linkedResumeNames: Record<string, string[]>;
};







const OPPORTUNITY_VIRTUAL_THRESHOLD = 30;
const OPPORTUNITY_OVERSCAN_ROWS = 4;
const IS_HAPPY_DOM_ENV = typeof navigator !== "undefined" && /HappyDOM/i.test(navigator.userAgent ?? "");

const VirtualizedOpportunityList = memo(function VirtualizedOpportunityList({
  jobs,
  compact,
  conflict,
  stageOptionEntries,
  locationText,
  modes,
  jobStatus,
  stages,
  t,
  onOpenJob,
  onChangeStage,
  onToggleBookmark,
}: {
  jobs: readonly Opportunity[];
  compact: boolean;
  conflict: boolean;
  stageOptionEntries: Array<[Opportunity["application"]["stage"], string]>;
  locationText: (job: Opportunity) => string;
  modes: Record<Opportunity["workMode"], string>;
  jobStatus: Record<Opportunity["status"], string>;
  stages: Record<Opportunity["application"]["stage"], string>;
  t: (zh: string, en: string) => string;
  onOpenJob: (job: Opportunity) => void;
  onChangeStage: (job: Opportunity, stage: Opportunity["application"]["stage"]) => void;
  onToggleBookmark: (job: Opportunity) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const rowStrideRef = useRef(compact ? 96 : 248);
  const colsRef = useRef(1);
  const [win, setWin] = useState<{ active: boolean; start: number; end: number; topPx: number; bottomPx: number }>({
    active: false,
    start: 0,
    end: jobs.length,
    topPx: 0,
    bottomPx: 0,
  });

  const recompute = useCallback(
    (force: boolean) => {
      const listEl = listRef.current;
      const scroller =
        listEl?.closest<HTMLElement>(".os-window-content, .opportunity-workspace") ?? null;
      const clientHeight = scroller?.clientHeight ?? 0;
      const total = jobs.length;
      if (!listEl || !scroller || clientHeight <= 0 || total <= OPPORTUNITY_VIRTUAL_THRESHOLD) {
        setWin(prev =>
          !prev.active && prev.end === total
            ? prev
            : { active: false, start: 0, end: total, topPx: 0, bottomPx: 0 },
        );
        return;
      }

      const listWidth = listEl.clientWidth || scroller.clientWidth || 640;
      const cols = compact ? 1 : Math.max(1, Math.floor((listWidth + 14) / 310));
      colsRef.current = cols;
      const sampleCard = listEl.querySelector<HTMLElement>(
        ".opportunity-3d-card, .opportunity-card-3d, [data-opportunity-card]",
      );
      if (sampleCard && sampleCard.offsetHeight > 48) {
        rowStrideRef.current = sampleCard.offsetHeight + 14;
      } else {
        rowStrideRef.current = compact ? 96 : 294;
      }

      const stride = rowStrideRef.current;
      const scrollerRect = scroller.getBoundingClientRect();
      const listRect = listEl.getBoundingClientRect();
      const listTopInScroll = listRect.top - scrollerRect.top + scroller.scrollTop;
      const relTop = Math.max(0, scroller.scrollTop - listTopInScroll);
      const totalRows = Math.ceil(total / cols);
      const startRow = Math.max(0, Math.floor(relTop / stride) - OPPORTUNITY_OVERSCAN_ROWS);
      const endRow = Math.min(
        totalRows,
        Math.max(startRow + 6, Math.ceil((relTop + clientHeight) / stride) + OPPORTUNITY_OVERSCAN_ROWS),
      );
      const nextStart = startRow * cols;
      const nextEnd = Math.min(total, endRow * cols);
      const topPx = startRow * stride;
      const bottomPx = Math.max(0, (totalRows - endRow) * stride);

      setWin(prev => {
        if (!prev.active || force) {
          return { active: true, start: nextStart, end: nextEnd, topPx, bottomPx };
        }
        const hitEdge =
          (nextStart === 0 && prev.start !== 0) || (nextEnd === total && prev.end !== total);
        if (!hitEdge && Math.abs(nextStart - prev.start) < cols * 2 && Math.abs(nextEnd - prev.end) < cols * 2) {
          return prev;
        }
        return { active: true, start: nextStart, end: nextEnd, topPx, bottomPx };
      });
    },
    [compact, jobs.length],
  );

  useEffect(() => {
    recompute(true);
  }, [recompute]);

  useEffect(() => {
    const listEl = listRef.current;
    const scroller =
      listEl?.closest<HTMLElement>(".os-window-content, .opportunity-workspace") ?? null;
    if (!scroller) return;
    const onScrollOrResize = () => {
      if (rafRef.current) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = 0;
        recompute(false);
      });
    };
    scroller.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [recompute]);

  const useWindow = win.active && jobs.length > OPPORTUNITY_VIRTUAL_THRESHOLD;
  const progressiveBatch = 8;
  const [renderLimit, setRenderLimit] = useState<number>(() =>
    IS_HAPPY_DOM_ENV || useWindow || jobs.length <= progressiveBatch ? jobs.length : progressiveBatch,
  );
  useEffect(() => {
    if (IS_HAPPY_DOM_ENV || useWindow || jobs.length <= progressiveBatch) {
      setRenderLimit(jobs.length);
      return;
    }
    if (renderLimit >= jobs.length) return;
    const timer = window.setTimeout(() => {
      startTransition(() => {
        setRenderLimit(jobs.length);
      });
    }, 24);
    return () => window.clearTimeout(timer);
  }, [useWindow, jobs.length, renderLimit]);

  const startIdx = useWindow ? Math.min(win.start, jobs.length) : 0;
  const endIdx = useWindow
    ? Math.max(startIdx, Math.min(win.end, jobs.length))
    : Math.min(renderLimit, jobs.length);
  const visibleJobs = startIdx === 0 && endIdx === jobs.length ? jobs : jobs.slice(startIdx, endIdx);

  return (
    <div ref={listRef} className={`opportunity-list opportunity-3d-grid${compact ? " is-compact" : ""}`}>
      {useWindow && win.topPx > 0 && (
        <div aria-hidden="true" style={{ gridColumn: "1 / -1", height: `${win.topPx}px` }} />
      )}
      {visibleJobs.map((job, localIdx) => {
        const globalIdx = startIdx + localIdx;
        return (
          <OpportunityCard3D
            compact={compact}
            featured={!compact && globalIdx === 0}
            key={job.id}
            job={job}
            location={locationText(job)}
            modeLabel={modes[job.workMode]}
            statusLabel={jobStatus[job.status]}
            stageLabel={stages[job.application.stage]}
            salaryFallback={t("薪资未披露", "Salary not disclosed")}
            nextActionFallback={t("待设置下一步跟进", "No next step yet")}
            detailsLabel={t("打开详情", "Open details")}
            frontLabel={t("返回正面", "Show front")}
            backLabel={t("查看背面", "Show back")}
            deadlineLabel={t("截止", "Deadline")}
            bookmarkLabel={job.unstarredAt ? t("恢复收藏", "Save again") : t("取消收藏", "Unsave")}
            disabled={conflict}
            stageOptions={stageOptionEntries}
            onOpen={() => onOpenJob(job)}
            onStageChange={(stage) => onChangeStage(job, stage)}
            onToggleBookmark={() => onToggleBookmark(job)}
          />
        );
      })}
      {useWindow && win.bottomPx > 0 && (
        <div aria-hidden="true" style={{ gridColumn: "1 / -1", height: `${win.bottomPx}px` }} />
      )}
    </div>
  );
});

export function downloadOpportunityFile(content: string, name: string, type = "application/json;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const inputDate = opportunityDateTimeInput;
const parseInputDate = parseOpportunityDateTimeInput;


type Draft = {
  company: string; title: string; description: string; sourceUrl: string; applicationUrl: string;
  discoveryUrl: string; sourcePlatform: string; sourceJobId: string; sourcePublishedText: string;
  market: Opportunity["market"]; workMode: Opportunity["workMode"]; status: Opportunity["status"];
  employmentType: Opportunity["employmentType"]; publisherType: Opportunity["publisherType"];
  country: string; region: string; city: string; remoteEligibleRegions: string; salaryText: string;
  sourcePublishedAt: string; sourceUpdatedAt: string; lastVerifiedAt: string; lastVerificationMethod: Opportunity["lastVerificationMethod"];
  applicationDeadlineText: string; applicationDeadlineDate: string;
};
function createDraft(job?: Opportunity, seed?: OpportunitySeed): Draft {
  return {
    company: job?.company ?? seed?.company ?? "", title: job?.title ?? seed?.title ?? "", description: job?.description ?? seed?.description ?? "",
    sourceUrl: job?.sourceUrl ?? seed?.sourceUrl ?? "", applicationUrl: job?.applicationUrl ?? "", discoveryUrl: job?.discoveryUrl ?? "",
    sourcePlatform: job?.sourcePlatform ?? seed?.sourcePlatform ?? "手动录入", sourceJobId: job?.sourceJobId ?? seed?.sourceJobId ?? "", sourcePublishedText: job?.sourcePublishedText ?? seed?.sourcePublishedText ?? "",
    market: job?.market ?? "unknown", workMode: job?.workMode ?? "unknown", status: job?.status ?? "unknown",
    employmentType: job?.employmentType ?? "unknown", publisherType: job?.publisherType ?? "unknown",
    country: job?.location.country ?? "", region: job?.location.region ?? "", city: job?.location.city ?? "", remoteEligibleRegions: job?.remoteEligibleRegions.join("、") ?? "",
    salaryText: job?.salaryText ?? "", sourcePublishedAt: inputDate(job?.sourcePublishedAt ?? seed?.sourcePublishedAt), sourceUpdatedAt: inputDate(job?.sourceUpdatedAt), lastVerifiedAt: inputDate(job?.lastVerifiedAt), lastVerificationMethod: job?.lastVerificationMethod ?? "unknown",
    applicationDeadlineText: job?.applicationDeadlineText ?? "", applicationDeadlineDate: job?.applicationDeadlineDate ?? "",
  };
}

const MAX_PREPARATION_JD = 64_000;
const MAX_SAVED_JD = 120_000;

type DraftErrors = Partial<Record<keyof Draft, string>>;
function validateDraft(draft: Draft, t: (zh: string, en: string) => string, submitted = true): DraftErrors {
  const errors: DraftErrors = {};
  if (draft.description.length > MAX_SAVED_JD) {
    errors.description = t("原文超过 120,000 字符。请保留原始文件并缩短后再保存。", "The JD exceeds 120,000 characters. Keep the original file and shorten this copy before saving.");
  }
  if (!submitted) return errors;
  if (!draft.company.trim()) errors.company = t("请填写公司名称。", "Enter a company name.");
  if (!draft.title.trim()) errors.title = t("请填写岗位名称。", "Enter a job title.");
  if (!draft.sourcePlatform.trim()) errors.sourcePlatform = t("请填写来源平台，例如「手动录入」。", "Enter a source platform, such as “Manual entry”.");
  else if (draft.sourcePlatform.length > 200) errors.sourcePlatform = t("来源平台不能超过 200 个字符。", "Use at most 200 characters for the source platform.");
  for (const key of ["sourceUrl", "applicationUrl", "discoveryUrl"] as const) {
    try { normalizeOpportunityUrl(draft[key]); }
    catch {
      errors[key] = draft[key].length > 8_000
        ? t("链接不能超过 8,000 个字符。", "Use a link of at most 8,000 characters.")
        : t("请填写不含账号密码的完整 HTTP 或 HTTPS 链接。", "Enter a full HTTP or HTTPS link without a username or password.");
    }
  }
  return errors;
}

function revealDraftField(field: HTMLElement) {
  const section = field.closest("details");
  if (section) section.open = true;
  field.focus({ preventScroll: true });
  field.scrollIntoView?.({ block: "center" });
}

// Textarea selections count CRLF as one character. Snapshot offsets refer to the unmodified source.
function originalOffset(text: string, offset: number) {
  let actual = offset;
  for (const match of text.matchAll(/\r\n/g)) {
    if (match.index! >= actual) break;
    actual++;
  }
  return actual;
}

function JdRangePicker({ text, disabled, onUse, onAnalyze }: {
  text: string;
  disabled: boolean;
  onUse?: (quote: string) => void;
  onAnalyze: (quote: string) => void;
}) {
  const { t } = useUiPreferences();
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const from = Number(start) - 1;
  const to = Number(end);
  const valid = Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from < to && to <= text.length;
  const quote = valid ? text.slice(from, to) : "";
  const allowed = !!quote.trim() && quote.length <= MAX_PREPARATION_JD && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(quote);
  return <section className="opportunity-range" aria-label={t("选择 JD 范围", "Choose JD range")}>
    <p>{t(`完整原文共 ${text.length} 字符。请选中职责与要求，或填写起止位置。每次最多使用 64,000 字符。`,
      `The full JD has ${text.length} characters. Select the requirements or enter positions, up to 64,000 characters.`)}</p>
    <textarea readOnly rows={7} value={text} aria-label={t("选取 JD 原文", "Select original JD text")} onSelect={event => {
      const { selectionStart, selectionEnd } = event.currentTarget;
      if (selectionStart === selectionEnd) return;
      setStart(String(originalOffset(text, selectionStart) + 1));
      setEnd(String(originalOffset(text, selectionEnd)));
    }} />
    <div className="opportunity-range-controls">
      <label>{t("起始位置", "Start")}<input type="number" min={1} max={text.length} value={start} onChange={event => setStart(event.target.value)} /></label>
      <label>{t("结束位置", "End")}<input type="number" min={1} max={text.length} value={end} onChange={event => setEnd(event.target.value)} /></label>
      {onUse && <button type="button" className="studio-button primary" disabled={disabled || !allowed} onClick={() => onUse(quote)}>
        {t("用选段准备简历", "Prepare with selection")}
      </button>}
      <button type="button" className="studio-button" disabled={disabled || !allowed} onClick={() => onAnalyze(quote)}>
        {t("分析选段", "Analyze selection")}
      </button>
    </div>
    {start && end && <p role="status">{allowed
      ? t(`本次使用第 ${start}–${end} 位，共 ${quote.length} 字符。其余 ${text.length - quote.length} 字符保留在原文。`,
        `Using positions ${start}–${end} (${quote.length} characters). The other ${text.length - quote.length} characters stay in the original.`)
      : t("请选择连续且非空的原文，长度不超过 64,000 字符。", "Select a nonempty continuous passage of up to 64,000 characters.")}</p>}
    {allowed && <details><summary>{t("预览本次使用的原文", "Preview selected passage")}</summary><pre>{quote}</pre></details>}
  </section>;
}

function pendingResult(job: Opportunity) {
  const pending = job.application.pendingSubmissions?.[0];
  if (pending) return { id: pending.id, manual: true };
  const plan = job.deliveryPlans?.find(item => item.status === "handed_off" || item.status === "outcome_unknown");
  return plan && { id: plan.id, manual: false };
}

export function OpportunityWorkspace({ active = true, workspaceKey, seed, onSeedConsumed, focusOpportunityId, focusAction, onFocusOpportunityConsumed, onAnalyze, onOpenAtlas, onCreateResume, onPrepare, hasPreparation, renderResumeActions, renderInterviewNotes, onOpenJd, onOpenNetworkSettings, getCurrentResumeMaterial, getDecisionEvidence, getDecisionContext, linkedResumeNames }: Props) {
  const { t, locale } = useUiPreferences();
  const uiTextRef = useRef(t);
  uiTextRef.current = t;

const STAGES: Record<Opportunity["application"]["stage"], string> = { saved: t("未开始", "Not started"), evaluating: t("待评估", "To evaluate"), preparing: t("准备中", "Preparing"), applied: t("已投递", "Applied"), interview: t("面试中", "Interviewing"), offer: "Offer", rejected: t("未通过", "Rejected"), withdrawn: t("已撤回", "Withdrawn") };
const MARKETS = { all: t("全部机会", "All opportunities"), domestic: t("国内", "China"), overseas: t("海外", "International"), unknown: t("地区待确认", "Market unconfirmed") } as const;
const MODES = { unknown: t("未提供", "Not provided"), "on-site": t("现场办公", "On site"), hybrid: t("混合办公", "Hybrid"), remote: t("远程", "Remote") } as const;
const JOB_STATUS = { open: t("开放", "Open"), closed: t("已关闭", "Closed"), unknown: t("待核验", "Unverified") } as const;
const EMPLOYMENT = { unknown: t("未分类", "Unclassified"), social: t("社招", "Experienced hires"), campus: t("校招", "Graduate hiring"), internship: t("实习", "Internship") } as const;
const PUBLISHERS = { unknown: t("未核实", "Unverified"), company: t("企业", "Company"), recruiter: t("猎头", "Recruiter"), agency: t("中介", "Agency") } as const;
function displayDate(value?: string) { return value ? opportunityDateTimeInput(value).replace("T", " ") : t("未提供", "Not provided"); }
function locationText(job: Opportunity) { return [job.location.country, job.location.region, job.location.city].filter(Boolean).join(" · ") || t("地点待确认", "Location unconfirmed"); }

  const confirmAction = useConfirm();
  const [initial] = useState(readOpportunityLibrary);
  const [library, setLibrary] = useState(initial.library);
  const [error, setError] = useState(initial.error ?? "");
  const [notice, setNotice] = useState("");
  const [recoveryRaw, setRecoveryRaw] = useState(initial.recoveryRaw);
  const [conflict, setConflict] = useState(false);
  const [initialContinuity] = useState(() => readSessionContinuity()?.opportunities);
  const [filters, setFilters] = useState<OpportunityFilters>(() => (initialContinuity?.filters as OpportunityFilters | undefined) ?? {});
  const [board, setBoard] = useState(() => initialContinuity?.viewMode === "board");
  const [compact, setCompact] = useState(() => initialContinuity?.viewMode === "compact");
  const [showEvaluation, setShowEvaluation] = useState(() => initialContinuity?.showEvaluation ?? false);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (focusOpportunityId) return null;
    const savedId = initialContinuity?.selectedId;
    return savedId && initial.library.jobs.some((job) => job.id === savedId) ? savedId : null;
  });
  const opportunityUserInteractedRef = useRef(false);
  const opportunityHydrateMountRef = useRef(true);
  useEffect(() => {
    return subscribeSessionContinuityHydrated((snapshot) => {
      if (opportunityUserInteractedRef.current || focusOpportunityId || !snapshot.opportunities) return;
      const saved = snapshot.opportunities;
      if (saved.filters) setFilters(saved.filters as OpportunityFilters);
      if (saved.viewMode) {
        setBoard(saved.viewMode === "board");
        setCompact(saved.viewMode === "compact");
      }
      if (typeof saved.showEvaluation === "boolean") setShowEvaluation(saved.showEvaluation);
      if (saved.selectedId && library.jobs.some((job) => job.id === saved.selectedId)) {
        setSelectedId(saved.selectedId);
      }
    });
  }, [focusOpportunityId, library.jobs]);
  useEffect(() => {
    if (opportunityHydrateMountRef.current) {
      opportunityHydrateMountRef.current = false;
      return;
    }
    opportunityUserInteractedRef.current = true;
    const viewMode = board ? "board" : compact ? "compact" : "cards";
    const cleanFilters: Record<string, string> = {};
    for (const [k, v] of Object.entries(filters)) {
      if (typeof v === "string" && v.length > 0) cleanFilters[k] = v;
    }
    patchSessionContinuity("opportunities", {
      filters: cleanFilters,
      selectedId,
      viewMode,
      showEvaluation,
    });
  }, [filters, selectedId, board, compact, showEvaluation]);
  const [editing, setEditing] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => createDraft());
  const draftId = useId();
  const [validationAttempt, setValidationAttempt] = useState(0);
  const draftErrors: DraftErrors = editing ? validateDraft(draft, t, validationAttempt > 0) : {};
  const [formCollectedAt, setFormCollectedAt] = useState<string | undefined>();
  const [formPublishedAt, setFormPublishedAt] = useState<string | undefined>();
  const [duplicate, setDuplicate] = useState<{ draft: Draft; manual: boolean } | null>(null);
  const [choosingRange, setChoosingRange] = useState(false);
  const handledSeed = useRef<string | null>(null);
  const focusJd = useRef(false);
  const [notes, setNotes] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [nextActionAt, setNextActionAt] = useState("");
  const [channel, setChannel] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactDetails, setContactDetails] = useState("");
  const [communicationDirty, setCommunicationDirty] = useState(false);
  const [reviewDirty, setReviewDirty] = useState(false);
  const [deliveryDirty, setDeliveryDirty] = useState(false);
  const [activityEditor, setActivityEditor] = useState<ActivityEditor | null>(null);
  const [focusRequest, setFocusRequest] = useState<OpportunityActionTarget | null>(null);
  const [unwrittenNotes, setUnwrittenNotes] = useState<Set<string>>(() => new Set());
  const reportNoteWrite = useCallback((roundId: string, unsaved: boolean) => {
    setUnwrittenNotes(current => {
      if (current.has(roundId) === unsaved) return current;
      const next = new Set(current);
      if (unsaved) next.add(roundId);
      else next.delete(roundId);
      return next;
    });
  }, []);
  const fileInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const viewToggleRef = useRef<HTMLDivElement>(null);
  const pendingImport = useRef(false);
  const [viewThumb, setViewThumb] = useState<{ left: number; right: number } | null>(null);
  const activeViewIndex = board ? 2 : compact ? 1 : 0;

  useLayoutEffect(() => {
    let rafId = 0;
    const syncThumb = () => {
      const container = viewToggleRef.current;
      if (!container) {
        setViewThumb(null);
        return;
      }
      const buttons = container.querySelectorAll<HTMLButtonElement>("button");
      const activeBtn = buttons[activeViewIndex];
      const containerWidth = container.clientWidth;
      if (!activeBtn || containerWidth <= 0 || activeBtn.offsetWidth <= 0) {
        setViewThumb(null);
        return;
      }
      const left = activeBtn.offsetLeft;
      const right = Math.max(0, containerWidth - (left + activeBtn.offsetWidth));
      setViewThumb({ left, right });
    };
    const scheduleSync = () => {
      if (IS_HAPPY_DOM_ENV || typeof window.requestAnimationFrame !== "function") {
        syncThumb();
        return;
      }
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncThumb();
      });
    };
    scheduleSync();
    window.addEventListener("resize", scheduleSync);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", scheduleSync);
    };
  }, [activeViewIndex, library.jobs.length, locale]);
  const jobs = useMemo(() => queryOpportunities(library, filters), [library, filters]);
  // Changing a bookmark must not dismiss a scheduled follow-up.
  const followupJobs = useMemo(() => filters.bookmark && filters.bookmark !== "all"
    ? queryOpportunities(library, { ...filters, bookmark: "all" })
    : jobs, [library, filters, jobs]);
  const stats = useMemo(() => summarizeOpportunities(jobs), [jobs]);
  const allStats = useMemo(() => summarizeOpportunities(library.jobs), [library.jobs]);
  const selected = library.jobs.find((job) => job.id === selectedId);
  const [pickedMaterial, setPickedMaterial] = useState<{ jobId: string; materialId: string }>();
  const preparedMaterial = selected && (selected.materials.find(item => pickedMaterial?.jobId === selected.id && pickedMaterial.materialId === item.id) ?? pinnedMaterial(selected));
  const pending = selected && pendingResult(selected);
  const hasSubmitted = !!(selected?.application.applications?.length || selected?.application.submittedAt);
  const interviewNext = selected?.application.stage === "applied" || selected?.application.stage === "interview";
  const followupNext = selected?.application.stage === "offer";
  const prepareNext = !pending && !interviewNext && !followupNext && !preparedMaterial;
  const jdChanged = !!selected && !!duplicate?.draft.description.trim() && duplicate.draft.description !== selected.description;
  const evaluationSummary = showEvaluation ? summarizeOpportunityEvaluations(consentedOpportunityEvaluations(library)) : undefined;
  const currentSelection = useRef(selectedId);
  currentSelection.current = selectedId;
  const currentRevision = useRef(library.revision);
  currentRevision.current = library.revision;
  function assertSelected(jobId: string, revision: number) {
    if (currentSelection.current !== jobId || currentRevision.current !== revision) throw new Error(t("岗位或记录已变化，请重新核对。", "The opportunity or its records changed. Please review again."));
  }
  const followupDirty = !!selected && (notes !== selected.application.notes || nextAction !== selected.application.nextAction || nextActionAt !== inputDate(selected.application.nextActionAt) || channel !== selected.application.channel || contactName !== selected.application.contactName || contactDetails !== selected.application.contactDetails);
  const unsaved = draftDirty || followupDirty || communicationDirty || reviewDirty || deliveryDirty || !!duplicate?.manual || !!activityEditor || unwrittenNotes.size > 0;
  const busy = editing || unsaved || !!duplicate || choosingRange || conflict || recoveryRaw !== undefined;
  useEffect(() => {
    if (!unsaved) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", protect); return () => window.removeEventListener("beforeunload", protect);
  }, [unsaved]);

  const receiveLibraryUpdate = useEffectEvent(() => {
    const latest = readOpportunityLibrary();
    if (latest.error) {
      setConflict(true);
      setError(latest.error);
      return;
    }
    if (latest.library.revision === currentRevision.current) return;
    const targetId = editing ? editingId : selectedId;
    const previous = targetId && library.jobs.find(item => item.id === targetId);
    const next = targetId && latest.library.jobs.find(item => item.id === targetId);
    const targetChanged = !!targetId && JSON.stringify(previous) !== JSON.stringify(next);
    if (targetChanged && busy) {
      setConflict(true);
      setError(t("当前岗位已在别处更新。请先保留本页输入，再重新读取。", "This job was updated elsewhere. Keep a copy of your edits before reloading."));
      return;
    }
    // Changes to other jobs can safely advance the library revision even while typing.
    setLibrary(latest.library);
    if (targetChanged) {
      if (next) openJob(next);
      else resetDialog();
    }
  });
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      const local = privateStorageEvent(event);
      if (local && (local.key === OPPORTUNITY_STORAGE_KEY || local.key === null)) receiveLibraryUpdate();
    };
    const unsubscribe = subscribeShellEvent("betterme:opportunities-updated", () => receiveLibraryUpdate());
    window.addEventListener("storage", changed);
    return () => { unsubscribe(); window.removeEventListener("storage", changed); };
  }, []);
  const receiveSeed = useEffectEvent((incoming: OpportunitySeed) => {
    const fields = createDraft(undefined, incoming);
    setFormCollectedAt(incoming.collectedAt);
    setFormPublishedAt(incoming.sourcePublishedAt);
    setError("");
    setNotice("");
    const latest = readOpportunityLibrary();
    if (!latest.error) setLibrary(latest.library);
    const complete = fields.company.trim() && fields.title.trim() && fields.company !== "目标企业" && fields.title !== "目标岗位";
    if (complete && !latest.error) {
      try {
        const result = addOpportunity(latest.library, {
          company: fields.company, title: fields.title, description: fields.description,
          sourceUrl: fields.sourceUrl, sourcePlatform: fields.sourcePlatform, sourceJobId: fields.sourceJobId || undefined,
          sourcePublishedText: fields.sourcePublishedText, sourcePublishedAt: incoming.sourcePublishedAt,
          ...(incoming.collectedAt ? { collectedAt: incoming.collectedAt } : {}),
        });
        if (result.duplicate) {
          if (openDuplicate(result.library, result.job, fields, false)) return;
        } else if (commit(result.library)) {
          openJob(result.job);
          setNotice(t("已收藏到机会库", "Saved to opportunities"));
          return;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t("请核对岗位信息。", "Review the job details."));
      }
    }
    if (latest.error) setError(latest.error);
    setDraft(fields);
    setDraftDirty(true);
    setEditingId(null);
    setEditing(true);
    setSelectedId(null);
  });
  useEffect(() => {
    if (!seed || busy || handledSeed.current === seed.token) return;
    handledSeed.current = seed.token;
    receiveSeed(seed);
    onSeedConsumed();
  }, [seed, busy, onSeedConsumed]);
  const receiveFocus = useEffectEvent((id: string) => {
    const latest = readOpportunityLibrary();
    if (latest.error) { setError(latest.error); return; }
    const target = latest.library.jobs.find(item => item.id === id);
    if (!target) { setError(uiTextRef.current("未找到目标岗位，请重新读取机会库。", "Job not found. Reload your opportunities.")); return; }
    if (latest.library.revision !== library.revision) setLibrary(latest.library);
    openJob(target, focusAction ?? undefined);
    onFocusOpportunityConsumed?.();
  });
  useEffect(() => {
    if (active && focusOpportunityId && !busy && !seed) receiveFocus(focusOpportunityId);
  }, [active, focusOpportunityId, focusAction, busy, seed, library.revision]);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (!editing && !selectedId) {
      if (node.open) {
        node.close();
        // The empty-state trigger unmounts when the first job is saved.
        const trigger = dialogTrigger.current;
        if (trigger?.isConnected) trigger.focus();
        if (document.activeElement === document.body || node.contains(document.activeElement)) createButton.current?.focus();
      }
      dialogTrigger.current = null;
      return;
    }
    if (!node.open) {
      const trigger = document.activeElement;
      dialogTrigger.current = trigger instanceof HTMLElement && node.parentElement?.contains(trigger) ? trigger : null;
      node.showModal();
    }
    node.scrollTop = 0;
    const selector = editing ? (focusJd.current ? ".opportunity-form textarea" : ".opportunity-form input") : "#opportunity-dialog-title";
    const target = node.querySelector<HTMLElement>(selector);
    if (target && editing && focusJd.current) revealDraftField(target);
    else target?.focus({ preventScroll: true });
    focusJd.current = false;
  }, [editing, selectedId]);

  useLayoutEffect(() => {
    if (!validationAttempt) return;
    const invalid = dialog.current?.querySelector<HTMLElement>('.opportunity-form [aria-invalid="true"]');
    if (invalid) revealDraftField(invalid);
  }, [validationAttempt]);

  useEffect(() => {
    const node = dialog.current;
    if (!node?.open || !focusRequest || editing || !selectedId) return;
    const { section, itemId } = focusRequest;
    if (section === "review" && itemId) return; // The requested note may mount lazily.
    const anchors = node.querySelectorAll<HTMLElement>("[data-application-id], [data-interview-id], [data-delivery-plan-id]");
    const item = itemId && (section === "delivery" || section === "interview")
      ? [...anchors].find(el => (section === "interview" ? el.dataset.interviewId : el.dataset.applicationId ?? el.dataset.deliveryPlanId) === itemId)
      : undefined;
    const target = item ?? node.querySelector<HTMLElement>(`[data-opportunity-section="${section}"]`);
    if (!target) return;
    const details = target.closest("details");
    if (details) details.open = true;
    const control = target.querySelector<HTMLElement>("form input:not([type=hidden]), form select, form textarea") ?? target;
    control.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest" });
  }, [focusRequest, editing, selectedId]);

  useEffect(() => {
    const save = (event: KeyboardEvent) => {
      if (!dialog.current?.open || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s" || event.shiftKey) return;
      event.preventDefault();
      const focusedForm = event.target instanceof Element ? event.target.closest("form") : null;
      if (focusedForm?.matches(".opportunity-activity-form, .delivery-receipt")) return;
      const form = focusedForm && dialog.current.contains(focusedForm) ? focusedForm : dialog.current.querySelector<HTMLFormElement>("form.opportunity-form");
      if (form) form.requestSubmit();
      else dialog.current.querySelector<HTMLButtonElement>("[data-save-followup]")?.click();
    };
    window.addEventListener("keydown", save);
    return () => window.removeEventListener("keydown", save);
  }, []);

  function commit(next: OpportunityLibrary) {
    try {
      const saved = saveOpportunityLibrary(next);
      currentRevision.current = saved.revision;
      setLibrary(saved);
      setError("");
      setNotice(t("已保存到此浏览器", "Saved in this browser"));
      emitShellEvent("betterme:opportunities-updated");
      return true;
    }
    catch (err) { const message = err instanceof Error ? err.message : t("岗位保存失败，请导出备份。", "Could not save the job. Export a backup."); setError(message); if (message.includes("另一个窗口")) setConflict(true); return false; }
  }
  async function captureResumeMaterialFor(job: Opportunity): Promise<string | undefined> {
    try {
      const identity = captureIdentityLease(); identity.assert();
      const material = await getCurrentResumeMaterial(); identity.assert(); assertSelected(job.id, library.revision);
      if (!await confirmAction(t(`记录《${material.resumeName}》作为这个岗位的材料快照？`, `Save “${material.resumeName}” as a material snapshot for this job?`), { title: t("保存当时的简历材料", "Save the current resume material"), confirmLabel: t("记录快照", "Save snapshot") })) return undefined;
      identity.assert(); assertSelected(job.id, library.revision);
      const next = recordOpportunityMaterial(library, job.id, material);
      return commit(next) ? next.jobs.find(row => row.id === job.id)?.materials.at(-1)?.id : undefined;
    } catch (err) { setError(err instanceof Error ? err.message : t("快照失败。", "Could not save the snapshot.")); return undefined; }
  }
  async function removeMaterial(job: Opportunity, materialId: string) {
    try {
      const identity = captureIdentityLease();
      const next = deleteOpportunityMaterial(library, job.id, materialId);
      if (!await confirmAction(t("删除这份材料快照？其他快照和简历保留。", "Delete this material snapshot? Other snapshots and resumes are kept."),
        { title: t("删除材料快照", "Delete material snapshot"), confirmLabel: t("删除快照", "Delete snapshot"), danger: true })) return;
      identity.assert();
      assertSelected(job.id, library.revision);
      commit(next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("材料快照删除失败。", "Could not delete the material snapshot."));
      dialog.current?.scrollTo?.({ top: 0 });
    }
  }
  function pinEdition(job: Opportunity, material: Omit<OpportunityMaterial, "id" | "createdAt">, existingId?: string) {
    try {
      assertSelected(job.id, library.revision);
      if (pendingResult(job)) throw Error(t("请先核实上次投递结果，再选择新材料。", "Verify the previous outcome before selecting a new resume."));
      if (conflict || recoveryRaw !== undefined || readOpportunityLibrary().library.revision !== library.revision) {
        throw Error(t("岗位已变化，请刷新后选择材料。", "Reload the job before selecting a resume."));
      }
      const existing = job.materials.find(row => row.id === existingId && row.resumeViewId === material.resumeViewId
        && row.markdown === material.markdown && row.locale === material.locale);
      const next = existing ? library : recordOpportunityMaterial(library, job.id, material);
      const id = existing?.id ?? next.jobs.find(row => row.id === job.id)?.materials.at(-1)?.id;
      if (!id || (next !== library && !commit(next))) return false;
      setPickedMaterial({ jobId: job.id, materialId: id });
      rememberMaterial(job.id, id);
      setNotice(t(`已选《${material.resumeName}》。请在原站提交后记录结果。`, `Selected ${material.resumeName}. Record the result after submitting.`));
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : t("未能选择材料，请重试。", "Could not select the resume. Try again."));
      return false;
    }
  }
  function toggleBookmark(job: Opportunity) {
    const starred = !!job.unstarredAt;
    try {
      if (!commit(setOpportunityStarred(library, job.id, starred))) return;
      setNotice(starred ? t("已恢复收藏", "Saved again") : t("已取消收藏，岗位记录与跟进提醒已保留。", "Unsaved. Job records and reminders are retained."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("收藏状态更新失败。", "Could not update the bookmark."));
    }
  }
  async function permanentlyDeleteJob(job: Opportunity) {
    try {
      const identity = captureIdentityLease();
      if (hasInterviewNotesForJob(job.id)) {
        setError(t("当前账号在这个岗位下仍有面试笔记或草稿。请先在对应文档中处理笔记，或选择取消收藏。", "This job has interview notes or drafts. Manage them in their original documents first, or unsave the job."));
        dialog.current?.scrollTo?.({ top: 0 });
        return;
      }
      if (!await canLeave()) return;
      identity.assert();
      assertSelected(job.id, library.revision);
      const { history, communications, actions, nextActionAt } = job.application;
      const message = t(
        `永久删除「${job.company} · ${job.title}」及其 ${job.application.applications?.length ?? 0} 次投递、${job.application.interviews?.length ?? 0} 场面试、${history.length} 条阶段记录、${communications.length} 条沟通、${job.materials.length} 份材料、${job.deliveryPlans?.length ?? 0} 张投递行动卡、${actions?.length ?? 0} 条行动复盘和 ${nextActionAt ? 1 : 0} 项跟进提醒？此操作无法撤销。`,
        `Permanently delete “${job.company} · ${job.title}” with ${job.application.applications?.length ?? 0} submissions, ${job.application.interviews?.length ?? 0} interviews, ${history.length} stage records, ${communications.length} communications, ${job.materials.length} snapshots, ${job.deliveryPlans?.length ?? 0} delivery plans, ${actions?.length ?? 0} action reviews and ${nextActionAt ? 1 : 0} reminders? This cannot be undone.`,
      );
      if (!await confirmAction(message, { title: t("永久删除岗位记录", "Permanently delete job record"), confirmLabel: t("永久删除", "Delete permanently"), danger: true })) return;
      identity.assert();
      assertSelected(job.id, library.revision);
      if (!commit(deleteOpportunity(library, job.id))) return;
      resetDialog();
      setNotice(t("已永久删除岗位记录", "Job record permanently deleted"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("岗位删除失败。", "Could not delete the job."));
    }
  }
  async function canLeave() {
    if (!unsaved && !dialog.current?.querySelector("[data-interview-note-unsaved=true]")) return true;
    return confirmAction(t("有未保存的岗位、面试或跟进内容，确认放弃这些修改？", "Discard unsaved job details, interview notes or follow-ups?"),
      { title: t("未保存的求职记录", "Unsaved job search records"), confirmLabel: t("放弃修改", "Discard changes") });
  }
  function resetDialog() {
    setEditing(false);
    setValidationAttempt(0);
    setDraftDirty(false);
    setSelectedId(null);
    setCommunicationDirty(false);
    setReviewDirty(false);
    setDeliveryDirty(false);
    setActivityEditor(null);
    setFocusRequest(null);
    setUnwrittenNotes(current => current.size ? new Set() : current);
    setDuplicate(null);
    setChoosingRange(false);
  }
  async function reload() {
    if (!await canLeave()) return;
    const result = readOpportunityLibrary(); setLibrary(result.library); setError(result.error ?? ""); setRecoveryRaw(result.recoveryRaw); setConflict(false); resetDialog();
  }
  function openJob(job: Opportunity, target?: OpportunityActionTarget) {
    if (selectedId === job.id && !editing && dialog.current?.open) {
      dialog.current.scrollTop = 0;
      dialog.current.querySelector<HTMLElement>("#opportunity-dialog-title")?.focus({ preventScroll: true });
    }
    resetDialog();
    if (target) setFocusRequest({ ...target });
    setSelectedId(job.id); setNotes(job.application.notes); setNextAction(job.application.nextAction); setNextActionAt(inputDate(job.application.nextActionAt)); setChannel(job.application.channel); setContactName(job.application.contactName); setContactDetails(job.application.contactDetails); setError(""); setNotice("");
  }
  function openCreate() { setDraft(createDraft()); setDraftDirty(false); setEditingId(null); setFormCollectedAt(undefined); setFormPublishedAt(undefined); setSelectedId(null); setEditing(true); setError(""); setNotice(""); }
  async function closeDialog() {
    if (!await canLeave()) return;
    if (editing && !conflict && recoveryRaw === undefined) setError("");
    resetDialog();
  }
  async function editJob(job: Opportunity, focusDescription = false) {
    if (!await canLeave()) return;
    resetDialog();
    focusJd.current = focusDescription;
    setEditingId(job.id);
    setDraft(createDraft(job));
    setFormCollectedAt(undefined);
    setFormPublishedAt(undefined);
    setEditing(true);
    setError("");
    setNotice("");
  }
  function openDuplicate(source: OpportunityLibrary, job: Opportunity, fields: Draft, manual: boolean) {
    const restored = setOpportunityStarred(source, job.id, true);
    if (restored !== source && !commit(restored)) return false;
    openJob(job);
    if (manual || (fields.description.trim() && fields.description !== job.description)) setDuplicate({ draft: fields, manual });
    setNotice(job.unstarredAt ? t("已恢复原岗位的收藏", "Saved the existing job again") : t("已打开已有岗位", "Opened the existing job"));
    return true;
  }
  function saveNewJd(job: Opportunity, description: string) {
    try {
      const before = job.description.trim() ? freezeOpportunityJd(library, job.id).library : library;
      const updated = updateOpportunity(before, job.id, { description });
      if (!commit(freezeOpportunityJd(updated, job.id).library)) return;
      setDuplicate(null);
      setChoosingRange(false);
      setNotice(t("已保存新版 JD，原有投递记录和历史版本已保留。", "New JD saved. Application records and previous versions are retained."));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("保存新版 JD 失败。", "Could not save the new JD."));
    }
  }
  function startPreparation(source: OpportunityLibrary, job: Opportunity, quote: string) {
    if (!onPrepare || !quote.trim() || quote.length > MAX_PREPARATION_JD || !job.description.includes(quote)) return;
    const frozen = freezeOpportunityJd(source, job.id);
    if (frozen.library !== library) {
      if (!commit(frozen.library)) return;
    } else {
      const latest = readOpportunityLibrary();
      if (latest.error || latest.library.revision !== library.revision) {
        setError(latest.error ?? t("岗位已更新，请重新读取后准备简历。", "The job changed. Reload before preparing."));
        setConflict(true);
        return;
      }
    }
    resetDialog();
    dialog.current?.close();
    onPrepare(frozen.library.jobs.find(item => item.id === job.id)!, quote, frozen.jdSnapshotId);
  }
  async function prepareExisting(job: Opportunity, quote: string) {
    try {
      const identity = captureIdentityLease();
      if (!await canLeave()) return;
      identity.assert();
      assertSelected(job.id, library.revision);
      startPreparation(library, job, quote);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("准备简历失败。", "Could not prepare your resume."));
    }
  }
  async function analyzeJob(job: Opportunity, quote: string) {
    if (quote.length > MAX_PREPARATION_JD) { setChoosingRange(true); return; }
    if (!await canLeave()) return;
    resetDialog();
    dialog.current?.close();
    onAnalyze(quote === job.description ? job : { ...job, description: quote });
  }
  function saveDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (conflict || recoveryRaw !== undefined) return;
    setError("");
    if (Object.keys(validateDraft(draft, t)).length) {
      setValidationAttempt(attempt => attempt + 1);
      return;
    }
    // Keep native date and time constraints after checking whitespace and URLs in field order.
    if (!event.currentTarget.reportValidity()) return;
    try {
      const prepare = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "prepare" && !!onPrepare;
      const original = editingId ? library.jobs.find((job) => job.id === editingId) : undefined;
      const input: OpportunityInput = {
        company: draft.company, title: draft.title, description: draft.description, sourceUrl: draft.sourceUrl,
        applicationUrl: draft.applicationUrl, discoveryUrl: draft.discoveryUrl, sourcePlatform: draft.sourcePlatform,
        sourceJobId: draft.sourceJobId || undefined, sourcePublishedText: draft.sourcePublishedText,
        applicationDeadlineText: draft.applicationDeadlineText, applicationDeadlineDate: draft.applicationDeadlineDate,
        market: draft.market, workMode: draft.workMode, status: draft.status, employmentType: draft.employmentType, publisherType: draft.publisherType,
        location: { country: draft.country, region: draft.region, city: draft.city }, salaryText: draft.salaryText,
        remoteEligibleRegions: draft.remoteEligibleRegions.split(/[,，、\n]/).map((value) => value.trim()).filter(Boolean),
        sourcePublishedAt: parseInputDate(draft.sourcePublishedAt, original?.sourcePublishedAt ?? formPublishedAt), sourceUpdatedAt: parseInputDate(draft.sourceUpdatedAt, original?.sourceUpdatedAt), lastVerifiedAt: parseInputDate(draft.lastVerifiedAt, original?.lastVerifiedAt), lastVerificationMethod: draft.lastVerificationMethod,
        ...(formCollectedAt ? { collectedAt: formCollectedAt } : {}),
      };
      let next: OpportunityLibrary;
      let job: Opportunity;
      if (editingId && original) {
        const base = original.description.trim() && original.description !== input.description
          ? freezeOpportunityJd(library, editingId).library : library;
        next = updateOpportunity(base, editingId, input);
        job = next.jobs.find(item => item.id === editingId)!;
      } else {
        if (editingId) throw new Error(t("岗位已移除，请重新读取。", "The job has been removed. Reload your opportunities."));
        const result = addOpportunity(library, input);
        if (result.duplicate) { openDuplicate(result.library, result.job, draft, true); return; }
        next = result.library;
        job = result.job;
      }
      if (prepare && job.description.trim() && job.description.length <= MAX_PREPARATION_JD) {
        startPreparation(next, job, job.description);
      } else if (commit(next)) {
        openJob(job);
        setChoosingRange(prepare && job.description.length > MAX_PREPARATION_JD);
      }
    } catch (err) { setError(err instanceof Error ? err.message : t("请检查岗位信息。", "Please check the job details.")); }
  }
  function beginActivity(job: Opportunity, kind: ActivityEditor["kind"], pendingId?: string) {
    if (activityEditor) return;
    if (selectedId !== job.id) openJob(job);
    const unknown = pendingResult(job);
    if (kind === "submission" && unknown && !pendingId && !unknown.manual) {
      setFocusRequest({ section: "delivery", itemId: unknown.id });
      return;
    }
    const id = pendingId ?? (kind === "submission" && unknown?.manual ? unknown.id : crypto.randomUUID());
    setActivityEditor({ kind, id });
    setFocusRequest({ section: kind === "submission" ? "delivery" : "interview", itemId: kind === "schedule" ? id : undefined });
    setNotice("");
    setError("");
  }
  function commitActivity(next: OpportunityLibrary, notice: string) {
    const updated = next.jobs.find(job => job.id === selectedId);
    if (!selected || !updated) return false;
    if (next === library) {
      setActivityEditor(null);
      setNotice(t("已找到相同记录，沿用原记录。", "An identical record already exists."));
      return true;
    }
    if (!commit(next)) return false;
    if (channel === selected.application.channel) setChannel(updated.application.channel);
    if (nextAction === selected.application.nextAction) setNextAction(updated.application.nextAction);
    if (nextActionAt === inputDate(selected.application.nextActionAt)) setNextActionAt(inputDate(updated.application.nextActionAt));
    if (activityEditor?.kind === "direct") setFocusRequest({ section: "review", itemId: activityEditor.id });
    setActivityEditor(null);
    setNotice(notice);
    return true;
  }
  function changeStage(job: Opportunity, stage: Opportunity["application"]["stage"]) {
    if (stage === job.application.stage) return;
    if (stage === "applied") { beginActivity(job, "submission"); return; }
    if (stage === "interview") { beginActivity(job, "invitation"); return; }
    try { commit(updateApplication(library, job.id, { stage })); }
    catch (err) { setError(err instanceof Error ? err.message : t("状态更新失败。", "Could not update the status.")); }
  }
  function saveFollowup(job: Opportunity) {
    try { if (commit(updateApplication(library, job.id, { stage: job.application.stage, notes, nextAction, nextActionAt: parseInputDate(nextActionAt, job.application.nextActionAt), channel, contactName, contactDetails }))) { setNotice(t("跟进记录已保存", "Follow-up saved")); } }
    catch (err) { setError(err instanceof Error ? err.message : t("跟进记录保存失败。", "Could not save the follow-up.")); }
  }
  async function importFile(file?: File) {
    if (!file || pendingImport.current) return;
    pendingImport.current = true;
    try {
      if (!await canLeave()) return;
      setEditing(false); setSelectedId(null); setCommunicationDirty(false);
      if (file.size > 4 * 1024 * 1024) throw new Error(t("文件超过 4MB，请拆分后再导入。", "This file exceeds 4 MB. Split it before importing."));
      const incoming = importOpportunityJson(await file.text());
      const current = readOpportunityLibrary();
      if (current.error) {
        if (current.recoveryRaw === undefined) throw new Error(current.error);
        if (!await confirmAction(t("当前机会库损坏。确认用这份有效备份恢复？原始损坏数据将另存为恢复副本，建议先下载原文。", "The opportunity library is damaged. Restore from this valid backup? The damaged data will be kept separately; download it first if possible."), { title: t("从备份恢复机会库", "Restore opportunity library"), confirmLabel: t("恢复有效备份", "Restore valid backup") })) return;
        const restored = replaceCorruptOpportunityLibrary(incoming, true); setLibrary(restored); setRecoveryRaw(undefined); setConflict(false); setError(""); setNotice(t("已从备份恢复，损坏原文已另存保护。", "Restored from backup. The damaged original is protected separately.")); return;
      }
      const merged = mergeOpportunityLibraries(current.library, incoming);
      if (commit(merged.library)) { setConflict(false); setNotice(t(`已合并 ${merged.added} 个岗位，保留 ${merged.duplicates} 个已有记录。`, `Merged ${merged.added} jobs and kept ${merged.duplicates} existing records.`)); }
    } catch (err) { setError(err instanceof Error ? err.message : t("岗位库导入失败，原数据未变。", "Could not import the job library. Existing data is unchanged.")); }
    finally { pendingImport.current = false; }
  }
  function exportJson() { try { downloadOpportunityFile(exportOpportunityJson(library), `better-me-opportunities-${new Date().toISOString().slice(0, 10)}.json`); } catch (err) { setError(String(err)); } }
  function importPublicJobs(inputs: OpportunityInput[]) {
    try {
      let next = library;
      let added = 0;
      let restored = 0;
      for (const input of inputs) {
        const result = addOpportunity(next, input);
        next = result.library;
        if (!result.duplicate) added += 1;
        else if (result.job.unstarredAt) {
          next = setOpportunityStarred(next, result.job.id, true);
          restored += 1;
        }
      }
      if (commit(next)) {
        const kept = inputs.length - added - restored;
        setNotice(t(
          `新增收藏 ${added} 个，恢复收藏 ${restored} 个，已收藏 ${kept} 个。请核对实际工作地点和市场。`,
          `Newly saved ${added}, restored ${restored}, already saved ${kept}. Review the actual work locations and markets.`,
        ));
        return true;
      }
    } catch (err) { setError(err instanceof Error ? err.message : t("公开岗位导入失败，原数据未变。", "Could not import public jobs. Existing data is unchanged.")); }
    return false;
  }
  function exportCsv() { downloadOpportunityFile(exportOpportunitiesCsv(jobs), "better-me-opportunities.csv", "text/csv;charset=utf-8"); }
  function updateDraft<K extends keyof Draft>(key: K, value: Draft[K]) { setDraftDirty(true); setDraft((current) => ({ ...current, [key]: value })); }
  function fieldFeedback(key: keyof Draft) {
    if (!draftErrors[key]) return {};
    return { "aria-invalid": true, "aria-describedby": `${draftId}-${key}-error` } as const;
  }
  function fieldError(key: keyof Draft) {
    return draftErrors[key] && <span className="opportunity-field-error" id={`${draftId}-${key}-error`} role="status">{draftErrors[key]}</span>;
  }
  function draftInput(key: "company" | "title" | "sourcePlatform" | "sourceUrl" | "applicationUrl" | "discoveryUrl", label: string, placeholder?: string) {
    const required = key === "company" || key === "title" || key === "sourcePlatform";
    return <div className="opportunity-field">
      <label>
        <span>{label}</span>
        {required && <span className="opportunity-field-required" aria-hidden="true">{t("必填", "Required")}</span>}
        <input type={required ? "text" : "url"} required={required} placeholder={placeholder}
          maxLength={key === "title" ? 300 : key === "company" ? 200 : undefined}
          value={draft[key]} onChange={event => updateDraft(key, event.target.value)} {...fieldFeedback(key)} />
      </label>
      {fieldError(key)}
    </div>;
  }
  const stageOptionEntries = useMemo(
    () => Object.entries(STAGES) as Array<[Opportunity["application"]["stage"], string]>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  );
  const sectionRef = useRef<HTMLElement>(null);
  const sidebar = useAgentSidebar();
  const register = sidebar?.register;
  const registerPaper = useCallback((element: HTMLDivElement | null) => register?.("job-review", element), [register]);
  const [slotHibernated, setSlotHibernated] = useState(false);
  useEffect(() => {
    const slot = sectionRef.current?.closest<HTMLElement>(".secondary-workspace");
    if (!slot || typeof MutationObserver !== "function") return;
    const sync = () => {
      if (slot.hidden) startTransition(() => setSlotHibernated(true));
      else setSlotHibernated(false);
    };
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(slot, { attributes: true, attributeFilter: ["hidden"] });
    return () => obs.disconnect();
  }, []);
  const hideOffscreenBody = slotHibernated && !selected && !editing;
  const [followupsReady, setFollowupsReady] = useState(IS_HAPPY_DOM_ENV);
  const [asideReady, setAsideReady] = useState(IS_HAPPY_DOM_ENV);
  useEffect(() => {
    if (hideOffscreenBody) {
      setFollowupsReady(IS_HAPPY_DOM_ENV);
      setAsideReady(IS_HAPPY_DOM_ENV);
      return;
    }
    if (IS_HAPPY_DOM_ENV || typeof window === "undefined") {
      setFollowupsReady(true);
      setAsideReady(true);
      return;
    }
    let timer1: number | undefined;
    let timer2: number | undefined;
    if (!followupsReady) {
      timer1 = window.setTimeout(() => {
        startTransition(() => {
          setFollowupsReady(true);
        });
      }, 24);
    }
    if (!asideReady) {
      timer2 = window.setTimeout(() => {
        startTransition(() => {
          setAsideReady(true);
        });
      }, 88);
    }
    return () => {
      if (timer1 !== undefined) window.clearTimeout(timer1);
      if (timer2 !== undefined) window.clearTimeout(timer2);
    };
  }, [hideOffscreenBody, followupsReady, asideReady]);
  const distributions = useMemo(() => {
    const map = new Map<string, number>();
    if (!asideReady) return map;
    for (const job of jobs) {
      const place = locationText(job);
      map.set(place, (map.get(place) ?? 0) + 1);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asideReady, jobs, locale]);

  return <section ref={sectionRef} className="opportunity-workspace" data-empty={!library.jobs.length || undefined} aria-label={t("机会与投递工作区", "Opportunities and applications workspace")}>
    {sidebar?.open && sidebar.tab === "conversation" && sidebar.conversation === "task" && !hideOffscreenBody &&
      <div className="job-review-paper" ref={registerPaper} />}
    <input type="file" hidden ref={fileInput} accept=".json,application/json" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void importFile(file); }} />
    {!hideOffscreenBody && <>
    <PageHeader
      icon={<BriefcaseBusiness size={17} />}
      title={t("机会空间", "Opportunity space")}
      meta={<StatusPill tone="neutral">{stats.total} {t("个岗位", "jobs")}</StatusPill>}
      description={t("集中管理目标岗位、投递阶段与跟进计划。", "Track target roles, application stages and follow-up plans.")}
      actions={<>
        <Button variant="secondary" size="sm" onClick={onOpenJd}><FileText size={14} />{t("导入 JD", "Import JD")}</Button>
        <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()}><Upload size={14} />{t("导入", "Import")}</Button>
        <Button variant="secondary" size="sm" onClick={exportJson}><ArrowDownToLine size={14} />{t("备份", "Back up")}</Button>
        <Button ref={createButton} variant="primary" size="sm" disabled={recoveryRaw !== undefined || conflict} onClick={openCreate}><Plus size={15} />{t("收藏岗位", "Save a job")}</Button>
      </>}
    />
    {!editing && !selectedId && (error || notice) && <div role={error ? "alert" : "status"} className={`opportunity-notice ${error ? "error" : ""}`}><span>{error || notice}</span><button onClick={reload}>{t("重新读取", "Reload")}</button>{recoveryRaw !== undefined && <><button onClick={() => downloadOpportunityFile(recoveryRaw, "better-me-opportunities-recovery.txt", "text/plain;charset=utf-8")}>{t("下载损坏原文", "Download damaged original")}</button><button onClick={async () => { if (!await confirmAction(t("已下载或确认保留损坏原文？确认后会把当前空机会库写入，并把损坏数据另存为恢复副本。", "Have you downloaded or chosen to keep the damaged original? Confirmation saves an empty library and protects the damaged data separately."), { title: t("恢复空白机会库", "Create an empty opportunity library"), confirmLabel: t("建立空白库", "Create empty library"), danger: true })) return; try { const result = replaceCorruptOpportunityLibrary(emptyOpportunityLibrary(), true); setLibrary(result); setRecoveryRaw(undefined); setError(""); setNotice(t("已建立空白机会库，原始损坏数据已保留为恢复副本。", "An empty library was created. The damaged original is kept as a recovery copy.")); } catch (err) { setError(err instanceof Error ? err.message : t("恢复失败，原数据仍保留。", "Recovery failed. The original data is kept.")); } }}>{t("确认恢复空白库", "Create an empty library")}</button></>}</div>}
    <div className="opportunity-stats">
      <div className="bm-tonal-card bm-card-pattern-grid bm-card-elevated bm-gradient-border opportunity-stat-card" data-featured="true">
        <span>{t("当前岗位", "Current jobs")}</span>
        <strong className="bm-bento-kpi">{stats.total}</strong>
        <small>{t("筛选可见机会", "Matching current view")}</small>
      </div>
      <div className="bm-tonal-card bm-card-pattern-grid bm-card-elevated opportunity-stat-card">
        <span>{t("公司", "Companies")}</span>
        <strong className="bm-bento-kpi">{stats.companies}</strong>
        <small>{t("目标雇主覆盖", "Distinct employers")}</small>
      </div>
      <div className="bm-tonal-card bm-card-pattern-grid bm-card-elevated opportunity-stat-card">
        <span>{t("面试中", "Interviewing")}</span>
        <strong className="bm-bento-kpi">{stats.stages.interview ?? 0}</strong>
        <small>{t("推进中面试轮次", "Active interview loops")}</small>
      </div>
      <div className="bm-tonal-card bm-card-pattern-grid bm-card-elevated opportunity-stat-card">
        <span>Offer</span>
        <strong className="bm-bento-kpi">{stats.stages.offer ?? 0}</strong>
        <small>{t("已收获录用", "Confirmed offers")}</small>
      </div>
    </div>
    {library.jobs.length > 0 && <details className="opportunity-evaluation" onToggle={event => setShowEvaluation(event.currentTarget.open)}>
      <summary><ChevronRight size={14} className="opportunity-disclosure-chevron" aria-hidden="true" /><span>{t("行动效果评审", "Review action outcomes")}</span></summary>
      {evaluationSummary && <div className="opportunity-evaluation-content"><p>{t(`已授权匿名样本 ${evaluationSummary.samples} 条 · ${evaluationSummary.readyForReview ? "达到人工扩展评审条件" : "仍需更多实际观察"}`, `${evaluationSummary.samples} authorized samples · ${evaluationSummary.readyForReview ? "Ready for human scale-up review" : "More real observations needed"}`)}</p>
        <div className="opportunity-evaluation-table"><table><thead><tr><th>{t("实际行动", "Actual action")}</th><th>{t("正向", "Positive")}</th><th>{t("中性", "Neutral")}</th><th>{t("负向", "Negative")}</th><th>{t("未知", "Unknown")}</th><th>{t("改选", "Changed")}</th></tr></thead><tbody>{evaluationSummary.comparisons.map(row => <tr key={row.action}><th>{row.action === "apply" ? t("直接投递", "Apply") : row.action === "practice" ? t("先练习", "Practise") : t("先补证", "Evidence")}</th><td>{row.positive}</td><td>{row.neutral}</td><td>{row.negative}</td><td>{row.unknown}</td><td>{row.corrections}</td></tr>)}</tbody></table></div>
        <p>{t(`独立复测：达成 ${evaluationSummary.retests.met}，未达成 ${evaluationSummary.retests.missed}，待核对 ${evaluationSummary.retests.unreviewed}，未知 ${evaluationSummary.retests.unknown}。改选后正向反馈 ${evaluationSummary.positiveCorrections} 条。`, `Independent retests: ${evaluationSummary.retests.met} met, ${evaluationSummary.retests.missed} missed, ${evaluationSummary.retests.unreviewed} awaiting review, ${evaluationSummary.retests.unknown} unknown. ${evaluationSummary.positiveCorrections} changed actions with positive feedback.`)}</p>
        <button type="button" className="studio-button" disabled={evaluationSummary.samples === 0} onClick={() => downloadOpportunityFile(exportOpportunityEvaluations(library), "better-me-evaluation-samples.json")}>{t("下载已授权匿名评审样本", "Download authorized anonymous evaluation samples")}</button></div>}
    </details>}
    {asideReady && <OpportunitySourcePanel onImport={importPublicJobs} disabled={conflict || recoveryRaw !== undefined} onOpenNetworkSettings={onOpenNetworkSettings} />}
    {library.jobs.length > 0 && <>
      <div className="opportunity-toolbar"><div className="opportunity-markets" aria-label={t("机会市场", "Job market")}>{Object.entries(MARKETS).map(([value, label]) => <button key={value} aria-pressed={(filters.market ?? "all") === value} className={(filters.market ?? "all") === value ? "active" : ""} onClick={() => setFilters((current) => ({ ...current, market: value as OpportunityFilters["market"] }))}>{label}<span>{value === "all" ? allStats.total : allStats.markets[value as keyof typeof allStats.markets] ?? 0}</span></button>)}</div><div ref={viewToggleRef} className="opportunity-view-toggle" data-thumb-ready={viewThumb ? "true" : undefined} style={viewThumb ? ({ "--thumb-left": `${viewThumb.left}px`, "--thumb-right": `${viewThumb.right}px` } as React.CSSProperties) : undefined}><span className="opportunity-view-thumb" aria-hidden="true" /><button type="button" aria-pressed={!compact && !board} className={!compact && !board ? "active" : ""} onClick={() => { setBoard(false); setCompact(false); }}>{t("3D 卡片", "3D cards")}</button><button type="button" aria-label={t("岗位列表", "Job list")} aria-pressed={compact && !board} className={compact && !board ? "active" : ""} onClick={() => { setBoard(false); setCompact(true); }}><LayoutList size={16} /></button><button type="button" aria-label={t("投递看板", "Application board")} aria-pressed={board} className={board ? "active" : ""} onClick={() => setBoard(true)}><SlidersHorizontal size={16} /></button></div></div>
      <FilterBar
        ariaLabel={t("筛选机会列表", "Filter opportunities")}
        search={{
          value: filters.search ?? "",
          onChange: (value) => setFilters({ ...filters, search: value }),
          placeholder: t("搜索公司、岗位、技能…", "Search companies, roles, skills…"),
          ariaLabel: t("搜索公司、岗位和正文", "Search companies, jobs and descriptions"),
          clearLabel: t("清除搜索", "Clear search"),
        }}
        controls={<>
          <SelectMenu
            ariaLabel={t("筛选收藏状态", "Filter bookmarks")}
            value={filters.bookmark ?? "all"}
            options={[
              { value: "all", label: t("全部收藏状态", "All bookmarks") },
              { value: "starred", label: t("已收藏", "Saved") },
              { value: "unstarred", label: t("已取消收藏", "Unsaved") },
            ]}
            onChange={(value) => setFilters({ ...filters, bookmark: value as OpportunityFilters["bookmark"] })}
          />
          <SelectMenu
            ariaLabel={t("筛选投递阶段", "Filter application stage")}
            value={filters.stage ?? "all"}
            options={[{ value: "all", label: t("全部阶段", "All stages") }, ...Object.entries(STAGES).map(([value, label]) => ({ value, label }))]}
            onChange={(value) => setFilters({ ...filters, stage: value as OpportunityFilters["stage"] })}
          />
          <SelectMenu
            ariaLabel={t("筛选岗位状态", "Filter job status")}
            value={filters.status ?? "all"}
            options={[{ value: "all", label: t("全部开放状态", "All job statuses") }, ...Object.entries(JOB_STATUS).map(([value, label]) => ({ value, label }))]}
            onChange={(value) => setFilters({ ...filters, status: value as OpportunityFilters["status"] })}
          />
          <SelectMenu
            ariaLabel={t("筛选招聘类型", "Filter hiring type")}
            value={filters.employmentType ?? "all"}
            options={[{ value: "all", label: t("社招 / 校招 / 实习", "Experienced / graduate / internship") }, ...Object.entries(EMPLOYMENT).map(([value, label]) => ({ value, label }))]}
            onChange={(value) => setFilters({ ...filters, employmentType: value as OpportunityFilters["employmentType"] })}
          />
        </>}
        actions={<>
          <Button variant="ghost" size="sm" onClick={() => setFilters({})}>{t("清除筛选", "Clear filters")}</Button>
          <Button variant="secondary" size="sm" onClick={exportCsv}><ArrowDownToLine size={13} />{t("导出当前 CSV", "Export current CSV")}</Button>
        </>}
      />
      {followupsReady && <ApplicationFollowups workspaceKey={workspaceKey} active={active} jobs={followupJobs} onOpen={(job, target) => { void (async () => { if (await canLeave()) openJob(job, target); })(); }} />}
    </>}
    <div className="opportunity-content" data-board={board || undefined}><div className="opportunity-results">
      {!jobs.length ? (
        <EmptyState
          icon={<BriefcaseBusiness size={24} />}
          title={library.jobs.length ? t("没有符合筛选的岗位", "No jobs match these filters") : t("从一个值得关注的机会开始", "Start with an opportunity worth exploring")}
          description={library.jobs.length ? t("调整市场、关键词或投递阶段，再看看。", "Adjust the market, keywords or application stage and try again.") : t("保存官网或招聘平台的岗位，记录来源、定制材料和跟进节奏；无需配置 AI 即可使用。", "Save jobs from company sites or job platforms with sources, tailored materials, and follow-up cadence. Works locally with zero AI setup.")}
          actions={library.jobs.length ? (
            <Button variant="primary" size="sm" onClick={() => setFilters({})}>{t("查看全部机会", "View all opportunities")}<ChevronRight size={14} /></Button>
          ) : (
            <>
              <Button variant="primary" size="sm" disabled={recoveryRaw !== undefined || conflict} onClick={openCreate}><Plus size={14} />{t("收藏第一个岗位", "Save your first job")}</Button>
              <Button variant="secondary" size="sm" onClick={onOpenJd}><FileText size={14} />{t("导入 JD 匹配", "Import JD")}</Button>
              <Button variant="ghost" size="sm" onClick={() => fileInput.current?.click()}><Upload size={14} />{t("导入备份 JSON", "Import JSON")}</Button>
            </>
          )}
        />
      )
        : board ? <div className="opportunity-board" aria-label={t("按投递阶段分组", "Group by application stage")}>{Object.entries(STAGES).map(([stage, label]) => { const group = jobs.filter((job) => job.application.stage === stage); return <section key={stage} className="opportunity-column"><h2><span>{label}</span><small>{group.length}</small></h2>{group.map((job) => <button className="opportunity-board-card" key={job.id} onClick={() => openJob(job)}><small>{job.company}</small><strong>{job.title}</strong><span><MapPin size={12} />{locationText(job)}</span><SourcePublicationBadges sourceLabel={job.sourcePlatform} publishedAt={job.sourcePublishedAt} publishedRaw={job.sourcePublishedText} /><em>{job.application.nextAction || t("添加下一步", "Add a next step")}</em></button>)}{!group.length && <p className="opportunity-column-empty">{t("暂无岗位", "No jobs yet")}</p>}</section>; })}</div>
          : <VirtualizedOpportunityList jobs={jobs} compact={compact} conflict={conflict} stageOptionEntries={stageOptionEntries} locationText={locationText} modes={MODES} jobStatus={JOB_STATUS} stages={STAGES} t={t} onOpenJob={openJob} onChangeStage={(job, stage) => { void changeStage(job, stage); }} onToggleBookmark={toggleBookmark} />}
    </div>{asideReady && library.jobs.length > 0 && <aside className="opportunity-context"><div className="opportunity-context-card"><Globe2 size={19} /><h2>{t("工作地点分布", "Job locations")}</h2>{[...distributions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([place, count]) => <div className="opportunity-place" key={place}><span>{place}</span><strong>{count}</strong></div>)}{!jobs.length && <span className="opportunity-muted">{t("保存岗位后显示分布", "Locations appear after you save jobs")}</span>}</div></aside>}</div>
    </>}
    <dialog className="opportunity-dialog" data-editing={editing || undefined} aria-labelledby="opportunity-dialog-title" ref={dialog} onCancel={(event) => { event.preventDefault(); closeDialog(); }} onClick={(event) => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog(); } }}>
      <div className="opportunity-dialog-header"><div><small>{editing ? "SAVE AN OPPORTUNITY" : selected?.company}</small><h2 id="opportunity-dialog-title" tabIndex={-1}>{editing ? editingId ? t("编辑岗位信息", "Edit job details") : t("收藏一个岗位", "Save a job") : selected?.title}</h2></div><button aria-label={t("关闭岗位详情", "Close job details")} className="studio-button icon-button" onClick={closeDialog}><X size={18} /></button></div>
      {(editing || selectedId) && error && <div role="alert" className="opportunity-form-error" tabIndex={-1}>{error}</div>}
      {(editing || selectedId) && !error && notice && <div role="status" className="opportunity-dialog-status">{notice}</div>}
      {(seed && handledSeed.current !== seed.token || focusOpportunityId) && busy && <div className="opportunity-dialog-status" role="status">
        {t("还有一个岗位待打开。完成当前编辑或关闭详情后继续。", "One more job is waiting. Finish your edits or close the details to continue.")}
      </div>}
      {editing ? <form className="opportunity-form" noValidate onSubmit={saveDraft} onChange={() => {
        if (error && !conflict && recoveryRaw === undefined) setError("");
      }} onInvalidCapture={event => {
        const section = (event.target as HTMLElement).closest("details");
        if (section) section.open = true;
      }}>
        <div className="opportunity-form-fields">
          <div className="opportunity-form-grid">
            {draftInput("company", t("公司名称", "Company name"))}
            {draftInput("title", t("岗位名称", "Job title"))}
          </div>
          {draftInput("sourceUrl", t("详情来源链接", "Job details source URL"), "https://…")}
          <div className="opportunity-field">
            <label>{t("岗位正文 / JD", "Job description / JD")}<textarea rows={7} value={draft.description} {...fieldFeedback("description")} onChange={(event) => updateDraft("description", event.target.value)} placeholder={t("粘贴职责、要求和限制，保留原文便于回看。", "Paste responsibilities, requirements and constraints; keep the original wording for review.")} /></label>
            {fieldError("description")}
          </div>
          {onPrepare && !draft.description.trim() && <p className="opportunity-muted">{t("可先收藏岗位，补充 JD 正文后即可准备简历。", "Save now and add the JD when you are ready to prepare.")}</p>}
          {draft.description.length > MAX_PREPARATION_JD && !draftErrors.description && <p className="opportunity-muted" role="status">{t("完整 JD 将保留在机会库。准备简历时请选择不超过 64,000 字符的原文。", "The full JD will be kept. Choose up to 64,000 characters for this resume.")}</p>}
          <details>
            <summary><ChevronRight size={14} className="opportunity-disclosure-chevron" aria-hidden="true" />{t("申请链接、工作地点与待遇", "Application link, location and compensation")}</summary>
            <div className="opportunity-form-grid">
            {draftInput("applicationUrl", t("原始申请链接", "Original application URL"), t("可与详情链接不同", "May differ from the details URL"))}
            {draftInput("sourcePlatform", t("来源平台", "Source platform"))}
            <label>{t("发布主体", "Publisher")}<select value={draft.publisherType} onChange={(event) => updateDraft("publisherType", event.target.value as Draft["publisherType"])}>{Object.entries(PUBLISHERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>{t("工作市场", "Job market")}<select value={draft.market} onChange={(event) => updateDraft("market", event.target.value as Draft["market"])}><option value="unknown">{t("待确认", "Unconfirmed")}</option><option value="domestic">{t("国内", "China")}</option><option value="overseas">{t("海外", "International")}</option></select></label>
            <label>{t("工作方式", "Work mode")}<select value={draft.workMode} onChange={(event) => updateDraft("workMode", event.target.value as Draft["workMode"])}>{Object.entries(MODES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>{t("国家 / 地区", "Country / territory")}<input value={draft.country} onChange={(event) => updateDraft("country", event.target.value)} /></label>
            <label>{t("省 / 州", "Province / state")}<input value={draft.region} onChange={(event) => updateDraft("region", event.target.value)} /></label>
            <label>{t("工作城市", "Work city")}<input value={draft.city} onChange={(event) => updateDraft("city", event.target.value)} /></label>
            <label>{t("远程允许工作地区", "Eligible remote regions")}<input placeholder={t("例如：加拿大、美国；未知请留空", "For example: Canada, US; leave blank if unknown")} value={draft.remoteEligibleRegions} onChange={(event) => updateDraft("remoteEligibleRegions", event.target.value)} /></label>
            <label>{t("招聘类型", "Hiring type")}<select value={draft.employmentType} onChange={(event) => updateDraft("employmentType", event.target.value as Draft["employmentType"])}>{Object.entries(EMPLOYMENT).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>{t("薪资原文", "Salary as published")}<input placeholder={t("未披露请留空", "Leave blank if not disclosed")} value={draft.salaryText} onChange={(event) => updateDraft("salaryText", event.target.value)} /></label>
            <label>{t("申请截止原文", "Deadline as published")}<input maxLength={2000} placeholder={t("例如：招满即止 / 10 月底前", "For example: until filled / by the end of October")} value={draft.applicationDeadlineText} onChange={(event) => updateDraft("applicationDeadlineText", event.target.value)} /></label>
            <label>{t("明确截止日期", "Explicit deadline date")}<input type="date" value={draft.applicationDeadlineDate} onChange={(event) => updateDraft("applicationDeadlineDate", event.target.value)} /><small>{t("仅录入来源明确日期，不将原文推算成日期。", "Enter only dates explicitly stated by the source; do not infer a date from wording.")}</small></label>
            </div>
          </details>
          <details><summary><ChevronRight size={14} className="opportunity-disclosure-chevron" aria-hidden="true" /><span>{t("来源链、发布时间与核验", "Sources, publication and verification")}</span></summary><p className="opportunity-muted">{t(`时间使用本机时区 ${localOpportunityZone}，相对日期只保留原文。`, `Times use your local zone, ${localOpportunityZone}. Keep relative dates as written.`)}</p><div className="opportunity-form-grid">
            {draftInput("discoveryUrl", t("发现渠道链接", "Discovery channel URL"))}
            <label>{t("来源岗位编号", "Source job ID")}<input value={draft.sourceJobId} onChange={(event) => updateDraft("sourceJobId", event.target.value)} /></label>
            <label>{t("发布时间原文", "Publication time as written")}<input placeholder={t("例如：3 天前；不推造精确日期", "For example: 3 days ago; do not invent an exact date")} value={draft.sourcePublishedText} onChange={(event) => updateDraft("sourcePublishedText", event.target.value)} /></label>
            <label>{t("原始发布时间", "Original publication time")}<input type="datetime-local" value={draft.sourcePublishedAt} onChange={(event) => updateDraft("sourcePublishedAt", event.target.value)} /></label>
            <label>{t("平台更新 / 刷新时间", "Platform update / refresh time")}<input type="datetime-local" value={draft.sourceUpdatedAt} onChange={(event) => updateDraft("sourceUpdatedAt", event.target.value)} /></label>
            <label>{t("岗位状态", "Job status")}<select value={draft.status} onChange={(event) => updateDraft("status", event.target.value as Draft["status"])}>{Object.entries(JOB_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>{t("最近核验时间（修改后记为人工）", "Last verified (edits recorded as manual)")}<input type="datetime-local" value={draft.lastVerifiedAt} onChange={(event) => { setDraftDirty(true); setDraft((current) => ({ ...current, lastVerifiedAt: event.target.value, lastVerificationMethod: "manual" })); }} /></label>
            </div>
          </details>
        </div>
        <div className="opportunity-form-footer">
          <button type="button" className="studio-button" onClick={closeDialog}>{t("取消", "Cancel")}</button>
          <button className={onPrepare && draft.description.trim() ? "studio-button" : "studio-button primary"} disabled={conflict || recoveryRaw !== undefined} type="submit">
            <Check size={14} />{t("保存岗位", "Save job")}
          </button>
          {onPrepare && !!draft.description.trim() && <button className="studio-button primary" disabled={conflict || recoveryRaw !== undefined} type="submit" value="prepare">
            {editingId ? t("保存并准备简历", "Save and prepare resume") : t("收藏并准备简历", "Save and prepare resume")}
          </button>}
        </div>
      </form>
        : selected && <div className="opportunity-detail"><SourcePublicationBadges sourceLabel={selected.sourcePlatform} publishedAt={selected.sourcePublishedAt} publishedRaw={selected.sourcePublishedText} sourceUrl={selected.sourceUrl} link />
          {duplicate && <div className="opportunity-duplicate">
            {jdChanged && <details>
              <summary>{t("核对新 JD", "Compare job descriptions")}</summary>
              <h3>{t("已保存的正文", "Saved JD")}</h3>
              <pre>{selected.description || t("暂无正文", "No description yet")}</pre>
              <h3>{t("本次带入的正文", "Incoming JD")}</h3>
              <pre>{duplicate.draft.description}</pre>
              <div className="opportunity-detail-actions">
                <button type="button" className="studio-button" onClick={() => setDuplicate(null)}>{t("保留原 JD", "Keep current JD")}</button>
                <button type="button" className="studio-button" disabled={conflict} onClick={() => saveNewJd(selected, duplicate.draft.description)}>
                  {t("保存新版 JD", "Save new JD version")}
                </button>
              </div>
            </details>}
            {duplicate.manual && <button type="button" className="studio-button" onClick={async () => {
              if ((followupDirty || communicationDirty || reviewDirty || deliveryDirty) && !await canLeave()) return;
              resetDialog();
              setDraft(duplicate.draft);
              setDraftDirty(true);
              setEditingId(null);
              setEditing(true);
              setNotice("");
            }}>{t("返回刚才的草稿", "Return to draft")}</button>}
          </div>}
          {jdChanged && <p className="opportunity-muted">{t("新 JD 与已保存的正文不同。当前使用已保存的版本。", "The incoming JD differs. The saved version is active.")}</p>}
          {!selected.description.trim() && <p className="opportunity-muted">{t("已保存岗位，补充 JD 正文后即可准备简历。", "Job saved. Add the JD to prepare a resume.")}</p>}
          {selected.description.length > MAX_PREPARATION_JD && <p className="opportunity-muted">{t("完整原文已保存。准备简历前请选择不超过 64,000 字符的范围。", "Full JD saved. Select up to 64,000 characters for this resume.")}</p>}
          <div className="opportunity-detail-actions">
            {pending ? <button type="button" className="studio-button primary" disabled={conflict || !!activityEditor} onClick={() => beginActivity(selected, "submission")}>
              {t("核实投递结果", "Verify submission")}
            </button> : <>
              {followupNext && <button className="studio-button primary" type="button" onClick={() => setFocusRequest({ section: "followup" })}>
                {t("跟进 Offer", "Follow up on offer")}
              </button>}
              <button type="button" className={interviewNext ? "studio-button primary" : "studio-button"}
                disabled={conflict || !!activityEditor} onClick={() => beginActivity(selected, "invitation")}>
                {t("记录面试邀约", "Record interview invitation")}
              </button>
              <button type="button" className={!prepareNext && !interviewNext && !followupNext ? "studio-button primary" : "studio-button"}
                disabled={conflict || !!activityEditor} onClick={() => beginActivity(selected, "submission")}>
                {hasSubmitted ? t("再次投递", "Record another submission") : t("记录投递", "Record submission")}
              </button>
            </>}
            {!selected.description.trim() ? <button data-opportunity-section="prepare" className={prepareNext ? "studio-button primary" : "studio-button"} disabled={conflict} onClick={() => void editJob(selected, true)}>
              {t("补充 JD", "Add JD")}
            </button> : onPrepare && (selected.description.length > MAX_PREPARATION_JD
              ? <button data-opportunity-section="prepare" className={prepareNext ? "studio-button primary" : "studio-button"} disabled={conflict} aria-expanded={choosingRange} onClick={() => setChoosingRange(!choosingRange)}>
                {t("选择 JD 范围", "Choose JD range")}
              </button>
              : <button data-opportunity-section="prepare" className={prepareNext ? "studio-button primary" : "studio-button"} disabled={conflict} onClick={() => void prepareExisting(selected, selected.description)}>
                <FileText size={13} />{hasPreparation?.(selected) || linkedResumeNames[selected.id]?.length ? t("继续准备", "Continue preparation") : t("准备简历", "Prepare resume")}
              </button>)}
            <button className="studio-button" onClick={async () => {
              if (!await canLeave()) return;
              resetDialog();
              dialog.current?.close();
              onCreateResume(selected);
            }}>{t("手动编辑岗位版", "Edit job resume manually")}</button>
            <button className="studio-button" disabled={!selected.description.trim()} onClick={() => void analyzeJob(selected, selected.description)}>
              <Search size={13} />{t("分析 JD", "Analyze JD")}
            </button>
            {onOpenAtlas && <button type="button" className="studio-button" disabled={conflict} onClick={async () => {
              const lease = captureIdentityLease();
              if (!await canLeave() || lease.signal.aborted || currentSelection.current !== selected.id) return;
              resetDialog();
              dialog.current?.close();
              sidebar?.hide();
              onOpenAtlas(selected.id);
            }}><MapPin size={13} />{t("在岗位地图查看", "View on job map")}</button>}
            <button className="studio-button" disabled={conflict} onClick={() => void editJob(selected)}>{t("编辑信息", "Edit details")}</button>
            <button type="button" className="studio-button" disabled={conflict} onClick={() => toggleBookmark(selected)}>
              {selected.unstarredAt ? t("恢复收藏", "Save again") : t("取消收藏", "Unsave")}
            </button>
            {!pending && (selected.applicationUrl || selected.sourceUrl) && <a className="studio-button" href={selected.applicationUrl || selected.sourceUrl} target="_blank" rel="noreferrer">
              {t("打开原申请页", "Open original application page")}<ExternalLink size={13} />
            </a>}
          </div>
          {choosingRange && selected.description.length > MAX_PREPARATION_JD && <JdRangePicker
            key={`range:${selected.id}`}
            text={selected.description}
            disabled={conflict}
            onUse={onPrepare ? quote => void prepareExisting(selected, quote) : undefined}
            onAnalyze={quote => void analyzeJob(selected, quote)}
          />}
          <div className="opportunity-detail-badges"><span><MapPin size={13} />{locationText(selected)}</span><span>{MARKETS[selected.market]}</span><span>{MODES[selected.workMode]}</span><span>{selected.salaryText || t("薪资未披露", "Salary not disclosed")}</span></div>{(selected.applicationDeadlineDate || selected.applicationDeadlineText) && <p className="application-deadline"><CalendarClock size={14} /><span>{t("申请截止：", "Application deadline:")}{selected.applicationDeadlineDate || t("日期未明确", "Date unspecified")}{selected.applicationDeadlineText && t(` · 原文：${selected.applicationDeadlineText}`, ` · Original: ${selected.applicationDeadlineText}`)}</span></p>}{selected.workMode === "remote" && <p className="opportunity-remote">{t("允许工作地区：", "Eligible work regions:")}{selected.remoteEligibleRegions.join("、") || t("未提供，需要确认，不能据此视为全球远程", "Not provided; confirm eligibility before assuming worldwide remote work")}</p>}{!renderResumeActions && linkedResumeNames[selected.id]?.length ? <p className="opportunity-linked">{t("岗位简历：", "Tailored resumes:")}{linkedResumeNames[selected.id]?.join("、")}</p> : null}
          {renderResumeActions?.(selected, (material, existingId) => pinEdition(selected, material, existingId), !!pending)}
          {preparedMaterial && <p className="opportunity-muted" role="status">{t("本次投递材料", "Selected resume")} · {preparedMaterial.resumeName} · {preparedMaterial.locale.toUpperCase()}
            {!pending && !hasSubmitted && t(" · 已选定，尚未投递", " · Ready to submit")}
          </p>}
          <OpportunityActivity job={selected} library={library} editor={activityEditor} preparedMaterial={preparedMaterial}
            disabled={conflict || recoveryRaw !== undefined} onCancel={() => setActivityEditor(null)}
            onCommit={commitActivity} onVerify={id => beginActivity(selected, "submission", id)}
            onManageRound={id => beginActivity(selected, "schedule", id)} />
          {renderInterviewNotes && <div data-opportunity-section="review" tabIndex={-1}>
            <div className="opportunity-review-heading">
              <h3>{t("面试复盘", "Interview notes")}</h3>
              <button type="button" className="studio-button" disabled={conflict || !!activityEditor} onClick={() => beginActivity(selected, "direct")}>
                {t("直接记面试", "Log an interview")}
              </button>
            </div>
            <InterviewNoteWriteStatus.Provider value={reportNoteWrite}>
              <InterviewNoteFocus.Provider value={focusRequest}>{renderInterviewNotes(selected)}</InterviewNoteFocus.Provider>
            </InterviewNoteWriteStatus.Provider>
          </div>}
          <div className="opportunity-followup" data-opportunity-section="followup" tabIndex={-1}><label>{t("投递阶段", "Application stage")}<select value={selected.application.stage} disabled={conflict || !!activityEditor} onChange={(event) => changeStage(selected, event.target.value as Opportunity["application"]["stage"])}>{Object.entries(STAGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>{t("申请渠道（手动记录）", "Application channel (manual record)")}<input maxLength={500} value={channel} onChange={(event) => setChannel(event.target.value)} placeholder={t("例如：公司官网 / 内推 / BOSS", "For example: company website / referral / BOSS")} /></label><label>{t("联系人（手动记录）", "Contact (manual record)")}<input maxLength={500} value={contactName} onChange={(event) => setContactName(event.target.value)} placeholder={t("例如：招聘负责人，未知可留空", "For example: hiring manager; leave blank if unknown")} /></label><label>{t("联系方式 / 备注", "Contact details / notes")}<input maxLength={2000} value={contactDetails} onChange={(event) => setContactDetails(event.target.value)} placeholder={t("只保存你主动填写的信息", "Only information you choose to enter is saved")} /></label><label>{t("下一步", "Next step")}<input maxLength={2000} value={nextAction} onChange={(event) => setNextAction(event.target.value)} placeholder={t("例如：补项目说明 / 准备一面", "For example: add project details / prepare for first interview")} /></label><label>{t(`跟进时间（${localOpportunityZone}）`, `Follow-up time (${localOpportunityZone})`)}<input type="datetime-local" value={nextActionAt} onChange={(event) => setNextActionAt(event.target.value)} /></label><label>{t("私人备注", "Private notes")}<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} /></label><button className="studio-button" disabled={conflict} data-save-followup onClick={() => saveFollowup(selected)}><Check size={13} />{t("保存跟进", "Save follow-up")}</button></div><ApplicationCommunicationLog key={selected.id} job={selected} disabled={conflict} onDirtyChange={setCommunicationDirty} onRecord={(input) => { try { const saved = commit(recordApplicationCommunication(library, selected.id, input, { occurredConfirmed: true })); if (saved) setNotice(t("实际沟通已记录；投递阶段保持原记录。", "Communication recorded. The application stage is unchanged.")); return saved; } catch (err) { setError(err instanceof Error ? err.message : t("沟通记录保存失败。", "Could not save the communication record.")); return false; } }} onDelete={async (id) => { if (!await confirmAction(t("删除这条实际沟通记录？可先导出机会备份。", "Delete this communication record? You can export an opportunity backup first."), { title: t("删除沟通记录", "Delete communication record"), confirmLabel: t("删除记录", "Delete record"), danger: true })) return; try { commit(deleteApplicationCommunication(library, selected.id, id)); } catch (err) { setError(err instanceof Error ? err.message : t("删除失败。", "Deletion failed.")); } }} /><details data-opportunity-section="materials" tabIndex={-1}><summary><ChevronRight size={14} className="opportunity-disclosure-chevron" aria-hidden="true" /><span>{t("投递材料快照（", "Application material snapshots (")}{selected.materials.length} / 30）</span></summary><p className="opportunity-muted">{t("记录当前简历的 Markdown 内容。后续编辑或删除简历，不会改变这里的快照；PDF / Word 附件尚未保存。", "Keep the current resume as Markdown. Later resume edits or deletion do not change this snapshot. PDF / Word attachments are not saved.")}</p><button className="studio-button" disabled={conflict} onClick={() => void captureResumeMaterialFor(selected)}><FileText size={13} />{t("记录当前简历快照", "Snapshot current resume")}</button>{selected.materials.map((material) => <div className="opportunity-material" key={material.id}><strong>{material.resumeName}</strong><small>{material.locale} · {displayDate(material.createdAt)} · {material.officialVersion ? t("正式版本", "Official version") : t("未核实版本", "Unverified version")}</small><div><button className="studio-button" onClick={() => downloadOpportunityFile(material.markdown, `better-me-material-${material.id}.md`, "text/markdown;charset=utf-8")}>{t("下载 MD", "Download MD")}</button><button className="studio-button" disabled={conflict} onClick={() => void removeMaterial(selected, material.id)}>{t("删除", "Delete")}</button></div><details><summary><ChevronRight size={14} className="opportunity-disclosure-chevron" aria-hidden="true" /><span>{t("查看当时内容", "View saved content")}</span></summary><pre>{material.markdown}</pre></details></div>)}</details><h3>{t("原始岗位正文", "Original job description")}</h3><div className="opportunity-jd">{selected.description || t("尚未保存正文", "No description saved")}</div><details className="opportunity-provenance"><summary><ChevronRight size={14} className="opportunity-disclosure-chevron" aria-hidden="true" /><span>{t("查看来源与时间记录", "View sources and timestamps")}</span></summary><dl><dt>{t("详情来源", "Details source")}</dt><dd>{selected.sourcePlatform} {selected.sourceUrl && <a href={selected.sourceUrl} target="_blank" rel="noreferrer">{t("原文", "Original source")}<ArrowUpRight size={12} /></a>}</dd><dt>{t("发布主体", "Publisher")}</dt><dd>{PUBLISHERS[selected.publisherType]}</dd><dt>{t("发现渠道", "Discovery channel")}</dt><dd>{selected.discoveryUrl ? <a href={selected.discoveryUrl} target="_blank" rel="noreferrer">{t("查看发现来源", "View discovery source")}</a> : t("未提供", "Not provided")}</dd><dt>{t("源岗位编号", "Source job ID")}</dt><dd>{selected.sourceJobId || t("未提供", "Not provided")}</dd><dt>{t("原始发布时间", "Original publication time")}</dt><dd>{displayDate(selected.sourcePublishedAt)}{selected.sourcePublishedText && t(`（原文：${selected.sourcePublishedText}）`, ` (Original: ${selected.sourcePublishedText})`)}</dd><dt>{t("平台刷新时间", "Platform refresh time")}</dt><dd>{displayDate(selected.sourceUpdatedAt)}</dd><dt>{t("首次发现时间", "First discovered")}</dt><dd>{displayDate(selected.firstDiscoveredAt)}</dd><dt>{t("本次采集时间", "Collected")}</dt><dd>{displayDate(selected.collectedAt)}</dd><dt>{t("最近核验时间与方式", "Last verification time and method")}</dt><dd>{displayDate(selected.lastVerifiedAt)} · {selected.lastVerificationMethod === "source-read" ? t("公开招聘接口读取", "Public recruitment API") : selected.lastVerificationMethod === "manual" ? t("人工记录", "Manual record") : t("方式未记录", "Method not recorded")} · {JOB_STATUS[selected.status]}</dd><dt>{t("记录的投递时间", "Recorded application time")}</dt><dd>{displayDate(selected.application.submittedAt)}</dd></dl></details><details><summary><ChevronRight size={14} className="opportunity-disclosure-chevron" aria-hidden="true" /><span>{t("阶段变更记录", "Stage history")}</span></summary><ol className="opportunity-timeline">{selected.application.history.map((entry, index) => <li key={index}>{STAGES[entry.stage]}<span>{displayDate(entry.changedAt)}</span></li>)}</ol></details>
      {selected && !editing && <OpportunityEventReviewPanel key={`review:${selected.id}`} job={selected} stages={STAGES} disabled={conflict || recoveryRaw !== undefined}
        onDirtyChange={setReviewDirty}
        onRecommend={getDecisionContext && (async () => {
          try {
            const identity = captureIdentityLease(); identity.assert();
            const { evidence, officialVersion } = await getDecisionContext(selected);
            identity.assert(); assertSelected(selected.id, library.revision);
            return commit(captureOpportunityDecision(library, selected.id, evidence, officialVersion));
          } catch (error) { setError(error instanceof Error ? error.message : t("建议生成失败。", "Could not generate advice.")); return false; }
        })}
        onReadEvidence={getDecisionEvidence && (async (decision) => {
          try {
            const identity = captureIdentityLease(); identity.assert();
            const evidence = await getDecisionEvidence(opportunityDecisionSnapshotJob(selected, decision));
            identity.assert(); assertSelected(selected.id, library.revision); return evidence;
          } catch (error) { setError(error instanceof Error ? error.message : t("复测核对失败。", "Could not check retests.")); return undefined; }
        })}
        onCaptureMaterial={() => captureResumeMaterialFor(selected)}
        onRecordAction={(decisionId, review, options) => {
          try { return commit(recordOpportunityDecisionAction(library, selected.id, decisionId, review, { ...options, occurredConfirmed: true })); }
          catch (error) { setError(error instanceof Error ? error.message : t("行动保存失败。", "Could not save the action.")); return false; }
        }}
        onEvaluate={(actionId, consent) => {
          try { return commit(recordOpportunityEvaluation(library, selected.id, actionId, consent)); }
          catch (error) { setError(error instanceof Error ? error.message : t("授权记录失败。", "Could not save consent.")); return false; }
        }}
        onExportSample={(actionId) => {
          const sample = consentedOpportunityEvaluation(library, selected.id, actionId);
          if (sample) downloadOpportunityFile(JSON.stringify(sample, null, 2), "better-me-evaluation-sample.json");
        }}
        onSave={(kind, eventId, review) => {
          try { return commit(reviewOpportunityEvent(library, selected.id, kind, eventId, review)); }
          catch (err) { setError(err instanceof Error ? err.message : t("复盘保存失败。", "Could not save the review.")); return false; }
        }} />}
      {selected && !editing && <DomesticDeliveryPanel key={`delivery:${selected.id}`} job={selected} suggestedMaterialId={preparedMaterial?.id} disabled={conflict || recoveryRaw !== undefined || !!activityEditor} onDirtyChange={setDeliveryDirty} onPrepare={(input) => { try { return commit(prepareOpportunityDelivery(library, selected.id, input)); } catch (error) { setError(error instanceof Error ? error.message : t("行动草稿保存失败。", "Could not save the action draft.")); return false; } }} onCommand={(id, command) => { try { const next = commandOpportunityDelivery(library, selected.id, id, command);
        const plan = selected.deliveryPlans?.find(row => row.id === id);
        if (command.kind === "receipt" && command.receipt.outcome === "confirmed" && plan?.action === "application") {
          return commitActivity(next, t("回执、投递阶段和材料已一并记录。", "Recorded receipt, submission and materials together."));
        }
        return commit(next); } catch (error) { setError(error instanceof Error ? error.message : t("行动记录保存失败。", "Could not save the action record.")); return false; } }} />}
          <button type="button" className="studio-button" disabled={conflict} onClick={() => void permanentlyDeleteJob(selected)}>
            {t("永久删除岗位记录", "Permanently delete job record")}
          </button>
        </div>}
    </dialog>
  </section>;
}
