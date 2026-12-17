/** @jsxRuntime automatic */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, BellRing, Briefcase, ChevronLeft, ChevronRight, Clock, ExternalLink, FileText, Globe, Info, Pause, Play, Radar, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { z } from "zod";
import {
  JobWatchConfigSchema, JobWatchHandleSchema,
  type JobWatchConfig, type JobWatchHandle, type JobWatchHit, type JobWatchStatus,
} from "@better-me/source-adapters/browser-contracts";
import { officialEducationLabel } from "../lib/official-education";
import { captureIdentityLease, capturePrivateStorage } from "../lib/identity";
import { resolveResumeJobConnection } from "../lib/resume-job-connection";
import { primaryResumeSkills, resumeDiscoveryCriteria, uniqueSkills } from "../lib/resume-discovery-criteria";
import { ProductResponsibility } from "./atlas/ProductResponsibility";
import type { ResumeDiscoverySelection } from "./ResumeJobDiscoveryDialog";
import { BACKGROUND_WATCH_KEY as storageKey, BACKGROUND_WATCH_CHANGED as changedEvent } from "../lib/background-watch-presence";
import { invalidateResumeJobCandidates } from "../lib/resume-job-source";
import { useUiPreferences } from "../lib/ui-preferences";
import type { DrawerJobContext } from "./JdMatchDrawer";
import { AtlasSettingsDialog } from "./atlas/AtlasSettingsDialog";
import { AtlasDiscoveredSourceReview } from "./atlas/AtlasDiscoveredSourceReview";
import { createBackgroundJobWatchClient } from "./atlas/background-job-watch-client";
import { sourceCatalogIdentity } from "./atlas/source-catalog";
import type { AtlasConnectionIdentity } from "./atlas/connection-session";
import "./resume-job-discovery-dialog.css";
import "./atlas/resume-discovery.css";
import "./background-job-watch.css";

const noticeKey = "betterme:background-job-watch-notice:";
const recordSchema = z.object({ scopeKey: z.string(), name: z.string(), handle: JobWatchHandleSchema, config: JobWatchConfigSchema }).strict();
type WatchRecord = z.infer<typeof recordSchema>;
type PageSource = AtlasConnectionIdentity & { handle: JobWatchHandle };
type PageStatus = { source: PageSource; status?: JobWatchStatus };
type WatchEntry = { record: WatchRecord; status?: JobWatchStatus; error?: boolean };
export type BackgroundWatchTarget = {
  scopeKey: string; name: string;
  conversationRules?: NonNullable<JobWatchConfig["rules"]>;
  defaults: { targetRole: string; skills: readonly string[]; location?: string; preferBoutiqueEmployer?: boolean; preferProductOwnership?: boolean; avoidStrictDegree?: boolean };
};
export type BackgroundWatchRequest = BackgroundWatchTarget | {
  scopeKey: string; name: string;
  source: Pick<ResumeDiscoverySelection, "resume" | "facts" | "direction">;
};
const pageSize = 30;
const pollMs = 12_000;
const idleInboxPollMs = 60_000;

function nextInboxPollMs(status?: JobWatchStatus) {
  if (status?.phase === "paused" || status?.phase === "blocked") return idleInboxPollMs;
  if (status?.phase === "scheduled" || status?.phase === "retry") {
    const untilRun = Date.parse(status.nextRunAt ?? "") - Date.now();
    if (Number.isFinite(untilRun)) return Math.max(pollMs, Math.min(idleInboxPollMs, untilRun));
  }
  return pollMs;
}

function readRecords(storage: Storage): WatchRecord[] {
  const records = new Map<string, WatchRecord>();
  const accept = (raw: unknown) => {
    const record = recordSchema.safeParse(raw);
    if (record.success) records.set(record.data.handle.watchId, record.data);
  };
  try {
    const legacy = JSON.parse(storage.getItem(storageKey) ?? "[]");
    if (Array.isArray(legacy)) legacy.forEach(accept);
  } catch { /* An unrelated damaged record must not hide valid watches. */ }
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(storageKey + ":")) continue;
    try { accept(JSON.parse(storage.getItem(key) ?? "null")); } catch { /* Skip an unreadable record. */ }
  }
  return [...records.values()];
}
function sameHandle(left: JobWatchHandle, right?: JobWatchHandle) {
  return left.watchId === right?.watchId && left.watchKey === right.watchKey;
}
function sameConnection(left: AtlasConnectionIdentity, right?: AtlasConnectionIdentity) {
  return left.endpoint === right?.endpoint && left.token === right.token;
}
function putRecord(storage: Storage, record: WatchRecord) {
  // Separate durable handles prevent simultaneous starts in two windows from losing one task.
  storage.setItem(storageKey + ":" + record.handle.watchId, JSON.stringify(recordSchema.parse(record)));
}
function defaultsFor(target: BackgroundWatchTarget) {
  if (target.conversationRules) return {
    role: target.defaults.targetRole, skills: [...target.defaults.skills], secondarySkills: [],
    region: target.defaults.location ?? "", preferForeignEmployer: false, preferLowTravel: false,
  };
  const primary = primaryResumeSkills(target.defaults.skills);
  return {
    role: target.defaults.targetRole, skills: primary, secondarySkills: target.defaults.skills.filter(skill => !primary.includes(skill)),
    region: target.defaults.location ?? "中国", preferForeignEmployer: true, preferLowTravel: true,
    ...(target.defaults.preferBoutiqueEmployer ? { preferBoutiqueEmployer: true } : {}),
    ...(target.defaults.preferProductOwnership ? { preferProductOwnership: true } : {}),
    ...(target.defaults.avoidStrictDegree ? { avoidStrictDegree: true } : {}),
  };
}
const timeText = (value: string | undefined, locale: string) => value
  ? new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value)) : "—";

export function BackgroundJobWatchCenter({ target: request, onCloseTarget, onOpenMap, onAnalyzeJob }: {
  target?: BackgroundWatchRequest; onCloseTarget: () => void; onOpenMap: () => void; onAnalyzeJob?: (job: DrawerJobContext) => void;
}) {
  const target = useMemo<BackgroundWatchTarget | undefined>(() => {
    if (!request || !("source" in request)) return request;
    const { scopeKey, name, source } = request;
    return { scopeKey, name, defaults: resumeDiscoveryCriteria(source.resume, source.facts, source.direction) };
  }, [request]);
  const { t, locale } = useUiPreferences();
  const [storage] = useState(capturePrivateStorage);
  const [entries, setEntries] = useState<WatchEntry[]>(() => readRecords(storage).map(record => ({ record })));
  const [overview, setOverview] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState<{ watchId: string; count: number }>();
  const [refresh, setRefresh] = useState(0);
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const pageSource = useRef<PageSource | undefined>(undefined);
  const inboxConnection = useRef<AtlasConnectionIdentity | undefined>(undefined);
  const observeNotice = useCallback((watchId: string, status: JobWatchStatus) => {
    setNotice(previous => {
      if (previous?.watchId !== watchId) return previous;
      return status.unread ? { watchId, count: status.unread } : undefined;
    });
    if (!status.unread || !status.latestAlertAt) return;
    const key = noticeKey + watchId;
    const last = storage.getItem(key);
    if (last && last >= status.latestAlertAt) return;
    storage.setItem(key, status.latestAlertAt);
    setNotice({ watchId, count: status.unread });
    if (window.desktopApi?.notifyJobWatch && (document.hidden || !document.hasFocus())) {
      void window.desktopApi.notifyJobWatch().catch(() => {});
    } else if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.hidden) {
      const body = localeRef.current === "zh" ? "有新的官网岗位等待审阅。" : "New verified jobs are ready for review.";
      try { new Notification("BetterMe", { body, tag: "betterme-job-watch" }); }
      catch { /* The in-app inbox remains available. */ }
    }
  }, [storage]);

  const receivePage = useCallback((page?: PageStatus) => {
    pageSource.current = page?.source;
    if (!page?.status || !sameConnection(page.source, inboxConnection.current)) return;
    const { hits: _pageHits, ...summary } = page.status;
    setEntries(previous => previous.map(entry => sameHandle(entry.record.handle, page.source.handle)
      ? { record: entry.record, status: summary } : entry));
    observeNotice(page.source.handle.watchId, summary);
  }, [observeNotice]);

  useEffect(() => {
    const lease = captureIdentityLease();
    if (!lease.ownerId) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, lease.signal]);
    const unauthorizedWatchIds = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let delay = pollMs;
      try {
        lease.assert();
        const records = readRecords(storage);
        if (!records.length) {
          delay = idleInboxPollMs;
          setEntries(previous => previous.length ? [] : previous);
          return;
        }
        // A visible page supplies this handle's inbox counters as well as its own hits.
        // Keep all other watches on their existing independent background schedule.
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
        const connection = await resolveResumeJobConnection(requestSignal);
        requestSignal.throwIfAborted();
        inboxConnection.current = connection;
        const coveredByPage = (record: WatchRecord) => {
          const page = pageSource.current;
          return !!page && sameHandle(record.handle, page.handle) && sameConnection(page, connection);
        };
        const summaries = records.filter(record => !coveredByPage(record));
        const results = await Promise.all(summaries.map(async (record): Promise<WatchEntry> => {
          if (!connection || unauthorizedWatchIds.has(record.handle.watchId)) return { record, error: true };
          try { return { record, status: await createBackgroundJobWatchClient(connection).status(record.handle, requestSignal) }; }
          catch (err) {
            if (err && typeof err === "object" && ("status" in err && err.status === 403 || "code" in err && err.code === "not-authorized")) {
              unauthorizedWatchIds.add(record.handle.watchId);
            }
            return { record, error: true };
          }
        }));
        if (signal.aborted) return;
        lease.assert();
        setEntries(previous => records.map(record => {
          const old = previous.find(entry => sameHandle(entry.record.handle, record.handle));
          const fresh = results.find(entry => sameHandle(entry.record.handle, record.handle));
          if (!fresh || coveredByPage(record)) return old ?? { record };
          return fresh.error ? { ...fresh, status: old?.status } : fresh;
        }));
        // Page ownership can change before the next tick. Keep checking its coverage
        // on the normal interval, even when all remaining watches are idle.
        delay = Math.min(
          summaries.length < records.length ? pollMs : idleInboxPollMs,
          ...results.map(entry => entry.error ? idleInboxPollMs : nextInboxPollMs(entry.status)),
        );
        for (const { record, status } of results) {
          if (status && !coveredByPage(record)) observeNotice(record.handle.watchId, status);
        }
      } catch {
        if (!signal.aborted) setEntries(previous => previous.map(entry => ({ ...entry, error: true })));
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void poll(), delay);
      }
    };
    const changed = () => { if (!signal.aborted) setRefresh(value => value + 1); };
    const onStorage = (event: StorageEvent) => { if (event.key?.endsWith(storageKey) || event.key?.includes(storageKey + ":")) changed(); };
    window.addEventListener(changedEvent, changed);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", changed);
    void poll();
    return () => { abort.abort(); clearTimeout(timer); window.removeEventListener(changedEvent, changed); window.removeEventListener("storage", onStorage); window.removeEventListener("focus", changed); };
  }, [storage, refresh, observeNotice]);

  useEffect(() => window.desktopApi?.onJobWatchNotice?.(() => { onCloseTarget(); setSelected(undefined); setOverview(true); setNotice(undefined); }), [onCloseTarget]);

  const unread = entries.reduce((total, entry) => total + (entry.status?.unread ?? 0), 0);
  const chosen = entries.find(entry => entry.record.handle.watchId === selected) ?? entries.find(entry => entry.status?.unread) ?? entries[0];
  const active = target ? [...entries].reverse().find(entry => entry.record.scopeKey === target.scopeKey) : chosen;
  const scopeKey = target?.scopeKey ?? active?.record.scopeKey;
  const open = Boolean(target || overview && active);
  function openInbox(watchId?: string) { onCloseTarget(); setSelected(watchId); setOverview(true); setNotice(undefined); }
  function close() { onCloseTarget(); setOverview(false); }
  function updateRecord(record: WatchRecord) {
    captureIdentityLease().assert();
    putRecord(storage, record);
    setEntries(previous => [...previous.filter(entry => entry.record.handle.watchId !== record.handle.watchId), { record }]);
    setRefresh(value => value + 1);
  }
  return <>
    {entries.length > 0 && <button type="button" className="job-watch-bell" aria-haspopup="dialog"
      aria-label={unread ? t(`后台寻岗 · ${unread} 条新提醒`, `Background jobs · ${unread} new alerts`) : t("后台寻岗提醒", "Background job alerts")}
      title={t("后台寻岗提醒", "Background job alerts")} onClick={() => openInbox()}>
      {unread ? <BellRing size={14} /> : <Bell size={14} />}
      {unread > 0 && <span className="job-watch-badge">{unread > 99 ? "99+" : unread}</span>}
    </button>}
    {notice && !open && createPortal(<div className="job-watch-toast" role="status">
      <BellRing size={19} aria-hidden="true" /><div><strong>{t("Agent 发现新岗位", "Agent found new jobs")}</strong><p>{t(`${notice.count} 条官网岗位等待审阅`, `${notice.count} verified jobs ready for review`)}</p></div>
      <button type="button" onClick={() => openInbox(notice.watchId)}>{t("查看", "Review")}</button>
      <button className="job-watch-toast-close" type="button" aria-label={t("关闭提醒", "Dismiss alert")} onClick={() => setNotice(undefined)}><X size={15} /></button>
    </div>, document.body)}
    {open && scopeKey && createPortal(<AtlasSettingsDialog className="resume-job-dialog background-job-watch-dialog"
      title={t("后台寻岗", "Background job discovery")} closeLabel={t("关闭后台寻岗", "Close background job discovery")} onClose={close}>
      {!target && entries.length > 1 && <label className="job-watch-switch">{t("查看任务", "View watch")}<select value={active?.record.handle.watchId} onChange={event => setSelected(event.target.value)}>
        {entries.map(entry => <option key={entry.record.handle.watchId} value={entry.record.handle.watchId}>{entry.record.name}{entry.status?.unread ? ` · ${entry.status.unread} ${t("新", "new")}` : ""}</option>)}
      </select></label>}
      <WatchDetail key={target ? scopeKey : active?.record.handle.watchId} target={target} entry={active} onPage={receivePage} onRecord={updateRecord}
        onChange={() => window.dispatchEvent(new Event(changedEvent))} onOpenMap={() => { close(); onOpenMap(); }}
        onAnalyzeJob={onAnalyzeJob ? job => { close(); onAnalyzeJob(job); } : undefined} />
    </AtlasSettingsDialog>, document.body)}
  </>;
}

function WatchDetail({ target, entry, onPage, onRecord, onChange, onOpenMap, onAnalyzeJob }: {
  target?: BackgroundWatchTarget; entry?: WatchEntry; onPage: (page?: PageStatus) => void; onRecord: (record: WatchRecord) => void; onChange: () => void; onOpenMap: () => void; onAnalyzeJob?: (job: DrawerJobContext) => void;
}) {
  const { t, locale } = useUiPreferences();
  const regionId = useId();
  const initial = entry?.record.config ?? { criteria: defaultsFor(target!), intervalMinutes: 30 as const };
  const rules = entry?.record.config.rules ?? target?.conversationRules;
  const [role, setRole] = useState(initial.criteria.role);
  const [primary, setPrimary] = useState(initial.criteria.skills.join(", "));
  const [secondary, setSecondary] = useState(initial.criteria.secondarySkills?.join(", ") ?? "");
  const [region, setRegion] = useState(initial.criteria.region ?? "");
  const [foreign, setForeign] = useState(Boolean(initial.criteria.preferForeignEmployer));
  const [boutique, setBoutique] = useState(Boolean(initial.criteria.preferBoutiqueEmployer));
  const [productOwnership, setProductOwnership] = useState(Boolean(initial.criteria.preferProductOwnership));
  const [avoidDegree, setAvoidDegree] = useState(Boolean(initial.criteria.avoidStrictDegree));
  const [lowTravel, setLowTravel] = useState(Boolean(initial.criteria.preferLowTravel));
  const [interval, setInterval] = useState<JobWatchConfig["intervalMinutes"]>(initial.intervalMinutes);
  const [edit, setEdit] = useState(!entry?.status);
  const [detail, setDetail] = useState<JobWatchStatus>();
  const [connection, setConnection] = useState<AtlasConnectionIdentity>();
  const [offset, setOffset] = useState(0);
  const [view, setView] = useState<"matches" | "related">("matches");
  const [request, setRequest] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [enabledSources, setEnabledSources] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 60_000);
    window.addEventListener("focus", update);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", update); };
  }, []);
  const [error, setError] = useState("");
  const handleRef = useRef(entry?.record.handle);
  const lifetime = useRef<AbortController | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const [notificationPermission, setNotificationPermission] = useState(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  const record = entry?.record;
  const watchId = record?.handle.watchId;
  const watchKey = record?.handle.watchKey;

  useEffect(() => { const controller = new AbortController(); lifetime.current = controller; return () => { controller.abort(); activeRequest.current?.abort(); }; }, []);
  useEffect(() => {
    if (!watchId || !watchKey) return;
    const handle = { watchId, watchKey };
    const lease = captureIdentityLease(), abort = new AbortController();
    const signal = AbortSignal.any([lease.signal, abort.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
        const session = await resolveResumeJobConnection(requestSignal);
        requestSignal.throwIfAborted();
        if (!session) throw new Error();
        const source = { handle, endpoint: session.endpoint, token: session.token };
        onPage({ source });
        const status = await createBackgroundJobWatchClient(session).status(handle, requestSignal, offset, view);
        lease.assert(); signal.throwIfAborted();
        setConnection(session); setDetail(status); onPage({ source, status });
      } catch {
        if (!signal.aborted) { setConnection(undefined); onPage(undefined); }
      }
      finally { if (!signal.aborted) timer = setTimeout(() => void poll(), pollMs); }
    };
    void poll();
    return () => { abort.abort(); clearTimeout(timer); onPage(undefined); };
  }, [watchId, watchKey, offset, request, view, onPage]);

  const status = detail ?? entry?.status;
  const config = status?.config;
  const paused = status?.phase === "paused";
  const blocked = status?.phase === "blocked";
  const phaseLabel = status?.phase === "searching" ? t("正在探索招聘官网", "Exploring employer sites") : paused ? t("已暂停", "Paused")
    : blocked ? t("等待处理官网登录或验证", "Waiting for login or verification")
    : status?.phase === "retry" ? t("等待自动重试", "Waiting to retry") : t("已开启，等待下一轮", "On · next round scheduled");
  const upcoming = status?.nextRunAt && status.phase !== "searching" ? timeText(status.nextRunAt, locale) : undefined;

  async function command(action: (client: ReturnType<typeof createBackgroundJobWatchClient>, signal: AbortSignal) => Promise<unknown>) {
    if (activeRequest.current || !lifetime.current) return;
    const lease = captureIdentityLease(), controller = new AbortController();
    activeRequest.current = controller;
    const signal = AbortSignal.any([lease.signal, lifetime.current.signal, controller.signal, AbortSignal.timeout(30_000)]);
    setBusy(true); setError("");
    try {
      lease.assert();
      const session = await resolveResumeJobConnection(signal, true);
      if (!session) throw new Error(t("岗位服务未连接，请先连接。", "Connect the job service first."));
      await action(createBackgroundJobWatchClient(session), signal);
      lease.assert(); signal.throwIfAborted();
      setConnection(session); setRequest(value => value + 1); onChange();
    } catch (failure) {
      if (!lease.signal.aborted && !lifetime.current?.signal.aborted) setError(failure instanceof Error ? failure.message : t("未收到任务回执，请重试。", "No watch receipt. Try again."));
    } finally {
      activeRequest.current = null;
      if (!lease.signal.aborted && !lifetime.current?.signal.aborted) setBusy(false);
    }
  }

  function save() {
    const parsed = JobWatchConfigSchema.safeParse({ criteria: {
      role: role.trim(), skills: uniqueSkills(primary), secondarySkills: uniqueSkills(secondary), ...(region.trim() ? { region: region.trim() } : {}),
      preferForeignEmployer: foreign, preferLowTravel: lowTravel,
      ...(boutique ? { preferBoutiqueEmployer: true } : {}),
      ...(productOwnership ? { preferProductOwnership: true } : {}),
      ...(avoidDegree ? { avoidStrictDegree: true } : {}),
    }, intervalMinutes: interval, ...(rules ? { rules } : {}) });
    if (!parsed.success) { setError(t("请检查岗位方向、核心技能和地区格式。", "Check the role, main skills and region.")); return; }
    const handle = handleRef.current ?? { watchId: crypto.randomUUID(), watchKey: crypto.randomUUID() };
    handleRef.current = handle;
    void command(async (client, signal) => {
      const saved = { scopeKey: record?.scopeKey ?? target!.scopeKey, name: target?.name ?? record!.name, handle, config: parsed.data };
      // Save the owner-scoped recovery handle before starting the durable task.
      onRecord(saved);
      await client.start(handle, parsed.data, signal);
      signal.throwIfAborted();
      setEdit(false); setDetail(undefined); setOffset(0); setView("matches");
    });
  }
  function importHit(hit: JobWatchHit) {
    const handle = handleRef.current;
    if (!handle || !onAnalyzeJob || hit.job.availability !== "open" || hit.job.verification !== "official-detail" || !hit.job.description?.trim()) return;
    void command(async (client, signal) => {
      const saved = await client.importHit(handle, hit, signal);
      signal.throwIfAborted();
      invalidateResumeJobCandidates();
      onAnalyzeJob({ id: saved.jobId, sourceSnapshotId: saved.snapshotId, title: saved.title, company: hit.job.company ?? "",
        description: saved.description, sourceUrl: saved.url, sourcePlatform: "企业官网", location: hit.job.location });
    });
  }
  const matchedCount = (status?.priority ?? 0) + (status?.confirm ?? 0);
  const relatedCount = Math.max(0, (status?.total ?? 0) - matchedCount);
  const visibleCount = view === "matches" ? matchedCount : relatedCount;
  function switchView(next: "matches" | "related") { setDetail(undefined); setOffset(0); setView(next); }
  const hits = detail?.hits ?? [];
  const groups = new Map<string, JobWatchHit[]>();
  for (const hit of hits) {
    const name = hit.job.company!;
    const list = groups.get(name) ?? [];
    list.push(hit); groups.set(name, list);
  }
  return <div className="job-watch-content">
    <div className="job-watch-origin-bar">
      <span className="resume-job-origin">
        {rules ? <Sparkles size={13} aria-hidden="true" /> : <FileText size={13} aria-hidden="true" />}
        <span>{rules ? t("求职意向", "Search intent") : t("简历", "Resume")} · {target?.name ?? record?.name}</span>
      </span>
      {status?.lastRunAt && <span className="job-watch-origin-time"><Clock size={12} aria-hidden="true" />{t("最近完成", "Last completed")} {timeText(status.lastRunAt, locale)}</span>}
    </div>
    {status && <section className="job-watch-state" data-phase={status.phase}>
      <div className="job-watch-state-title">
        <div className="job-watch-phase-head">
          <span className="job-watch-radar" data-phase={status.phase}><Radar size={18} aria-hidden="true" /></span>
          <div className="job-watch-phase-copy">
            <div className="job-watch-phase-line">
              <span className="job-watch-phase-dot" data-phase={status.phase} aria-hidden="true" />
              <strong>{phaseLabel}</strong>
            </div>
            <p className="job-watch-muted">{t(`累计 ${status.rounds} 轮 · 进一步探索 ${status.pages} 个网页线索 · ${status.pendingPages} 个待探索`,
              `${status.rounds} rounds · ${status.pages} further pages checked · ${status.pendingPages} queued`)}{upcoming && ` · ${t("下一轮", "Next")} ${upcoming}`}</p>
          </div>
        </div>
        <button type="button" className="job-watch-phase-btn" disabled={busy || !handleRef.current} onClick={() => void command((client, signal) => client.enable(handleRef.current!, paused || blocked, signal))}>
          {paused || blocked ? <Play size={14} /> : <Pause size={14} />}{blocked ? t("验证完成后继续", "Resume after verification") : paused ? t("继续后台寻岗", "Resume watch") : t("暂停", "Pause")}
        </button>
      </div>
      <div className="job-watch-metrics">
        <div className="job-watch-metric"><strong>{status.companies}</strong><span>{t("相关公司", "Employers")}</span></div>
        <div className={`job-watch-metric${status.priority > 0 ? " is-accent" : ""}`}><strong>{status.priority}</strong><span>{t("优先匹配", "Priority")}</span></div>
        <div className={`job-watch-metric${status.confirm > 0 ? " is-warn" : ""}`}><strong>{status.confirm}</strong><span>{t("条件待核实", "Check conditions")}</span></div>
        <div className={`job-watch-metric${status.unread > 0 ? " is-unread" : ""}`}><strong>{status.unread}</strong><span>{t("未读提醒", "Unread")}</span></div>
      </div>
      {!connection && entry?.error && <p className="job-watch-sync-warn" role="status">{t("暂时无法读取服务进度，恢复连接后会同步。", "Progress is temporarily unavailable; it will sync on reconnection.")}</p>}
      <details className="job-watch-details">
        <summary className="job-watch-disclosure-summary">
          <span>{t("查看本轮状态", "Round status")}</span>
          <ChevronRight size={14} className="job-watch-disclosure-chevron" aria-hidden="true" />
        </summary>
        <div className="job-watch-details-body">
          {status.crawl && <p>{t(
            `已读取 ${status.crawl.completed} · 确认关闭 ${status.crawl.closed} · 等待重试 ${status.crawl.retrying} · 等本人处理 ${status.crawl.blocked} · 失败 ${status.crawl.failed}`,
            `${status.crawl.completed} checked · ${status.crawl.closed} closed · ${status.crawl.retrying} queued to retry · ${status.crawl.blocked} need attention · ${status.crawl.failed} failed`,
          )}</p>}
          {status.warnings.length ? <ul>{status.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul> : <p>{t("暂无本轮提示。", "No round messages.")}</p>}
        </div>
      </details>
    </section>}
    {!status && record && entry?.error && <p className="job-watch-muted" role="status">{t("正在核对已保存任务。若未收到开启回执，可以重试原任务。", "Checking the saved task. Retry the same watch if the start receipt was lost.")}</p>}
    {status && !edit && <div className="job-watch-criteria-summary">
      <div className="job-watch-criteria-lead">
        <SlidersHorizontal size={14} className="job-watch-criteria-icon" aria-hidden="true" />
        <span>{[config?.criteria.role, config?.criteria.skills.join(" / "), config?.criteria.region || t("全部地区", "All regions"),
          config?.criteria.preferForeignEmployer && t("外企优先", "Foreign employers"),
          config?.criteria.preferBoutiqueEmployer && t("小而美外企", "Boutique firms"),
          config?.criteria.preferProductOwnership && t("优先长期产品研发", "Prioritize product ownership"),
          config?.criteria.avoidStrictDegree && t("优先学历友好", "Degree-friendly"),
          config?.criteria.preferLowTravel && t("少出差优先", "Minimal travel")].filter(Boolean).join(" · ")}</span>
      </div>
      <button type="button" disabled={busy} onClick={() => setEdit(true)}>{t("调整条件", "Edit criteria")}</button>
    </div>}
    {!!rules?.length && <ul className="job-watch-rule-chips" aria-label={t("对话筛选规则", "Conversation rules")}>{rules.map(rule =>
      <li key={rule.id}>{rule.label}</li>)}</ul>}
    {edit && <section className="job-watch-config">
      <header className="job-watch-config-head">
        <span className="job-watch-radar"><Radar size={18} aria-hidden="true" /></span>
        <div>
          <h3>{t("后台寻岗条件", "Background search criteria")}</h3>
          <p className="job-watch-muted">{rules ? t("本轮使用这版对话意向查询企业官网。调整探索方向可回到对话新建版本。", "This watch uses this version of your intent to search employer sites. Revise the direction in your conversation.") : t("先确认核心技能与求职地区。Agent 每约 2 分钟探索下一批新线索；一轮范围探索完成后会按设置重新找官网岗位。", "Confirm the core skills and location. The agent explores the next batch about every 2 minutes and refreshes employer listings after each sweep.")}</p>
        </div>
      </header>
      <div className="job-watch-form">
        <label>{t("目标岗位", "Target role")}<input readOnly={!!rules} value={role} onChange={event => setRole(event.target.value)} maxLength={120} /></label>
        <label>{t("核心技能", "Core skills")}<input readOnly={!!rules} value={primary} onChange={event => setPrimary(event.target.value)} placeholder="C#, .NET" /></label>
        <label>{t("补充技能", "Additional skills")}<input readOnly={!!rules} value={secondary} onChange={event => setSecondary(event.target.value)} placeholder="Python, Vue, React" /></label>
        <div className="job-watch-region-field"><label htmlFor={regionId}>{t("探索地区", "Search region")}</label><div className="job-watch-region"><input id={regionId} readOnly={!!rules} value={region} onChange={event => setRegion(event.target.value)} maxLength={120} placeholder={t("中国", "China")} /><button type="button" disabled={!!rules} onClick={() => setRegion("中国")}><Globe size={13} aria-hidden="true" />{t("全国", "China")}</button></div></div>
      </div>
      <div className="job-watch-preferences"><label><input type="checkbox" disabled={!!rules} checked={foreign} onChange={event => setForeign(event.target.checked)} />{t("外企优先", "Prefer foreign employers")}</label>
        <label><input type="checkbox" disabled={!!rules} checked={boutique} onChange={event => { setBoutique(event.target.checked); if (event.target.checked) setForeign(true); }} />{t("小而美外企", "Boutique foreign firms")}</label>
        <label><input type="checkbox" disabled={!!rules} checked={productOwnership} onChange={event => setProductOwnership(event.target.checked)} />{t("优先长期产品研发", "Prioritize product ownership")}</label>
        <label><input type="checkbox" disabled={!!rules} checked={avoidDegree} onChange={event => setAvoidDegree(event.target.checked)} />{t("优先学历友好", "Degree-friendly priority")}</label>
        <label><input type="checkbox" disabled={!!rules} checked={lowTravel} onChange={event => setLowTravel(event.target.checked)} />{t("少出差优先", "Prefer minimal travel")}</label>
        <label className="job-watch-interval"><span>{t("官网重新查找间隔", "Refresh interval")}</span><select value={interval} onChange={event => setInterval(Number(event.target.value) as JobWatchConfig["intervalMinutes"])}>{[15,30,60].map(minutes => <option key={minutes} value={minutes}>{t(`${minutes} 分钟`, `${minutes} min`)}</option>)}</select></label>
      </div>
      {status && <p className="job-watch-muted">{t("修改岗位、技能或地区后会重新整理此任务的待审阅列表。", "Changing the role, skills or region rebuilds this watch’s review list.")}</p>}
      <div className="job-watch-config-actions"><button type="button" className="job-watch-primary" disabled={busy} onClick={save}><Radar size={15} aria-hidden="true" />{busy ? t("正在保存…", "Saving…") : status ? t("保存条件并继续", "Save criteria and resume") : t("开启后台寻岗", "Start background search")}</button>
        {status && <button type="button" disabled={busy} onClick={() => setEdit(false)}>{t("取消调整", "Cancel edit")}</button>}</div>
    </section>}
    {error && <p role="alert" className="job-watch-error">{error}</p>}
    <div className="job-watch-footnote">
      <Info size={14} className="job-watch-footnote-icon" aria-hidden="true" />
      <p className="job-watch-muted">{t("关闭此面板仍会继续探索。BetterMe 本机岗位服务运行时自动寻岗；服务停止后，在下次启动恢复进度。新发现会出现在顶部铃铛。", "Closing this panel keeps the watch running while the local job service is active. Progress resumes when the service restarts. New findings appear at the top bell.")}</p>
      {!window.desktopApi?.notifyJobWatch && notificationPermission === "default" && <button className="job-watch-notification-setting" type="button" onClick={() => void Notification.requestPermission().then(setNotificationPermission).catch(() => {})}><Bell size={13} aria-hidden="true" />{t("开启浏览器系统提醒", "Enable browser notifications")}</button>}
    </div>
    {status && <section className="job-watch-results">
      <header><div><h3>{t("待审阅官网岗位", "Employer jobs to review")}</h3><small>{t("按岗位原文、核心要求、外企依据和出差描述排序。", "Ranked by original posting, core requirements, employer evidence and travel.")}</small></div>
        <button disabled={busy || sourceBusy || !hits.some(hit => hit.unread)} type="button" onClick={() => void command(async (client, signal) => {
          await client.acknowledge(handleRef.current!, hits.filter(hit => hit.unread).map(hit => hit.id), signal); setOffset(0);
        })}>{t("本页提醒标为已读", "Mark page alerts read")}</button>
      </header>
      <div className="job-watch-filter" role="group" aria-label={t("岗位匹配类型", "Match categories")}>
        <button type="button" aria-pressed={view === "matches"} disabled={sourceBusy || busy} onClick={() => { if (view !== "matches") switchView("matches"); }}>{t("优先及待确认", "Priority and review")} <span>{matchedCount}</span></button>
        <button type="button" aria-pressed={view === "related"} disabled={sourceBusy || busy} onClick={() => { if (view !== "related") switchView("related"); }}>{t("其他相关线索", "Other related roles")} <span>{relatedCount}</span></button>
      </div>
      {!visibleCount && <div className="job-watch-empty">
        <span className="job-watch-empty-badge"><Radar size={24} aria-hidden="true" /></span>
        <strong>{view === "related" ? t("暂无其他线索", "No related roles yet")
          : paused || blocked ? t("暂无待审阅匹配", "No matches to review") : t("Agent 正在寻找匹配岗位", "Looking for matching jobs")}</strong>
        <p>{t("核对到企业招聘原文后，会在这里显示证据和待审阅公司。", "Verified employer postings and reviewable companies appear here.")}</p></div>}
      {visibleCount > 0 && !detail && <p role="status" className="job-watch-muted">{t("正在读取岗位详情…", "Loading job details…")}</p>}
      {[...groups].map(([company, jobs]) => {
        const proposals = new Map(jobs.flatMap(hit => hit.job.sourceProposal ? [[sourceCatalogIdentity(hit.job.sourceProposal), hit.job.sourceProposal] as const] : []));
        return <article className="ard-company job-watch-company" key={company}>
          <header className="job-watch-company-head">
            <h4><Briefcase size={15} className="job-watch-company-icon" aria-hidden="true" />{company}</h4>
            <span className="job-watch-company-count">{t(`${jobs.length} 个岗位`, `${jobs.length} roles`)}</span>
          </header>
          {jobs.map(hit => <WatchJob key={hit.id} hit={hit} now={now} savingDisabled={busy || sourceBusy} onImport={onAnalyzeJob ? () => importHit(hit) : undefined} />)}
          {connection && [...proposals].map(([id, proposal]) => <AtlasDiscoveredSourceReview key={id} proposal={proposal} {...connection}
            disabled={busy || sourceBusy} onBusy={setSourceBusy} alreadyEnabled={enabledSources.has(id)}
            onEnabled={() => { setEnabledSources(previous => new Set([...previous, id])); invalidateResumeJobCandidates(); }} />)}
          {!proposals.size && (jobs.some(hit => hit.job.sourceId) ? <p className="job-watch-muted job-watch-source-note">{t("此公司已有采集来源，请到岗位地图核对启用状态。", "Review this company’s existing source in the job map.")} <button type="button" onClick={onOpenMap}>{t("岗位地图", "Job map")}</button></p>
            : <p className="job-watch-muted job-watch-source-note">{t("当前已发现官网职位；公司采集入口仍待核对。", "Employer posting found; collection entry is pending verification.")}</p>)}
        </article>;
      })}
      {(offset > 0 || visibleCount > pageSize) && <footer className="job-watch-page"><button type="button" disabled={!offset || busy || sourceBusy} onClick={() => { setDetail(undefined); setOffset(value => Math.max(0, value - pageSize)); }}><ChevronLeft size={15} />{t("上一页", "Previous")}</button>
        <span className="job-watch-page-num">{Math.floor(offset/pageSize)+1} / {Math.ceil(visibleCount/pageSize)}</span><button type="button" disabled={offset+pageSize >= visibleCount || busy || sourceBusy} onClick={() => { setDetail(undefined); setOffset(value => value + pageSize); }}>{t("下一页", "Next")}<ChevronRight size={15} /></button></footer>}
    </section>}
  </div>;
}

function WatchJob({ hit, now, savingDisabled, onImport }: { hit: JobWatchHit; now: number; savingDisabled: boolean; onImport?: () => void }) {
  const { t, locale } = useUiPreferences();
  const { job, match } = hit;
  const tier = match.tier === "priority" ? t("优先匹配", "Priority match") : match.tier === "confirm" ? t("条件待核实", "Check conditions") : t("相关线索", "Related");
  const old = now - Date.parse(hit.lastObservedAt) >= 24 * 60 * 60_000;
  const travel = { "not-required": t("无需出差", "No travel required"), "low-frequency": t("低频出差", "Infrequent travel"), required: t("有较高或明确出差要求", "Travel required"), mentioned: t("提到出差", "Travel mentioned"), unknown: t("官网未说明", "Not disclosed") }[job.travel];
  return <div className="job-watch-job">
    <div className="job-watch-job-title"><h5>{job.title}</h5><span className="job-watch-tier" data-tier={match.tier}>{tier}{hit.unread && ` · ${t("新", "New")}`}</span></div>
    <p className="job-watch-muted">{job.location || t("地点未说明", "Location not disclosed")} · {t("上次确认在招", "Last observed open")} {timeText(hit.lastObservedAt, locale)}{old && ` · ${t("超过一天，请重新核对", "Over a day ago · recheck")}`}</p>
    {job.employerGroup ? <p className="job-watch-meta-row"><strong>{t("外企集团依据", "Employer group evidence")}</strong> · {job.employerGroup.name} · {job.employerGroup.headquarters} <a href={job.employerGroup.evidenceUrl} target="_blank" rel="noreferrer">{t("出处", "Evidence")}</a></p>
      : job.employerNatureEvidence ? <p className="job-watch-meta-row"><strong>{t("企业披露", "Employer disclosure")}</strong> · {job.employerNatureEvidence}</p> : <p className="job-watch-muted">{t("外企背景待确认", "Employer background unconfirmed")}</p>}
    <p className="job-watch-meta-row"><strong>{t("出差", "Travel")}</strong> · {travel}{job.travelEvidence && <small className="job-watch-quote">{job.travelEvidence}</small>}</p>
    <p className="job-watch-meta-row"><strong>{t("学历", "Education")}</strong> · {officialEducationLabel(job.educationGate, t)}
      {job.educationEvidence && <small className="job-watch-quote">{job.educationEvidence}</small>}</p>
    {job.description && <ProductResponsibility text={job.description} />}
    {!!match.ruleEvidence?.length && <details className="job-watch-details">
      <summary className="job-watch-disclosure-summary"><span>{t("意向规则原文", "Search rule evidence")}</span><ChevronRight size={14} className="job-watch-disclosure-chevron" aria-hidden="true" /></summary>
      <div className="job-watch-details-body">{match.ruleEvidence.map((item, index) => <p key={index}>{item.quote}</p>)}</div>
    </details>}
    {match.skillEvidence.length ? <details className="job-watch-details">
      <summary className="job-watch-disclosure-summary"><span>{t("核心技能原文", "Core skill evidence")} · {match.skillEvidence.map(item => item.skill).join(" / ")}</span><ChevronRight size={14} className="job-watch-disclosure-chevron" aria-hidden="true" /></summary>
      <div className="job-watch-details-body">{match.skillEvidence.map(item => <p key={item.skill}><strong>{item.skill}</strong> · {item.quote}</p>)}</div>
    </details>
      : <p className="job-watch-muted">{t("核心技能要求尚未明确，建议核对岗位原文。", "Core skill requirements not established. Review the original posting.")}</p>}
    {match.secondaryMatches.length > 0 && <p className="job-watch-muted">{t("原文包含补充技能", "Additional skills in posting")} · {match.secondaryMatches.join(" / ")}</p>}
    <div className="job-watch-link"><a href={job.url} target="_blank" rel="noopener noreferrer">{t("打开招聘官网岗位", "Open employer posting")} <ExternalLink size={13} /></a>
      {onImport && job.availability === "open" && job.verification === "official-detail" && job.description?.trim() && <button type="button" className="job-watch-primary" disabled={savingDisabled} onClick={onImport}>
        {t("保存并进入 JD 匹配", "Save and open JD match")}
      </button>}</div>
    {job.description && <details className="job-watch-details">
      <summary className="job-watch-disclosure-summary"><span>{t("查看职位正文", "View job description")}</span><ChevronRight size={14} className="job-watch-disclosure-chevron" aria-hidden="true" /></summary>
      <div className="job-watch-details-body"><p className="ard-description">{job.description}</p></div>
    </details>}
  </div>;
}
