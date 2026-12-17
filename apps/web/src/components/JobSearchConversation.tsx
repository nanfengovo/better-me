/** @jsxRuntime automatic */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown, ArrowUpRight, BookmarkPlus, Building2, Check, Compass, ExternalLink,
  MessageSquareText, Pencil, Plus, Radar, RefreshCw, Search, SendHorizontal,
  SlidersHorizontal, Sparkles,
} from "lucide-react";
import { z } from "zod";
import type { LlmConfig } from "@better-me/core";
import { HttpUrlSchema, normalizeOfficialPostingUrl } from "@better-me/opportunities";
import { JOB_SEARCH_PREVIEW_LIMITS as limits, JobSearchPreviewRowSchema, type JobSearchInputRow, type JobSearchPreviewRow } from "@better-me/agent-contracts";
import { OfficialJobDiscoveryResultSchema } from "@better-me/source-adapters/browser-contracts";
import { captureIdentityLease, capturePrivateStorage, identityGenerationSnapshot } from "../lib/identity";
import { officialOpportunitySource, saveOfficialOpportunity } from "../lib/official-opportunity";
import { findMatchingOpportunity, peekOpportunityLibrary } from "../lib/opportunities";
import { emitShellEvent, useShellEvent } from "../lib/shell-bus";
import { useAgentTaskRuntime } from "../lib/agent-task-runtime";
import { DEFAULT_LLM_CONFIG } from "../lib/llm-config";
import { isEmployerDiscoveryRequest } from "../lib/employer-request";
import { EmployerDiscoveryPanel } from "./EmployerDiscoveryPanel";
import { interpretJobSearchTurn, JobSearchIntentSchema, type JobSearchIntent, type JobSearchModelSelection } from "../lib/job-search-intent";
import { resolveResumeJobConnection } from "../lib/resume-job-connection";
import { invalidateResumeJobCandidates } from "../lib/resume-job-source";
import { safeHref } from "../lib/safe-href";
import { runJobSearchComparison } from "../services/job-search-comparison";
import { previewJobSearch } from "../services/job-search-preview";
import { AtlasSettingsDialog } from "./atlas/AtlasSettingsDialog";
import { createOfficialJobDiscoveryClient } from "./atlas/official-job-discovery-client";
import { AtlasImportReceiptSchema, AtlasSourceServiceError } from "./atlas/service-client";
import "./resume-job-discovery-dialog.css";
import "./job-search-conversation.css";
import "./employer-discovery.css";

/** Atlas filters are an editable draft. A sent chat turn is a different entry point. */
export type JobSearchLaunch = {
  initialMessage?: string;
  initialDraft?: string;
};

type Props = JobSearchLaunch & {
  llmConfig?: LlmConfig;
  onClose: () => void;
  onWatch: (intent: JobSearchIntent, versionKey: string) => void;
  scopeKey?: string;
  rootScopeKey?: string;
};

// Unsent map edits live only for this sign-in. An empty edit deliberately clears the prefill.
const atlasDrafts = new WeakMap<AbortSignal, Map<string, string>>();
function rememberAtlasDraft(signal: AbortSignal, key: string | undefined, value?: string) {
  if (!key || signal.aborted) return;
  let drafts = atlasDrafts.get(signal);
  if (value === undefined) {
    drafts?.delete(key);
    return;
  }
  if (!drafts) {
    drafts = new Map();
    atlasDrafts.set(signal, drafts);
    signal.addEventListener("abort", () => atlasDrafts.delete(signal), { once: true });
  }
  drafts.set(key, value);
}

const batchSchema = z.object({
  result: OfficialJobDiscoveryResultSchema, criteria: z.string(), revision: z.number(), endpoint: z.string(),
  postingProofs: z.array(z.string().nullable()).optional(),
  grades: z.array(JobSearchPreviewRowSchema).optional(), previous: z.array(JobSearchPreviewRowSchema).optional(), previousRevision: z.number().optional(),
});
const recordSchema = z.object({
  revision: z.number().int().nonnegative(), intent: JobSearchIntentSchema.optional(),
  question: z.string().optional(),
  history: z.array(z.object({ revision: z.number().int().nonnegative(), intent: JobSearchIntentSchema, question: z.string().optional() })).default([]),
  messages: z.array(z.object({ role: z.enum(["user", "agent"]), text: z.string() })),
  batch: batchSchema.optional(), importKeys: z.record(z.string(), z.string()),
  receipts: z.record(z.string(), AtlasImportReceiptSchema),
});
type Session = z.infer<typeof recordSchema>;
type Batch = z.infer<typeof batchSchema>;
const fresh = (): Session => ({ revision: 0, messages: [], receipts: {}, importKeys: {}, history: [] });
const goalReady = (intent?: JobSearchIntent) => Boolean(intent?.role.trim() || intent?.skills.some(s => s.trim()));
const tierLabels = { priority: "优先查看", review: "待核实", conflict: "条件冲突" };
const modeLabels = { exclude: "排除", prefer: "偏好", require: "必须" };
const criteria = (intent: JobSearchIntent) => JSON.stringify([intent.role.trim(), intent.region.trim(), intent.skills]);
const storagePrefix = (scope: string) => "betterme:job-search-dialog:v1:" + encodeURIComponent(scope) + ":";
type Posting = Batch["result"]["candidates"][number];
const receiptIdentitySchema = z.tuple([z.string(), HttpUrlSchema, z.string().nullable(), z.string().optional()]);
function receiptKey(endpoint: string, job: Posting, proof?: string | null) {
  return JSON.stringify([endpoint, normalizeOfficialPostingUrl(job.url), job.jobId ?? null, ...(proof ? [proof] : [])]);
}
function receiptIdentity(key: string) {
  if (!key.startsWith("[")) return undefined;
  try { return receiptIdentitySchema.parse(JSON.parse(key)); } catch { return undefined; }
}
async function postingProof(job: Posting) {
  if (job.verification !== "official-detail" || !job.description || !crypto.subtle) return null;
  const input = new TextEncoder().encode(JSON.stringify([job.company, job.title, job.description]));
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
}
function postingReceipt(receipts: Session["receipts"], batch: Batch, job: Posting, index: number) {
  if (job.verification !== "official-detail") return undefined;
  if (job.candidateId && receipts[job.candidateId]) return receipts[job.candidateId];
  const url = normalizeOfficialPostingUrl(job.url);
  const proof = batch.postingProofs?.[index];
  const matches = Object.entries(receipts).flatMap(([key, receipt]) => {
    const identity = receiptIdentity(key);
    return identity && identity[0] === batch.endpoint && identity[1] === url
      && (job.jobId ? identity[2] === job.jobId : proof && identity[3] === proof)
      ? [{ nativeId: identity[2], receipt }] : [];
  });
  // A missing publisher number can be reconciled only to one evidenced posting.
  if (!job.jobId && new Set(matches.map(match => JSON.stringify([match.nativeId, match.receipt.jobIds]))).size !== 1) return undefined;
  return matches.sort((a, b) => b.receipt.revision - a.receipt.revision)[0]?.receipt;
}
function unboundReceipts(receipts: Session["receipts"], batch: Batch) {
  const weakUrls = new Set(batch.result.candidates.filter((job, index) => job.verification === "official-detail"
    && !job.jobId && !postingReceipt(receipts, batch, job, index)).map(job => normalizeOfficialPostingUrl(job.url)));
  return Object.entries(receipts).filter(([key]) => {
    const identity = receiptIdentity(key);
    return !identity || (!identity[3] && identity[0] === batch.endpoint && weakUrls.has(identity[1]));
  });
}
function sourcePostingNumber(value?: string): string | null | undefined {
  if (!value) return null;
  if (value.startsWith("workable:")) return value.slice("workable:".length);
  if (!value.startsWith("publisher:[")) return undefined;
  try { return z.array(z.string()).parse(JSON.parse(value.slice("publisher:".length))).at(-1); } catch { return undefined; }
}
function readRecord(storage: Storage, key: string) {
  try {
    const raw = storage.getItem(key);
    if (!raw) return undefined;
    const session = recordSchema.parse(JSON.parse(raw));
    session.receipts = Object.fromEntries(Object.entries(session.receipts).map(([id, receipt]) => {
      const identity = receiptIdentity(id);
      if (!identity) return [id, receipt];
      const [endpoint, url, jobId, proof] = identity;
      return [JSON.stringify([endpoint, normalizeOfficialPostingUrl(url), jobId, ...(proof ? [proof] : [])]), receipt];
    }));
    const batch = session.batch;
    if (!batch) return session;
    for (const [index, job] of batch.result.candidates.entries()) {
      const legacy = job.candidateId && session.receipts[job.candidateId];
      if (!legacy || (!job.jobId && !batch.postingProofs?.[index])) continue;
      session.receipts[receiptKey(batch.endpoint, job, batch.postingProofs?.[index])] ??= legacy;
      delete session.receipts[job.candidateId!];
    }
    return session;
  } catch { /* Ignore incompatible records when listing conversations. */ }
  return undefined;
}
function directionLabel(session: Session) {
  const { intent } = session;
  if (!intent) return session.messages[0]?.text.slice(0, 32) || "新方向";
  const rule = intent.rules[0];
  return [intent.role || intent.skills.join("、"), intent.region, rule && modeLabels[rule.mode] + rule.label].filter(Boolean).join(" · ") || "新方向";
}
function sessionOptions(storage: Storage, prefix: string) {
  const options: { id: string; label: string }[] = [];
  for (let n = 0; n < storage.length; n++) {
    const key = storage.key(n);
    if (!key?.startsWith(prefix + "session:")) continue;
    const session = readRecord(storage, key);
    if (session) options.push({ id: key.slice((prefix + "session:").length),
      label: directionLabel(session) });
  }
  return options;
}

export function JobSearchConversation(props: Props) {
  const scope = props.scopeKey || "career-search";
  const key = props.initialDraft ? JSON.stringify([identityGenerationSnapshot(), scope, props.rootScopeKey, props.initialDraft]) : scope;
  return <ConversationDialog key={key} {...props} scopeKey={scope} />;
}

function ConversationDialog({ scopeKey, onClose, ...props }: Props & { scopeKey: string }) {
  const [storage] = useState(capturePrivateStorage);
  const [lease] = useState(captureIdentityLease);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const expire = () => setExpired(true);
    if (lease.signal.aborted) expire();
    else lease.signal.addEventListener("abort", expire, { once: true });
    return () => lease.signal.removeEventListener("abort", expire);
  }, [lease]);
  const prefix = storagePrefix(scopeKey);
  const [options, setOptions] = useState(() => sessionOptions(storage, prefix));
  const [active, setActive] = useState(() => {
    const previous = storage.getItem(prefix + "active");
    return !props.initialMessage && !props.initialDraft && options.some(o => o.id === previous) ? previous! : crypto.randomUUID();
  });
  const [seed, setSeed] = useState<{ id: string; message?: string; draft?: string }>({
    id: active, message: props.initialDraft === undefined ? props.initialMessage : undefined, draft: props.initialDraft,
  });
  function select(id: string) {
    setActive(id);
    storage.setItem(prefix + "active", id);
  }
  function updateOption(label: string) {
    setOptions(known => known.some(o => o.id === active && o.label === label) ? known
      : [...known.filter(o => o.id !== active), { id: active, label }]);
  }
  if (expired || lease.signal.aborted) return null;
  return <AtlasSettingsDialog
    title="对话寻岗"
    closeLabel="关闭对话寻岗"
    onClose={onClose}
    className="resume-job-dialog job-search-dialog"
    navigation={
      <div className="js-directions">
        <label className="js-directions-field">
          <Compass size={13.5} className="js-directions-icon" aria-hidden="true" />
          <span className="js-directions-label">寻岗方向</span>
          <select aria-label="寻岗方向" value={active} onChange={e => select(e.target.value)}>
            {!options.some(o => o.id === active) && <option value={active}>新方向</option>}
            {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
        <button type="button" className="js-btn-ghost js-btn-compact js-new-direction-btn" onClick={() => select(crypto.randomUUID())}>
          <Plus size={13.5} aria-hidden="true" />新建方向
        </button>
      </div>
    }
  >
    <Conversation key={active} id={active} scopeKey={scopeKey} storage={storage} onClose={onClose}
      initialMessage={active === seed.id ? seed.message : undefined}
      initialDraft={active === seed.id ? seed.draft : undefined}
      onNewDirection={message => {
        const next = crypto.randomUUID(); setSeed({ id: next, message }); select(next);
      }}
      onUpdated={updateOption} rootScopeKey={props.rootScopeKey} llmConfig={props.llmConfig} onWatch={props.onWatch}/>
  </AtlasSettingsDialog>;
}

function searchRequest(text: string) {
  if (/(?:先别|不要|暂不|不必|不用|先不|不急|稍后|之后|等我确认).{0,6}(?:搜|采集|查|找|看看有哪些)|(?:先|仅|只)(?:帮我)?(?:聊|讨论|拟|理清|整理|构建)|[?？]/u.test(text)) return false;
  return /(?:帮我|替我|现在|开始|请|直接|马上|先)(?:去|再)?(?:搜|查找|采集|找)|(?:搜一下|搜一轮|搜搜|搜索一下|采集一下|试搜)|(?:看看|看一下)有哪些(?:合适的|相关的|在招的)?(?:岗位|职位|机会)|^(?:搜|采集|查找)|^(?:找|看看).{1,70}(?:岗位|工作|职位|工程师)/u.test(text);
}
function asksForComparison(text: string) {
  if (/以后|每次|长期|持续|正式条件|修改需求|加入需求|(?:别|不要|不用|先不)(?:再)?(?:按|比较|排序)/u.test(text)) return false;
  return /(?:按|根据|依照|依|把|将).{1,200}(?:排(?:在|到)?(?:最?前|最?后)|排序|排名|从(?:多到少|少到多|高到低|低到高))|(?:比较|对比)(?:一下|这批|这些|本批).{0,160}(?:岗位|职位|职责|要求)/u.test(text);
}
const actionOnly = /^(?:(?:好[的啊]?[，,、 ]*|那就|请|现在|帮我|就)?(?:开始(?:吧|搜索|找|采集)?|搜(?:索|一下|一轮|吧|搜)?|查找|采集|按(?:这些|这个|当前|以上)(?:条件|需求|方向)(?:搜索|找|采集)|重新搜(?:索)?))[。！!\s]*$/u;
const watchRequest = /^(?:(?:请|帮我|替我|以后|就|按(?:这个|当前|以上|这些)(?:方向|条件|需求))[，,\s]*)*(?:开启|启动|设置|建立)?(?:后台|持续|定期|长期)(?:寻岗|找(?:岗位|工作)?|搜(?:索|岗位)?|关注|跟踪|提醒)[。！!\s]*$/u;
const saveRequest = /^(?:(?:请|帮我|替我)\s*)?(?:收藏|保存|收录)(?:岗位|职位)?\s*第?\s*(\d+|[一二三四五六七八九十])\s*(?:个|条|项|号)?(?:岗位|职位)?[。！!\s]*$/u;

function previewInput(job: Batch["result"]["candidates"][number], index: number): JobSearchInputRow | undefined {
  const description = job.description ?? "";
  if (job.verification !== "official-detail" || job.availability !== "open" || job.title.length > limits.titleLength ||
      !description.trim() || description.length > limits.descriptionLength) return undefined;
  return { id: String(index + 1), title: job.title, description };
}

type Task = "运行临时比较" | "理解需求" | "查找官网岗位" | "核对本批原文" | "收藏岗位" | "核对收藏回执";
function Conversation({ id, scopeKey, rootScopeKey, storage, initialMessage, initialDraft, llmConfig, onWatch, onUpdated, onNewDirection, onClose }: Props & {
  id: string; scopeKey: string; storage: Storage; onUpdated: (label: string) => void; onNewDirection: (message?: string) => void;
}) {
  const prefix = storagePrefix(scopeKey), key = prefix + "session:" + id;
  const [session, setSession] = useState<Session>(() => readRecord(storage, key) ?? fresh());
  const state = useRef(session);
  const initialStored = useRef(storage.getItem(key));
  const [lease] = useState(captureIdentityLease);
  const [personalJobs, setPersonalJobs] = useState(() => peekOpportunityLibrary().library.jobs);
  useShellEvent("betterme:opportunities-updated", () => {
    if (!lease.signal.aborted) setPersonalJobs(peekOpportunityLibrary().library.jobs);
  });
  const runtime = useAgentTaskRuntime(llmConfig ?? DEFAULT_LLM_CONFIG);
  const [employerGoal, setEmployerGoal] = useState(() => isEmployerDiscoveryRequest(initialMessage) ? initialMessage : undefined);
  const [employerMode, setEmployerMode] = useState(employerGoal !== undefined);
  const draftKey = initialDraft && !session.messages.length ? JSON.stringify([scopeKey, rootScopeKey, initialDraft]) : undefined;
  const [input, setInput] = useState(() => draftKey ? atlasDrafts.get(lease.signal)?.get(draftKey) ?? initialDraft ?? "" : "");
  function editInput(value: string) {
    setInput(value);
    rememberAtlasDraft(lease.signal, draftKey, value === initialDraft ? undefined : value);
  }
  const [busy, setBusy] = useState<Task>();
  const [error, setError] = useState("");
  const [edit, setEdit] = useState(false);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [comparison, setComparison] = useState<{ instruction: string; rows: { id: string; evidence: string[] }[] }>();
  const model: JobSearchModelSelection | undefined = !runtime.error &&
    (runtime.runtime.kind !== "model" || Boolean(llmConfig?.apiKey?.trim() || llmConfig?.provider === "ollama"))
      ? { runtime: runtime.runtime, preferredRuntimeId: runtime.preferredRuntimeId,
          assertSelected: runtime.assertSelected, workspaceKey: "job-search-" + id, rootScopeKey: rootScopeKey ?? scopeKey } : undefined;
  const operation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => operation.current?.abort(), []);

  function update(change: Partial<Session>) {
    lease.assert();
    if (initialStored.current !== storage.getItem(key)) throw new Error("另一窗口更新了这个方向，请重新打开方向以读取最新记录。");
    const next = { ...state.current, ...change };
    const raw = JSON.stringify(next);
    try { storage.setItem(key, raw); }
    catch { throw new Error("本机储存空间不足，无法保存本次更改。"); }
    initialStored.current = raw;
    storage.setItem(prefix + "active", id);
    state.current = next;
    setSession(next);
    onUpdated(directionLabel(next));
  }
  function message(role: "user" | "agent", text: string) { update({ messages: [...state.current.messages, { role, text }] }); }
  async function run(task: Task, action: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(task); setError("");
    try {
      lease.assert();
      const signal = AbortSignal.any([controller.signal, lease.signal]);
      signal.throwIfAborted();
      await action(signal);
    } catch (e) {
      if (!controller.signal.aborted && !lease.signal.aborted) {
        const stale = e instanceof AtlasSourceServiceError && e.code === "stale-version";
        setError(stale ? "本轮原文凭据已过期。请按这版需求重新搜索，再选中要收藏的岗位。" : e instanceof Error ? e.message : "操作未完成，请重试。");
      }
    } finally {
      if (operation.current === controller) { operation.current = undefined; setBusy(undefined); }
    }
  }
  function cancel() {
    operation.current?.abort(); operation.current = undefined; setBusy(undefined);
    setError(busy === "收藏岗位" ? "已停止等待收藏回执。可以再次收藏同一项核对结果。" : "已停止本次操作。");
  }
  async function client(signal: AbortSignal) {
    const connection = await resolveResumeJobConnection(signal);
    signal.throwIfAborted();
    if (!connection) throw new Error("岗位服务未连接。请在岗位地图连接本机服务后重试，需求草稿已保留。");
    return { service: createOfficialJobDiscoveryClient(connection.endpoint, connection.token), endpoint: connection.endpoint };
  }
  async function grade(batch: Batch, intent: JobSearchIntent, version: number, signal: AbortSignal) {
    setBusy("核对本批原文");
    const evaluations = new Map<string, JobSearchPreviewRow>();
    const rows: JobSearchInputRow[] = [];
    batch.result.candidates.forEach((job, index) => {
      const input = previewInput(job, index);
      if (input) rows.push(input);
    });
    for (let start = 0; intent.rules.length && start < rows.length; start += limits.rows) {
      const chunk = rows.slice(start, start + limits.rows);
      const grades = await previewJobSearch(chunk, intent.rules, signal);
      signal.throwIfAborted();
      for (const row of grades) evaluations.set(row.id, row);
    }
    signal.throwIfAborted();
    const grades = batch.result.candidates.map((_, i) => evaluations.get(String(i + 1)) ?? { id: String(i + 1), tier: "review" as const, evidence: [] });
    const previous = batch.grades && batch.revision !== version ? batch.grades : batch.previous;
    const previousRevision = batch.grades && batch.revision !== version ? batch.revision : batch.previousRevision;
    update({ batch: { ...batch, revision: version, grades, previous, previousRevision } });
  }
  async function search(signal: AbortSignal) {
    const { intent, revision, question } = state.current;
    if (!intent || !goalReady(intent) || question) throw new Error(question || "先说一个想探索的岗位方向或核心技能。");
    setComparison(undefined); setComparisonOpen(false);
    setBusy("查找官网岗位");
    const { service, endpoint } = await client(signal);
    const result = await service.discover({ role: intent.role, skills: intent.skills, ...(intent.region ? { region: intent.region } : {}) }, signal);
    const postingProofs = await Promise.all(result.candidates.map(postingProof));
    signal.throwIfAborted();
    const batch = { result, criteria: criteria(intent), endpoint, revision, postingProofs };
    update({ batch });
    await grade(batch, intent, revision, signal);
  }
  async function changeIntent(intent: JobSearchIntent, question: string | undefined, signal: AbortSignal) {
    setComparison(undefined); setComparisonOpen(false);
    const previous = state.current, changed = JSON.stringify(intent) !== JSON.stringify(previous.intent);
    const revision = previous.revision + Number(changed);
    const history = changed && previous.intent
      ? [...previous.history, { revision: previous.revision, intent: previous.intent, question: previous.question }] : previous.history;
    update({ intent, revision, question, history });
    const batch = previous.batch;
    if (batch && criteria(intent) === batch.criteria && !question && (changed || !batch.grades || revision !== batch.revision)) {
      await grade(batch, intent, revision, signal);
    }
  }
  async function restoreRevision(version: number | undefined, signal: AbortSignal) {
    const saved = version === undefined ? state.current.history.at(-1) : state.current.history.find(item => item.revision === version);
    if (!saved) throw new Error("这个方向还没有可恢复的历史版本。");
    if (JSON.stringify(saved.intent) === JSON.stringify(state.current.intent) && saved.question === state.current.question) {
      message("agent", "当前需求已与 v" + saved.revision + " 一致。"); return;
    }
    await changeIntent(saved.intent, saved.question, signal);
    message("agent", "已采用 v" + saved.revision + " 的条件，当前为 v" + state.current.revision + "。");
  }
  function startWatch() {
    lease.assert();
    if (initialStored.current !== storage.getItem(key)) throw new Error("这个方向已在另一窗口更新，请重开后核对版本。");
    const { intent, question, revision } = state.current;
    if (!intent || !goalReady(intent) || question) throw new Error(question || "请先确定一个岗位方向或核心技能。");
    onWatch(intent, id + "-v" + revision);
  }
  async function collect(index: number, signal: AbortSignal) {
    const batch = state.current.batch, job = batch?.result.candidates[index];
    if (!job || !batch) throw new Error("请指定本批列表中显示的岗位序号。");
    const candidate = job.candidateId;
    if (!candidate || job.verification !== "official-detail") throw new Error("这条线索还没有可收藏的官网原文。");
    let receipt = postingReceipt(state.current.receipts, batch, job, index);
    if (!receipt) {
      const proof = batch.postingProofs?.[index] ?? await postingProof(job);
      const savedKey = receiptKey(batch.endpoint, job, proof);
      const { service, endpoint } = await client(signal);
      if (endpoint !== batch.endpoint) throw new Error("岗位服务已更换，请重新搜索以核对原文。");
      const existing = state.current.importKeys[candidate], requestKey = existing ?? "job-dialog:" + candidate;
      if (!existing) update({ importKeys: { ...state.current.importKeys, [candidate]: requestKey } });
      receipt = await service.collect(candidate, requestKey, signal);
      signal.throwIfAborted();
      if (!receipt.jobIds.length) throw new Error("回执未包含岗位编号，请重试核对。");
      // Persist the remote receipt first. A local quota failure can then retry offline.
      update({ receipts: { ...state.current.receipts, [savedKey]: receipt } });
      invalidateResumeJobCandidates();
    }
    signal.throwIfAborted();
    lease.assert();
    try {
      saveOfficialOpportunity(job, receipt.jobIds, batch.result.observedAt);
      emitShellEvent("betterme:opportunities-updated");
    } catch (failure) {
      throw new Error(`已收录，尚未加入机会库。${failure instanceof Error ? failure.message : "请重试加入机会库。"}`, { cause: failure });
    }
  }
  function openOpportunity(jobId: string) {
    if (lease.signal.aborted) return;
    const current = peekOpportunityLibrary();
    const job = current.library.jobs.find(item => item.id === jobId);
    if (!job) {
      setPersonalJobs(current.library.jobs);
      setError(current.error || "该岗位已从机会库移除，可从索引回执重新加入。");
      return;
    }
    onClose();
    emitShellEvent("betterme:open-opportunity", { jobId });
  }
  async function recoverReceipts(batch: Batch, signal: AbortSignal) {
    const { service, endpoint } = await client(signal);
    if (endpoint !== batch.endpoint) throw new Error("岗位服务已更换，请重新搜索后再核对收藏回执。");
    const receipts = { ...state.current.receipts };
    let recovered = 0;
    for (const [key, receipt] of unboundReceipts(receipts, batch)) {
      if (receipt.jobIds.length !== 1 || !receipt.snapshotIds.length) continue;
      const identity = receiptIdentity(key);
      const evidence = await service.readReceiptEvidence(receipt.jobIds[0]!, signal).catch(error => {
        if (error instanceof AtlasSourceServiceError && error.code === "invalid-input") return undefined;
        throw error;
      });
      if (!evidence) continue;
      const matches = new Map<string, Posting>();
      for (const snapshot of evidence.snapshots) {
        if (!receipt.snapshotIds.includes(snapshot.id) || !snapshot.sourceUrl) continue;
        const listing = evidence.listings.find(item => item.id === snapshot.listingId && item.sourceId === "official-job-discovery");
        if (!listing) continue;
        const nativeId = sourcePostingNumber(listing.sourceRecordId);
        if (nativeId === undefined || (identity && identity[2] !== nativeId)) continue;
        const url = normalizeOfficialPostingUrl(snapshot.sourceUrl);
        for (const job of batch.result.candidates) {
          if (job.verification !== "official-detail" || (job.jobId && job.jobId !== nativeId)
              || normalizeOfficialPostingUrl(job.url) !== url || job.description !== snapshot.text) continue;
          const linked = { ...job, jobId: nativeId ?? undefined };
          matches.set(receiptKey(endpoint, linked), linked);
        }
      }
      if (matches.size !== 1) continue;
      const job = [...matches.values()][0]!;
      const saved = receiptKey(endpoint, job, await postingProof(job));
      if (!receipts[saved] || receipts[saved].revision < receipt.revision) receipts[saved] = receipt;
      delete receipts[key];
      recovered++;
    }
    signal.throwIfAborted();
    update({ receipts });
    message("agent", recovered ? `已核对 ${recovered} 条收藏回执。其余回执等待与相应官网原文核对。`
      : "这批官网原文与索引中留存的收藏依据无法确认对应。原回执已保留。");
  }
  function send(raw: string) {
    const text = raw.trim();
    if (!text || operation.current) return;
    if (isEmployerDiscoveryRequest(text)) {
      setEmployerGoal(text); setEmployerMode(true); editInput("");
      return;
    }
    const newDirection = /^(?:(?:再|另外|另外再|请|帮我)\s*)*(?:新建|另开|另建|新开|开一个新|另开一个)(?:一个|一条)?(?:寻岗|找岗|搜索|求职)?方向[：:，,\s]*(.*)$/u.exec(text);
    if (newDirection) {
      onNewDirection(newDirection[1]?.trim());
      rememberAtlasDraft(lease.signal, draftKey);
      return;
    }
    void run("理解需求", async signal => {
      message("user", text);
      rememberAtlasDraft(lease.signal, draftKey);
      setInput(""); setEdit(false);
      const restore = /^(?:请|帮我)?(?:改回|恢复|还原|回到|退回)(?:到)?(?:上一版(?:条件)?|去|\s*[vV]?\s*(\d+)(?:版)?)(?:需求|条件)?[。！!\s]*$/u.exec(text);
      if (restore) { await restoreRevision(restore[1] ? Number(restore[1]) : undefined, signal); return; }
      const save = saveRequest.exec(text.normalize("NFKC"));
      if (save?.[1]) {
        const n = Number(save[1]) || "一二三四五六七八九十".indexOf(save[1]) + 1;
        setBusy("收藏岗位"); await collect(n - 1, signal); return;
      }
      if (watchRequest.test(text)) { startWatch(); return; }
      if (/^(?:继续|先)?(?:保留(?:当前|现有|这项|这个|这些)?(?:条件|规则|要求)|保留(?:在)?待核实|留在待核实)[。！!\s]*$/u.test(text)) {
        message("agent", "已保留当前条件和结果分组。"); return;
      }
      if (state.current.question && /^(?:先|就)?(?:按|用)(?:现有|已列|当前|已整理)(?:的)?条件确认(?:需求)?[。！!\s]*$/u.test(text)) {
        if (!goalReady(state.current.intent)) throw new Error("请先填写岗位或核心技能。");
        update({ question: undefined }); message("agent", "将按列出的需求执行。"); return;
      }
      if (comparisonOpen && instruction.trim() && /^(?:开始|运行|确认|执行)(?:这次|临时)?比较[。！!\s]*$/u.test(text)) {
        await compare(instruction, signal); return;
      }
      if (actionOnly.test(text)) { await search(signal); return; }
      if (!/^(?:帮我|请)?临时比较[：:，, ]/u.test(text) && evaluated && comparisonInput.length && asksForComparison(text)) {
        setInstruction(text); setComparisonOpen(true); setComparison(undefined);
        message("agent", model ? "已把你的排序要求填入临时比较。点击“运行临时比较”，或回复“运行比较”，即可用当前模型比较这批岗位。"
          : "已把排序要求填入临时比较。请先在 Agent 连接设置选择模型。");
        return;
      }
      const watchAndDefine = /^(?:(?:请|帮我|替我|以后)[，,\s]*)*(?:开启|启动|设置)?(?:后台|持续|定期|长期)(?:帮我)?(?:寻找|查找|找|搜索|采集)(.{1,1000})$/u.exec(text);
      const comparisonCommand = /^(?:帮我|请)?临时比较[：:，, ]+(.+)$/su.exec(text);
      if (comparisonCommand?.[1]) {
        setInstruction(comparisonCommand[1]); setComparisonOpen(true);
        await compare(comparisonCommand[1], signal); return;
      }
      const previous = state.current.intent;
      const parsed = await interpretJobSearchTurn(watchAndDefine ? "找" + watchAndDefine[1] : text, previous, { signal,
        ...(model ? { llmConfig, model } : {}) });
      signal.throwIfAborted();
      const pendingClause = state.current.question?.match(/「([^」]+)」/u)?.[1];
      const targetTopics = pendingClause?.match(/薪资|薪酬|月薪|年薪|通勤|路程|出差|远程|驻场|值班|经验|学历|行业|城市/gu) ?? [];
      const resolvesPending = !!pendingClause && /改为|改成|取消|去掉|先不考虑|先忽略|暂不考虑|不再要求/.test(text) &&
        (text.includes(pendingClause) || targetTopics.some(topic => text.includes(topic)));
      const priorUnknown = pendingClause && !resolvesPending ? state.current.question : undefined;
      const question = parsed.question || priorUnknown || (!goalReady(parsed.intent) ? "你想探索什么岗位，或想用哪项技能找工作？" : undefined);
      await changeIntent(parsed.intent, question, signal);
      signal.throwIfAborted();
      if (question) { message("agent", question); return; }
      if (watchAndDefine) { startWatch(); return; }
      if (searchRequest(text)) { await search(signal); return; }
      const batch = state.current.batch;
      message("agent", batch && batch.criteria !== criteria(parsed.intent)
        ? "搜索范围已更新。可以按新范围搜索，下面仍保留上一批。"
        : batch ? "已按当前需求重新核对这批岗位。" : "需求已整理。你可以继续调整，也可以按这版需求搜索。");
    });
  }
  const sendRef = useRef(send); sendRef.current = send;
  useEffect(() => {
    if (!initialMessage?.trim() || isEmployerDiscoveryRequest(initialMessage) || state.current.messages.length) return;
    let mounted = true;
    queueMicrotask(() => { if (mounted) sendRef.current(initialMessage); });
    return () => { mounted = false; };
  }, [initialMessage]);
  const messagesEnd = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (initialDraft && !state.current.messages.length) composerRef.current?.focus();
  }, [initialDraft]);
  useEffect(() => {
    const element = messagesEnd.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [session.messages.length]);
  const { intent, batch, revision, question } = session;
  const linkedJobs = useMemo(() => batch?.result.candidates.map((job, index) => {
    const receipt = postingReceipt(session.receipts, batch, job, index);
    const source = receipt && officialOpportunitySource(job, receipt.jobIds);
    return source && findMatchingOpportunity(personalJobs, source);
  }), [batch, personalJobs, session.receipts]);
  const ready = goalReady(intent) && !question;
  const sameScope = Boolean(batch && intent && batch.criteria === criteria(intent));
  const evaluated = sameScope && !question && batch?.revision === revision && !!batch.grades;
  const gradeMap = new Map((evaluated ? batch?.grades : [])?.map(row => [row.id, row]));
  const ordered = batch?.result.candidates.map((job, index) => ({ job, index, assessment: gradeMap.get(String(index + 1)) }));
  const rank = { priority: 0, review: 1, conflict: 2 };
  if (intent?.rules.length) ordered?.sort((a, b) => rank[a.assessment?.tier ?? "review"] - rank[b.assessment?.tier ?? "review"]);
  const comparisonInput = (ordered ?? []).flatMap(({ job, index }) => {
    const row = previewInput(job, index); return row ? [row] : [];
  }).slice(0, limits.rows);
  async function compare(note: string, signal: AbortSignal) {
    if (!note.trim() || !evaluated || !comparisonInput.length) throw new Error("请先核对当前批次，并说明比较方法。");
    if (!model) throw new Error(runtime.error || "请先在 Agent 连接设置选择可用模型，再运行临时比较。");
    setBusy("运行临时比较"); setComparison(undefined);
    model.assertSelected?.();
    const result = await runJobSearchComparison(note.trim(), comparisonInput, model, signal);
    signal.throwIfAborted(); lease.assert(); model.assertSelected?.();
    setComparison({ instruction: note.trim(), rows: result.rows });
  }
  const comparisonEvidence = new Map(comparison?.rows.map(row => [row.id, row.evidence]));
  const displayed = comparison?.rows.flatMap(row => {
    const found = ordered?.find(item => String(item.index + 1) === row.id); return found ? [found] : [];
  }) ?? ordered;
  const uncertain = ordered?.find(item => item.assessment?.tier === "review" &&
    item.job.verification === "official-detail" && item.job.availability === "open" &&
    item.job.description && item.job.description.length <= limits.descriptionLength &&
    intent?.rules.some(rule => !item.assessment?.evidence.some(e => e.ruleId === rule.id)));
  const missingRule = uncertain && intent?.rules.find(rule => !uncertain.assessment?.evidence.some(e => e.ruleId === rule.id));
  const example = ordered?.find(item => item.assessment?.tier === "conflict" && item.assessment.evidence.length)
    ?? ordered?.find(item => item.assessment?.tier === "priority" && item.assessment.evidence.length);
  const previousIntent = session.history.find(item => item.revision === batch?.previousRevision)?.intent;
  const priorRules = previousIntent ? previousIntent.rules.length > 0 : true;
  const currentRules = Boolean(intent?.rules.length);
  function groupText(tier: keyof typeof tierLabels, job: Batch["result"]["candidates"][number], hasRules: boolean) {
    return !hasRules && job.verification === "official-detail" && job.availability === "open" ? "未设额外规则" : tierLabels[tier];
  }
  const changed = ordered?.filter(({ job, index, assessment }) => {
    const prior = batch?.previous?.find(row => row.id === String(index + 1));
    return assessment && prior && groupText(prior.tier, job, priorRules) !== groupText(assessment.tier, job, currentRules);
  }).length ?? 0;
  const quickPrompts = [
    "上海后端研发，排除长期驻场",
    "北京 AI Agent 应用开发，偏好弹性或远程",
    "深圳全栈工程师，不接受频繁出差",
  ];
  return <>
  <div className="ed-modes" role="group" aria-label="寻找方式">
    <button type="button" aria-pressed={!employerMode} onClick={() => setEmployerMode(false)}>
      <Search size={15} aria-hidden/>按岗位找</button>
    <button type="button" aria-pressed={employerMode} disabled={!!busy} onClick={() => {
      setEmployerGoal(current => current ?? ""); setEmployerMode(true);
    }}><Building2 size={15} aria-hidden/>发现雇主</button>
  </div>
  {employerGoal !== undefined && <EmployerDiscoveryPanel key={employerGoal} initialGoal={employerGoal}
    workspaceKey={"employer-discovery-" + id} rootScopeKey={rootScopeKey ?? scopeKey}
    active={employerMode} storage={storage} model={model} modelLabel={runtime.label}/>}
  {!employerMode && <div className="js-content">
    <div ref={messagesEnd} className="js-messages" data-empty={!session.messages.length ? "true" : "false"} aria-label="寻岗对话" aria-live="polite">
      {!session.messages.length && (
        <div className="js-empty-state">
          <div className="js-empty-intro">
            <span className="js-empty-icon" aria-hidden="true"><Sparkles size={16} aria-hidden="true" /></span>
            <p className="js-empty-lead">你想找什么样的工作？可以先说想做的事、工作地点，或希望避开的岗位。</p>
          </div>
          {!intent && (
            <div className="js-quick-prompts" aria-label="示例表达">
              {quickPrompts.map(prompt => (
                <button key={prompt} type="button" className="js-prompt-chip" disabled={!!busy} onClick={() => { editInput(prompt); composerRef.current?.focus(); }}>
                  <ArrowUpRight size={12.5} aria-hidden="true" />{prompt}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {session.messages.map((item, i) => (
        <p key={i} className="js-bubble" data-role={item.role}>
          <strong>{item.role === "user" ? "你" : "Agent"}</strong>
          <span className="js-bubble-text">{item.text}</span>
        </p>
      ))}
    </div>
    <form className="js-composer js-chat-composer" onSubmit={e => { e.preventDefault(); send(input); }}>
      <div className="js-composer-head">
        <label htmlFor={"job-turn-" + id}><MessageSquareText size={13.5} aria-hidden="true" />岗位需求或调整</label>
        <span className="js-composer-hint">⌘/Ctrl + Enter 发送</span>
      </div>
      <textarea
        ref={composerRef}
        id={"job-turn-" + id}
        value={input}
        maxLength={4000}
        rows={2}
        onChange={e => editInput(e.target.value)}
        onKeyDown={e => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!busy && input.trim()) void send(input);
          }
        }}
        placeholder="例如：先帮我拟一版上海后端研发的需求，排除长期驻场。"
      />
      <div className="js-actions js-composer-actions">
        {busy && (
          <div className="js-busy-pill">
            <span className="js-busy-dot" aria-hidden="true" />
            <span role="status">{busy}中…</span>
            <button type="button" className="js-btn-ghost js-btn-compact" onClick={cancel}>停止</button>
          </div>
        )}
        <button type="submit" className="js-btn-primary js-send-btn" disabled={!!busy || !input.trim()}>
          <SendHorizontal size={13.5} aria-hidden="true" />发送
        </button>
      </div>
    </form>
    {error && <p className="js-error-banner" role="alert">{error}</p>}
    {intent && <section className="js-brief"><header><h3><SlidersHorizontal size={13.5} aria-hidden="true" />岗位需求 · v{revision}</h3><button type="button" className="js-btn-ghost js-btn-compact" disabled={!!busy} onClick={() => setEdit(!edit)}><Pencil size={12.5} aria-hidden="true" />{edit ? "收起编辑" : "编辑条件"}</button></header>
      {edit ? <IntentEditor key={revision} intent={intent} question={question} onCancel={() => setEdit(false)} onApply={value => void run("核对本批原文", async signal => {
        await changeIntent(value, undefined, signal); setEdit(false);
      })}/> : <>
        <p className="js-brief-summary">{[intent.role, intent.region, ...intent.skills].filter(Boolean).join(" · ") || "待补岗位或技能"}</p>
        {intent.rules.length > 0 && <ul className="js-rules">{intent.rules.map(r => <li key={r.id} className="js-rule-pill" data-mode={r.mode}>{modeLabels[r.mode]} · {r.label}</li>)}</ul>}
        {question && <p className="js-status-banner" role="status">{question} {goalReady(intent)
          ? "若先采用已列出的条件，可以回复“按现有条件确认”。"
          : "可以通过“编辑条件”填写目标岗位或核心技能后确认需求。"}</p>}
      </>}
      {!!session.history.length && <details className="js-history-details"><summary>历史条件（{session.history.length} 版）</summary><ul className="js-history">
        {session.history.slice().reverse().map(saved => <li key={saved.revision}>
          <span className="js-history-text"><strong>v{saved.revision}</strong> · {[saved.intent.role, saved.intent.region, ...saved.intent.skills].filter(Boolean).join(" · ")}
            {saved.intent.rules.map(r => <span key={r.id}> · {modeLabels[r.mode]} {r.label}（关键词 {r.match.join("、")}{r.exempt.length ? "，例外 " + r.exempt.join("、") : ""}）</span>)}
            {saved.question && <span> · {saved.question}</span>}</span>
          <button type="button" className="js-btn-ghost js-btn-compact" disabled={!!busy || edit} onClick={() => void run("核对本批原文", signal => restoreRevision(saved.revision, signal))}>恢复 v{saved.revision}</button>
        </li>)}</ul></details>}
      <div className="js-actions js-brief-actions"><button type="button" className="js-btn-primary" disabled={!!busy || !ready || edit} onClick={() => void run("查找官网岗位", search)}><Search size={14} aria-hidden="true" />按这版需求搜索</button>
        <button type="button" className="js-btn-secondary" disabled={!!busy || !ready || edit} onClick={() => void run("理解需求", async () => startWatch())}><Radar size={14} aria-hidden="true" />设置持续寻岗</button>
        {batch && sameScope && !evaluated && ready && <button type="button" className="js-btn-ghost" disabled={!!busy || edit} onClick={() => void run("核对本批原文", signal => grade(batch, intent, revision, signal))}><RefreshCw size={13.5} aria-hidden="true" />重新核对本批</button>}
      </div>
    </section>}
    {batch && <section className="js-results" aria-label="官网搜索结果">
      <div className="js-results-head">
        <h3>官网结果 · {batch.result.candidates.length} 条</h3>
        <p className="js-results-meta">{!sameScope ? "上一批搜索结果，搜索范围已变。" : evaluated ? "已按 v" + revision + " 核对" : "当前需求待核对"} · {new Date(batch.result.observedAt).toLocaleString("zh-CN")}</p>
      </div>
      {!!batch.result.candidates.length && <p className="js-results-tip">按卡片编号回复“收藏第 2 个”，或直接点击岗位旁的收藏按钮。</p>}
      {evaluated && batch.previousRevision !== undefined && <p className="js-results-diff">与 v{batch.previousRevision} 相比，{changed} 条岗位调整了分组。</p>}
      {evaluated && uncertain && missingRule && <p className="js-guidance"><strong>Agent</strong> 「{uncertain.job.title}」的原文缺少「{missingRule.label}」证据，我先把它留在待核实。要保留这项条件，还是调整它在排序中的重要性？ <button type="button" className="js-btn-ghost js-btn-compact" disabled={!!busy} onClick={() => setEdit(true)}>调整条件</button></p>}
      {evaluated && !missingRule && example && <p className="js-guidance"><strong>Agent</strong> 「{example.job.title}」的原文写着“{example.assessment!.evidence[0]!.quote}”。这条岗位属于「{tierLabels[example.assessment!.tier]}」。要继续按这版需求找，还是调整条件再比较？</p>}
      {evaluated && ordered?.length && !intent?.rules.length ? <p className="js-guidance">你最希望优先看哪类工作？可以直接告诉我一项偏好，我会用本批原文重新核对。</p> : null}
      {evaluated && !ordered?.length && batch.result.status !== "provider-unavailable" && <p className="js-guidance">本轮范围没有结果。你可以保留地区，换一个岗位名称再试，或在对话里指定另一个地区。</p>}
      {evaluated && !!comparisonInput.length && <div className="js-compare">
        <button type="button" className="js-btn-secondary js-btn-compact" aria-expanded={comparisonOpen} onClick={() => { setComparisonOpen(!comparisonOpen); if (comparisonOpen) setComparison(undefined); }} disabled={!!busy}><ArrowUpDown size={13} aria-hidden="true" />临时比较</button>
        {comparisonOpen && <form className="js-composer js-compare-form" onSubmit={e => { e.preventDefault(); void run("运行临时比较", signal => compare(instruction, signal)); }}>
          <label htmlFor={"job-compare-" + id}>这次想怎么比较？</label>
          <textarea id={"job-compare-" + id} value={instruction} rows={2} maxLength={4000}
            onChange={e => setInstruction(e.target.value)} placeholder="例如：按职责原文提到的不同编程语言数量排序，列出依据。"/>
          <p>本次选取 {comparisonInput.length}/{batch.result.candidates.length} 条，编号 {comparisonInput.map(row => row.id).join("、")}。按正式排序取前 {limits.rows} 条有可核对正文的在招官网岗位，每条最多 {limits.descriptionLength.toLocaleString("zh-CN")} 字符。</p>
          <p>{model ? "由 " + runtime.label + " 根据比较要求生成方法，本机沙箱读取所选原文并执行。" : runtime.error || "请先在 Agent 连接设置选择可用模型。"}</p>
          <div className="js-actions"><button type="submit" className="js-btn-primary js-btn-compact" disabled={!model || !instruction.trim() || !!busy}>运行临时比较</button>
            {comparison && <button type="button" className="js-btn-ghost js-btn-compact" disabled={!!busy} onClick={() => { setComparison(undefined); setComparisonOpen(false); }}>返回正式排序</button>}</div>
        </form>}
        {comparison && <p className="js-guidance">本轮临时排序 · {comparison.instruction}</p>}
      </div>}
      {batch.result.status !== "complete" && <p className="js-status-banner">{batch.result.status === "provider-unavailable" ? "官网搜索服务暂不可用。" : "本轮只完成了部分来源。"}</p>}
      {batch.result.warnings.map((w, i) => <p key={i} className="js-status-banner">{w}</p>)}
      {!batch.result.candidates.length && <p className="js-results-empty">本轮没有找到可展示的岗位。</p>}
      {!!unboundReceipts(session.receipts, batch).length && <div className="js-actions js-receipt-recovery">
        <span>有旧收藏回执待核对</span>
        <button type="button" className="js-btn-secondary js-btn-compact" disabled={!!busy || !batch.result.candidates.length}
          onClick={() => void run("核对收藏回执", signal => recoverReceipts(batch, signal))}>核对收藏回执</button>
      </div>}
      {displayed?.map(({ job, index, assessment: grade }) => {
        const rowId = String(index + 1);
        const old = grade && batch.previous?.find(g => g.id === rowId);
        const receipt = postingReceipt(session.receipts, batch, job, index);
        const linked = linkedJobs?.[index];
        const pending = receipt && !linked && job.candidateId && session.importKeys[job.candidateId];
        const ungrouped = !currentRules && job.verification === "official-detail" && job.availability === "open";
        const cardTier = grade ? (ungrouped ? "neutral" : grade.tier) : undefined;
        return <article key={rowId} className="js-job" data-job-tier={cardTier}><header><h4>{index + 1}. {job.title}</h4>{grade && <span data-tier={grade.tier} data-ungrouped={ungrouped ? "true" : undefined}>{comparison ? "正式条件 · " : ""}{groupText(grade.tier, job, currentRules)}</span>}</header>
          <p className="js-job-meta">{[job.company, job.location, job.verification === "official-detail" ? "官网详情" : "待核实线索", job.availability === "open" ? "已观察到在招" : "在招状态待核实"].filter(Boolean).join(" · ")}</p>
          {comparison && <p className="js-comparison-evidence"><strong>临时比较依据</strong> · {comparisonEvidence.get(rowId)?.length ? comparisonEvidence.get(rowId)!.join(" / ") : "未找到可核对的原文依据"}</p>}
          {old && grade && groupText(old.tier, job, priorRules) !== groupText(grade.tier, job, currentRules) && <p className="js-job-shift">v{batch.previousRevision} {groupText(old.tier, job, priorRules)} → v{revision} {groupText(grade.tier, job, currentRules)}</p>}
          {grade && intent?.rules.map(r => {
            const evidence = grade.evidence.filter(e => e.ruleId === r.id);
            return <p key={r.id} className="js-job-evidence" data-matched={evidence.length ? "true" : "false"} data-rule-mode={r.mode}><b>{r.label}</b> · {evidence.length ? evidence.map(e => e.quote).join(" / ") : "缺少可核对的原文证据"}</p>;
          })}
          <details className="js-jd-details"><summary>查看本轮原文</summary><p className="js-jd">{job.description || "此来源未提供岗位正文。"}</p></details>
          {job.description && job.description.length > limits.descriptionLength && <p className="js-job-note">正文超出本轮核对长度，请查看完整原文。</p>}
          <div className="js-actions js-job-actions">{(() => { const safeUrl = safeHref(job.url); return safeUrl ? <a className="js-source-link" href={safeUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} aria-hidden="true" />打开来源</a> : null; })()}
            {job.verification === "official-detail" && job.candidateId && !receipt && <button type="button" className="js-btn-secondary js-btn-compact" disabled={!!busy} onClick={() => void run("收藏岗位", signal => collect(index, signal))}><BookmarkPlus size={13} aria-hidden="true" />收藏岗位</button>}
            {receipt && !pending && !linked?.unstarredAt && <span>{!linked && "岗位索引 "}<button type="button" className="js-btn-saved js-btn-compact" disabled><Check size={13} aria-hidden="true" />已收藏</button></span>}
            {receipt && (!linked || linked.unstarredAt) && <button type="button" className="js-btn-secondary js-btn-compact" disabled={!!busy} onClick={() => void run("收藏岗位", signal => collect(index, signal))}>
              {pending ? "重试加入机会库" : linked ? "恢复收藏" : "加入机会库"}
            </button>}
            {linked && <button type="button" className="js-btn-secondary js-btn-compact" disabled={!!busy} onClick={() => openOpportunity(linked.id)}>打开投递单<ArrowUpRight size={13} aria-hidden="true" /></button>}
          </div>
          {receipt && <p className="js-job-receipt" role="status">收藏回执 · {receipt.jobIds.join("、")} · 索引版本 {receipt.revision}</p>}
        </article>;
      })}
    </section>}
  </div>}</>;
}

const splitTerms = (value: string) => [...new Set(value.split(/[、,，;；\n]/u).map(term => term.trim()).filter(Boolean))];

function IntentEditor({ intent, question, onApply, onCancel }: { intent: JobSearchIntent; question?: string; onApply: (value: JobSearchIntent) => void; onCancel?: () => void }) {
  const [role, setRole] = useState(intent.role), [region, setRegion] = useState(intent.region), [skills, setSkills] = useState(intent.skills.join("、"));
  const [rules, setRules] = useState(intent.rules.map(r => ({ ...r, match: r.match.join("、"), exempt: r.exempt.join("、") })));
  const [error, setError] = useState("");
  function apply() {
    const parsed = JobSearchIntentSchema.safeParse({ role, region, skills: splitTerms(skills),
      rules: rules.map(r => ({ ...r, match: splitTerms(r.match), exempt: splitTerms(r.exempt) })) });
    if (!parsed.success) { setError("请检查条件长度，并给每条规则填写名称和至少一个原文关键词。"); return; }
    if (!goalReady(parsed.data)) { setError("请填写岗位方向或核心技能。"); return; }
    onApply(parsed.data);
  }
  const patch = (id: string, change: Partial<(typeof rules)[number]>) => setRules(items => items.map(r => r.id === id ? { ...r, ...change } : r));
  return <form className="js-editor" onSubmit={e => { e.preventDefault(); apply(); }}>
    <div className="js-editor-grid">
      <label>目标岗位<input value={role} onChange={e => setRole(e.target.value)} maxLength={80}/></label>
      <label>搜索地区<input value={region} onChange={e => setRegion(e.target.value)} maxLength={80}/></label>
      <label className="js-editor-full">核心技能<input value={skills} onChange={e => setSkills(e.target.value)} placeholder="用顿号或逗号分隔"/></label>
    </div>
    {rules.map(r => <fieldset key={r.id} data-mode={r.mode}><legend>{r.label || "新增条件"}</legend>
      <label>规则名称<input value={r.label} onChange={e => patch(r.id, { label: e.target.value })}/></label>
      <label>条件类型<select value={r.mode} onChange={e => patch(r.id, { mode: e.target.value as typeof r.mode })}>
        <option value="require">必须</option><option value="exclude">排除</option><option value="prefer">偏好</option>
      </select></label>
      <label>原文关键词<input value={r.match} onChange={e => patch(r.id, { match: e.target.value })}/></label>
      <label>相反或例外表述<input value={r.exempt} onChange={e => patch(r.id, { exempt: e.target.value })}/></label>
      <div className="js-fieldset-foot">
        <button type="button" className="js-btn-danger js-btn-compact" onClick={() => setRules(items => items.filter(item => item.id !== r.id))}>移除规则</button>
      </div>
    </fieldset>)}
    <div className="js-actions js-editor-actions"><button type="button" className="js-btn-ghost js-btn-compact" disabled={rules.length >= limits.rules} onClick={() => setRules(items => [...items, { id: crypto.randomUUID(), label: "", mode: "require", match: "", exempt: "" }])}><Plus size={13} aria-hidden="true" />添加规则</button>
      <div className="js-editor-submit-group">
        {onCancel && <button type="button" className="js-btn-ghost js-btn-compact" onClick={onCancel}>取消</button>}
        <button type="submit" className="js-btn-primary js-btn-compact">{question ? "按编辑后的条件确认需求" : "应用修改"}</button>
      </div>
    </div>
    {error && <p className="js-error-banner" role="alert">{error}</p>}
  </form>;
}
