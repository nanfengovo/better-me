import { useCallback, useEffect, useId, useRef, useState } from "react";
import { privateStorage as localStorage } from "../lib/identity";
import { AlertCircle, BookOpen, Check, FileText, FolderOpen, GitBranch, Globe, Link2, Loader2, Lock, RefreshCw, Send, ShieldCheck, Square, X, Cpu, MessageCircle } from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import type { ProjectUnderstanding, RemoteGrantRequest, UnderstandingCapability, UnderstandingEvidence, UnderstandingSession } from "@better-me/agent-contracts";
import { canRecordProjectFact, isProjectFactOther, mirrorsProjectFact, isImplementationEvidencePath, careerRuntimeBinding, projectSourceHistory } from "@better-me/agent-contracts";
import { extractUnderstandingUserSupplement } from "../lib/project-contribution";
import { z } from "zod";
import { confirmedWritingProjectContext, type ConfirmedWritingProjectContext } from "../lib/resume-copilot";
import { defaultUnderstandingClient, understandingModelRuntime, UnderstandingClientError, type UnderstandingClient, type UnderstandingRuntime } from "../services/understanding-client";
import { agentBaseLabel, useAgentRouting } from "../lib/agent-routing";
import "./project-understanding-panel.css";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { ProjectMemoryPanel } from "./ProjectMemoryPanel";
import { ProjectContributionReview } from "./ProjectContributionReview";
import { AgentExecutionLog } from "./AgentExecutionLog";
import { useAgentSidebar } from "./AgentSidebar";
import { nativeToolStatus } from "../lib/native-tool-status";
import { useUiPreferences } from "../lib/ui-preferences";
import { ProjectFactReview, ProjectFactReceipts } from "./ProjectFactReview";
import { RemoteSourceGrantControl } from "./RemoteSourceGrantControl";

type Props = {
  workspaceKey: string; projectKey: string; label: string; sourceText: string; config: LlmConfig;
  onClose: () => void; onConfirmed: (context: ConfirmedWritingProjectContext | undefined) => void;
  client?: UnderstandingClient; pollIntervalMs?: number;
  chatGpt?: { profileId: string; model: string; ready: boolean };
  onRunningChange?: (running: boolean) => void;
  onContribution?: (supplement: string, context: ConfirmedWritingProjectContext, question: string) => void;
  onSessionChange?: (session: UnderstandingSession | undefined) => void;
  onCompleteToWriting?: (supplement: string, context: ConfirmedWritingProjectContext) => void;
};
const PendingSchema = z.object({ id: z.string(), revision: z.number(), turnCount: z.number().int().nonnegative().optional(), answer: z.string(), options: z.array(z.string()) });
const DraftSchema = z.object({ sessionId: z.string().optional(), answer: z.string().max(16000).default(""),
  options: z.array(z.string()).max(8).default([]), factAnswer: z.string().max(2000).optional(), questionId: z.string().optional(), pending: PendingSchema.optional() });
type Pending = z.infer<typeof PendingSchema>;
type Translate = ReturnType<typeof useUiPreferences>["t"];
type GrantFeedback = { kind: "success" | "error" | "unknown" | "info"; detail: string };
const phaseLabel = (phase: UnderstandingSession["phase"], t: Translate): string => ({
  idle: t("尚未开始", "Not started"), running: t("Agent 正在理解项目", "Agent is reading the project"), "awaiting-answer": t("等待你的补充或纠正", "Waiting for your input or correction"),
  "awaiting-confirmation": t("等待你确认这份理解", "Waiting for you to confirm this understanding"), confirmed: t("共同理解已确认", "Shared understanding confirmed"), error: t("本轮尚未完成", "This round did not finish"), cancelled: t("本轮已停止", "This round was stopped"),
})[phase];
const evidenceLabel = (kind: "source" | "documentation" | "design" | "user" | "inference" | "unknown", t: Translate): string => ({
  source: t("代码所示 · 不证明上线或个人归属", "Shown in code · does not prove it shipped or who owns it"), documentation: t("文档描述 · 尚非实现验证", "Described in docs · not verified in implementation"),
  design: t("设计方案 · 不等于已交付", "Design proposal · not the same as delivered"), user: t("你的说明", "Your explanation"), inference: t("Agent 推断 · 待核对", "Agent inference · needs checking"), unknown: t("尚不明确", "Not yet clear"),
})[kind];

/** Stable field identity retains history; source changes require an explicit revision update. */
export async function understandingScope(workspaceKey: string, projectKey: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([workspaceKey, projectKey]));
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return { projectKey: `source-${hash}`, storageKey: `betterme.understanding.v1:${hash}` };
}
function relativeSeconds(at: string | undefined, now: number): number {
  const time = at ? Date.parse(at) : NaN;
  return Number.isFinite(time) ? Math.max(0, Math.floor((now - time) / 1000)) : 0;
}

export { extractUnderstandingUserSupplement };

function evidenceVerificationTag(source: UnderstandingEvidence, t: Translate): string | undefined {
  if (source.readCoverage === "abstract_only") return t("已读摘要（Abstract Only）", "Abstract Only");
  if (source.offlineVerifiable === false) return t("仅支持在线复核（超出快照配额）", "Online verification only (snapshot quota exceeded)");
  if (source.verificationBasis === "pdf_extracted_snapshot") {
    return source.pageNumber
      ? t(`已验证当时提取的 PDF 引文快照 · 第 ${source.pageNumber} 页`, `Verified captured PDF snapshot · Page ${source.pageNumber}`)
      : t("已验证当时提取的 PDF 引文快照", "Verified captured PDF snapshot");
  }
  if (source.verificationBasis === "snapshot_offline") return t("已验证当时引用的快照版本", "Verified captured snapshot version");
  if (source.verificationBasis === "remote_live") return t("已检查远端最新版本", "Checked remote latest version");
  return undefined;
}

function ProjectClaim({ claim, session, t }: { claim: ProjectUnderstanding["claims"][number]; session: UnderstandingSession; t: Translate }) {
  const [expanded, setExpanded] = useState(false);
  const sources = claim.evidenceIds.map(id => session.evidence.find(item => item.id === id));
  const label = claim.kind === "source" && !sources.some(item => item?.excerpt && isImplementationEvidencePath(item.path))
    ? t("历史材料结论 · 未核对代码证据", "Conclusion from historical material · code evidence not checked")
    : evidenceLabel(claim.kind, t);
  return <div><p><span className="understanding-evidence-kind">{label}</span>{claim.text}</p>
    {claim.evidenceIds.length > 0 && <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{t(`查看这项结论的 ${claim.evidenceIds.length} 处依据`, `View ${claim.evidenceIds.length} supporting references`)}</summary>
      {expanded && <ul>{claim.evidenceIds.map((id, index) => {
        const source = sources[index];
        const message = session.messages.find(item => item.id === (source?.grantId === "conversation" ? source.path : id));
        if (message) return <li key={id}>{t("会话记录", "Conversation record")} · <time dateTime={message.at}>{new Date(message.at).toLocaleString()}</time><blockquote>{source?.excerpt ?? message.text}</blockquote></li>;
        const grant = source ? session.grants.find(item => item.id === source.grantId) : undefined;
        const badge = source ? evidenceVerificationTag(source, t) : undefined;
        if (source && source.excerpt && grant && !grant.revokedAt) {
          return <li key={id}>
            {source.path} · {t(`第 ${source.startLine}–${source.endLine} 行`, `lines ${source.startLine}–${source.endLine}`)}
            {source.branch && <> · <code>{source.branch}{source.pinnedCommitSha ? `@${source.pinnedCommitSha.slice(0, 8)}` : ""}</code></>}
            {badge && <> · <span className="remote-badge">{badge}</span></>}
            <pre>{source.excerpt}</pre><small>SHA-256 <code>{source.hash}</code></small>
          </li>;
        }
        if (source && (grant?.revokedAt || source.revokedSource)) {
          return <li key={id}>
            <span className="remote-badge is-removed">{t("来源已移除", "Source removed")}</span> · {source.path}
            {source.excerpt && <details><summary>{t("本地只读回看历史摘录（不再送入模型）", "View local read-only historical excerpt (excluded from models)")}</summary><pre>{source.excerpt}</pre></details>}
          </li>;
        }
        return <li key={id}>{t("来源已移除或当前不可用", "Source removed or unavailable")} · <code>{id}</code></li>;
      })}</ul>}
    </details>}
  </div>;
}

export function ProjectUnderstandingPanel({ workspaceKey, projectKey, label, sourceText, config, onClose, onConfirmed,
  client = defaultUnderstandingClient, pollIntervalMs = 1500, chatGpt, onRunningChange, onContribution, onSessionChange, onCompleteToWriting }: Props) {
  const { agent, snapshot: agentSnapshot } = useBetterMeAgent();
  const sidebar = useAgentSidebar();
  const { t: translate } = useUiPreferences();
  const translateRef = useRef(translate); translateRef.current = translate;
  const t = useCallback<Translate>((chinese, english) => translateRef.current(chinese, english), []);
  const uid = useId();
  const [scope, setScope] = useState<{ projectKey: string; storageKey: string }>();
  const [session, setSession] = useState<UnderstandingSession>();
  const [pointer, setPointer] = useState<string>();
  const [answer, setAnswer] = useState("");
  const [options, setOptions] = useState<string[]>([]);
  const [factAnswer, setFactAnswer] = useState("");
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [initializing, setInitializing] = useState(true);
  const [operation, setOperation] = useState<string>();
  const [error, setError] = useState("");
  const [composeNotice, setComposeNotice] = useState("");
  const [storageError, setStorageError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [missing, setMissing] = useState(false);
  const [capabilities, setCapabilities] = useState<UnderstandingCapability[]>([]);
  const [capabilityError, setCapabilityError] = useState("");
  const routing = useAgentRouting();
  const [runtime, setRuntime] = useState(chatGpt ? "chatgpt" : "model");
  const [consent, setConsent] = useState(false);
  const [confirmationToken, setConfirmationToken] = useState("");
  const [grantPath, setGrantPath] = useState("");
  const [grantTab, setGrantTab] = useState<"local" | "remote">("local");
  const [purgeOnRevoke, setPurgeOnRevoke] = useState<Record<string, boolean>>({});
  const [grantFeedback, setGrantFeedback] = useState<GrantFeedback>();
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [now, setNow] = useState(Date.now());
  const alive = useRef(true), lock = useRef(false), activeRequest = useRef<AbortController | undefined>(undefined);
  const bodyRef = useRef<HTMLDivElement>(null);
  const current = useRef({ session, scope, answer, options, pending }); current.current = { session, scope, answer, options, pending };
  const confirmedCallback = useRef(onConfirmed); confirmedCallback.current = onConfirmed;
  const sessionChangeCallback = useRef(onSessionChange); sessionChangeCallback.current = onSessionChange;
  const acceptRef = useRef<(next: UnderstandingSession) => void>(() => {});

  function accept(next: UnderstandingSession) {
    const snapshot = current.current;
    if (next.workspaceKey !== workspaceKey || next.projectKey !== snapshot.scope?.projectKey) {
      throw new UnderstandingClientError(t("这份记录与当前字段不一致，未载入；请重新建立项目对话。", "This record does not match the current field and was not loaded; please start a new project conversation."), 409, "scope_mismatch");
    }
    if (snapshot.session && next.revision < snapshot.session.revision) return;
    if (next.revision !== snapshot.session?.revision) setConsent(false);
    if (next.question?.id !== snapshot.session?.question?.id) { setOptions([]); setFactAnswer(""); setCorrectionOpen(false); }
    const submitted = snapshot.pending;
    if (submitted && next.revision > submitted.revision && (submitted.turnCount !== undefined ? next.turnCount > submitted.turnCount : ["awaiting-answer", "awaiting-confirmation", "confirmed"].includes(next.phase))) {
      if (snapshot.answer === submitted.answer) setAnswer("");
      setOptions([]); setPending(undefined); current.current.pending = undefined;
    }
    current.current.session = next;
    setSession(next); setPointer(next.id); setMissing(false); setNow(Date.now());
  }
  acceptRef.current = accept;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; activeRequest.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    void understandingScope(workspaceKey, projectKey).then(async nextScope => {
      if (!live) return;
      current.current.scope = nextScope; setScope(nextScope);
      let saved: z.infer<typeof DraftSchema> | undefined;
      try {
        const raw = localStorage.getItem(nextScope.storageKey);
        if (raw) {
          const parsed = DraftSchema.safeParse(JSON.parse(raw));
          if (parsed.success) saved = parsed.data;
          else setStorageError(t("本地对话指针格式不完整，未覆盖原记录。你仍可重新建立对话。", "The local conversation pointer is incomplete and the original record was not overwritten. You can still start a new conversation."));
        }
      } catch { setStorageError(t("本地草稿暂时不可读取；请保留重要输入，不要依赖刷新恢复。", "The local draft cannot be read right now; keep important input and do not rely on a refresh to restore it.")); }
      if (saved) {
        setPointer(saved.sessionId); setAnswer(saved.answer); setOptions(saved.options); setPending(saved.pending);
        current.current.answer = saved.answer; current.current.pending = saved.pending;
        if (saved.sessionId) {
          try {
            const restored = await client.getSession(saved.sessionId, controller.signal);
            if (live) { acceptRef.current(restored); if (restored.question?.id === saved.questionId) { setOptions(saved.options); setFactAnswer(saved.factAnswer ?? ""); } }
          } catch (caught) {
            if (live) { setError(caught instanceof Error ? caught.message : t("暂时无法读取项目对话，草稿仍保留。", "Cannot read the project conversation right now; your draft is kept.")); setMissing(caught instanceof UnderstandingClientError && caught.status === 404); }
          }
        }
      }
    }).catch(() => { if (live) setError(t("当前浏览器无法建立安全的来源绑定，请使用本机安全来源后重试。", "This browser cannot create a secure source binding; use a secure local origin and try again.")); })
      .finally(() => { if (live) setInitializing(false); });
    void client.getCapabilities(controller.signal).then(value => { if (live) setCapabilities(value); })
      .catch(() => { if (live) setCapabilityError(t("暂时无法检测原生 Agent；不会自动切换运行方式。", "Cannot detect native agents right now; the runtime will not be switched automatically.")); });
    return () => { live = false; controller.abort(); };
  }, [client, projectKey, t, workspaceKey]);
  useEffect(() => {
    if (initializing || !scope) return;
    try {
      localStorage.setItem(scope.storageKey, JSON.stringify({ sessionId: pointer, answer, options, factAnswer, questionId: session?.question?.id, pending }));
      setStorageError("");
    } catch { setStorageError(t("对话指针或输入草稿未能保存到浏览器；服务端历史不受影响，请复制未发送内容后再离开。", "The conversation pointer or input draft could not be saved in this browser; server history is unaffected, so copy anything unsent before leaving.")); }
  }, [answer, factAnswer, initializing, options, pending, pointer, scope, session?.question?.id, t]);
  useEffect(() => {
    confirmedCallback.current(session && session.sourceText === sourceText ? confirmedWritingProjectContext(session) : undefined);
    sessionChangeCallback.current?.(session);
    setConfirmationToken("");
    if (session?.question || session?.phase === "awaiting-confirmation" || session?.messages.at(-1)?.projectFact) {
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    }
  }, [session, sourceText]);
  useEffect(() => {
    if (session && agentSnapshot?.ready && !agentSnapshot.error) agent?.observeUnderstanding(session, projectKey);
  }, [agent, agentSnapshot?.ready, agentSnapshot?.error, session, projectKey]);
  useEffect(() => { setConsent(false); }, [config.provider, config.baseUrl, config.model, sourceText]);
  useEffect(() => { setConsent(false); }, [chatGpt?.profileId, chatGpt?.model, chatGpt?.ready]);
  const accountAgentSelected = Boolean(chatGpt);
  const preferredReader = sidebar?.readerRuntime ?? "model";
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => { void client.getCapabilities(controller.signal).then(value => {
      if (!controller.signal.aborted) { setCapabilities(value); setCapabilityError(""); }
    }).catch(() => { if (!controller.signal.aborted) setCapabilityError(t("工具状态尚未确认，请在模型与工具中刷新；不会自动切换。", "Tool status is not confirmed yet; refresh it in Models & tools. Nothing is switched automatically.")); }); };
    window.addEventListener("betterme:native-tools-changed", refresh);
    return () => { controller.abort(); window.removeEventListener("betterme:native-tools-changed", refresh); };
  }, [client, t]);
  useEffect(() => { setRuntime(routing?.enabled ? "unified" : preferredReader === "model" ? accountAgentSelected ? "chatgpt" : "model" : preferredReader); setConsent(false); }, [accountAgentSelected, preferredReader, routing?.enabled, routing?.policy?.revision]);
  const running = session?.phase === "running";
  const runningCallback = useRef(onRunningChange); runningCallback.current = onRunningChange;
  const requestActive = running || operation === "send";
  useEffect(() => {
    runningCallback.current?.(requestActive);
    return () => runningCallback.current?.(false);
  }, [requestActive]);
  useEffect(() => {
    if (!running) window.dispatchEvent(new window.Event("betterme:chatgpt-state"));
  }, [running]);
  const sourceChanged = Boolean(session && session.sourceText !== sourceText);
  useEffect(() => {
    if (!running || !session?.id) return;
    let live = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const next = await client.getSession(session.id, controller.signal); if (live) { acceptRef.current(next); setError(""); setUncertain(false); } }
      catch (caught) { if (live) setError(caught instanceof Error ? caught.message : t("进度暂时无法更新；运行状态尚未确认，输入已保留。", "Progress cannot be updated right now; the run status is unconfirmed and your input is kept.")); }
      if (live) timer = setTimeout(() => void poll(), pollIntervalMs);
    };
    timer = setTimeout(() => void poll(), pollIntervalMs);
    const ticker = setInterval(() => setNow(Date.now()), 1000);
    return () => { live = false; clearTimeout(timer); clearInterval(ticker); controller.abort(); };
  }, [client, pollIntervalMs, running, session?.id, t]);

  async function perform(name: string, task: (signal: AbortSignal) => Promise<void>, onFailure?: (message: string, outcomeUnknown: boolean) => void) {
    if (lock.current) return;
    lock.current = true; setOperation(name); setError("");
    const controller = new AbortController(); activeRequest.current = controller;
    try { await task(controller.signal); }
    catch (caught) {
      if (!alive.current || controller.signal.aborted) return;
      const message = caught instanceof Error ? caught.message : t("本次操作未完成，输入仍保留。", "This action did not finish; your input is kept.");
      const outcomeUnknown = caught instanceof UnderstandingClientError && (caught.status === undefined || caught.code === "invalid_response");
      if (onFailure) onFailure(message, outcomeUnknown); else setError(message);
      if (outcomeUnknown) setUncertain(true);
      if (caught instanceof UnderstandingClientError && caught.status === 409 && current.current.session) {
        try { const fresh = await client.getSession(current.current.session.id, controller.signal); if (alive.current) acceptRef.current(fresh); } catch { /* Keep the useful original conflict and draft. */ }
      }
    } finally { lock.current = false; if (alive.current) { setOperation(undefined); activeRequest.current = undefined; } }
  }
  async function ensureSession(signal: AbortSignal) {
    if (current.current.session) return current.current.session;
    if (pointer && !missing) {
      const restored = await client.getSession(pointer, signal); acceptRef.current(restored); return restored;
    }
    if (!current.current.scope) throw new Error(t("来源绑定尚未就绪，请稍后重试。", "The source binding is not ready yet; please try again shortly."));
    const created = await client.createSession({ workspaceKey, projectKey: current.current.scope.projectKey, label, sourceText,rootScopeKey:agent?.workspaceKey??workspaceKey }, signal);
    if (!alive.current || signal.aborted) throw new DOMException("Aborted", "AbortError");
    acceptRef.current(created); return created;
  }
  function selectedRuntime():UnderstandingRuntime{return routing?.enabled&&routing.policy?{kind:"unified",expectedRevision:routing.policy.revision}:runtime==="chatgpt"?{kind:"chatgpt",profileId:chatGpt?.profileId??"",model:chatGpt?.model??""}:runtime==="model"?understandingModelRuntime(config):{kind:"native",runtimeId:runtime};}
  const refresh = () => void perform("refresh", async signal => {
    if (pointer) { const next = await client.getSession(pointer, signal); if (alive.current) acceptRef.current(next); }
    const runtimes = await client.getCapabilities(signal); if (alive.current) { setCapabilities(runtimes); setCapabilityError(""); setUncertain(false); }
  });
  const grantFailure = (detail: string, outcomeUnknown: boolean) => setGrantFeedback({ kind: outcomeUnknown ? "unknown" : "error", detail });
  const addReadOnlyGrant = () => {
    const path = grantPath.trim();
    if (!path || lock.current || grantFeedback?.kind === "unknown") return;
    setGrantFeedback(undefined);
    void perform("grant", async signal => {
      const before = await ensureSession(signal);
      confirmedCallback.current(undefined);
      const next = await client.addGrant(before.id, path, signal);
      if (!alive.current) return;
      acceptRef.current(next);
      if (!next.grants.some(grant => !grant.revokedAt)) throw new UnderstandingClientError(t("回执中没有有效授权，请核对状态。", "The receipt contains no active grant; check the status."), undefined, "invalid_response");
      setGrantPath("");
      setGrantFeedback({ kind: "success", detail: t("已保存只读授权。下方列出了本项目可读取的资料；尚未读取或发送内容。", "Read-only access is saved. The permitted material is listed below; no content has been read or sent.") });
    }, grantFailure);
  };
  const refreshGrantStatus = () => {
    setGrantFeedback(undefined);
    void perform("grant-refresh", async signal => {
      const id = current.current.session?.id ?? pointer;
      if (!id) {
        setGrantFeedback({ kind: "info", detail: t("没有可核对的项目会话，授权尚未确认。请检查路径并重新操作。", "No project conversation is available to verify. Access is not confirmed; check the path and try again.") });
        setUncertain(false);
        return;
      }
      const next = await client.getSession(id, signal);
      if (!alive.current) return;
      acceptRef.current(next); setUncertain(false);
      const grants = next.grants.filter(grant => !grant.revokedAt);
      if (grantPath.trim() && grants.some(grant => grant.path === grantPath.trim())) {
        setGrantPath("");
        setGrantFeedback({ kind: "success", detail: t("已从本机记录确认该路径的只读授权，下方可查看或撤销。", "Read-only access to this path was confirmed from the local record. View or revoke it below.") });
      } else setGrantFeedback({ kind: "info", detail: t(`已核对本机记录：${grants.length} 项有效授权。请以下方授权列表为准。`, `Local record checked: ${grants.length} active grants. Refer to the list below.`) });
    }, grantFailure);
  };
  const send = () => void perform("send", async signal => {
    if (!consent || sourceChanged || (activeFactQuestion && (!correctionOpen || !answer.trim()))) return;
    if (routing?.blocked) throw new Error(t("本账号统一底座状态尚未确认，请刷新模型与工具；未使用旧 API 配置。", "This account's unified base status is unconfirmed; refresh Models & tools. The old API configuration was not used."));
    const before = await ensureSession(signal);
    if (before.phase === "running") throw new Error(t("上一轮仍在运行，请先查看进度或停止，不会重复发送。", "The previous round is still running; check its progress or stop it first. Nothing is sent twice."));
    const selected = activeFactQuestion ? [] : options.filter(id => before.question?.options.some(option => option.id === id));
    const oldPending = current.current.pending;
    const submission = oldPending && oldPending.revision === before.revision && oldPending.answer === answer && JSON.stringify(oldPending.options) === JSON.stringify(selected)
      ? oldPending : { id: crypto.randomUUID(), revision: before.revision, turnCount: before.turnCount, answer, options: selected };
    setPending(submission); current.current.pending = submission;
    confirmedCallback.current(undefined); setConsent(false);
    const next = await client.startTurn(before.id, { expectedRevision: before.revision, idempotencyKey: submission.id, answer,
      selectedOptionIds: selected, consentToSend: true,
      runtime: selectedRuntime(), preferredRuntimeId:routing?.policy?.preferred,
    }, signal);
    if (alive.current) { acceptRef.current(next); setUncertain(false); }
  });
  const token = session?.summaryHash ? `${session.revision}:${session.summaryHash}` : "";
  const recoveringRound=Boolean(session?.id.startsWith("ct_")&&session.checkpoint?.status==="partial"&&["error","cancelled"].includes(session.phase));
  const recoveryBudget=session?.executionBudget, sourceChecks=session?.checkpoint?.confirmationTools??0;
  const canRecoverBudget=!recoveryBudget||(recoveryBudget.budget.maxModelCalls-recoveryBudget.usage.modelCalls>=1&&recoveryBudget.budget.maxToolCalls-recoveryBudget.usage.toolCalls>=sourceChecks&&recoveryBudget.budget.maxActiveMs>recoveryBudget.usage.activeMs);
  const canConfirmBudget=!recoveryBudget||(recoveryBudget.budget.maxToolCalls-recoveryBudget.usage.toolCalls>=sourceChecks&&recoveryBudget.budget.maxActiveMs>recoveryBudget.usage.activeMs);
  const resumeCheckpoint = (mode: "continue" | "summarize") => void perform("resume", async signal => {
    if(!session?.checkpoint||session.checkpoint.status!=="partial"||!["error","cancelled"].includes(session.phase)||!consent||sourceChanged||running||uncertain||!canRecoverBudget||!runtimeReady)return;
    const before=session;
    confirmedCallback.current(undefined);setConsent(false);
    const next=await client.startTurn(before.id,{expectedRevision:before.revision,idempotencyKey:`resume:${before.id}:${before.revision}:${mode}`,
      answer:"",selectedOptionIds:[],consentToSend:true,resumeCheckpoint:{turn:before.turnCount,mode},runtime:selectedRuntime(),preferredRuntimeId:routing?.policy?.preferred},signal);
    if(alive.current){acceptRef.current(next);setUncertain(false);}
  });
  const selectedNative = capabilities.find(item => item.id === runtime);
  const pinnedRuntime=session?.executionRuntimeBinding;
  const bindingMatches=(()=>{if(!pinnedRuntime)return true;try{return JSON.stringify(careerRuntimeBinding(selectedRuntime(),routing?.policy?.preferred))===JSON.stringify(pinnedRuntime);}catch{return false;}})();
  const runtimeReady = bindingMatches && !routing?.blocked && (routing?.enabled || (runtime === "chatgpt" ? Boolean(chatGpt?.ready) : runtime === "model" ? Boolean(config.model.trim() && config.baseUrl.trim() && (config.provider === "ollama" || config.apiKey?.trim())) : Boolean(selectedNative?.available && selectedNative.supported)));
  const busy = initializing || Boolean(operation);
  const addRemoteGrant = async (remote: RemoteGrantRequest) => {
    if (!client.addRemoteGrant) throw new Error(t("当前连接尚未启用远程来源授权。", "Remote source grants are not enabled on this client."));
    setGrantFeedback(undefined);
    await perform("grant", async signal => {
      const before = await ensureSession(signal);
      confirmedCallback.current(undefined);
      const next = await client.addRemoteGrant!(before.id, remote, signal);
      if (!alive.current) return;
      acceptRef.current(next);
      setGrantFeedback({ kind: "success", detail: t("已授予该外部来源的只读权限；尚未读取或发送内容。撤销在 BetterMe 内立即生效。", "Read-only access granted for this remote source; nothing read or sent yet. Revocation in BetterMe takes effect immediately.") });
    }, grantFailure);
  };
  const rebuildPublicOnlyContext = () => {
    if (!session || !client.rebuildPublicContext) return;
    void perform("grant", async signal => {
      confirmedCallback.current(undefined);
      const next = await client.rebuildPublicContext!(session.id, signal);
      if (!alive.current) return;
      acceptRef.current(next);
      setError("");
      setGrantFeedback({ kind: "info", detail: t("已基于公开来源重建上下文并排除全部私有来源历史与摘录，现在可选用云端模型继续分析公开项目。", "Rebuilt public-only context excluding all private history and excerpts. You may now continue analyzing public sources with a cloud model.") });
    }, grantFailure);
  };
  const activeGrants = session?.grants.filter(grant => !grant.revokedAt) ?? [];
  const hasPrivateGrant = activeGrants.some(g => g.visibility === "private" || g.visibility === "intranet");
  const hasPublicGrant = activeGrants.some(g => g.visibility !== "private" && g.visibility !== "intranet");
  const currentSelectedBinding = (() => { try { return careerRuntimeBinding(selectedRuntime(), routing?.policy?.preferred); } catch { return undefined; } })();
  const grantInProgress = operation === "grant" || operation === "grant-refresh" || operation === "revoke";
  const lastEvent = session?.events.at(-1);
  const lastTerminal = session?.events.map(event => event.kind).reduce((last, kind, index) => ["waiting", "completed", "error", "cancelled"].includes(kind) ? index : last, -1) ?? -1;
  const runStart = session?.events[lastTerminal + 1]?.at ?? session?.updatedAt;
  const idleSeconds = relativeSeconds(lastEvent?.at ?? session?.updatedAt, now);
  const visibleMessages = showAllHistory ? session?.messages : session?.messages.slice(-20);
  const { currentId: sourceMessageId, supersededIds } = projectSourceHistory(session?.messages ?? []);
  const activeFactQuestion = session?.phase === "awaiting-answer" && session.question && client.recordFact && canRecordProjectFact(session.question)
    ? session.question : undefined;
  const facts = sourceChanged || !sourceMessageId ? [] : (session?.messages ?? []).flatMap(message =>
    message.projectFact?.sourceMessageId === sourceMessageId && message.projectFact ? [{ id: message.id, fact: message.projectFact }] : []);
  const contributionLeads = (session?.understanding?.contributionLeads ?? []).filter(lead =>
    ![...(activeFactQuestion ? [activeFactQuestion] : []), ...facts.map(({ fact }) => fact.question)].some(question => mirrorsProjectFact(lead, question)));
  const saveFact = () => {
    if (!session || !activeFactQuestion || !client.recordFact || busy || sourceChanged || uncertain) return;
    void perform("fact", async signal => {
      const requiresText = !activeFactQuestion.options.length || activeFactQuestion.options.some(option => options.includes(option.id) && isProjectFactOther(option.label));
      const next = await client.recordFact!(session.id, { expectedRevision: session.revision, questionId: activeFactQuestion.id,
        selectedOptionIds: options, answer: requiresText ? factAnswer : "" }, signal);
      if (!alive.current) return;
      acceptRef.current(next);
      if (!next.messages.some(message => message.projectFact?.question.id === activeFactQuestion.id && message.projectFact.sourceMessageId === sourceMessageId)) {
        throw new UnderstandingClientError(t("未收到事实保存回执，请刷新状态核对。", "No fact receipt returned; refresh to verify."), undefined, "invalid_response");
      }
    });
  };
  const chosenLabel = routing?.enabled ? agentBaseLabel(routing.policy, t) : runtime === "model" ? config.model || t("未配置", "Not configured")
    : runtime === "chatgpt" ? chatGpt?.model || "ChatGPT" : capabilities.find(item => item.id === runtime)?.name || runtime;
  const destinationLabel = pinnedRuntime?.label ?? chosenLabel;
  const destinationScope = (pinnedRuntime ?? currentSelectedBinding)?.location;
  const modelDetailsRef = useRef<HTMLDetailsElement>(null);
  const runtimeSelectRef = useRef<HTMLSelectElement>(null);
  const [highlightRuntime, setHighlightRuntime] = useState(false);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current); }, []);
  const showModelDetails = () => {
    const details = modelDetailsRef.current;
    if (details) {
      details.open = true;
      details.scrollIntoView({ block: "center", behavior: "smooth" });
      setHighlightRuntime(false);
      window.requestAnimationFrame(() => {
        setHighlightRuntime(true);
        if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = setTimeout(() => setHighlightRuntime(false), 1600);
        const target = runtimeSelectRef.current ?? details.querySelector<HTMLElement>("button, summary");
        target?.focus({ preventScroll: true });
      });
      return;
    }
    sidebar?.show("settings");
  };
  const canSwitchBackToApiModel = Boolean(
    !routing?.enabled &&
    pinnedRuntime &&
    !bindingMatches &&
    pinnedRuntime.id.startsWith("model:") &&
    runtime !== "model",
  );
  const switchBackToPinnedModel = () => {
    setRuntime("model");
    sidebar?.setReaderRuntime("model");
    setConsent(false);
  };
  const sessionPhaseLabel = session?.phase === "idle" && session.turnCount > 0 ? t("等待继续对齐", "Waiting to continue aligning") : session ? phaseLabel(session.phase, t) : t("等待你发起第一轮", "Waiting for you to start the first round");
  const currentStep = session?.phase === "confirmed" ? 3 : session?.understanding || activeFactQuestion ? 2 : 1;

  return <section className="understanding-panel no-print" aria-labelledby={`${uid}-title`}>
    <div className="understanding-sticky">
    <header className="understanding-heading"><div className="understanding-title"><span className="understanding-title-icon"><BookOpen size={20} strokeWidth={1.8} /></span><div><h2 id={`${uid}-title`}>{t("一起弄清这个项目", "Let's get this project clear together")}</h2><div className="understanding-current" role="status" aria-live="polite" data-running={running}><span aria-hidden="true" />{initializing ? t("正在恢复本地对话…", "Restoring the local conversation…") : operation === "send" ? t("正在提交本轮请求…", "Submitting this round…") : sourceChanged ? t("原文已变化 · 需要重新确认", "Source text changed · needs re-confirmation") : sessionPhaseLabel}</div></div></div><button className="understanding-close" type="button" onClick={onClose} aria-label={t("收起项目理解面板", "Collapse the project understanding panel")}><X size={17} /></button></header>
    </div>
    <div ref={bodyRef} className="understanding-body" role="region" aria-label={t("项目理解对话与证据", "Project understanding conversation and evidence")} tabIndex={0}>
    {activeFactQuestion && session && <ProjectFactReview key={activeFactQuestion.id} question={activeFactQuestion} options={options}
      answer={factAnswer} disabled={busy || sourceChanged || uncertain} saving={operation === "fact"}
      onOptions={setOptions} onAnswer={setFactAnswer} onConfirm={saveFact} />}
    {!activeFactQuestion && <ProjectFactReceipts facts={facts} />}
    <div className="understanding-meta-bar">
      <nav className="understanding-steps" aria-label={t("项目协作进度", "Project collaboration progress")}>{[t("理解项目", "Understand"), t("核对共识", "Align"), t("认领贡献", "Contributions"), t("旁批与候选", "Rewrite")].map((step, index) => <span key={index} data-step-state={index + 1 < currentStep ? "done" : index + 1 === currentStep ? "active" : "pending"} aria-current={index + 1 === currentStep ? "step" : undefined}><i>{index + 1 < currentStep ? <Check size={12} /> : index + 1}</i><b>{step}</b></span>)}</nav>
      <details className="understanding-progress"><summary>{t("协作进度", "Progress")} · {currentStep} / 4</summary><span>{session ? t(`已交流 ${session.turnCount} 轮 · 版本 ${session.revision}`, `${session.turnCount} rounds so far · version ${session.revision}`) : t("没有预设轮数", "No preset number of rounds")}</span>
        {lastEvent && <span>{t("最近进度：", "Latest progress: ")}{lastEvent.label}{running && <span aria-hidden="true"> · {t(`${idleSeconds} 秒前`, `${idleSeconds}s ago`)}</span>}</span>}
        {running && <span aria-live="off">{t(`本轮已等待 ${relativeSeconds(runStart, now)} 秒`, `Waited ${relativeSeconds(runStart, now)}s this round`)}{idleSeconds >= 30 ? t("；暂时没有新的进度，不能据此判断已失败。可停止或刷新状态。", "; no new progress yet, which does not mean it failed. You can stop it or refresh the status.") : ""}</span>}
        <div className="understanding-actions"><button type="button" disabled={busy} onClick={refresh}><RefreshCw size={13} />{t("刷新状态", "Refresh status")}</button>{running && <button type="button" disabled={Boolean(operation)} onClick={() => void perform("cancel", async signal => { const next = await client.cancel(session.id, session.turnCount, signal); if (alive.current) { acceptRef.current(next); setUncertain(false); } })}><Square size={13} />{t("停止本轮", "Stop this round")}</button>}</div>
      </details>
      <details className="understanding-help"><summary>{t("如何一起完善这段经历", "How we refine this experience together")}</summary>
      {sidebar && <button type="button" onClick={() => sidebar.learn("contribution")}>{t("如何把理解转成简历", "How to turn understanding into a resume")}</button>}
      <p className="understanding-intro">{t("先对齐术语、流程和边界，轮数由你们的理解决定。你确认后，再讨论个人贡献；这里不会修改简历。", "First align on terms, flow and boundaries; the number of rounds depends on how well you understand each other. Personal contributions come after you confirm, and nothing here edits your resume.")}</p>
      </details>
      <details className="understanding-source"><summary><FileText size={15} /><span>{t("当前字段", "Current field")}</span><small title={label}>{label}</small></summary><blockquote>{sourceText}</blockquote><p>{t("只使用这条原文。原文变化会保留对话历史，并要求你重新确认理解。", "Only this source text is used. If it changes, the conversation history is kept and you are asked to re-confirm the understanding.")}</p></details>
      <details className="understanding-permissions"><summary data-agent-guide="permissions"><FolderOpen size={15} /><span>{t("允许 Agent 阅读的资料范围（可选）", "Material the Agent may read (optional)")}</span><small className="understanding-grant-count" data-state={grantInProgress ? "pending" : grantFeedback?.kind === "unknown" ? "unknown" : activeGrants.length ? "granted" : "none"}>{grantInProgress ? t("处理中…", "Working…") : grantFeedback?.kind === "unknown" ? t("待核对", "Check status") : activeGrants.length ? t(`${activeGrants.length} 项已授权`, `${activeGrants.length} granted`) : t("未授权", "None")}</small></summary>{sidebar && <button type="button" onClick={() => sidebar.learn("evidence")}>{t("查看授权教程", "View the authorization guide")}</button>}
        <p>{t("支持本机目录/文件，以及 GitHub / Gitee / GitLab（仓库或个人主页）、云端笔记、论文与个人作品链接。不会据此认定你的个人贡献；在 BetterMe 内撤销立即生效，离线期间的远端平台撤权将在下次联网时发现。", "Supports local folders/files as well as GitHub / Gitee / GitLab repos or profiles, cloud notes, papers, and personal works. Never used to claim personal authorship. Revocation in BetterMe is immediate; remote platform-side revocations while offline are detected on next contact.")}</p>
        <div className="remote-grant-subtabs" role="tablist" aria-label={t("授权来源类型", "Grant source kind")}>
          <button type="button" role="tab" aria-selected={grantTab === "local"} onClick={() => setGrantTab("local")}><FolderOpen size={13} />{t("本机目录 / 文件", "Local folder / file")}</button>
          <button type="button" role="tab" aria-selected={grantTab === "remote"} onClick={() => setGrantTab("remote")}><Link2 size={13} />{t("远程链接 / 个人作品", "Remote URL / personal IP")}</button>
        </div>
        {grantTab === "local" ? <>
          <label htmlFor={`${uid}-path`}>{t("要授权的本机目录或文件完整路径", "Full path of the local folder or file to authorize")}</label>
          <div className="understanding-path" aria-busy={grantInProgress}><input id={`${uid}-path`} value={grantPath} maxLength={2000} disabled={busy || running} placeholder={t("输入你要共享的目录或文件", "Enter the folder or file to share")} onChange={event => { setGrantPath(event.target.value); if (grantFeedback?.kind === "error") setGrantFeedback(undefined); }} /><button type="button" disabled={busy || running || !grantPath.trim() || grantFeedback?.kind === "unknown"} onClick={addReadOnlyGrant}>{operation === "grant" ? <><Loader2 size={14} className="understanding-grant-spinner" />{t("授权中…", "Granting…")}</> : <><ShieldCheck size={14} />{t("授权只读", "Grant read-only access")}</>}</button></div>
        </> : <RemoteSourceGrantControl disabled={busy || running} currentRuntimeBinding={currentSelectedBinding} onAddRemoteGrant={addRemoteGrant} />}
        {grantInProgress ? <div className="understanding-grant-feedback" data-state="pending" role="status"><Loader2 size={16} className="understanding-grant-spinner" /><div><strong>{operation === "revoke" ? t("正在撤销授权", "Revoking access") : operation === "grant-refresh" ? t("正在核对授权状态", "Checking access") : t("正在验证来源并保存授权", "Validating source and saving access")}</strong><p>{t("请等待本机 Agent 确认，不会调用模型。", "Waiting for the local Agent to confirm; no model is called.")}</p></div></div> : grantFeedback && <div className="understanding-grant-feedback" data-state={grantFeedback.kind} role={grantFeedback.kind === "error" || grantFeedback.kind === "unknown" ? "alert" : "status"}>{grantFeedback.kind === "success" ? <ShieldCheck size={17} /> : grantFeedback.kind === "info" ? <RefreshCw size={16} /> : <AlertCircle size={17} />}<div><strong>{grantFeedback.kind === "success" ? t("授权操作已完成", "Access updated") : grantFeedback.kind === "error" ? t("授权操作未成功", "Access update failed") : grantFeedback.kind === "unknown" ? t("授权结果尚未确认", "Access outcome unconfirmed") : t("授权状态已核对", "Access status checked")}</strong><p>{grantFeedback.detail}</p>{grantFeedback.kind === "unknown" && <button type="button" disabled={busy} onClick={refreshGrantStatus}><RefreshCw size={13} />{t("核对授权状态", "Check access status")}</button>}</div></div>}
        {activeGrants.map(grant => {
          const isRemote = Boolean(grant.sourceKind && grant.sourceKind !== "local_directory" && grant.sourceKind !== "local_file");
          return <div className="understanding-grant" key={grant.id}><ShieldCheck size={17} aria-hidden="true" /><div><strong>{grant.label || t("授权资料", "Authorized material")}</strong><code title={grant.path}>{grant.path}</code>
            <div className="understanding-grant-meta-row">
              <small>{t("已授权 · 只读", "Granted · read-only")}</small>
              {isRemote && grant.provider && <span className="remote-badge">{grant.provider}</span>}
              {grant.scope?.branch && <span className="remote-badge"><GitBranch size={10} />{grant.scope.branch}{grant.scope.pinnedCommitSha ? ` · ${grant.scope.pinnedCommitSha.slice(0, 8)}` : ""}</span>}
              {(grant.visibility === "private" || grant.visibility === "intranet") && <span className="remote-badge is-private"><Lock size={10} />{grant.contentEgressPolicy?.mode === "allow_specific_cloud" ? t("私有 · 允许指定云端", "Private · Specific cloud") : t("私有 · 仅本机处理", "Private · Local only")}</span>}
              {grant.scope?.readCoverage === "abstract_only" && <span className="remote-badge is-warn">{t("已读摘要（Abstract Only）", "Abstract Only")}</span>}
              {grant.lastOnlineCheckedAt && <span className="remote-badge">{t("已检查远端最新版本", "Checked remote latest")} · {new Date(grant.lastOnlineCheckedAt).toLocaleTimeString()}</span>}
            </div>
          </div>
          <div className="understanding-grant-actions-col">
            {isRemote && client.checkGrantLatest && <button type="button" disabled={busy || running} onClick={() => void perform("grant-refresh", async signal => {
              const res = await client.checkGrantLatest!(session!.id, grant.id, signal);
              if (alive.current) { acceptRef.current(res.session); setGrantFeedback({ kind: "info", detail: res.check.note }); }
            }, grantFailure)}><Globe size={12} />{t("检查远端最新", "Check remote latest")}</button>}
            {isRemote && <label className="understanding-grant-purge-toggle"><input type="checkbox" checked={Boolean(purgeOnRevoke[grant.id])} onChange={e => setPurgeOnRevoke(old => ({ ...old, [grant.id]: e.target.checked }))} /><span>{t("同时删除已保存摘录", "Also delete saved excerpts")}</span></label>}
            <button type="button" disabled={busy || running} onClick={() => { setGrantFeedback(undefined); void perform("revoke", async signal => { confirmedCallback.current(undefined); const purge = Boolean(purgeOnRevoke[grant.id]); const next = await client.revokeGrant(session!.id, grant.id, signal, { purgeExcerpts: purge }); if (alive.current) { acceptRef.current(next); setGrantFeedback({ kind: "success", detail: purge ? t("已撤销授权并物理清除已保存的原文摘录与快照；已确认的简历文字仍保留并标为「来源已移除」。", "Access revoked and saved excerpts/snapshots purged. Confirmed resume wording remains labeled as source removed.") : t("已撤销授权。本地可只读回看历史摘录，但恢复任务时不再送入模型。", "Access revoked. Historical excerpts remain locally view-only and will not be sent to models on resume.") }); } }, grantFailure); }}>{t("撤销授权", "Revoke access")}</button>
          </div></div>;
        })}
      </details>
      <details ref={modelDetailsRef} className="understanding-runtime" data-highlight={highlightRuntime || undefined}><summary><Cpu size={15} /><span>{t("本轮模型与资料去向", "Model and material destination")}</span><small>{destinationLabel}</small></summary>
        {routing?.enabled ? <p>{t("跟随统一 Agent 底座；在“模型与工具”中可任意调整首选和备选。跳过和选择原因在同处可见；本轮授权只覆盖当前原文与已批准资料。", "Follows the unified Agent base; adjust the preferred and fallback bases any time in Models & tools, where skip and selection reasons are also shown. This round's authorization covers only the current source text and approved material.")}</p> : <><label htmlFor={`${uid}-runtime`}>{pinnedRuntime ? t("当前选择（不会更改原任务绑定）", "Selection (does not change this task’s binding)") : t("本轮使用", "Use this round")}</label><select ref={runtimeSelectRef} id={`${uid}-runtime`} value={runtime} disabled={running || busy} onChange={event => { setRuntime(event.target.value); sidebar?.setReaderRuntime(["model", "chatgpt"].includes(event.target.value) ? "model" : event.target.value); setConsent(false); }}><option value="model">{t("当前模型 · ", "Current model · ")}{config.model || t("尚未配置", "Not configured yet")}</option><option value="chatgpt">{t("ChatGPT 账号授权 · ", "ChatGPT account · ")}{chatGpt?.model || t("请在上方伴写 Agent 中授权并选模型", "Authorize and pick a model in the writing Agent above")}</option>{capabilities.map(item => <option key={item.id} value={item.id} disabled={!item.available || !item.supported}>{item.name} · {nativeToolStatus(item, t)}</option>)}</select></>}
        {(canSwitchBackToApiModel || (sidebar && (routing?.enabled || !bindingMatches || !runtimeReady))) && (
          <div className="understanding-actions" style={{ marginBottom: 6 }}>
            {canSwitchBackToApiModel && (
              <button type="button" disabled={running || busy} onClick={switchBackToPinnedModel}>
                {t("切回原模型（", "Switch back to ")}{config.model || t("当前模型", "current model")}{t("）", "")}
              </button>
            )}
            {sidebar && (
              <button type="button" onClick={() => sidebar.show("settings")}>
                <Cpu size={13} />{t("打开「模型与工具」", "Open Models & tools")}
              </button>
            )}
          </div>
        )}
        {!routing?.enabled && runtime === "chatgpt" && <p className="understanding-hint">{t("BetterMe Agent 执行项目理解与取证，所选 GPT 提供推理。使用 ChatGPT 套餐额度，授权或额度异常时停止。", "BetterMe Agent runs project understanding and evidence tools; the selected GPT provides reasoning using your ChatGPT plan. It stops on authorization or quota errors.")}</p>}
        {capabilityError && <p className="understanding-hint">{capabilityError}</p>}{capabilities.some(item => !item.available || !item.supported) && <details><summary>{t("本机 Agent 兼容性", "Local agent compatibility")}</summary>{capabilities.filter(item => !item.available || !item.supported).map(item => <p className="understanding-hint" key={item.id}>{item.name}{t("：", ": ")}{item.reason ?? t("当前环境不支持此只读工作流", "This environment does not support the read-only workflow")}</p>)}</details>}
        {!runtimeReady && <p className="understanding-hint">{t("请先完成当前模型配置，或选择明确可用的原生 Agent。不会自动改用其他提供方。", "Finish the current model configuration or pick a native agent that is clearly available. No other provider is substituted automatically.")}</p>}
        <p className="understanding-hint">{t("本机原生 Agent 也可能调用云模型。资料会按所选模型或原生工具的配置发送；只读权限不代表资料不会离开本机。", "Local native agents may also call cloud models. Material is sent according to the chosen model or native tool, and read-only access does not mean it stays on this computer.")}</p>
        <small>{t("输入草稿留在当前浏览器；对话与确认保存在本机 Agent。收起面板不会停止正在运行的一轮。", "Input drafts stay in this browser; conversations and confirmations are stored in the local Agent. Collapsing the panel does not stop a running round.")}</small>
      </details>
      {Boolean(session?.evidence.length) && <details className="understanding-evidence"><summary>{t("已读取材料 · ", "Material read · ")}{t(`${session?.evidence.length} 段`, `${session?.evidence.length} excerpts`)}</summary>{session?.evidence.map(item => <details key={item.id}><summary>{item.path} · {t(`${item.startLine}–${item.endLine} 行`, `lines ${item.startLine}–${item.endLine}`)}</summary><p>{t("采集于 ", "Collected ")}<time dateTime={item.collectedAt}>{new Date(item.collectedAt).toLocaleString()}</time>{t(" · 内容指纹 ", " · content fingerprint ")}<code>{item.hash}</code>{t("。这是采集时快照，不代表当前生产状态，也不证明个人贡献。", ". This is a snapshot from collection time; it does not reflect current production or prove a personal contribution.")}</p><pre>{item.excerpt || t("此材料已撤销或不再用于后续推理；仅保留采集记录。", "This material was revoked or is no longer used for later reasoning; only the collection record is kept.")}</pre></details>)}</details>}
    </div>
    <details className="understanding-context-card"><summary><strong>{t("项目上下文", "Project context")}</strong><small>{session?.messages.length ?? 0} {t("条记录", "records")} · {session?.evidence.length ?? 0} {t("段证据", "excerpts")}</small></summary><div><p>{t("当前原文", "Source text")} · {label}</p><p>{t("有效只读授权", "Active read-only grants")} · {session?.grants.filter(grant => !grant.revokedAt).length ?? 0}</p><p>{t("项目理解", "Project understanding")} · {session?.phase === "confirmed" ? t("已由你确认", "Confirmed by you") : session?.understanding ? t("待你核对", "Awaiting review") : t("尚未生成", "Not generated")}</p><p>{t("这里是保存的记录数量；实际本轮有效消息与证据准备情况见执行回执。个人贡献与简历修改仍需独立确认。", "These are stored record counts; see execution receipts for active messages and evidence prepared for the current request. Personal contributions and resume changes require separate confirmation.")}</p></div></details>
    <details className="understanding-audit-disclosure" open={requestActive}><summary>{t("执行记录", "Execution records")} <span>{session?.events.length ?? 0}</span></summary>
    <AgentExecutionLog live running={running || operation === "send"} uncertain={uncertain || Boolean(error && running)} status={sessionPhaseLabel} entries={(session?.events ?? []).map(event => ({ id: String(event.sequence), at: event.at, kind: event.kind, label: event.label, important: !["reading", "thinking"].includes(event.kind) }))} />
    </details>
    {!session?.messages.length && !session?.understanding && !running && !initializing && <div className="understanding-welcome"><span><MessageCircle size={23} strokeWidth={1.7} /></span><h3>{t("从项目背景开始", "Start with the project background")}</h3><p>{t("描述项目解决了什么问题、系统如何协作。也可以先让 Agent 提问，一起逐步梳理。", "Describe the problem and how the system works, or let the Agent ask questions to work through it with you.")}</p></div>}
    {session?.phase === "confirmed" && !sourceChanged && <ProjectMemoryPanel key={session.id} session={session} />}
    {sourceChanged && <div className="understanding-alert" role="alert"><p>{t("原文已变化，旧共识暂不可用于伴写。对话历史仍保留；只有你确认后才会更新本次材料。", "The source text changed, so the old shared view cannot be used for writing help for now. The conversation history is kept, and the material is updated only after you confirm.")}</p><button type="button" disabled={busy || running || sourceText.length > 16000 || !sourceText.trim()} onClick={() => void perform("source", async signal => {
      if (!session) return; confirmedCallback.current(undefined);
      const next = await client.updateSource(session.id, { expectedRevision: session.revision, sourceText }, signal);
      if (alive.current) { acceptRef.current(next); setConsent(false); }
    })}>{t("以新原文继续（重新确认）", "Continue with the new source text (re-confirm)")}</button></div>}
    {storageError && <p className="understanding-alert" role="alert">{storageError}</p>}
    {error && <p className="understanding-alert" role="alert">{error}</p>}
    {session?.error && session.checkpoint?.status !== "partial" && <p className="understanding-alert" role="alert">{session.error.message} {t("你的输入和对话记录已保留。", "Your input and conversation history are kept.")}</p>}
    {hasPrivateGrant && hasPublicGrant && session && client.rebuildPublicContext && (error.includes("private_source_egress_denied") || session.error?.code === "private_source_egress_denied" || currentSelectedBinding?.location !== "local") && (
      <div className="understanding-public-rebuild" role="status">
        <p>{t("当前会话同时挂载了「仅本机」私有来源与公开来源。如果你只想使用云端模型继续分析公开项目，可以重建一份不含私有代码、摘录与历史摘要的公开上下文继续。", "This session has both private (local-only) and public sources. To continue analyzing only the public project with a cloud model, rebuild a clean public-only context excluding all private messages, tool outputs, and summaries.")}</p>
        <button type="button" disabled={busy || running} onClick={rebuildPublicOnlyContext}>{t("仅基于公开来源重建上下文继续", "Rebuild public-only context & continue")}</button>
      </div>
    )}
    {session?.checkpoint && <section className="understanding-checkpoint" aria-label={t("本轮取证进度", "Evidence progress this round")}><strong>{t(`第 ${session.checkpoint.turn} 轮 · `, `Round ${session.checkpoint.turn} · `)}{({ reading: t("取证中", "Reading evidence"), synthesizing: t("正在整理阶段理解", "Summarizing the interim understanding"), partial: t("取证进度已保留，理解尚未更新", "Evidence progress kept; understanding not updated yet"), complete: t("本轮理解已更新", "Understanding updated this round") })[session.checkpoint.status]}</strong><p>{t(`读取操作 ${session.checkpoint.used} / ${session.checkpoint.budget} · 材料 ${session.checkpoint.evidenceIds.length} 段 · 目录复用 ${session.checkpoint.reusedDirectories} 次`, `Reads ${session.checkpoint.used} / ${session.checkpoint.budget} · ${session.checkpoint.evidenceIds.length} excerpts · directories reused ${session.checkpoint.reusedDirectories} times`)}</p>
      {session.executionBudget && <div className="understanding-budget-meter"><span>{t("共享模型", "Shared model")}: {session.executionBudget.usage.modelCalls}/{session.executionBudget.budget.maxModelCalls}</span><span>{t("共享工具", "Shared tools")}: {session.executionBudget.usage.toolCalls}/{session.executionBudget.budget.maxToolCalls}</span><span>{t("活动时间", "Active time")}: {Math.ceil(session.executionBudget.usage.activeMs/1000)}/{Math.ceil(session.executionBudget.budget.maxActiveMs/1000)}s</span></div>}
      {session.checkpoint.closingReserve && (running||session.phase==="awaiting-confirmation") && <p>{t(`收尾预留 · ${session.checkpoint.closingReserve.modelCalls} 次模型 · ${session.checkpoint.closingReserve.toolCalls} 次工具（不是已用量）`, `Closing reserve · ${session.checkpoint.closingReserve.modelCalls} model · ${session.checkpoint.closingReserve.toolCalls} tool calls (not usage)`)}</p>}
      {session.checkpoint.stopReason==="closing_reserve" && <p>{t(`已主动收尾，${session.checkpoint.deferredSteps?`${session.checkpoint.deferredSteps} 项剩余探索未执行。`:"仅整理现有证据。"}结论仅覆盖已核对材料。`, `Wrapping up proactively; ${session.checkpoint.deferredSteps?`${session.checkpoint.deferredSteps} exploratory steps were deferred.`:"Organizing existing evidence only."} Conclusions cover only reviewed material.`)}</p>}
      {session.phase==="awaiting-confirmation"&&!canConfirmBudget&&<p>{t(`确认前仍需 ${sourceChecks} 次来源核验。请调整共享额度后刷新；未核验的共识不会采用。`, `Confirmation still needs ${sourceChecks} source checks. Adjust shared limits and refresh; unverified conclusions cannot be adopted.`)}{sidebar&&<button type="button" onClick={()=>sidebar.show("memory")}>{t("调整共享额度","Adjust shared limits")}</button>}</p>}
      {session.checkpoint.status === "partial" && <div className="understanding-resume-actions">
        {session.error && <div className="understanding-alert" role="alert" style={{ flexBasis: "100%" }}><strong>{t("本轮未完成原因：", "Why this round stopped: ")}</strong>{session.error.message}</div>}
        <p>{t(`已读取的材料与本轮进度已保留；尚有 ${session.checkpoint.pendingSteps??0} 项计划步骤未完成。`, `Collected material and progress are kept; ${session.checkpoint.pendingSteps??0} planned steps remain.`)}</p>
        {session.checkpoint.modelOutcomeUnknown && <p>{t("上次模型请求未完成提交，系统不会自动重发。你可以手动发起一次「仅整理已读证据」。", "The last model call did not finish. It will not auto-retry; you can manually summarize existing evidence.")}</p>}
        {recoveryBudget && <small>{t(`预计消耗：至少 1 次模型、${sourceChecks} 次来源核验（不含追加探索）。`, `Estimated cost: at least 1 model call, ${sourceChecks} source checks.`)}</small>}
        {session.id.startsWith("ct_") && ["error","cancelled"].includes(session.phase) && <><button type="button" disabled={busy||running||sourceChanged||uncertain||!consent||!runtimeReady||!canRecoverBudget||Boolean(session.checkpoint.modelOutcomeUnknown)} onClick={()=>resumeCheckpoint("continue")}>{t("恢复原轮次", "Resume same round")}</button><button type="button" disabled={busy||running||sourceChanged||uncertain||!consent||!runtimeReady||!canRecoverBudget} onClick={()=>resumeCheckpoint("summarize")}>{t("仅整理已读证据", "Summarize existing evidence")}</button></>}
        {!canRecoverBudget && <p>{t("当前共享额度不足以完成一次总结。调整上限后刷新状态。", "Shared limits cannot support a synthesis yet. Adjust limits and refresh the status.")}</p>}
        {sidebar && <button type="button" disabled={busy||running} onClick={()=>sidebar.show("memory")}>{t("调整共享额度", "Adjust shared limits")}</button>}
        {!consent && <small className="understanding-consent-tip">{t("提示：按钮置灰是因为下方「允许本轮处理资料」尚未勾选；勾选后即可点击恢复。", "Buttons are disabled until you check the round consent box below.")}</small>}
      </div>}
      {session.checkpoint.evidenceIds.length > 0 && <details><summary>{t("本轮取得了什么", "What this round gathered")}</summary><ul>{session.evidence.filter(item => session.checkpoint!.evidenceIds.includes(item.id)).map(item => <li key={item.id}>{item.path} · {t(`${item.startLine}–${item.endLine} 行`, `lines ${item.startLine}–${item.endLine}`)}{!item.excerpt ? t(" · 已撤销", " · revoked") : ""}</li>)}</ul></details>}
    </section>}
    {missing && <button type="button" disabled={busy} onClick={() => { setPointer(undefined); setMissing(false); setError(""); setSession(undefined); }}>{t("保留输入，重新建立对话", "Keep the input and start a new conversation")}</button>}
    {session?.id.startsWith("understanding_")&&<button type="button" disabled={busy||running} onClick={()=>{current.current.session=undefined;setPointer(undefined);setSession(undefined);setPending(undefined);setOptions([]);setConsent(false);setError("");confirmedCallback.current(undefined);}}>{t("保留旧记录，建立内核任务（重新授权）", "Keep the old record and create a kernel task (re-authorize)")}</button>}
    {Boolean(session?.messages.length) && <details className="understanding-history"><summary>{t("对话历史 · ", "Conversation history · ")}{t(`${session?.messages.length} 条`, `${session?.messages.length} messages`)}</summary>{!showAllHistory && (session?.messages.length ?? 0) > 20 && <button type="button" onClick={() => setShowAllHistory(true)}>{t(`展开更早的 ${(session?.messages.length ?? 0) - 20} 条记录`, `Show ${(session?.messages.length ?? 0) - 20} earlier messages`)}</button>}<ol>{visibleMessages?.map(message => <li key={message.id} data-role={message.role}><div><strong>{supersededIds.has(message.id) ? t("你 · 已替换的项目原文", "You · superseded project text") : message.role === "user" ? t("你", "You") : message.role === "agent" ? "Agent" : t("状态", "Status")}</strong><time dateTime={message.at}>{new Date(message.at).toLocaleTimeString()}</time></div><p>{message.text}</p>{message.question && message.question.id !== session?.question?.id && <p className="understanding-history-question">{t("追问：", "Follow-up: ")}{message.question.text}</p>}</li>)}</ol></details>}
    {session?.understanding && <details open={session.phase === "awaiting-confirmation"} className="understanding-summary-disclosure"><summary>{t("项目理解与依据", "Project understanding and evidence")}</summary><section tabIndex={-1} className="understanding-card" data-agent-guide="understanding-summary" aria-label={t("当前项目理解卡片", "Current project understanding card")}><div className="understanding-card-heading"><h3>{session.phase === "idle" && session.messages.at(-1)?.projectFact ? t("上次整理 · 尚未纳入新事实", "Previous summary · new fact not yet reflected") : session.checkpoint && session.checkpoint.status !== "complete" ? t("上次理解 · 本轮尚未更新", "Previous understanding · not updated this round") : session.checkpoint?.stopReason==="closing_reserve"?t("我目前这样理解（阶段整理）","My current understanding (interim summary)"):t("我目前这样理解（完整整理）", "My current understanding (full summary)")}</h3><span>{sourceChanged ? t("原文已变化 · 待重确认", "Source changed · re-confirm") : session.phase === "confirmed" ? t("你已确认", "You confirmed") : t("待你核对", "Awaiting your review")}</span></div><p>{session.understanding.summary}</p>
      {session.understanding.terms.length > 0 && <dl className="understanding-terms">{session.understanding.terms.map((term, index) => <div key={`${term.term}-${index}`}><dt>{term.term}</dt><dd>{term.meaning}</dd></div>)}</dl>}
      {session.understanding.boundaries.length > 0 && <><h4>{t("项目边界", "Project boundaries")}</h4><ul>{session.understanding.boundaries.map((text, index) => <li key={index}>{text}</li>)}</ul></>}
      {session.understanding.claims.length > 0 && <details><summary>{t("理解依据与待核对推断", "Evidence and inferences to verify")}</summary>{session.understanding.claims.map(claim => <ProjectClaim key={claim.id} claim={claim} session={session} t={t} />)}</details>}
      {session.understanding.unknowns.length > 0 && <><h4>{t("仍不确定", "Still uncertain")}</h4><ul>{session.understanding.unknowns.map((text, index) => <li key={index}>{text}</li>)}</ul></>}
      {session.phase === "awaiting-confirmation" && <div className="understanding-confirm"><label><input type="checkbox" checked={confirmationToken === token && Boolean(token)} onChange={event => setConfirmationToken(event.target.checked ? token : "")} />{t("我已核对本版术语和项目边界；这不等于确认我的个人贡献", "I have checked this version of the terms and project boundaries; this does not confirm my personal contribution")}</label><button type="button" disabled={busy || sourceChanged || !token || confirmationToken !== token || !canConfirmBudget} onClick={() => void perform("confirm", async signal => {
        const next = await client.confirm(session.id, { expectedRevision: session.revision, summaryHash: session.summaryHash! }, signal);
        if (alive.current) acceptRef.current(next);
      })}><Check size={14} />{t("确认共同理解，再讨论贡献", "Confirm the shared understanding, then discuss contributions")}</button></div>}
      {session.phase === "confirmed" && !sourceChanged && <div className="understanding-confirmed-block"><p className="understanding-confirmed"><ShieldCheck size={15} />{t("确认仅作为术语背景；个人动作和成果仍需你另外提供、逐字核对。", "This confirmation is only terminology background; your personal actions and results still need to be provided and checked word by word.")}</p>{onCompleteToWriting && confirmedWritingProjectContext(session) && <button type="button" className="understanding-primary" disabled={busy} onClick={() => onCompleteToWriting(extractUnderstandingUserSupplement(session, "", false), confirmedWritingProjectContext(session)!)}><Check size={14} />{t("同步项目理解与对话记忆，进入经历改写 →", "Sync the understanding and conversation memory, then rewrite the experience →")}</button>}</div>}
    </section></details>}
    {session && contributionLeads.length > 0 && <section tabIndex={-1} className="understanding-contributions" data-agent-guide="contribution-review" aria-label={t("贡献线索与个人确认", "Contribution leads and personal confirmation")}><h3>{t("从项目理解到你的贡献", "From project understanding to your contribution")}</h3><p className="understanding-hint">{t("下面是 Agent 根据材料提出的方向，不是对你职责的认定。项目背景确认、个人贡献确认、简历采用是三个独立步骤。", "These are directions the Agent proposes from the material, not a statement of your responsibilities. Confirming the project background, confirming your contribution and adopting it into the resume are three separate steps.")}</p>
      {composeNotice && <p role="status">{composeNotice}</p>}
      {contributionLeads.map(lead => <ProjectContributionReview key={`${session.id}:${session.summaryHash}:${lead.id}`} session={session} lead={lead} enabled={session.phase === "confirmed" && !sourceChanged && !busy} onDiscuss={text => {
        const combined = answer.includes(text) ? answer : [answer, text].filter(Boolean).join("\n\n");
        if (combined.length > 16000) { setComposeNotice(t("当前纠正草稿过长，未覆盖原输入；请先整理下方输入框。", "The correction draft is too long and the original input was not overwritten; tidy the input box below first.")); return; }
        setAnswer(combined); setOptions([]); setConsent(false); setComposeNotice(t("已追加到下方「补充或纠正理解」输入框，保留原草稿；核对并授权本轮后再发送。", "Added to the “Add or correct understanding” box below and your original draft is kept; review and authorize this round before sending."));
      }} onPrepare={onContribution ? supplement => void perform("contribution", async signal => {
        const fresh = await client.getSession(session.id, signal);
        if (!alive.current) return;
        acceptRef.current(fresh);
        const context = confirmedWritingProjectContext(fresh);
        if (!context || fresh.sourceText !== sourceText || context.summaryHash !== session.summaryHash || context.revision !== session.revision) throw new Error(t("项目理解或授权已变化，请先重新核对；贡献草稿仍保留。", "The project understanding or authorization changed; please re-check it first. Your contribution draft is kept."));
        onContribution(supplement, context, lead.question);
      }) : undefined} />)}
    </section>}
    {session?.question && !activeFactQuestion && <fieldset className="understanding-question"><legend>{session.question.text}</legend><p>{session.question.why}</p><span className="understanding-hint">{session.question.allowMultiple ? t("可以多选，也可以只在下面自由说明。", "You can pick several, or just explain freely below.") : t("可以选一项，也可以只在下面自由说明。", "You can pick one, or just explain freely below.")}{t("没有默认答案。", " There is no default answer.")}</span>
      <div className="understanding-choices">{session.question.options.map(option => <label key={option.id} className={options.includes(option.id) ? "is-selected" : ""}><input type={session.question?.allowMultiple ? "checkbox" : "radio"} name={`${uid}-question`} value={option.id} checked={options.includes(option.id)} onChange={event => setOptions(old => session.question?.allowMultiple ? event.target.checked ? [...old, option.id] : old.filter(id => id !== option.id) : [option.id])} /><span>{option.label}</span></label>)}</div>
      {options.length > 0 && <button type="button" onClick={() => setOptions([])}>{t("清除选择", "Clear selection")}</button>}
    </fieldset>}
    </div>
    <div className="understanding-compose" role="region" aria-label={t("项目理解输入", "Project understanding input")}>
      {activeFactQuestion && <button type="button" className="understanding-correction-link" aria-expanded={correctionOpen}
        onClick={() => { setCorrectionOpen(open => !open); setConsent(false); }}>
        <MessageCircle size={14} />{correctionOpen ? t("收起补充草稿", "Collapse correction draft") : t("不确定？补充说明", "Not sure? Add a clarification")}
      </button>}
      {(!activeFactQuestion || correctionOpen) && <>
      <label className="understanding-compose-label" htmlFor={`${uid}-answer`}>{session?.understanding ? t("补充或纠正理解", "Add or correct understanding") : t("用自己的话说说这个项目（也可以先让 Agent 提问）", "Describe this project in your own words (or let the Agent ask first)")}</label><textarea id={`${uid}-answer`} data-agent-guide="understanding-answer" rows={3} maxLength={16000} value={answer} onChange={event => setAnswer(event.target.value)} placeholder={t("说说原来的困难、你做的事，或纠正 Agent 的理解。", "Describe the original difficulty, what you did, or correct the Agent's understanding.")} />
      <div className="understanding-compose-footer">
        <div className="understanding-compose-consent-col">
          <label className="understanding-consent"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />{t("允许本轮将这条原文、对话和授权资料交给所选运行方式处理", "Allow this round to pass this source text, the conversation and authorized material to the selected runtime")}</label>
          <p className="understanding-destination">{t("发送至：", "Send to: ")}{destinationLabel}{destinationScope === "cloud" ? t(" · 云端", " · cloud") : destinationScope === "local" ? t(" · 本机", " · local") : t(" · 可能使用云模型", " · may use a cloud model")}</p>
        </div>
        <div className="understanding-compose-actions">
          {canSwitchBackToApiModel && (
            <button type="button" className="understanding-runtime-link" disabled={running || busy} onClick={switchBackToPinnedModel}>
              {t("切回原模型", "Switch back")}
            </button>
          )}
          {sidebar && (!pinnedRuntime || !bindingMatches) && <button type="button" className="understanding-runtime-link" onClick={() => (!bindingMatches && routing?.enabled) ? sidebar.show("settings") : showModelDetails()}><Cpu size={14} />{t("模型与资料去向", "Model and material destination")}</button>}
          <button type="button" className="understanding-primary" disabled={busy || running || (Boolean(activeFactQuestion) && !answer.trim()) || sourceChanged || uncertain || missing || !scope || !consent || !runtimeReady || sourceText.length > 16000 || !sourceText.trim() || recoveringRound&&!answer.trim()&&!options.length} onClick={send}><Send size={13} />{operation === "send" ? t("正在提交…", "Submitting…") : recoveringRound?t("提交新补充 · 开启新轮次", "Submit new input · new round"):session?.phase === "confirmed" ? t("继续纠正，重新对齐", "Keep correcting and re-align") : t("让 Agent 继续理解", "Let the Agent keep reading")}</button>
        </div>
      </div>
      {activeFactQuestion && <p className="understanding-hint">{t("如果暂不能确认，可在草稿里说明。发送只会发起讨论，不会记录为事实。", "If you can’t verify it, explain in the draft. Sending starts a discussion, not a fact record.")}</p>}
      {pinnedRuntime && !bindingMatches && <p className="understanding-hint">{running ? t("本轮仍使用原模型。", "This round is still using the original model.") : t("当前选择与任务绑定不同。请在「模型与资料去向」选回原模型后再发送。", "The current selection differs from this task’s binding. Pick the original model before sending.")}</p>}
      </>}
      {!runtimeReady && bindingMatches && <p className="understanding-hint">{t("模型未就绪，请展开“本轮模型与资料去向”检查。", "The model is not ready; expand “Model and material destination this round” to check.")}</p>}
      {uncertain && <p className="understanding-hint">{t("上次请求结果未确认，请先展开协作进度刷新状态；不会自动重发。", "The last request's outcome is unconfirmed; expand Progress and refresh the status first. Nothing is resent automatically.")}</p>}
    </div>
  </section>;
}
