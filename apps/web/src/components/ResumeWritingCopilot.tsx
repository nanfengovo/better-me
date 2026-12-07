import { lazy, Suspense, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowRight, ArrowUp, Bot, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, LocateFixed, Pause, RotateCcw, Settings2, ShieldAlert, Sparkles, Square, X } from "lucide-react";
import { checkRewriteFactPreservation, type LlmConfig } from "@better-me/core";
import { projectSourceHistory, projectSourceUpdatePrefix, type InventorySession, type ExperienceRefineTask, type ResumeProposalTarget, type UnderstandingSession } from "@better-me/agent-contracts";
import { inventoryRefinements } from "../lib/inventory-refinements";
import { choiceLabels } from "../lib/inventory-interview";
import {
  formatWritingSourceLabel, generateWritingReply, inspectWriting, isLocalWritingModel, localizeWritingIssue, newWritingNote, readWritingSession, reconcileWritingNotes,
  saveWritingSession, writingTargetKey, writingProjectSourceKey, writingOriginal, writingProposal, WritingReplyError, confirmedWritingProjectContext, writingDraft, writingAnswerWithDraft,
  type ConfirmedWritingProjectContext, type WritingMode, type WritingNote, type WritingSource,
} from "../lib/resume-copilot";
import type { ResumeProposalWrite } from "../lib/resume-agent-context";
import type { EditorialFinding } from "../lib/resume-editorial-review";
import { focusWritingSource, observeResumeWriting, readWritingPreviewSelection, revealEditionPreview, revealWritingPreview, useWritingGeometry, type WritingActivity } from "../lib/resume-writing-observer";
import { quoteWritingText, resolveWritingQuote } from "../lib/writing-anchor";
import { deduplicateWritingNotes, writingAnnotations, writingSourceIdentity } from "../lib/writing-annotations";
import { defaultUnderstandingClient, type UnderstandingClient } from "../services/understanding-client";
import "./resume-writing-copilot.css";
import "./writing-annotations.css";

const LazyProjectUnderstandingPanel = lazy(() =>
  import("./ProjectUnderstandingPanel").then(m => ({ default: m.ProjectUnderstandingPanel })),
);

function extractUnderstandingUserSupplement(session: UnderstandingSession | undefined, draftAnswer = "", includeSource = true): string {
  const filler = /^(没有|没问题|没有问题|确认|对的|好的|无|ok|okay|no|none|nothing|yes|confirmed|fine|looks good|那现在这里是闭环了吗.*)$/i;
  const messages = session?.messages ?? [];
  const { currentId, supersededIds } = projectSourceHistory(messages);
  const parts = [
    ...messages
      .filter(m => m.role === "user" && !supersededIds.has(m.id) && (includeSource || m.id !== currentId))
      .map(m => (m.id === currentId && m.text.startsWith(projectSourceUpdatePrefix) ? session!.sourceText : m.text).trim()),
    draftAnswer.trim(),
  ].filter(text => text.length > 0 && !filler.test(text));
  return [...new Set(parts)].join("\n");
}
import { ResumeWritingExamples } from "./ResumeWritingExamples";
import { ChatGptAgentControls } from "./ChatGptAgentControls";
import { defaultChatGptClient, ChatGptClientError, type ChatGptClient, type ChatGptChoice } from "../services/chatgpt-client";
import { useAgentTaskRuntime } from "../lib/agent-task-runtime";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { AgentContinuityButton, AgentMemoryConsent } from "./BetterMeAgentCenter";
import { AgentSurface, useAgentSidebar } from "./AgentSidebar";
import { openSystemSettings } from "../lib/settings-navigation";
import { OPEN_PROJECT_EVENT, showResumePreview } from "../lib/agent-navigation";
import { useUiPreferences } from "../lib/ui-preferences";
import { agentBaseLabel, useAgentRouting } from "../lib/agent-routing";
import { AgentRoutingClientError } from "../services/agent-routing-client";
import { defaultExperienceRefineTaskClient, ExperienceRefineTaskError } from "../services/experience-refine-task-client";
import { AgentExecutionLog } from "./AgentExecutionLog";

export type InventoryWritingControl = { openField: (field: WritingSource) => void };
type Props = {
  sessionKey: string; sources: WritingSource[]; config: LlmConfig; active: boolean; children: ReactNode;
  resumeLocale?: "zh" | "en";
  editorLocaleMode?: "zh" | "en" | "bilingual";
  editorialFindings?: EditorialFinding[];
  inventorySession?: InventorySession;
  inventoryControl?: Ref<InventoryWritingControl>;
  isolatedResumeId?: string;
  onApply: (proposal: ResumeProposalWrite) => Promise<{ ok: boolean; message: string }>;
  onFocus: (source: WritingSource) => void;
  generate?: typeof generateWritingReply;
  refinementClient?: typeof defaultExperienceRefineTaskClient;
  understandingClient?: UnderstandingClient;
  chatGptClient?: ChatGptClient;
  careerTask?: { sourceResumeId: string; sourceFingerprint?: string; job?: {id?:string;title:string;company?:string;description:string} | null };
};

/** Owns the review session, never the resume. Writes cross the existing approved CAS interface. */
export function ResumeWritingCopilot(props: Props) {
  return <WritingCopilotSession key={props.sessionKey} {...props} />;
}

function experienceKeyOf(target: ResumeProposalTarget): string {
  return target.kind === "claim_text" ? `exp:${target.experienceId}:${target.locale}` : writingTargetKey(target);
}
function sameExperienceTargetKey(aKey: string | undefined, bKey: string | undefined, isolatedResumeId?: string): boolean {
  if (!aKey || !bKey) return false;
  if (isolatedResumeId) {
    const prefix = `isolated:${isolatedResumeId}:`;
    if (!aKey.startsWith(prefix)) return false;
    aKey = aKey.slice(prefix.length);
  }
  if (aKey === bKey) return true;
  try {
    const a = JSON.parse(aKey), b = JSON.parse(bKey);
    return Array.isArray(a) && Array.isArray(b) && a[0] === "claim_text" && b[0] === "claim_text" && a[1] === b[1] && a[3] === b[3];
  } catch { return false; }
}

function WritingCopilotSession({ sessionKey, isolatedResumeId, sources, resumeLocale, editorLocaleMode, editorialFindings, inventorySession, inventoryControl, config, active, onApply, onFocus, children, careerTask, generate, refinementClient = defaultExperienceRefineTaskClient, understandingClient = defaultUnderstandingClient, chatGptClient = defaultChatGptClient }: Props) {
  const { t, locale: uiLocale } = useUiPreferences();
  const { agent, snapshot: agentSnapshot } = useBetterMeAgent();
  const routing = useAgentRouting();
  const sidebar = useAgentSidebar();
  const taskJob = sidebar?.taskRequest?.job ?? careerTask?.job;
  // Migrate JD-bound writing, not unscoped chats or old project-understanding sessions.
  const hostWriting = !!(careerTask && sidebar && (taskJob?.description.trim() || sidebar.taskState));
  const [shareAgentMemory, setShareAgentMemory] = useState(false);
  const sharedTask = useRef<string | undefined>(undefined);
  const hostRefinementTask = useRef<string | undefined>(undefined);
  const [refinementActivity, setRefinementActivity] = useState<{ noteId: string; task: ExperienceRefineTask }>();
  const storageKey = `betterme.writing.v1:${sessionKey}`;
  const [session, setSession] = useState(() => {
    const loaded = readWritingSession(localStorage, storageKey);
    return { ...loaded, notes: deduplicateWritingNotes(loaded.notes, sources) };
  });
  const [selected, setSelected] = useState<string>();
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showEditionReview, setShowEditionReview] = useState(false);
  const [agentCollapsed, setAgentCollapsed] = useState(false);
  const agentPaneId = useId();
  const collapseButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [message, setMessage] = useState("");
  const [locatedNoteId, setLocatedNoteId] = useState<string | null>(null);
  const locatedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const locateVerifyFrame = useRef(0);
  const [storageError, setStorageError] = useState("");
  const [confirmedAnswer, setConfirmedAnswer] = useState(false);
  const [confirmedProposal, setConfirmedProposal] = useState(false);
  const [confirmedNovelNumbers, setConfirmedNovelNumbers] = useState(false);
  const [understandingSource, setUnderstandingSource] = useState<WritingSource>();
  const [projectContexts, setProjectContexts] = useState<Record<string, { sourceKey?: string; sourceText: string; context: ConfirmedWritingProjectContext }>>({});
  const [understandingSessions, setUnderstandingSessions] = useState<Record<string, UnderstandingSession>>({});
  const [shareProjectContext, setShareProjectContext] = useState(false);
  const [localAgentKind, setLocalAgentKind] = useState<"current" | "chatgpt">(() => {
    try { return localStorage.getItem(`betterme.writing-agent.v1:${sessionKey}`) === "chatgpt" ? "chatgpt" : "current"; } catch { return "current"; }
  });
  const [localChoice, setLocalChoice] = useState<ChatGptChoice>({ profileId: "", model: "" });
  const [localReady, setLocalReady] = useState(false);
  const agentKind = agentSnapshot?.data.selection.kind ?? localAgentKind;
  const chatGptChoice = agentSnapshot?.data.selection ?? localChoice;
  const chatGptReady = agentSnapshot?.chatGptReady ?? localReady;
  const taskRuntime = useAgentTaskRuntime(config, { kind:agentKind, profileId:chatGptChoice.profileId, model:chatGptChoice.model, ready:chatGptReady });
  const setAgentKind = (kind: "current" | "chatgpt") => agent ? agent.setSelection({ kind, profileId: "", model: "" }) : setLocalAgentKind(kind);
  const setChatGptChoice = (choice: ChatGptChoice) => agent ? agent.setSelection({ kind: "chatgpt", ...choice }) : setLocalChoice(choice);
  const setChatGptReady = agent?.setChatGptReady ?? setLocalReady;
  const [understandingRunning, setUnderstandingRunning] = useState(false);
  const [activity, setActivity] = useState<WritingActivity>();
  const shell = useRef<HTMLDivElement>(null), card = useRef<HTMLElement>(null), understandingCard = useRef<HTMLDivElement>(null);
  const [scopeLocale, setScopeLocale] = useState<"zh" | "en">(() => resumeLocale ?? sources[0]?.targetRef.locale ?? "zh");
  const prevResumeLocaleRef = useRef(resumeLocale);
  const prevEditorModeRef = useRef(editorLocaleMode);
  const hasBilingualSources = useMemo(() => new Set(sources.map(item => item.targetRef.locale)).size > 1, [sources]);
  const enforceLocaleScope = resumeLocale !== undefined || hasBilingualSources;
  const scopedSources = useMemo(() => {
    if (!enforceLocaleScope) return sources;
    // An empty scope stays empty: checking the other locale here would mislabel its notes.
    return sources.filter(item => item.targetRef.locale === scopeLocale);
  }, [enforceLocaleScope, sources, scopeLocale]);
  const latest = useRef({ session, sources, scopedSources, scopeLocale, uiLocale, config, active });
  latest.current = { session, sources, scopedSources, scopeLocale, uiLocale, config, active };
  const request = useRef<{ controller: AbortController; id: number; noteId: string } | null>(null);
  const autoAsk = useRef<(note: WritingNote, open: boolean) => Promise<void>>(async () => {});
  const autoBudget = useRef(new Map<string, number>());
  const epoch = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const writeLock = useRef(false), alive = useRef(true);
  const currentCheck = useRef<(keys?: string[]) => void>(() => {});
  const pendingExpand = useRef<string | undefined>(undefined);
  const revealFrame = useRef(0);
  const noteIndex = useRef<HTMLElement>(null);
  const notes = useMemo(() => deduplicateWritingNotes(
    session.notes.filter(n => n.state === "open" && (!enforceLocaleScope || n.source.targetRef.locale === scopeLocale)),
    scopedSources,
  ), [session.notes, scopedSources, enforceLocaleScope, scopeLocale]);
  const otherLocaleOpenCount = useMemo(() => enforceLocaleScope
    ? deduplicateWritingNotes(
        session.notes.filter(n => n.state === "open" && n.source.targetRef.locale !== scopeLocale),
        sources,
      ).length
    : 0, [enforceLocaleScope, session.notes, scopeLocale, sources]);
  const annotations = useMemo(() => writingAnnotations(notes, scopedSources), [notes, scopedSources]);
  const firstSourceWithNote = scopedSources.find(source => notes.some(note => writingTargetKey(note.source.targetRef) === writingTargetKey(source.targetRef)));
  const focusedNote = notes.find(n => n.id === selected) ?? notes.find(n => writingTargetKey(n.source.targetRef) === activity?.key)
    ?? notes.find(n => firstSourceWithNote && writingTargetKey(n.source.targetRef) === writingTargetKey(firstSourceWithNote.targetRef)) ?? notes[0];
  const localizedIssue = focusedNote ? localizeWritingIssue(focusedNote.issue, uiLocale) : null;
  const focusedAnnotation = annotations.find(annotation => annotation.id === focusedNote?.id);
  const inventoryLinks = useMemo(() => inventoryRefinements(inventorySession, sources), [inventorySession, sources]);
  const focusedTarget = focusedNote && writingTargetKey(focusedNote.source.targetRef);
  const linkedMaterial = [...inventoryLinks.values()].find(group => group.fields.some(f =>
    writingTargetKey(f.targetRef) === focusedTarget && f.text === focusedNote?.source.text));
  const applied = session.notes.find(n => n.state === "applied" && (!enforceLocaleScope || n.source.targetRef.locale === scopeLocale) && sources.some(s => writingTargetKey(s.targetRef) === writingTargetKey(n.source.targetRef) && s.text === writingProposal(n)?.proposedText));
  const archived = session.notes.filter(n => n.state !== "open" && (!enforceLocaleScope || n.source.targetRef.locale === scopeLocale));
  const selectionSource = activity && sources.find(s => writingTargetKey(s.targetRef) === activity.key && s.text === activity.text);
  const selectionQuote = selectionSource && activity && quoteWritingText(selectionSource.text, activity.start, activity.end);
  const visible = session.mode !== "paused";
  const canAutoModel = !routing?.enabled && agentKind === "current" && isLocalWritingModel(config);
  const liveUnderstandingSource = understandingSource && sources.find(source => writingTargetKey(source.targetRef) === writingTargetKey(understandingSource.targetRef));
  const understandingOriginal = liveUnderstandingSource
    ? (understandingSource?.quote && resolveWritingQuote(liveUnderstandingSource.text, understandingSource.quote)?.exact) || liveUnderstandingSource.text
    : undefined;
  const focusedTargetKey = focusedNote ? writingTargetKey(focusedNote.source.targetRef) : "";
  const focusedExpKey = focusedNote ? experienceKeyOf(focusedNote.source.targetRef) : "";
  const focusedContext = focusedNote && (projectContexts[focusedTargetKey] ?? projectContexts[focusedExpKey]);
  const focusedContextOriginValid = Boolean(focusedNote && focusedContext && (
    (!focusedContext.sourceKey || focusedContext.sourceKey === focusedTargetKey)
      ? focusedContext.sourceText === writingOriginal(focusedNote.source)
      : sources.some(s => writingTargetKey(s.targetRef) === focusedContext.sourceKey && s.text.includes(focusedContext.sourceText))
  ));
  const usableContext = focusedContextOriginValid ? focusedContext?.context : undefined;
  const linkedUnderstandingSession = focusedNote ? (understandingSessions[focusedTargetKey] ?? understandingSessions[focusedExpKey]) : undefined;
  const linkedAgentTask = focusedNote ? agentSnapshot?.data.tasks.filter(task => task.origin === "understanding" && sameExperienceTargetKey(task.remote?.targetKey, focusedTargetKey, isolatedResumeId)).at(-1) : undefined;
  const linkedAgentMemory = focusedNote ? agentSnapshot?.data.memories.find(mem => mem.valid && sameExperienceTargetKey(mem.targetKey, focusedTargetKey, isolatedResumeId)) : undefined;
  const linkedUserSupplement = useMemo(() => {
    if (!focusedNote) return "";
    const fromSession = extractUnderstandingUserSupplement(linkedUnderstandingSession, "", false);
    if (fromSession) return fromSession;
    if (!linkedAgentTask) return "";
    const filler = /^(没有|没问题|没有问题|确认|对的|好的|无|ok|okay|那现在这里是闭环了吗.*)$/i;
    const msgs = (agentSnapshot?.data.messages ?? [])
      .filter(m => m.origin === "understanding" && m.taskId === linkedAgentTask.id && m.role === "user")
      .map(m => m.text.trim())
      .filter(text => text.length > 0 && !filler.test(text) && text !== writingOriginal(focusedNote.source).trim());
    return [...new Set(msgs)].join("\n");
  }, [focusedNote, linkedUnderstandingSession, linkedAgentTask, agentSnapshot?.data.messages]);
  const linkedSummary = usableContext?.understanding.summary ?? linkedUnderstandingSession?.understanding?.summary ?? linkedAgentMemory?.summary;
  const reviewedEdition = visible && showEditionReview && editorialFindings !== undefined;
  const hasAgentContent = Boolean(focusedNote && visible || reviewedEdition || agentKind === "chatgpt" || understandingSource || applied || archived.length || storageError || message);
  const showAgentPane = sidebar ? sidebar.open && sidebar.tab === "conversation" && sidebar.conversation === "writing" : hasAgentContent && !agentCollapsed;
  const compactHint = !expanded && !understandingSource && !busy && agentKind !== "chatgpt";
  const connectorGroupRef = useRef<SVGGElement>(null);
  const connectorHaloRef = useRef<SVGPathElement>(null);
  const connectorLineRef = useRef<SVGPathElement>(null);
  const connectorEndRef = useRef<SVGCircleElement>(null);
  const connectorRefs = useMemo(() => ({
    group: connectorGroupRef,
    halo: connectorHaloRef,
    line: connectorLineRef,
    end: connectorEndRef,
  }), []);
  const geometry = useWritingGeometry(shell, understandingSource ? understandingCard : card, active && visible && showAgentPane ? liveUnderstandingSource ?? focusedNote?.source : undefined, annotations, focusedNote?.id, connectorRefs);
  useEffect(() => () => {
    cancelAnimationFrame(revealFrame.current);
    cancelAnimationFrame(locateVerifyFrame.current);
    clearTimeout(locatedTimer.current);
  }, []);
  useEffect(() => {
    const index = noteIndex.current;
    if (!index) return;
    // Keep the active index visible without moving the chat or the outer page.
    const reveal = () => {
      const current = index.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!current) return;
      if (index.scrollWidth > index.clientWidth) index.scrollLeft = Math.max(0, current.offsetLeft - index.clientWidth / 2 + current.offsetWidth / 2);
      if (index.scrollHeight > index.clientHeight) index.scrollTop = Math.max(0, current.offsetTop - index.clientHeight / 2 + current.offsetHeight / 2);
    };
    reveal();
    const resize = new ResizeObserver(reveal); resize.observe(index);
    return () => resize.disconnect();
  }, [focusedNote?.id, expanded, showAgentPane, understandingSource, visible, annotations.length]);
  const navigation = useRef({ busy, understandingRunning, onFocus }); navigation.current = { busy, understandingRunning, onFocus };
  useEffect(() => {
    const open = (event: Event) => {
      const key = (event as CustomEvent<{ targetKey?: string }>).detail?.targetKey;
      if (!key) return;
      if (navigation.current.busy || navigation.current.understandingRunning) { setMessage("当前一轮仍在运行，未切换原文或打断任务；完成后再打开对应项目。"); return; }
      const source = latest.current.sources.find(item => writingProjectSourceKey(item.targetRef, isolatedResumeId) === key);
      if (!source) { setMessage("此共识对应的原文未载入或已移除，请先核对当前简历；没有使用旧理解生成内容。"); return; }
      const existing = latest.current.session.notes.find(note => note.state === "open" && writingProjectSourceKey(note.source.targetRef, isolatedResumeId) === key && note.source.text === source.text);
      const note = existing ?? newWritingNote(source, inspectWriting(source, latest.current.sources, latest.current.uiLocale) ?? { kind: "selection", title: "一起打磨这段表达", question: "哪些动作是你本人完成的？" });
      if (!existing) setSession(value => ({ ...value, notes: [note, ...value.notes] }));
      setScopeLocale(source.targetRef.locale);
      setSelected(note.id); setUnderstandingSource(source); setExpanded(true); setAgentCollapsed(false);
      navigation.current.onFocus(source);
    };
    window.addEventListener(OPEN_PROJECT_EVENT, open); return () => window.removeEventListener(OPEN_PROJECT_EVENT, open);
  }, [isolatedResumeId]);

  function collapseAgent() {
    if (sidebar) { sidebar.hide(); return; }
    setAgentCollapsed(true);
    // A panel-local collapse must not leave keyboard focus inside hidden content.
    collapseButton.current?.focus();
  }

  const stop = useCallback(() => {
    const generation=++epoch.current,hostId=hostRefinementTask.current;hostRefinementTask.current=undefined;
    request.current?.controller.abort();request.current=null;
    if(hostId)void refinementClient.pause(hostId).catch(()=>{if(alive.current&&epoch.current===generation)setMessage("任务停止结果尚未确认，请核对本机任务；没有自动重发。");});
    if(agent&&sharedTask.current)void agent.stop(sharedTask.current);sharedTask.current=undefined;setBusy(false);
  },[agent,refinementClient]);
  const previousSpace = useRef(isolatedResumeId);
  useEffect(() => {
    if (previousSpace.current === isolatedResumeId) return;
    previousSpace.current = isolatedResumeId;
    stop(); setUnderstandingSource(undefined); setUnderstandingSessions({}); setProjectContexts({});
    setShareProjectContext(false); setShareAgentMemory(false);
  }, [isolatedResumeId, stop]);
  useEffect(() => {
    if (!resumeLocale || prevResumeLocaleRef.current === resumeLocale) return;
    prevResumeLocaleRef.current = resumeLocale;
    stop();
    setUnderstandingSource(current => (current && current.targetRef.locale !== resumeLocale ? undefined : current));
    setExpanded(false);
    setScopeLocale(resumeLocale);
  }, [resumeLocale, stop]);

  useEffect(() => {
    if (prevEditorModeRef.current === editorLocaleMode) return;
    prevEditorModeRef.current = editorLocaleMode;
    if (editorLocaleMode === "zh" || editorLocaleMode === "en") {
      stop();
      setExpanded(false);
      setScopeLocale(editorLocaleMode);
    }
  }, [editorLocaleMode, stop]);

  function changeNote(id: string, change: Partial<WritingNote>) {
    setSession(current => ({ ...current, notes: current.notes.map(n => n.id === id ? { ...n, ...change, updatedAt: Date.now() } : n) }));
  }
  function check(keys?: string[], explainEmptyScope = false) {
    const current = latest.current;
    if (current.session.mode === "paused") return;
    const targetSources = keys ? current.sources : current.scopedSources;
    if (!keys && !targetSources.length) {
      if (explainEmptyScope) setMessage(current.scopeLocale === "en"
        ? t("英文简历还没有可检查的内容；中文内容不受影响。请先填写英文字段，或切换到「中文」。", "The English resume has nothing to review yet. Chinese content is unchanged. Add English fields first, or switch to 中文.")
        : t("中文简历还没有可检查的内容；英文内容不受影响。请先填写中文字段，或切换到「EN」。", "The Chinese resume has nothing to review yet. English content is unchanged. Add Chinese fields first, or switch to EN."));
      return;
    }
    setSession(state => {
      const next = deduplicateWritingNotes(reconcileWritingNotes(state.notes, current.sources), current.sources);
      for (const source of targetSources.filter(s => !keys || keys.includes(writingTargetKey(s.targetRef))).reverse()) {
        const issue = inspectWriting(source, targetSources, current.uiLocale);
        if (!issue) continue;
        const sourceId = writingSourceIdentity(source);
        if (next.some(n => !n.source.quote && (writingTargetKey(n.source.targetRef) === writingTargetKey(source.targetRef) || writingSourceIdentity(n.source) === sourceId) && n.source.text === source.text && n.issue.kind === issue.kind)) continue;
        next.unshift(newWritingNote(source, issue));
      }
      return { ...state, notes: next };
    });
  }
  // Timers call through the ref so they always see the current closure, matching `latest` above.
  useEffect(() => { currentCheck.current = check; });
  function checkSelection() {
    if (!selectionSource || !selectionQuote || session.mode === "paused") return;
    stop();
    const source = { ...selectionSource, quote: selectionQuote };
    const existing = session.notes.find(n => n.state === "open" && writingTargetKey(n.source.targetRef) === writingTargetKey(source.targetRef) && n.source.text === source.text && n.source.quote?.start === selectionQuote.start && n.source.quote.exact === selectionQuote.exact);
    const note = existing ?? newWritingNote(source, inspectWriting(source, sources.filter(s => s.targetRef.locale === source.targetRef.locale), uiLocale) ?? { kind: "selection", title: t("针对选中原句精炼", "Refine selected phrase"), question: t("想强调这句中的哪个动作或取舍？可以用你自己的话先补充细节，再整理成更精准的表达。", "Which action or tradeoff in this phrase do you want to emphasize? Share the factual details first.") });
    if (!existing) setSession(s => ({ ...s, notes: [note, ...s.notes] }));
    setScopeLocale(source.targetRef.locale);
    pendingExpand.current = note.id; setSelected(note.id); setExpanded(true); setAgentCollapsed(false);
    sidebar?.show("conversation", "writing");
  }
  useImperativeHandle(inventoryControl, () => ({ openField(field) {
    if (session.mode === "paused") throw Error("伴写已暂停。请先恢复伴写，或返回编辑器手动修改。");
    if (busy || applying || understandingRunning || writeLock.current || request.current) throw Error("伴写正在处理另一项操作，请稍后再选原句。");
    const key = writingTargetKey(field.targetRef), matches = sources.filter(s => writingTargetKey(s.targetRef) === key);
    const source = matches[0];
    if (!source || matches.length !== 1 || source.targetRef.kind !== "claim_text" || source.text !== field.text)
      throw Error("这条原句已经变化，请重新核对后选择。");
    const existing = session.notes.find(n => n.state === "open" && !n.source.quote && writingTargetKey(n.source.targetRef) === key && n.source.text === source.text);
    const note = existing ?? newWritingNote(source, inspectWriting(source, sources, uiLocale) ?? {
      kind: "context", title: "结合盘点精修这条原句", question: "结合这条原句，盘点中的哪些动作是你亲自做的？哪些不属于你的职责？",
    });
    // Picking a field is navigation, even if the user previously enabled automatic local questions.
    setSession(s => ({ ...s, notes: existing ? s.notes.map(n => n.id === note.id ? { ...n, autoAsked: true } : n) : [{ ...note, autoAsked: true }, ...s.notes] }));
    setScopeLocale(source.targetRef.locale);
    pendingExpand.current = note.id; setSelected(note.id); setExpanded(true); setAgentCollapsed(false); setShowEditionReview(false);
    setUnderstandingSource(undefined); setConfirmedAnswer(false); setConfirmedProposal(false); setShareProjectContext(false); setShareAgentMemory(false); setMessage("");
    sidebar?.show("conversation", "writing"); onFocus(source);
  } }));
  useEffect(() => {
    try { saveWritingSession(localStorage, storageKey, session); setStorageError(""); }
    catch { setStorageError("伴写记录暂未保存（浏览器空间不足或存储受限）。简历仍由原保存流程保护，请勿关闭页面以免丢失追问进度。"); }
  }, [session, storageKey]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (privateStorageEvent(event)?.key !== storageKey) return;
      stop(); setSession(current => {
        const remote = readWritingSession(localStorage, storageKey);
        const merged = new Map(current.notes.map(note => [note.id, note]));
        for (const note of remote.notes) if (!merged.has(note.id) || merged.get(note.id)!.updatedAt <= note.updatedAt) merged.set(note.id, note);
        return { ...remote, notes: deduplicateWritingNotes([...merged.values()], latest.current.sources) };
      });
    };
    window.addEventListener("storage", sync); return () => window.removeEventListener("storage", sync);
  }, [storageKey, stop]);
  useEffect(() => {
    const deduped = deduplicateWritingNotes(latest.current.session.notes, sources);
    const next = reconcileWritingNotes(deduped, sources);
    if (next.length !== latest.current.session.notes.length || next.some((n, i) => n !== latest.current.session.notes[i])) {
      const hasStale = next.some((n, i) => n.state === "stale" && deduped[i]?.state !== "stale");
      stop();
      setSession(current => ({ ...current, notes: reconcileWritingNotes(deduplicateWritingNotes(current.notes, sources), sources) }));
      if (hasStale) {
        setConfirmedProposal(false);
        setMessage("原文已变化，旧改写已失效。未变化的引用会重新定位，补充内容仍保留。");
      }
    }
  }, [sources, stop]);
  useEffect(() => {
    if (agentSnapshot?.ready && !agentSnapshot.error) agent?.reconcileSources(sources.map(source => ({ key: writingProjectSourceKey(source.targetRef, isolatedResumeId), text: source.text })));
  }, [agent, agentSnapshot?.ready, agentSnapshot?.error, sources, isolatedResumeId]);
  useEffect(() => {
    const editor = document.getElementById("resume-editor-panel");
    if (!editor || !active || session.mode === "paused") return;
    return observeResumeWriting(editor, (next, shouldCheck) => {
      setActivity(next);
      const matched = latest.current.sources.find(item => writingTargetKey(item.targetRef) === next.key);
      if (matched && matched.targetRef.locale !== latest.current.scopeLocale) {
        setScopeLocale(matched.targetRef.locale);
      }
      // Locating a quote focuses its whole textarea. That focus must not replace
      // the explicitly selected quote with the first note for the same field.
      setSelected(current => {
        const note = latest.current.session.notes.find(item => item.id === current);
        return note && writingTargetKey(note.source.targetRef) === next.key && note.source.text === next.text ? current : undefined;
      });
      if (!shouldCheck) return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { if (latest.current.active && latest.current.session.mode === "proactive") currentCheck.current([next.key]); }, 1800);
    });
  }, [active, session.mode]);
  useEffect(() => {
    if (!active || session.mode !== "proactive") return;
    const initial = setTimeout(() => currentCheck.current(), 1800);
    return () => clearTimeout(initial);
  }, [active, session.mode, scopeLocale]);
  useEffect(() => { if (session.mode === "paused") stop(); if (!active || session.mode === "paused") clearTimeout(timer.current); }, [active, session.mode, stop]);
  useEffect(() => { stop(); setShareAgentMemory(false); }, [config.provider, config.baseUrl, config.model, config.apiKey, stop]);
  useEffect(() => { stop(); setConfirmedAnswer(false); setShareProjectContext(false); setShareAgentMemory(false); }, [agentKind, chatGptChoice.profileId, chatGptChoice.model, routing?.policy?.revision, stop]);
  useEffect(() => {
    if (hostWriting || !active || session.mode !== "proactive" || !session.autoLocalModel || !canAutoModel || !focusedNote || focusedNote.autoAsked || focusedNote.answer || focusedNote.questions) return;
    changeNote(focusedNote.id, { autoAsked: true });
    const key = writingTargetKey(focusedNote.source.targetRef), now = Date.now();
    if (now - (autoBudget.current.get(key) ?? 0) < 60000) return;
    autoBudget.current.set(key, now);
    void autoAsk.current(focusedNote, false);
  }, [active, session.mode, session.autoLocalModel, canAutoModel, focusedNote, hostWriting]);
  useEffect(() => { alive.current = true; const generation = epoch; return () => { alive.current = false; generation.current++; request.current?.controller.abort(); clearTimeout(timer.current); }; }, []);
  useEffect(() => {
    if (request.current && request.current.noteId !== focusedNote?.id) stop();
    setConfirmedAnswer(false); setConfirmedProposal(false); setShareProjectContext(false); setExpanded(pendingExpand.current === focusedNote?.id && !!focusedNote?.id); pendingExpand.current = undefined; setMessage(""); setLocatedNoteId(null); clearTimeout(locatedTimer.current);
  }, [focusedNote?.id, stop]);

  function mode(value: WritingMode) { stop(); setSession(s => ({ ...s, mode: value })); }
  async function ask(note: WritingNote, openOnReturn = true) {
    stop(); setMessage(""); setConfirmedProposal(false);
    if (hostWriting && careerTask && sidebar) {
      if (!careerTask.sourceFingerprint) { setMessage("源简历版本尚未核对，未创建或启动任务。请稍后重新选择这条经历。"); return; }
      if (note.answer.trim() && !confirmedAnswer) { setMessage("请先核对本人补充；不会把未确认文字交给岗位任务。"); return; }
      sidebar.requestTask({job:taskJob,objective:`针对所选岗位核对「${note.source.label}」，仅对授权字段提出有依据的修改；缺关键事实先问我，交付逐句差异与待确认项，批准后另存岗位版。`,
        focus:{id:crypto.randomUUID(),sourceResumeId:careerTask.sourceResumeId,sourceFingerprint:careerTask.sourceFingerprint,targetRef:note.source.targetRef,
          originalText:note.source.text,label:note.source.label,...(note.answer.trim()?{userStatement:note.answer.trim()}:{})}});
      return; // no legacy model call, memory sharing, adoption or new task budget here
    }
    if (routing?.blocked) { setMessage("本账号底座状态尚未确认；请刷新模型与工具。未使用旧 API 配置补发。"); return; }
    if (!routing?.enabled && agentKind === "chatgpt" && !chatGptReady) { setMessage("请先完成 ChatGPT 授权、选择可用模型并检查额度状态；不会改用当前 API 配置。"); return; }
    if (note.answer.trim() && !confirmedAnswer) { setMessage("请先核对补充内容是否真实；它不会自动变成已核实事实。"); return; }
    const controller = new AbortController(), id = ++epoch.current;
    request.current = { controller, id, noteId: note.id }; setBusy(true);
    const timeout = setTimeout(() => controller.abort("timeout"), 120000);
    try {
      let context: ConfirmedWritingProjectContext | undefined;
      if (shareProjectContext && usableContext && focusedContext) {
        const fresh = await understandingClient.getSession(usableContext.sessionId, controller.signal);
        context = confirmedWritingProjectContext(fresh);
        const noteTargetKey = writingTargetKey(note.source.targetRef);
        const expectedSourceText = (!focusedContext.sourceKey || focusedContext.sourceKey === noteTargetKey) ? writingOriginal(note.source) : focusedContext.sourceText;
        if (!context || fresh.sourceText !== expectedSourceText || context.revision !== usableContext.revision || context.summaryHash !== usableContext.summaryHash) {
          setShareProjectContext(false);
          throw new WritingReplyError("项目理解已变化或需要重新确认，本次未发送伴写请求。请打开项目理解核对最新版本；个人补充仍保留。");
        }
      }
      const produce = async (signal: AbortSignal, sharedText?: string) => {
        taskRuntime.assertSelected();
        const result = await (generate && !routing?.enabled && agentKind !== "chatgpt"
            ? generate(config, note.source, note.answer, signal, undefined, context, sharedText) // Explicit test seam only; no production browser fallback.
            : refinementClient.refine({workspaceKey:`writing:${sessionKey}:${note.id}`,rootScopeKey:agent?.workspaceKey??sessionKey,
              ...(context?.sessionId.startsWith("ct_")?{parentTaskId:context.sessionId}:{}),
              refinement:{source:note.source,...(context?{projectContext:context}:{}),...(sharedText?{sharedProjectBackgroundOnly:sharedText}:{})},
              supplement:note.answer,supplementConfirmed:true,signal,
              runtime:taskRuntime.runtime,preferredRuntimeId:taskRuntime.preferredRuntimeId,
              onTask:task=>{if(epoch.current===id&&!signal.aborted){hostRefinementTask.current=task.id;setRefinementActivity({noteId:note.id,task});
                if(task.status!=="ready"&&task.conversation.messages.filter(item=>item.role==="user").at(-1)?.content===note.answer&&note.answer.trim())changeNote(note.id,{submittedAnswer:note.answer});
              }else void refinementClient.pause(task.id).catch(()=>{});},
            }));
        signal.throwIfAborted();taskRuntime.assertSelected();
        if (context && focusedContext) {
          const fresh = await understandingClient.getSession(context.sessionId, signal);
          const confirmed = confirmedWritingProjectContext(fresh);
          const noteTargetKey = writingTargetKey(note.source.targetRef);
          const expectedSourceText = (!focusedContext.sourceKey || focusedContext.sourceKey === noteTargetKey) ? writingOriginal(note.source) : focusedContext.sourceText;
          if (!confirmed || fresh.sourceText !== expectedSourceText || confirmed.revision !== context.revision || confirmed.summaryHash !== context.summaryHash) {
            setShareProjectContext(false);
            throw new WritingReplyError("生成期间项目理解或授权已变化，未采用迟到候选；你的补充仍保留，请重新核对背景。");
          }
        }
        return result; // Validate before the shared Agent records a successful result.
      };
      const taskId = crypto.randomUUID(); sharedTask.current = taskId;
      const reply = agent ? await agent.run({ id: taskId, origin: "writing", label: `伴写 · ${note.source.label}`, destination: routing?.enabled ? agentBaseLabel(routing.policy) : agentKind === "chatgpt" ? `ChatGPT · ${chatGptChoice.model}` : `${config.provider} · ${config.model}`,
        input: [writingOriginal(note.source), note.answer].filter(Boolean).join("\n补充："), shareMemories: shareAgentMemory },
        (signal, shared) => produce(AbortSignal.any([signal, controller.signal]), shared.text), value => [value.rationale, ...value.questions, value.proposedText].filter(Boolean).join("\n"))
        : await produce(controller.signal);
      const current = latest.current.session.notes.find(n => n.id === note.id);
      const source = latest.current.sources.find(s => writingTargetKey(s.targetRef) === writingTargetKey(note.source.targetRef));
      if (epoch.current !== id || controller.signal.aborted || current?.state !== "open" || current.answer !== note.answer || source?.text !== note.source.text) return;
      changeNote(note.id, { submittedAnswer: note.answer || undefined, questions: reply.questions, rationale: reply.rationale, proposedText: note.answer.trim() ? reply.proposedText : undefined, evidenceQuotes: reply.evidenceQuotes });
      if (openOnReturn) setExpanded(true);
    } catch (error) {
      if (epoch.current === id) setMessage(controller.signal.aborted
        ? "本页已停止等待，原文和补充已保留。再次进入会先读取原任务结果，不会自动重发计费。"
        : error instanceof WritingReplyError || error instanceof ChatGptClientError || error instanceof AgentRoutingClientError || error instanceof ExperienceRefineTaskError ? error.message : "模型暂时没有给出可核对的完整建议。原文未改动；可以重试或按本地追问自行补充。");
    } finally { clearTimeout(timeout); if (epoch.current === id) { request.current = null; sharedTask.current = undefined;hostRefinementTask.current=undefined;setBusy(false); } }
  }
  autoAsk.current = ask;
  async function apply(note: WritingNote, undo = false) {
    stop();
    const proposal = writingProposal(note, undo);
    if (!proposal || writeLock.current || (!undo && !confirmedProposal)) return;
    writeLock.current = true; setApplying(true);
    try {
      const result = await onApply({
        ...proposal,
        additionalFactTexts: !undo && note.answer.trim() ? [note.answer] : undefined,
        allowNovelNumbers: undo || confirmedNovelNumbers,
      });
      if (!alive.current) return;
      setMessage(result.ok && undo ? "已撤销这次伴写修改，恢复了修改前的原文；其他字段保持不变。" : result.message);
      if (result.ok) { changeNote(note.id, { state: undo ? "dismissed" : "applied" }); setConfirmedProposal(false); setConfirmedNovelNumbers(false); if (!undo) agent?.track({ id: `writing-applied:${note.id}`, kind: "resume-applied", label: `${note.source.label}：本人采用了一条表达建议，未自动认证能力。`, origin: "writing" }); }
    } catch { if (alive.current) setMessage("本次修改未能确认保存，请先检查原文与保存状态；你的补充和候选仍在，不会自动重试写入。"); }
    finally { writeLock.current = false; if (alive.current) setApplying(false); }
  }
  function dismiss(note: WritingNote) { stop(); changeNote(note.id, { state: "dismissed" }); setExpanded(false); }
  function reopenSourceNote(source: WritingSource, fallbackNote?: WritingNote) {
    stop();
    const targetKey = writingTargetKey(source.targetRef);
    const existingOpen = session.notes.find(n => n.state === "open" && writingTargetKey(n.source.targetRef) === targetKey && !n.source.quote);
    if (existingOpen) {
      setScopeLocale(source.targetRef.locale);
      pendingExpand.current = existingOpen.id; setSelected(existingOpen.id); setExpanded(true); setAgentCollapsed(false);
      sidebar?.show("conversation", "writing");
      return;
    }
    const prior = fallbackNote ?? session.notes.find(n => writingTargetKey(n.source.targetRef) === targetKey);
    const restored = newWritingNote(source, inspectWriting(source, sources, uiLocale) ?? prior?.issue ?? { kind: "context", title: "继续打磨或补充这条经历", question: "基于已有表达，还有哪些具体场景、职责边界或可观察结果想要补充？" });
    if (prior?.answer) restored.answer = prior.answer;
    if (prior?.questions?.length) restored.questions = prior.questions;
    if (prior?.rationale) restored.rationale = prior.rationale;
    setScopeLocale(source.targetRef.locale);
    pendingExpand.current = restored.id;
    setSession(s => ({ ...s, notes: [restored, ...s.notes.filter(item => item.id !== prior?.id)] }));
    setSelected(restored.id); setExpanded(true); setAgentCollapsed(false);
    sidebar?.show("conversation", "writing");
  }
  function markLocated(noteId: string) {
    clearTimeout(locatedTimer.current);
    setLocatedNoteId(noteId);
    locatedTimer.current = setTimeout(() => {
      if (alive.current) setLocatedNoteId(current => (current === noteId ? null : current));
    }, 1800);
    (locatedTimer.current as { unref?: () => void }).unref?.();
  }
  function revealPreview(note: WritingNote, flash = false) {
    cancelAnimationFrame(revealFrame.current);
    // Wait for a selected card or revealed workspace to commit its layout.
    revealFrame.current = requestAnimationFrame(() => { if (shell.current) revealWritingPreview(shell.current, note.source, { flash }); });
  }
  function locate(note: WritingNote) {
    setMessage("");
    onFocus(note.source);
    revealPreview(note);
    markLocated(note.id);
    if (sidebar && window.matchMedia("(max-width: 840px), (max-height: 500px)").matches) {
      sidebar.hide(); requestAnimationFrame(() => focusWritingSource(note.source)); return;
    }
    cancelAnimationFrame(locateVerifyFrame.current);
    if (focusWritingSource(note.source)) return;
    // Editor may be switching tabs, locale mode, or expanding a collapsed experience via onFocus.
    const verify = (remainingFrames: number) => {
      locateVerifyFrame.current = requestAnimationFrame(() => {
        if (!alive.current) return;
        if (focusWritingSource(note.source)) return;
        if (remainingFrames > 0) { verify(remainingFrames - 1); return; }
        setMessage(t("已定位到对应经历；如果要点已折叠，请展开后编辑。", "Located the matching experience; expand the bullet if it is collapsed."));
      });
    };
    verify(2);
  }
  function locateInPreview(note: WritingNote) {
    setMessage("");
    if (sidebar && window.matchMedia("(max-width: 840px), (max-height: 500px)").matches) sidebar.hide();
    showResumePreview();
    cancelAnimationFrame(revealFrame.current);
    const attemptReveal = (remainingFrames: number) => {
      revealFrame.current = requestAnimationFrame(() => {
        if (!alive.current || !shell.current) return;
        if (revealWritingPreview(shell.current, note.source, { flash: true })) {
          markLocated(note.id);
          return;
        }
        if (remainingFrames > 0) {
          attemptReveal(remainingFrames - 1);
          return;
        }
        locate(note);
      });
    };
    attemptReveal(1);
  }
  function selectNote(note: WritingNote, keyboard: boolean) {
    if (busy || understandingRunning || applying) return;
    setKeyboardNavigation(keyboard); setSelected(note.id); setExpanded(false);
    setConfirmedAnswer(false); setConfirmedProposal(false); setShareProjectContext(false);
    // Paging is browsing, not editing: retain keyboard focus and the mobile
    // sidebar. The explicit Locate action still opens the matching editor.
    revealPreview(note);
  }

  return <div ref={shell} data-writing-annotations={geometry?.annotations.length ? "true" : undefined} className={`writing-shell ${sidebar ? "is-docked" : showAgentPane ? "has-agent-pane" : ""} ${compactHint ? "is-agent-idle" : ""}`} onMouseUpCapture={event => { if (shell.current) { const next = readWritingPreviewSelection(shell.current, sources, event.target); if (next) setActivity(next); } }} onKeyUpCapture={event => { if (shell.current) { const next = readWritingPreviewSelection(shell.current, sources, event.target); if (next) setActivity(next); } }}>
    <AgentSurface name="writing"><div className="writing-toolbar no-print">
      <span className="writing-brand"><Bot size={15} /> {t("简历伴写", "Writing copilot")}</span>
      {!sidebar && <AgentContinuityButton compact />}
      {sidebar && <button type="button" onClick={() => sidebar.show("settings")} aria-label={t("伴写设置", "Copilot settings")}><Settings2 size={14} /></button>}
      <AgentSurface name="writing-settings"><details open={sidebar ? true : undefined} className="writing-settings" onKeyDown={event => {
        if (!sidebar && event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); event.stopPropagation(); }
      }} onBlur={event => { if (!sidebar && !event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false; }}>
      <summary><Settings2 size={13} />{routing?.enabled ? agentBaseLabel(routing.policy) : agentKind === "chatgpt" ? t("ChatGPT 账号授权", "ChatGPT account") : t("当前配置模型", "Configured model")}<span>{t(" · 设置", " · Settings")}</span></summary>
      <div className="writing-settings-body" role="group" aria-label={t("伴写设置与授权", "Copilot settings & access")}>
      {!sidebar && routing?.enabled && <p>底座来源与备援在 BetterMe Agent 的「模型与工具」中统一设置；当前：{agentBaseLabel(routing.policy)}。</p>}
      {!sidebar && !routing?.enabled && <label>{t("Agent 来源", "Agent source")}
      <select aria-label={t("伴写 Agent 来源", "Writing Agent source")} value={agentKind} disabled={understandingRunning || busy} onChange={event => {
        stop(); const next = event.target.value === "chatgpt" ? "chatgpt" : "current"; setAgentKind(next);
        try { localStorage.setItem(`betterme.writing-agent.v1:${sessionKey}`, next); } catch { setStorageError(t("Agent 选择暂未保存；不会自动更换当前来源。", "Agent selection could not be saved; current source remains unchanged.")); }
      }}><option value="current">{t("当前配置模型", "Configured model")}</option><option value="chatgpt">{t("ChatGPT 账号授权", "ChatGPT account")}</option></select></label>}
      <label>{t("参与方式", "Mode")}
      <select aria-label={t("伴写参与方式", "Copilot mode")} value={session.mode} onChange={e => mode(e.target.value as WritingMode)}>
        <option value="proactive">{t("主动提醒 · 本地", "Proactive · Local")}</option><option value="quiet">{t("安静 · 手动检查", "Quiet · Manual check")}</option><option value="paused">{t("暂停伴写", "Paused")}</option>
      </select></label>
      {canAutoModel && <label className="writing-check" title={t("允许停笔后仅将当前条目发送给所配置的本机 Ollama 接口作一次追问。实际推理位置取决于该模型配置；补充和改写仍由你发起。", "After you pause typing, send only the current item to your configured local Ollama endpoint for one follow-up question.")}><input type="checkbox" checked={session.autoLocalModel ?? false} onChange={e => { stop(); setSession(s => ({ ...s, autoLocalModel: e.target.checked })); }} />{t("允许本机模型主动追问", "Allow local model follow-ups")}</label>}
      <AgentMemoryConsent scope="writing" checked={shareAgentMemory} onChange={value => { if (!value) stop(); setShareAgentMemory(value); }} />
      </div>
      </details></AgentSurface>
      {enforceLocaleScope && (
        <div className="writing-locale-scope" role="group" aria-label={t("伴写检查语言范围", "Writing check language scope")}>
          {(["zh", "en"] as const).map(lang => {
            const activeLang = scopeLocale === lang;
            const badgeCount = lang === scopeLocale ? 0 : otherLocaleOpenCount;
            return (
              <button
                key={lang}
                type="button"
                data-locale-scope={lang}
                aria-pressed={activeLang}
                onClick={() => {
                  if (activeLang) return;
                  if (busy) stop();
                  setExpanded(false);
                  setScopeLocale(lang);
                }}
                title={lang === "zh" ? t("查看与检查中文简历内容", "Inspect Chinese resume fields") : t("查看与检查英文简历内容", "Inspect English resume fields")}
              >
                <span>{lang === "zh" ? t("中文", "ZH") : "EN"}</span>
                {badgeCount > 0 && <b className="writing-locale-scope-count">{badgeCount}</b>}
              </button>
            );
          })}
        </div>
      )}
      <button data-agent-guide="writing-check" onClick={() => { check(undefined, true); setShowEditionReview(true); setExpanded(false); setAgentCollapsed(false); sidebar?.show("conversation", "writing"); }} disabled={session.mode === "paused"}><Sparkles size={13} />{t("检查当前简历", "Review resume")}</button>
      {selectionQuote && <button onClick={checkSelection} disabled={session.mode === "paused"}>{t("完善选中文字", "Polish selection")}</button>}
      {!selectionQuote && selectionSource && !notes.some(n => writingTargetKey(n.source.targetRef) === writingTargetKey(selectionSource.targetRef)) && <button onClick={() => reopenSourceNote(selectionSource)} disabled={session.mode === "paused"}>{t(`打开/补充批注 · ${formatWritingSourceLabel(selectionSource.label, uiLocale)}`, `Open/refine · ${formatWritingSourceLabel(selectionSource.label, uiLocale)}`)}</button>}
      <span className="writing-count">{session.mode === "paused" ? <><Pause size={13} />{t("已暂停", "Paused")}</> : t(`${notes.length} 条待完善`, `${notes.length} to refine`)}</span>
      {(busy || understandingRunning) && <span className="writing-running" role="status">{understandingRunning ? t("项目理解中", "Understanding project") : t("伴写分析中", "Analyzing")}</span>}
      {!sidebar && understandingSource && <button type="button" disabled={understandingRunning} onClick={() => setUnderstandingSource(undefined)}>{t("返回伴写建议", "Back to suggestions")}</button>}
      <button ref={collapseButton} type="button" className="writing-collapse" aria-label={showAgentPane ? t("收起 Agent 对话", "Collapse Agent chat") : t("展开 Agent 对话", "Expand Agent chat")} aria-controls={agentPaneId} aria-expanded={showAgentPane} disabled={!hasAgentContent}
        onClick={() => showAgentPane ? collapseAgent() : sidebar ? sidebar.show("conversation", "writing") : setAgentCollapsed(false)}>{showAgentPane ? <ChevronUp size={14} /> : <ChevronDown size={14} />}{showAgentPane ? t("收起对话", "Hide chat") : t("展开对话", "Show chat")}</button>
    </div></AgentSurface>
    <AgentSurface name="writing"><div id={agentPaneId} className="writing-agent-pane no-print" hidden={!sidebar && !showAgentPane}>
    <div className={`writing-agent-scroll${understandingSource ? " has-project-understanding" : expanded && focusedNote ? " has-writing-review" : ""}`} role="region" aria-label="Agent 对话与历史" tabIndex={0}>
    <div className="writing-status no-print">
      {sidebar && !hasAgentContent && <p className="writing-message">{t("从简历页点击“检查当前简历”开始；资料不会自动发送给模型。", "Click \"Review resume\" on the resume page to start; your data is never sent automatically.")}</p>}
      {agentKind === "chatgpt" && !routing?.enabled && !sidebar && <ChatGptAgentControls value={chatGptChoice} onChange={choice => { stop(); setChatGptChoice(choice); }} onReady={setChatGptReady} client={chatGptClient} disabled={busy || understandingRunning} />}
      {storageError && <p className="writing-message" role="status">{storageError}</p>}
      {message && <p className="writing-message" role="status">{message}</p>}
      {reviewedEdition && !expanded && !understandingSource && <details className="writing-archive" data-edition-review="" open>
        <summary>{t(`全篇写作检查（${editorialFindings.length}）`, `Whole-resume review (${editorialFindings.length})`)}</summary>
        {!editorialFindings.length && <p>{t("没有触发本组结构提醒；这不是对所有内容的核实。", "None of these structural checks triggered; this is not verification of every claim.")}</p>}
        {editorialFindings.map(finding => <article key={finding.kind}>
          <strong>{finding.title}</strong><p>{finding.advice}</p>
          {finding.previewAnchor && <button type="button" onClick={() => {
            setMessage("");
            if (sidebar && window.matchMedia("(max-width: 840px), (max-height: 500px)").matches) sidebar.hide();
            showResumePreview();
            const anchorKey = finding.previewAnchor!;
            cancelAnimationFrame(revealFrame.current);
            const attemptReveal = (remainingRetries: number) => {
              revealFrame.current = requestAnimationFrame(() => {
                if (!shell.current) return;
                if (revealEditionPreview(shell.current, anchorKey)) return;
                if (remainingRetries > 0) {
                  attemptReveal(remainingRetries - 1);
                  return;
                }
                setMessage(t("本版预览中找不到这个位置，请核对内容或版式。", "The location wasn’t found in this preview. Check the content or layout."));
              });
            };
            attemptReveal(1);
          }}>{t("在预览中定位", "Locate in preview")}</button>}
        </article>)}
      </details>}
      {understandingSource && liveUnderstandingSource && understandingOriginal !== undefined && <div ref={understandingCard} className="writing-understanding-anchor"><nav className="writing-understanding-navigation" aria-label={t("当前项目导航", "Current project navigation")}>{sidebar && <button type="button" className="writing-return" disabled={understandingRunning} onClick={() => setUnderstandingSource(undefined)}><ChevronLeft size={14} />{t("返回伴写建议", "Back to suggestions")}</button>}<button type="button" onClick={() => { onFocus(liveUnderstandingSource); if (sidebar && window.matchMedia("(max-width: 840px), (max-height: 500px)").matches) sidebar.hide(); focusWritingSource(liveUnderstandingSource); }} className="writing-source">{t("定位原文", "Locate source")} · {formatWritingSourceLabel(liveUnderstandingSource.label, uiLocale)}</button></nav><Suspense fallback={null}><LazyProjectUnderstandingPanel
        key={writingProjectSourceKey(understandingSource.targetRef, isolatedResumeId)} workspaceKey={sessionKey} projectKey={writingProjectSourceKey(understandingSource.targetRef, isolatedResumeId)}
        label={formatWritingSourceLabel(liveUnderstandingSource.label, uiLocale)} sourceText={understandingOriginal} config={config} client={understandingClient}
        chatGpt={agentKind === "chatgpt" ? { ...chatGptChoice, ready: chatGptReady } : undefined}
        onRunningChange={setUnderstandingRunning}
        onSessionChange={uSession => {
          if (!uSession) return;
          const key = writingTargetKey(understandingSource.targetRef);
          const expKey = experienceKeyOf(understandingSource.targetRef);
          setUnderstandingSessions(current => ({ ...current, [key]: uSession, [expKey]: uSession }));
        }}
        onCompleteToWriting={(supplement, context) => {
          const targetKey = writingTargetKey(understandingSource.targetRef);
          const expKey = experienceKeyOf(understandingSource.targetRef);
          const note = latest.current.session.notes.find(item => item.state === "open" && writingTargetKey(item.source.targetRef) === targetKey)
            ?? latest.current.session.notes.find(item => item.state === "open" && experienceKeyOf(item.source.targetRef) === expKey);
          stop();
          setProjectContexts(current => ({
            ...current,
            [targetKey]: { sourceKey: targetKey, sourceText: understandingOriginal, context },
            [expKey]: { sourceKey: targetKey, sourceText: understandingOriginal, context },
          }));
          if (note) {
            const answer = supplement && !note.answer.includes(supplement) ? [note.answer, supplement].filter(Boolean).join("\n\n") : note.answer;
            changeNote(note.id, { answer, proposedText: undefined, evidenceQuotes: undefined });
            setSelected(note.id);
            setConfirmedAnswer(false);
          }
          setUnderstandingSource(undefined); setExpanded(true); setAgentCollapsed(false);
          setConfirmedProposal(false); setShareProjectContext(true);
          setMessage("项目共识已同步；原始对话仅作为待核对材料。请核对个人动作，再让 Agent 提炼候选表达。");
        }}
        onContribution={(supplement, context, question) => {
          const targetKey = writingTargetKey(understandingSource.targetRef);
          const expKey = experienceKeyOf(understandingSource.targetRef);
          const note = latest.current.session.notes.find(item => item.state === "open" && writingTargetKey(item.source.targetRef) === targetKey && writingOriginal(item.source) === understandingOriginal);
          const source = latest.current.sources.find(item => writingTargetKey(item.targetRef) === targetKey);
          if (!note || source?.text !== note.source.text) throw new Error("简历字段已变化，未带入补充，请重新核对原文。");
          const answer = note.answer.includes(supplement) ? note.answer : [note.answer, supplement].filter(Boolean).join("\n\n");
          if (answer.length > 6000) throw new Error("现有补充加上贡献记录超过长度上限，未覆盖原输入；请先整理伴写补充。");
          stop();
          setProjectContexts(current => ({
            ...current,
            [targetKey]: { sourceKey: targetKey, sourceText: understandingOriginal, context },
            [expKey]: { sourceKey: targetKey, sourceText: understandingOriginal, context },
          }));
          changeNote(note.id, { answer, proposedText: undefined, evidenceQuotes: undefined, questions: [question], rationale: undefined });
          setSelected(note.id); setUnderstandingSource(undefined); setExpanded(true); setAgentCollapsed(false);
          setConfirmedAnswer(false); setConfirmedProposal(false); setShareProjectContext(false);
          setMessage("已追加本人确认的贡献补充；尚未发送模型或修改简历。请核对后生成候选。");
        }}
        onClose={collapseAgent} onConfirmed={context => {
          const key = writingTargetKey(understandingSource.targetRef);
          const expKey = experienceKeyOf(understandingSource.targetRef);
          if (!context) setShareProjectContext(false);
          setProjectContexts(current => {
            if (context) return {
              ...current,
              [key]: { sourceKey: key, sourceText: understandingOriginal, context },
              [expKey]: { sourceKey: key, sourceText: understandingOriginal, context },
            };
            if (!current[key]) return current;
            const next = { ...current }; delete next[key]; return next;
          });
        }} /></Suspense></div>}
      {applied && <div className="writing-applied"><Check size={14} />{t("已采用一条表达建议", "Applied 1 writing suggestion")}<button onClick={() => void apply(applied, true)}><RotateCcw size={12} />{t("撤销这次修改", "Undo change")}</button>{(() => { const s = sources.find(item => writingTargetKey(item.targetRef) === writingTargetKey(applied.source.targetRef)); return s ? <button onClick={() => reopenSourceNote(s, applied)}>{t("继续补充 / 二次修改", "Continue refining")}</button> : null; })()}</div>}
      {!!archived.length && <details className="writing-archive"><summary>{t(`已处理与历史批注（${archived.length}）`, `History & resolved notes (${archived.length})`)}</summary>{archived.map(note => {
        const current = sources.find(s => writingTargetKey(s.targetRef) === writingTargetKey(note.source.targetRef));
        const adoptedText = note.state === "applied" ? note.proposedText || (current && current.text !== writingOriginal(note.source) ? current.text : undefined) : undefined;
        return <article key={note.id} data-note-state={note.state}>
          <header className="writing-archive-header">
            <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <b className="writing-lang-badge" data-lang={note.source.targetRef.locale}>{note.source.targetRef.locale === "en" ? "EN" : t("中", "ZH")}</b>
              <span>{formatWritingSourceLabel(note.source.label, uiLocale)}</span>
            </strong>
            <span className={`writing-state-badge is-${note.state}`}>
              {note.state === "applied" ? t("✓ 已采用", "✓ Applied") : note.state === "stale" ? t("↻ 原文已变化", "↻ Source changed") : t("✕ 已收起", "✕ Dismissed")}
            </span>
          </header>
          <blockquote className="writing-archive-old" title={t("修改前原句", "Original text before edit")}>
            {note.state === "applied" ? <del className="writing-old-text">{writingOriginal(note.source).slice(0, 180)}</del> : <span>{writingOriginal(note.source).slice(0, 180)}</span>}
          </blockquote>
          {adoptedText && (
            <div className="writing-archive-new" title={t("已采用的新表达", "Adopted new phrasing")}>
              <span className="writing-new-label">{t("新表达", "New")}</span>
              <ins className="writing-new-text">{adoptedText.slice(0, 220)}{adoptedText.length > 220 ? "…" : ""}</ins>
            </div>
          )}
          {note.answer && (
            <details className="writing-supplement-details">
              <summary>{t(`原始补充 · ${note.answer.length} 字（非最终简历）`, `Original input · ${note.answer.length} chars (not final resume)`)}</summary>
              <p>{note.answer}</p>
            </details>
          )}
          {note.rationale && <div className="writing-agent-output"><strong>{t("Agent 整理", "Agent review")}</strong><p>{note.rationale}</p></div>}
          {!adoptedText && !note.rationale && <small>{t("尚无已核对的 Agent 候选；原始补充不是修改结果。", "No reviewed Agent candidate yet; raw input is not an edit result.")}</small>}
          {current && <button onClick={() => reopenSourceNote(current, note)}>{t("重新完善这条（保留补充）", "Refine again (keep input)")}</button>}
        </article>;
      })}</details>}
    </div>
    {visible && !understandingSource && annotations.length > 1 && <nav ref={noteIndex} className="writing-note-index" data-compact={expanded ? "true" : undefined} aria-label={t("按颜色与编号定位批注", "Locate notes by color and number")}>
      {annotations.map(annotation => <button type="button" key={annotation.id} data-annotation-id={annotation.id} data-annotation-tone={annotation.tone}
        aria-label={t(`批注 ${annotation.number}：${formatWritingSourceLabel(annotation.source.label, uiLocale)}`, `Note ${annotation.number}: ${formatWritingSourceLabel(annotation.source.label, uiLocale)}`)} title={`${annotation.number} · ${formatWritingSourceLabel(annotation.source.label, uiLocale)}`}
        aria-pressed={annotation.id === focusedNote?.id} disabled={busy || understandingRunning || applying}
        onClick={event => { const note = notes.find(item => item.id === annotation.id); if (note) selectNote(note, event.detail === 0); }}>{annotation.number}</button>)}
    </nav>}
    {visible && focusedNote && <aside ref={card} tabIndex={-1} className="writing-note no-print" data-agent-guide="writing-note" data-annotation-tone={focusedAnnotation?.tone} data-has-proposal={focusedNote.proposedText ? "true" : undefined} data-keyboard={keyboardNavigation ? "true" : undefined} aria-label={t("Agent 伴写批注", "Agent writing note")} key={focusedNote.id} hidden={Boolean(understandingSource)}>
      <div className="writing-note-context">
      <header><span><span className="writing-note-number">{focusedAnnotation?.number}</span><Bot size={14} />{busy ? t("正在分析这条内容", "Analyzing this entry") : t("当前批注", "Current note")}</span>{sidebar && <button type="button" className="writing-guide-trigger" onClick={() => sidebar.learn("annotation")}>{t("旁批协作教程", "Note guide")}</button>}{busy && <button aria-label={t("停止当前伴写分析", "Stop current analysis")} onClick={() => { stop(); setMessage("已停止分析，补充内容留在输入框中。"); }}><Square size={12} />{t("停止", "Stop")}</button>}<button aria-label={t("本条不再提示", "Dismiss this note")} onClick={() => dismiss(focusedNote)}><X size={14} /></button></header>
      <button type="button" className="writing-source" data-located={locatedNoteId === focusedNote.id ? "true" : undefined} onClick={() => locate(focusedNote)} title={formatWritingSourceLabel(focusedNote.source.label, uiLocale)}>
        <b className="writing-lang-badge" data-lang={focusedNote.source.targetRef.locale}>{focusedNote.source.targetRef.locale === "en" ? "EN" : t("中", "ZH")}</b>
        <span className="writing-source-label">{formatWritingSourceLabel(focusedNote.source.label, uiLocale)}</span>
        <span className="writing-source-action">
          {locatedNoteId === focusedNote.id ? <Check size={12} aria-hidden="true" /> : <LocateFixed size={12} aria-hidden="true" />}
          {locatedNoteId === focusedNote.id ? t("已定位", "Located") : t("定位", "Locate")}
        </span>
      </button>
      {geometry && geometry.visibility !== "visible" && (() => {
        const isPreviewOffscreen = geometry.visibility === "above" || geometry.visibility === "below";
        const isLocated = locatedNoteId === focusedNote.id;
        return (
          <button
            type="button"
            className="writing-source-location"
            data-visibility={geometry.visibility}
            data-located={isLocated ? "true" : undefined}
            onClick={() => (isPreviewOffscreen ? locateInPreview(focusedNote) : locate(focusedNote))}
          >
            <span className="writing-source-location-lead">
              <span className="writing-source-location-icon" aria-hidden="true">
                {geometry.visibility === "above"
                  ? <ArrowUp size={12} />
                  : geometry.visibility === "below"
                    ? <ArrowDown size={12} />
                    : <LocateFixed size={12} />}
              </span>
              <span className="writing-source-location-text">
                {geometry.visibility === "above"
                  ? t("原文在预览上方", "Source above in preview")
                  : geometry.visibility === "below"
                    ? t("原文在预览下方", "Source below in preview")
                    : resumeLocale && focusedNote.source.targetRef.locale !== resumeLocale
                      ? focusedNote.source.targetRef.locale === "en"
                        ? t("当前为英文字段批注（预览正显示中文版）", "English field note (preview is in Chinese)")
                        : t("当前为中文字段批注（预览正显示英文版）", "Chinese field note (preview is in English)")
                      : t("原文未在当前预览显示", "Not shown in current preview")}
              </span>
            </span>
            <span className="writing-source-location-cta">
              {isLocated ? (
                <>
                  <Check size={11} aria-hidden="true" />
                  <span>{t("已定位", "Located")}</span>
                </>
              ) : (
                <>
                  <span>{isPreviewOffscreen ? t("滚动定位", "Scroll to view") : t("定位编辑字段", "Locate editor")}</span>
                  {geometry.visibility === "above"
                    ? <ArrowUp size={11} aria-hidden="true" />
                    : geometry.visibility === "below"
                      ? <ArrowDown size={11} aria-hidden="true" />
                      : <ArrowRight size={11} aria-hidden="true" />}
                </>
              )}
            </span>
          </button>
        );
      })()}
      <nav className="agent-flow-status" aria-label={t("伴写协作进度", "Writing workflow")}><span>{t("项目共识", "Project context")}</span><span aria-current={!focusedNote.proposedText ? "step" : undefined}>{t("本人补充", "Your input")}</span><span aria-current={focusedNote.proposedText ? "step" : undefined}>{t("核对候选", "Review draft")}</span><span>{t("采用与撤销", "Apply & undo")}</span></nav><h3>{localizedIssue?.title}</h3>
      <blockquote>{writingOriginal(focusedNote.source).slice(0, 180) || t("这条要点还是空白，可以先描述一件实际做过的事。", "This bullet is still empty—start by describing something you actually did.")}{writingOriginal(focusedNote.source).length > 180 ? "…" : ""}</blockquote>
      {focusedNote.source.quote && <small>{t("只完善所选片段，周围内容保持不变", "Only refines the selected phrase; surrounding text stays unchanged")}</small>}
      <div className="writing-note-actions"><button type="button" data-agent-guide="understanding-start" onClick={() => { stop(); setUnderstandingSource(focusedNote.source); }}>{t("先对齐项目理解", "Align project context")}</button>{!expanded && <button className="writing-primary" onClick={() => setExpanded(true)}>{t("一起完善这条经历", "Refine this entry together")}</button>}</div>
      </div>
      {expanded && <div className="writing-review">
        <div className="writing-review-body" role="region" aria-label="伴写建议与修改对照" tabIndex={0}>
        {(busy || refinementActivity?.noteId === focusedNote.id) && <AgentExecutionLog live running={busy} status={busy ? "正在核对并提炼经历" : refinementActivity?.task.status === "awaiting_answer" ? "建议已返回 · 等待你核对" : "本轮已结束 · 查看回执"} entries={refinementActivity?.noteId === focusedNote.id ? refinementActivity.task.events.map(event => ({id:String(event.sequence),at:event.at,kind:event.kind,label:event.detail})) : []} />}
        {linkedMaterial&&<div className="writing-inventory-original" role="group" aria-label="本次精修原句">
          <strong>本版策略：{choiceLabels[linkedMaterial.disposition]}</strong><p>{writingOriginal(focusedNote.source)}</p>
        </div>}
        {linkedMaterial?.statements.map(s=>
          <div key={s.id} className="writing-linked-memory"><strong>盘点时你对这段经历说过</strong><p>{s.text}</p>
            <button disabled={busy||focusedNote.answer.includes(s.text)} onClick={()=>{
              const answer=[focusedNote.answer,s.text].filter(Boolean).join("\n\n");if(answer.length>6000){setMessage("补充合计超过输入上限，请手动选取相关原话，不会自动裁剪。");return;}
              stop();changeNote(focusedNote.id,{answer,proposedText:undefined,evidenceQuotes:undefined,questions:undefined,rationale:undefined,autoAsked:true});setConfirmedAnswer(false);setConfirmedProposal(false);
            }}>引用到本轮补充，稍后核对</button></div>)}
        {!hostWriting && (linkedSummary || linkedUserSupplement) && <section className="writing-linked-memory" aria-label="已关联项目理解与对话记忆" style={{ display: "grid", gap: "6px", padding: "10px 12px", borderRadius: "10px", background: "color-mix(in srgb, var(--color-accent, #2563eb) 7%, var(--color-panel, #fff))", border: "1px solid color-mix(in srgb, var(--color-accent, #2563eb) 28%, var(--color-line, #e2e8f0))", fontSize: "12px" }}>
          <strong style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <span>🧠 已识别本段经历的项目理解与对话记忆</span>
            {usableContext && <span style={{ fontSize: "11px", opacity: 0.8 }}>{shareProjectContext ? "✓ 已勾选携带共识" : "可勾选携带共识"}</span>}
          </strong>
          {linkedSummary && <p style={{ margin: 0, lineHeight: 1.5, opacity: 0.9 }}><strong>项目理解：</strong>{linkedSummary}</p>}
          {linkedUserSupplement && <details className="writing-supplement-details"><summary>原始对话材料 · {linkedUserSupplement.length} 字</summary><p>{linkedUserSupplement}</p></details>}
          {((linkedUserSupplement && !focusedNote.answer.includes(linkedUserSupplement)) || (usableContext && !shareProjectContext)) && <button type="button" onClick={() => {
            stop();
            const nextAnswer = linkedUserSupplement && !focusedNote.answer.includes(linkedUserSupplement)
              ? [focusedNote.answer, linkedUserSupplement].filter(Boolean).join("\n\n")
              : focusedNote.answer;
            changeNote(focusedNote.id, { answer: nextAnswer, proposedText: undefined, evidenceQuotes: undefined });
            setConfirmedAnswer(false);
            if (usableContext) setShareProjectContext(true);
            if (linkedAgentMemory && !linkedAgentMemory.shared) { agent?.shareMemory(linkedAgentMemory.id, true); setShareAgentMemory(true); }
          }}>引用相关补充与共识（需核对）</button>}
        </section>}
        {(focusedNote.questions?.length ? focusedNote.questions : localizedIssue ? [localizedIssue.question] : []).map((question, index) => <p className="writing-question" key={index}>{question}</p>)}
        <ResumeWritingExamples />
        <details className="writing-send-details"><summary>本次发送范围与授权</summary><small>{hostWriting?"原句与本人补充仅交接到同一岗位任务面板，核对资料、底座和预算后再启动；不借用旧项目共识、记忆或目录授权。已有任务不会重置预算或自动扩大范围。":<>发送本条原文、本人补充{shareProjectContext && usableContext ? "及已确认项目术语背景" : ""}。不自动附带姓名、联系方式或其他简历字段；共享记忆由「模型与工具」中的简历伴写开关单独控制。项目共识、文件只读授权、本人贡献确认不能互相代替。请勿填入敏感信息。</>}</small></details>
        {focusedNote.rationale && <section className="writing-agent-output"><strong><Bot size={15} /> Agent 整理与下一步</strong><p>{focusedNote.rationale}</p></section>}
        {focusedNote.proposedText && (() => {
          const grounding = checkRewriteFactPreservation({
            sourceText: writingOriginal(focusedNote.source),
            candidateText: focusedNote.proposedText,
            additionalFactTexts: focusedNote.answer.trim() ? [focusedNote.answer] : undefined,
          });
          return <section className="writing-diff" aria-label="修改对照">
          <label>原文</label><del>{writingOriginal(focusedNote.source)}</del>
          <label htmlFor="writing-proposal">候选表达 · 可继续编辑</label>
          <textarea id="writing-proposal" rows={4} maxLength={12000} value={focusedNote.proposedText} onChange={e => { stop(); changeNote(focusedNote.id, { proposedText: e.target.value, evidenceQuotes: undefined }); setConfirmedProposal(false); setConfirmedNovelNumbers(false); }} />
          {!grounding.ok && (
            <div role="alert" style={{ display: "grid", gap: "6px", padding: "9px 11px", borderRadius: "9px", border: "1px solid color-mix(in srgb, var(--ui-warning, #d97706) 45%, transparent)", background: "color-mix(in srgb, var(--ui-warning, #d97706) 10%, transparent)", fontSize: "12px" }}>
              <strong style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <ShieldAlert size={14} aria-hidden="true" />
                {t(`事实保真守卫 · 检测到原文和补充中未出现的新增数字：${grounding.novelNumbers.join("、")}`, `Fact-Preservation Guard · Novel number(s) not in source or input: ${grounding.novelNumbers.join(", ")}`)}
              </strong>
              <label className="writing-check"><input type="checkbox" checked={confirmedNovelNumbers} onChange={e => setConfirmedNovelNumbers(e.target.checked)} />{t("我确认这些新增数字有真实依据（否则请直接在上方删除或修改）", "I confirm these new numbers are factual (otherwise edit them out above)")}</label>
            </div>
          )}
          <details className="writing-candidate-evidence" open><summary>候选引用依据 · 请逐句核对</summary>{focusedNote.evidenceQuotes?.length ? focusedNote.evidenceQuotes.map((quote, index) => <blockquote key={index}>{quote}</blockquote>) : <p>候选已手动编辑或没有保留引用，请重新核对与原文、本人补充是否一致。</p>}<small>引用已校验来自本条原文或你的补充；这不是外部事实认证，也不能证明候选每句话都成立。项目代码、设计方案与 Agent 猜测不作为个人成果依据。</small></details>
          <label className="writing-check"><input type="checkbox" checked={confirmedProposal} onChange={e => setConfirmedProposal(e.target.checked)} />我已逐字核对，没有夸大或新增不实事实</label>
          {!hostWriting&&<button className="writing-primary" disabled={applying || !confirmedProposal || (!grounding.ok && !confirmedNovelNumbers) || !focusedNote.proposedText.trim()} onClick={() => void apply(focusedNote)}>{applying ? "正在保护版本并保存…" : "确认采用到简历"}</button>}
          <small>{hostWriting?"旧旁写候选保留供查看，未作为本人陈述发送。请从原句与本人补充交给岗位任务重新取证审阅，批准后另存岗位版。":"仅替换这一字段，不改变事实核实状态。手动编辑原文后本建议失效。"}</small>
        </section>;
        })()}
        <button onClick={collapseAgent}>收起，继续写</button>
        </div>
        <div className="writing-review-compose" role="region" aria-label="伴写输入">
          <label htmlFor="writing-answer">补充你实际做过的事情</label>
          {focusedNote.submittedAnswer && <details className="writing-supplement-details"><summary>已提交的本人补充 · {focusedNote.submittedAnswer.length} 字</summary><p>{focusedNote.submittedAnswer}</p></details>}
          <textarea id="writing-answer" data-agent-guide="writing-answer" rows={2} maxLength={6000} value={writingDraft(focusedNote)} placeholder="继续补充或纠正，不需要重复已提交的内容。" onChange={e => { const answer=writingAnswerWithDraft(focusedNote,e.target.value);if(answer.length>6000){setMessage("补充总长度超过 6000 字，请缩短本轮输入。");return;}stop(); changeNote(focusedNote.id, { answer, proposedText: undefined, evidenceQuotes: undefined }); setConfirmedAnswer(false); setConfirmedProposal(false); }} />
          {focusedNote.answer.trim() && <label className="writing-check"><input type="checkbox" checked={confirmedAnswer} onChange={e => setConfirmedAnswer(e.target.checked)} />我确认这段补充来自实际经历</label>}
          {!hostWriting && usableContext && <label className="writing-check"><input type="checkbox" checked={shareProjectContext} onChange={event => { stop(); setShareProjectContext(event.target.checked); }} />本次携带已确认项目共识（仅术语和边界，不证明个人贡献）</label>}
          <small>{hostWriting?"下一步核对岗位任务授权；此处不会直接调用模型或保存简历。":<>发送至：{routing?.enabled ? agentBaseLabel(routing.policy) : agentKind === "chatgpt" ? `ChatGPT · ${chatGptChoice.model || "未选择模型"}` : `${config.provider} · ${config.model || "未配置"}`}{shareAgentMemory ? " · 简历伴写记忆已授权" : " · 未共享记忆"}</>}</small>
          {!hostWriting && sidebar && (routing?.enabled || agentKind==="chatgpt") && <small>{t("本条使用 Agent 来源，不会随 API 配置自动切换。","This note uses the Agent source, independently of your API settings.")} <button type="button" className="writing-source-link" onClick={()=>{sidebar.hide();openSystemSettings("tools");}}>{t("查看模型来源","View model source")}</button></small>}
          {busy ? <button className="writing-primary" onClick={() => { stop(); setMessage("已停止分析，补充内容留在输入框中。"); }}><Square size={12} />停止分析</button> : <button className="writing-primary" onClick={() => void ask(focusedNote)} disabled={!hostWriting && !routing?.enabled && agentKind === "chatgpt" && !chatGptReady || !!focusedNote.answer.trim() && !confirmedAnswer}>{hostWriting?"交给岗位任务取证与审阅":focusedNote.answer.trim() ? "请 Agent 整理候选表达" : "请 Agent 进一步追问"}</button>}
        </div>
      </div>}
      {notes.length > 1 && <footer><button aria-label="上一条批注" disabled={busy || understandingRunning || applying} onClick={event => selectNote(notes[(notes.indexOf(focusedNote) - 1 + notes.length) % notes.length]!, event.detail === 0)}><ChevronLeft size={13} /></button><span>{t(`第 ${focusedAnnotation?.number} 条 / 共 ${notes.length} 条`, `Note ${focusedAnnotation?.number} / ${notes.length}`)}</span><button aria-label="下一条批注" disabled={busy || understandingRunning || applying} onClick={event => selectNote(notes[(notes.indexOf(focusedNote) + 1) % notes.length]!, event.detail === 0)}><ChevronRight size={13} /></button></footer>}
    </aside>}
    </div>
    </div></AgentSurface>
    <div className="writing-document">{children}</div>
    {active && visible && geometry && geometry.paperHost && geometry.annotations.length > 0 && createPortal(<svg className="writing-paper-overlay no-print" data-keyboard={keyboardNavigation ? "true" : undefined} aria-hidden="true">
      {geometry.annotations.map(annotation => <g key={annotation.id} data-annotation-id={annotation.id} data-annotation-tone={annotation.tone} data-active={annotation.active ? "true" : undefined}>
        {annotation.lines.map((line, index) => <rect className="writing-annotation-highlight" key={index} {...line} rx="3" />)}
        <circle className="writing-annotation-badge" cx={annotation.badge.x} cy={annotation.badge.y} r={annotation.active ? 11 : 9} />
        <text className="writing-annotation-number" x={annotation.badge.x} y={annotation.badge.y} dy=".35em" textAnchor="middle">{annotation.number}</text>
        {annotation.active && <circle key={annotation.id} className="writing-annotation-ping" cx={annotation.badge.x} cy={annotation.badge.y} r="14" />}
      </g>)}
    </svg>, geometry.paperHost)}
    {(() => {
      const activeAnnotation = active && visible && geometry ? geometry.annotations.find(a => a.active) : undefined;
      if (!activeAnnotation || !geometry) return null;
      return createPortal(<svg className="writing-overlay no-print" data-keyboard={keyboardNavigation ? "true" : undefined} aria-hidden="true">
        <g key={activeAnnotation.id} ref={connectorGroupRef} data-annotation-id={activeAnnotation.id} data-annotation-tone={activeAnnotation.tone} data-active="true" style={{ visibility: geometry.path ? "visible" : "hidden" }}>
          <path ref={connectorHaloRef} className="writing-connector-halo" d={geometry.path ?? ""} pathLength="1" />
          <path ref={connectorLineRef} className="writing-connector" d={geometry.path ?? ""} pathLength="1" />
          <circle ref={connectorEndRef} className="writing-connector-end" cx={geometry.tx} cy={geometry.ty} r="4" />
        </g>
      </svg>, document.body);
    })()}
  </div>;
}
import { privateStorage as localStorage, privateStorageEvent } from "../lib/identity";
