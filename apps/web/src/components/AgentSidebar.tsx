import { forwardRef, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bot, CircleHelp, PanelRightClose, Settings2 } from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import "./agent-sidebar.css";
import "./agent-runs/agent-workspace-polish.css";
import { AGENT_LESSONS, AgentWorkflowGuide, type AgentLesson } from "./AgentWorkflowGuide";
import { AgentGuideCoach } from "./AgentGuideCoach";
import { AgentHelpHome } from "./AgentHelpHome";
import { readTutorial, tutorialKey, tutorialStorage } from "../lib/agent-tutorial";
import { privateStorage as localStorage } from "../lib/private-storage";
import { useUiPreferences } from "../lib/ui-preferences";
import type { WorkspacePage } from "../lib/workspace-navigation";
import { openSystemSettings } from "../lib/settings-navigation";
import { useShellEvent } from "../lib/shell-bus";
import { usePetAgentSignal } from "../lib/pet-agent-signal";
import { PhoneCollectionNoticeProvider, usePhoneCollectionNotice } from "../lib/phone-collection-notice";
import { CareerReviewSurface } from "./CareerReviewSurface";
import { AgentRunHost, CoveLauncher, MemoryNebulaLauncher, RunLauncher } from "./agent-runs/RunLauncher";
import { canUseDesktopAgentCompanion } from "../lib/agent-companion-bridge";
import { AgentPetLauncher, type AgentPetLauncherProps } from "./AgentPetLauncher";
import { AgentPetAtlasSlotContext } from "./AgentPetAtlasSlot";
import type { UnderstandingClient } from "../services/understanding-client";
import {
  AgentSidebarContext as Context,
  useAgentSidebar,
  type AgentSidebarConversation as Conversation,
  type AgentSidebarSurface as Surface,
  type AgentSidebarTab as Tab,
  type AgentSidebarTaskRequest as TaskRequest,
  type AgentSidebarValue as Sidebar,
} from "./agent-sidebar-context";
const AgentReaderTools = lazy(() => import("./AgentReaderTools").then(module => ({ default: module.AgentReaderTools })));
const AGENT_WIDTH_KEY = "betterme.agent.sidebar-width.v1";
const AGENT_USER_RESIZED_KEY = "betterme.agent.sidebar-user-resized.v1";
export const AGENT_WIDTH_DEFAULT = 380;
export const AGENT_WIDTH_MIN = 280;
const AGENT_SNAP_THRESHOLD = 8;

type ResizeSnapLabel = "默认" | "50%" | null;

export function clampAgentWidth(
  value: number,
  viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1440,
): number {
  const safeViewport = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const viewportMax = Math.max(
    AGENT_WIDTH_MIN,
    Math.min(Math.round(safeViewport * 0.82), Math.max(AGENT_WIDTH_MIN, Math.round(safeViewport - 260))),
  );
  if (value === Number.POSITIVE_INFINITY) return viewportMax;
  if (value === Number.NEGATIVE_INFINITY) return AGENT_WIDTH_MIN;
  const numeric = Number.isFinite(value) ? value : AGENT_WIDTH_DEFAULT;
  return Math.min(viewportMax, Math.max(AGENT_WIDTH_MIN, Math.round(numeric)));
}

function resolveSnappedAgentWidth(
  rawWidth: number,
  viewportWidth: number,
  disableSnap: boolean,
): { width: number; snappedLabel: ResizeSnapLabel } {
  const clamped = clampAgentWidth(rawWidth, viewportWidth);
  if (disableSnap) return { width: clamped, snappedLabel: null };
  if (Math.abs(rawWidth - AGENT_WIDTH_DEFAULT) <= AGENT_SNAP_THRESHOLD) {
    return { width: clampAgentWidth(AGENT_WIDTH_DEFAULT, viewportWidth), snappedLabel: "默认" };
  }
  const maxWidth = clampAgentWidth(Number.POSITIVE_INFINITY, viewportWidth);
  const halfWidth = Math.round(viewportWidth * 0.5);
  if (halfWidth >= AGENT_WIDTH_MIN && halfWidth <= maxWidth && Math.abs(rawWidth - halfWidth) <= AGENT_SNAP_THRESHOLD) {
    return { width: halfWidth, snappedLabel: "50%" };
  }
  return { width: clamped, snappedLabel: null };
}

function formatAgentResizeHud(width: number, snappedLabel: ResizeSnapLabel, viewportWidth: number): string {
  const safeViewport = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const suffix = snappedLabel ?? `${Math.round((width / safeViewport) * 100)}%`;
  return `${width}px · ${suffix}`;
}
export { useAgentSidebar };

const phoneQuery = "(max-width: 640px)";
function subscribePhoneViewport(update: () => void) {
  const media = window.matchMedia?.(phoneQuery);
  media?.addEventListener?.("change", update);
  return () => media?.removeEventListener?.("change", update);
}
const isPhoneViewport = () => window.matchMedia?.(phoneQuery).matches ?? (window.innerWidth > 0 && window.innerWidth <= 640);

const FollowingPetLauncher = forwardRef<HTMLButtonElement, AgentPetLauncherProps>(
  function FollowingPetLauncher(props, ref) {
    const signal = usePetAgentSignal();
    const phoneNotice = usePhoneCollectionNotice();
    const { agentPetDisplay = "follow-agent" } = useUiPreferences();
    const phone = useSyncExternalStore(subscribePhoneViewport, isPhoneViewport, () => false);
    if (!phoneNotice && props.atlasSlot === undefined && phone && (!signal.followAgentAvailable || agentPetDisplay === "classic")) return null;
    if (!phoneNotice && props.hideInline && !canUseDesktopAgentCompanion()) return null;
    return <AgentPetLauncher {...props} {...signal} phoneNotice={phoneNotice} ref={ref} />;
  },
);

/** UI lifetime is separate from task lifetime. Stable portal targets never move on tab/route changes. */
export function AgentSurface({ name, children }: { name: Surface; children: ReactNode }) {
  const sidebar = useAgentSidebar();
  if (!sidebar) return children;
  const target = sidebar.slots[name];
  return target ? createPortal(children, target) : null;
}
export function AgentSettingsPanel({ understandingClient, active = true }: { understandingClient?: UnderstandingClient; active?: boolean }) {
  const { t } = useUiPreferences();
  const sidebar = useAgentSidebar();
  useEffect(() => {
    if (typeof window === "undefined") return;
    const win = window as Window & { __bettermeAgentSettingsActive?: boolean };
    win.__bettermeAgentSettingsActive = active;
    if (active) {
      const EventCtor = (window as unknown as { Event?: typeof Event }).Event ?? Event;
      window.dispatchEvent(new EventCtor("betterme:agent-settings-activated"));
    }
    return () => {
      if (active) win.__bettermeAgentSettingsActive = false;
    };
  }, [active]);
  if (!sidebar) return null;
  understandingClient ??= sidebar.understandingClient;
  return <div className="agent-sidebar-settings unified-agent-settings">
    <Slot name="companion-settings" />
    <h3>{t("伴写参与方式", "Writing participation")}</h3><Slot name="writing-settings" />
    <h3>{t("本机 Agent 与工具", "Local agents & tools")}</h3><Slot name="tools" />
    <Suspense fallback={<div role="status">{t("正在加载阅读工具…", "Loading reading tools…")}</div>}>
      <AgentReaderTools client={understandingClient} active={active} />
    </Suspense>
  </div>;
}
function Slot({ name }: { name: Surface }) {
  const { register } = useAgentSidebar()!;
  const ref = useCallback((node: HTMLDivElement | null) => register(name, node), [name, register]);
  return <div ref={ref} className={`agent-sidebar-slot agent-sidebar-slot-${name}`} />;
}

export function AgentSidebarProvider({
  children,
  desktopPage,
  mainWindowHidden = false,
  viewportOverlay,
  understandingClient,
  hideLauncher = false,
  llmConfig,
  onOpenAiConfig,
}: {
  children: ReactNode;
  desktopPage?: WorkspacePage;
  mainWindowHidden?: boolean;
  viewportOverlay?: ReactNode;
  understandingClient?: UnderstandingClient;
  hideLauncher?: boolean;
  llmConfig?: LlmConfig;
  onOpenAiConfig?: () => void;
}) {
  const { t } = useUiPreferences();
  const [atlasSlot, setAtlasSlot] = useState<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false), [mounted, setMounted] = useState(false), [tab, setTab] = useState<Tab>("conversation"), [conversation, setConversation] = useState<Conversation>("writing");
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try { return clampAgentWidth(Number(localStorage.getItem(AGENT_WIDTH_KEY)) || AGENT_WIDTH_DEFAULT); }
    catch { return clampAgentWidth(AGENT_WIDTH_DEFAULT); }
  });
  const [userResized, setUserResized] = useState(() => {
    try {
      if (localStorage.getItem(AGENT_USER_RESIZED_KEY) === "true") return true;
      const stored = localStorage.getItem(AGENT_WIDTH_KEY);
      return stored !== null && Number(stored) !== AGENT_WIDTH_DEFAULT;
    } catch {
      return false;
    }
  });
  const [maxWidth, setMaxWidth] = useState(() => clampAgentWidth(Number.POSITIVE_INFINITY));
  const [resizing, setResizing] = useState(false);
  const layoutRef = useRef<HTMLDivElement>(null);
  const resizerRef = useRef<HTMLDivElement>(null);
  const resizeHudRef = useRef<HTMLSpanElement>(null);
  const resizeStart = useRef<{
    pointerId: number;
    x: number;
    width: number;
    restoreWidth: number;
    liveWidth: number;
    snappedLabel: ResizeSnapLabel;
    moved: boolean;
  } | null>(null);
  const resizeFrame = useRef<number | null>(null);
  const resizeListenersCleanup = useRef<(() => void) | null>(null);
  const handledPointerEvents = useRef(new WeakSet<Event>());
  const [slots, setSlots] = useState<Sidebar["slots"]>({});
  const [taskRequest,setTaskRequest]=useState<TaskRequest>();
  const [taskState,updateTaskState]=useState<Sidebar["taskState"]>();
  const setTaskState = useCallback((state: Sidebar["taskState"]) => {
    updateTaskState(state);
    if (!state) return;
    // Consume a restore request once, even if a branch or a new resume version remounts the panel.
    setTaskRequest(request => {
      const target = request?.inspect;
      if (!target?.restoreSequence || target.id !== state.id) return request;
      return { ...request, inspect: { id: target.id, key: target.key } };
    });
  }, []);
  const [coversApp, setCoversApp] = useState(() => window.matchMedia("(max-width: 940px), (max-height: 500px)").matches);
  const coversAppRef = useRef(coversApp);
  coversAppRef.current = coversApp;
  const panel = useRef<HTMLElement>(null), close = useRef<HTMLButtonElement>(null), trigger = useRef<HTMLElement | null>(null);
  const launcher = useRef<HTMLButtonElement>(null), wasOpen = useRef(false), closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tutorialButton = useRef<HTMLButtonElement>(null), tutorialTrigger = useRef<HTMLElement | null>(null);
  const tutorialFocus = useRef<"return" | "coach" | null>(null);
  const { agent, snapshot } = useBetterMeAgent();
  const [guide, setGuide] = useState<number | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const guideOrigin = useRef<{ tab: Tab; conversation: Conversation } | null>(null);
  function openHelp() {
    tutorialTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    guideOrigin.current = { tab, conversation };
    setHelpOpen(true);
  }
  function closeHelp() {
    if (guideOrigin.current) { setTab(guideOrigin.current.tab); setConversation(guideOrigin.current.conversation); }
    tutorialFocus.current = "return";
    setHelpOpen(false); setGuide(null);
  }
  const [coach, setCoach] = useState<AgentLesson | null>(null);
  const guideKey = tutorialKey(snapshot?.data.workspaceKey ?? "standalone");
  const readerKey = `betterme.project-reader.v1:${snapshot?.data.workspaceKey ?? "standalone"}`;
  const [readerRuntime, setReader] = useState(() => { try { return localStorage.getItem(readerKey) || "model"; } catch { return "model"; } });
  const [preferenceError, setPreferenceError] = useState("");
  const setReaderRuntime = useCallback((runtime: string) => {
    if (snapshot?.data.tasks.some(task => task.status === "running")) { setPreferenceError("当前任务仍在运行，未切换阅读工具或打断任务。"); return; }
    setReader(runtime);
    try { localStorage.setItem(readerKey, runtime); setPreferenceError(""); } catch { setPreferenceError("本次工具选择仅在本页有效，浏览器未能保存偏好。"); }
  }, [readerKey, snapshot?.data.tasks]);
  const running = (snapshot?.data.tasks.filter(task => task.status === "running").length ?? 0)+(taskState?.status==="running"?1:0);
  const completedCount = snapshot?.data.tasks.filter(task => task.status === "completed").length ?? 0;
  const deepThinking = running > 0 && (taskState?.status === "running" || conversation === "task" || running >= 2);
  const hasError = Boolean(snapshot?.error);
  const id = useId();
  useEffect(() => {
    const media = window.matchMedia("(max-width: 940px), (max-height: 500px)");
    const update = () => {
      setCoversApp(media.matches);
      setMaxWidth(clampAgentWidth(Number.POSITIVE_INFINITY));
      setSidebarWidth(width => clampAgentWidth(width));
    };
    media.addEventListener("change", update); window.addEventListener("resize", update);
    return () => { media.removeEventListener("change", update); window.removeEventListener("resize", update); };
  }, []);
  useEffect(() => () => {
    if (resizeFrame.current !== null) {
      cancelAnimationFrame(resizeFrame.current);
      resizeFrame.current = null;
    }
    resizeListenersCleanup.current?.();
    resizeListenersCleanup.current = null;
  }, []);
  const register = useCallback((name: Surface, node: HTMLDivElement | null) => setSlots(current => {
    if (current[name] === (node ?? undefined)) return current;
    return { ...current, [name]: node ?? undefined };
  }), []);
  const show = useCallback((nextTab: Tab = "conversation", nextConversation?: Conversation) => {
    if (document.activeElement instanceof HTMLElement && !panel.current?.contains(document.activeElement)) trigger.current = document.activeElement;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setMounted(true); setTab(nextTab); setGuide(null); setHelpOpen(false); if (nextConversation) setConversation(nextConversation); setOpen(true);
  }, []);
  const requestTask=useCallback((request:TaskRequest)=>{setTaskRequest(request);show("conversation","task");},[show]);
  const prepareGuide = useCallback((index: number) => {
    const next = Math.max(0, Math.min(AGENT_LESSONS.length - 1, index));
    const destination = AGENT_LESSONS[next]!.destination;
    // Show the actual surface behind the spotlight, without clicking any domain control.
    setTab(destination === "writing" ? "conversation" : destination);
    if (destination === "writing") setConversation("writing");
    setGuide(next);
  }, []);
  const learn = useCallback((lesson?: AgentLesson) => {
    if (!helpOpen && guide === null) {
      tutorialTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      guideOrigin.current = { tab, conversation };
    }
    const next = lesson ?? readTutorial(tutorialStorage(), guideKey).current;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setMounted(true); setHelpOpen(false); setCoach(null); prepareGuide(AGENT_LESSONS.findIndex(item => item.id === next)); setOpen(true);
  }, [guideKey, prepareGuide, helpOpen, guide, tab, conversation]);
  useEffect(() => {
    if (guide !== null || helpOpen || !tutorialFocus.current) return;
    const destination = tutorialFocus.current;
    tutorialFocus.current = null;
    const previous = tutorialTrigger.current;
    const target = destination === "coach" ? panel.current?.querySelector<HTMLElement>(".agent-guide-coach")
      : previous?.isConnected && !previous.closest("[hidden], [inert]") ? previous : tutorialButton.current;
    target?.focus({ preventScroll: true });
  }, [guide, helpOpen]);
  const hide = useCallback(() => {
    setOpen(false);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setMounted(false);
    else closeTimer.current = setTimeout(() => setMounted(false), 240);
  }, []);
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);
  useShellEvent("betterme:open-settings", () => { if (coversAppRef.current) hide(); });
  useShellEvent("betterme:open-micro-app", () => { if (coversAppRef.current) hide(); });
  useEffect(() => {
    if (!open || !coversApp) return;
    if (document.querySelector(".os-settings-window:not([data-hidden='true']), dialog[open], .bm-cmd-backdrop")) {
      hide();
    }
  }, [open, coversApp, hide]);
  useEffect(() => {
    if (open) { if (!document.querySelector("dialog[open]")) close.current?.focus(); }
    else if (wasOpen.current) {
      if (!document.querySelector(".os-settings-window:not([data-hidden='true']), dialog[open], .bm-cmd-backdrop")) {
        const target = trigger.current?.isConnected && !trigger.current.closest("[hidden]") ? trigger.current : launcher.current;
        target?.focus();
      }
    }
    wasOpen.current = open;
  }, [open]);
  // Older producers may still request the shared memory view through the kernel.
  useEffect(() => { if (snapshot?.centerOpen) { show("memory"); agent?.setCenterOpen(false); } }, [snapshot?.centerOpen, show, agent]);
  const value = useMemo(() => ({ open, tab, conversation, show, hide, slots, register, learn, readerRuntime, setReaderRuntime, understandingClient,taskRequest,requestTask,taskState,setTaskState }), [open, tab, conversation, show, hide, slots, register, learn, readerRuntime, setReaderRuntime, understandingClient,taskRequest,requestTask,taskState,setTaskState]);
  const tabs = [["conversation", t("伴写对话", "Writing & chat")], ["memory", t("共识与进度", "Shared memory")], ["settings", t("模型与工具", "Models & tools")]] as const;
  // Layout/visibility only; no model selection, authorization or autosave mutations here.
  const applyLiveResizeDom = useCallback((width: number, snappedLabel: ResizeSnapLabel, viewportWidth: number) => {
    layoutRef.current?.style.setProperty("--agent-sidebar-width", `${width}px`);
    resizerRef.current?.setAttribute("aria-valuenow", String(width));
    if (resizeHudRef.current) {
      resizeHudRef.current.textContent = formatAgentResizeHud(width, snappedLabel, viewportWidth);
    }
  }, []);

  const commitSidebarWidth = useCallback((width: number) => {
    const next = clampAgentWidth(width);
    setSidebarWidth(next);
    setUserResized(true);
    layoutRef.current?.style.setProperty("--agent-sidebar-width", `${next}px`);
    try {
      localStorage.setItem(AGENT_WIDTH_KEY, String(next));
      localStorage.setItem(AGENT_USER_RESIZED_KEY, "true");
    } catch { /* Width remains available for this session. */ }
  }, []);

  const resetSidebarWidth = useCallback(() => {
    const next = clampAgentWidth(AGENT_WIDTH_DEFAULT);
    setSidebarWidth(next);
    setUserResized(false);
    layoutRef.current?.style.setProperty("--agent-sidebar-width", `${next}px`);
    resizerRef.current?.setAttribute("aria-valuenow", String(next));
    try {
      localStorage.setItem(AGENT_WIDTH_KEY, String(next));
      localStorage.removeItem(AGENT_USER_RESIZED_KEY);
    } catch { /* Width remains available for this session. */ }
  }, []);

  const finishPointerResize = useCallback((commit: boolean) => {
    const activeDrag = resizeStart.current;
    if (!activeDrag) return;
    resizeStart.current = null;
    if (resizeFrame.current !== null) {
      cancelAnimationFrame(resizeFrame.current);
      resizeFrame.current = null;
    }
    resizeListenersCleanup.current?.();
    resizeListenersCleanup.current = null;
    const resizer = resizerRef.current;
    if (resizer?.hasPointerCapture?.(activeDrag.pointerId)) {
      try { resizer.releasePointerCapture(activeDrag.pointerId); } catch { /* Already released. */ }
    }
    if (!activeDrag.moved) return;
    setResizing(false);
    if (commit) {
      commitSidebarWidth(activeDrag.liveWidth);
    } else {
      const restored = clampAgentWidth(activeDrag.restoreWidth);
      applyLiveResizeDom(restored, null, window.innerWidth);
      setSidebarWidth(restored);
    }
  }, [applyLiveResizeDom, commitSidebarWidth]);

  const processPointerMove = useCallback((clientX: number, pointerId: number, altKey: boolean) => {
    const activeDrag = resizeStart.current;
    if (!activeDrag || activeDrag.pointerId !== pointerId) return;
    if (!activeDrag.moved) {
      if (Math.abs(clientX - activeDrag.x) <= 2) return;
      activeDrag.moved = true;
      try { resizerRef.current?.setPointerCapture(pointerId); } catch { /* Ignore synthetic capture limitations. */ }
      setResizing(true);
    }
    const viewportWidth = window.innerWidth;
    const rawWidth = activeDrag.width + (activeDrag.x - clientX);
    const { width: next, snappedLabel } = resolveSnappedAgentWidth(rawWidth, viewportWidth, altKey);
    activeDrag.liveWidth = next;
    activeDrag.snappedLabel = snappedLabel;
    if (resizeFrame.current === null) {
      resizeFrame.current = requestAnimationFrame(() => {
        resizeFrame.current = null;
        const latest = resizeStart.current;
        if (!latest || !latest.moved) return;
        applyLiveResizeDom(latest.liveWidth, latest.snappedLabel, window.innerWidth);
      });
    }
  }, [applyLiveResizeDom]);

  const handleResizePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (resizeStart.current) finishPointerResize(false);
    const viewportWidth = window.innerWidth;
    const currentMax = clampAgentWidth(Number.POSITIVE_INFINITY, viewportWidth);
    if (currentMax !== maxWidth) setMaxWidth(currentMax);
    const renderedWidth = panel.current ? Math.round(panel.current.getBoundingClientRect().width) : 0;
    const currentWidth = renderedWidth >= AGENT_WIDTH_MIN ? clampAgentWidth(renderedWidth, viewportWidth) : sidebarWidth;
    const initialSnap: ResizeSnapLabel = currentWidth === AGENT_WIDTH_DEFAULT ? "默认" : null;
    resizeStart.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      width: currentWidth,
      restoreWidth: sidebarWidth,
      liveWidth: currentWidth,
      snappedLabel: initialSnap,
      moved: false,
    };

    const onWindowPointerMove = (moveEvent: globalThis.PointerEvent) => {
      if (handledPointerEvents.current.has(moveEvent)) return;
      handledPointerEvents.current.add(moveEvent);
      processPointerMove(moveEvent.clientX, moveEvent.pointerId, moveEvent.altKey);
    };
    const onWindowPointerUp = (upEvent: globalThis.PointerEvent) => {
      if (!resizeStart.current || resizeStart.current.pointerId !== upEvent.pointerId) return;
      finishPointerResize(true);
    };
    const onWindowPointerCancel = (cancelEvent: globalThis.PointerEvent) => {
      if (!resizeStart.current || resizeStart.current.pointerId !== cancelEvent.pointerId) return;
      finishPointerResize(false);
    };
    const onWindowKeyDown = (keyEvent: globalThis.KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      finishPointerResize(false);
    };
    const onWindowBlur = () => {
      finishPointerResize(true);
    };
    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
    resizeListenersCleanup.current = () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [finishPointerResize, maxWidth, processPointerMove, sidebarWidth]);

  const handleResizePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const rawEvent = event.nativeEvent;
    if (handledPointerEvents.current.has(rawEvent)) return;
    handledPointerEvents.current.add(rawEvent);
    processPointerMove(event.clientX, event.pointerId, event.altKey);
  }, [processPointerMove]);

  const handleResizePointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!resizeStart.current || resizeStart.current.pointerId !== event.pointerId) return;
    finishPointerResize(true);
  }, [finishPointerResize]);

  const handleResizePointerCancel = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!resizeStart.current || resizeStart.current.pointerId !== event.pointerId) return;
    finishPointerResize(false);
  }, [finishPointerResize]);

  const handleResizeLostPointerCapture = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!resizeStart.current || resizeStart.current.pointerId !== event.pointerId) return;
    finishPointerResize(true);
  }, [finishPointerResize]);

  const handleResizeKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      resetSidebarWidth();
      return;
    }
    const viewportWidth = window.innerWidth;
    const currentMax = clampAgentWidth(Number.POSITIVE_INFINITY, viewportWidth);
    if (currentMax !== maxWidth) setMaxWidth(currentMax);
    const renderedWidth = panel.current ? Math.round(panel.current.getBoundingClientRect().width) : 0;
    const baseWidth = !userResized && renderedWidth >= AGENT_WIDTH_MIN ? clampAgentWidth(renderedWidth, viewportWidth) : sidebarWidth;
    const step = event.shiftKey ? 32 : 8;
    const next =
      event.key === "Home" ? AGENT_WIDTH_MIN
        : event.key === "End" ? currentMax
          : event.key === "ArrowLeft" ? baseWidth + step
            : event.key === "ArrowRight" ? baseWidth - step
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    commitSidebarWidth(next);
  }, [commitSidebarWidth, maxWidth, resetSidebarWidth, sidebarWidth, userResized]);

  const preparingJob = tab === "conversation" && conversation === "task" && desktopPage === "opportunities";
  const preferredWidth = !userResized && preparingJob ? Math.min(maxWidth, Math.max(sidebarWidth, 570)) : sidebarWidth;
  const displayedWidth = resizeStart.current ? resizeStart.current.liveWidth : preferredWidth;
  const displayedSnap = resizeStart.current ? resizeStart.current.snappedLabel : null;
  const layoutStyle = useMemo(() => ({ "--agent-sidebar-width": `${displayedWidth}px` }) as CSSProperties, [displayedWidth]);

  return <Context.Provider value={value}><PhoneCollectionNoticeProvider><div ref={layoutRef} className={`agent-layout ${open ? "is-agent-open" : ""} ${resizing ? "is-agent-resizing" : ""}`} data-desktop-page={desktopPage} data-user-resized={userResized ? "true" : undefined} style={layoutStyle}>
    <div className="agent-layout-app" inert={open && coversApp} aria-hidden={open && coversApp ? true : undefined}>
      <CareerReviewSurface taskId={open && !coversApp && (!desktopPage || desktopPage === "resume") &&
        tab === "conversation" && conversation === "task" && taskState?.status === "awaiting_review" ? taskState.id : undefined}>
        <AgentPetAtlasSlotContext.Provider value={setAtlasSlot}>{children}</AgentPetAtlasSlotContext.Provider>
      </CareerReviewSurface>
    </div>
    <div ref={resizerRef} className="agent-sidebar-resizer no-print" role="separator" aria-label={t("调节 Agent 面板宽度", "Resize Agent panel")} aria-orientation="vertical" aria-valuemin={AGENT_WIDTH_MIN} aria-valuemax={maxWidth} aria-valuenow={displayedWidth} tabIndex={open && !coversApp ? 0 : -1} hidden={!open || coversApp}
      title={t("拖动调节宽度（按住 Alt 取消吸附），双击或按 Enter 恢复默认", "Drag to resize (hold Alt to disable snap); double-click or press Enter to reset")}
      onDoubleClick={resetSidebarWidth}
      onPointerDown={handleResizePointerDown}
      onPointerMove={handleResizePointerMove}
      onPointerUp={handleResizePointerUp}
      onPointerCancel={handleResizePointerCancel}
      onLostPointerCapture={handleResizeLostPointerCapture}
      onKeyDown={handleResizeKeyDown}>
      <span ref={resizeHudRef} className="agent-sidebar-resize-hud" aria-hidden="true">
        {formatAgentResizeHud(displayedWidth, displayedSnap, typeof window !== "undefined" ? window.innerWidth : 1440)}
      </span>
    </div>
    <aside ref={panel} id={id} className="agent-sidebar no-print" role={coversApp ? "dialog" : undefined} aria-modal={coversApp ? true : undefined} aria-label="BetterMe Agent" aria-hidden={!open} inert={!open} hidden={!mounted} data-state={open ? "open" : "closed"}
      onAnimationEnd={event => { if (event.currentTarget === event.target && !open && event.animationName === "agent-sidebar-exit") { if (closeTimer.current) clearTimeout(closeTimer.current); setMounted(false); } }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) { event.stopPropagation(); hide(); }
        if (coversApp && event.key === "Tab") {
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]')].filter(item => item.tabIndex >= 0 && item.getClientRects().length > 0 && !item.closest("[hidden]"));
          const target = event.shiftKey && document.activeElement === items[0] ? items.at(-1) : !event.shiftKey && document.activeElement === items.at(-1) ? items[0] : undefined;
          if (target) { event.preventDefault(); target.focus(); }
        }
      }}>
      {mounted && (
        <header className="agent-sidebar-header"><div className="agent-sidebar-brand"><strong><Bot size={18} />BetterMe Agent</strong><span className={`agent-sidebar-live-badge${running ? " is-running" : ""}`} aria-hidden="true"><i />{running ? t(`${running} 运行中`, `${running} running`) : t("就绪", "Ready")}</span><small role="status">{running ? t(`${running} 项任务运行中 · 收起不停止`, `${running} running · Hiding keeps tasks active`) : t("同一份记忆，继续当前对话", "Shared memory across your current conversation")}</small></div>
          <div className="agent-sidebar-header-actions"><RunLauncher placement="side"/><CoveLauncher placement="side"/><MemoryNebulaLauncher placement="side"/><button ref={tutorialButton} type="button" className="agent-help-launcher" aria-label={t("打开 Agent 使用指南", "Open Agent guide")} aria-haspopup="dialog" title={t("指南", "Guide")} onClick={openHelp}><CircleHelp size={16} strokeWidth={1.9} /></button><button ref={close} type="button" className="agent-sidebar-collapse-btn" aria-label={t("收起 BetterMe Agent", "Collapse BetterMe Agent")} onClick={hide}><PanelRightClose size={16} strokeWidth={1.9} /></button></div></header>
      )}
      {helpOpen && open && <AgentHelpHome context={guideOrigin.current?.tab ?? tab} onLesson={learn} onClose={closeHelp} />}
      {guide !== null && <AgentWorkflowGuide key={guideKey} step={guide} active={open} storageKey={guideKey} onStep={prepareGuide} onDirectory={() => { setGuide(null); setHelpOpen(true); }} onClose={closeHelp} onAction={(destination, lesson) => { tutorialFocus.current = "coach"; setGuide(null); show(destination === "writing" ? "conversation" : destination, destination === "writing" ? "writing" : undefined); setCoach(lesson); }} />}
      <div className="agent-sidebar-work">
      {coach && <AgentGuideCoach lessonId={coach} active={guide === null && open && (AGENT_LESSONS.find(item => item.id === coach)!.destination === "writing" ? tab === "conversation" && conversation === "writing" : tab === AGENT_LESSONS.find(item => item.id === coach)!.destination)} onBack={() => learn(coach)} onClose={() => setCoach(null)} onNavigate={() => { const destination = AGENT_LESSONS.find(item => item.id === coach)!.destination; show(destination === "writing" ? "conversation" : destination, destination === "writing" ? "writing" : undefined); }} />}
      {mounted && snapshot?.error && tab !== "memory" && !(tab === "conversation" && conversation === "companion") && <button type="button" className="agent-sidebar-storage-warning" onClick={() => setTab("memory")}>{t("本地记录需要处理 · 查看恢复选项", "Local records need attention · View recovery options")}</button>}
      {mounted && (
        <div role="tablist" aria-label={t("BetterMe Agent 视图", "BetterMe Agent views")} className="agent-sidebar-tabs" onKeyDown={event => {
          const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (!offset && event.key !== "Home" && event.key !== "End") return;
          event.preventDefault(); const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (tabs.findIndex(([key]) => key === tab) + offset + tabs.length) % tabs.length;
          setTab(tabs[index]![0]); event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[index]?.focus();
        }}>{tabs.map(([key, label]) => <button type="button" role="tab" key={key} id={`${id}-${key}`} aria-controls={`${id}-${key}-panel`} aria-selected={tab === key} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}>{label}</button>)}</div>
      )}
      <section role="tabpanel" id={`${id}-conversation-panel`} aria-labelledby={`${id}-conversation`} hidden={tab !== "conversation"} className="agent-sidebar-conversation">
        {mounted && (
          <div className="agent-sidebar-context" role="group" aria-label={t("对话上下文", "Conversation context")}><button type="button" aria-pressed={conversation === "writing"} onClick={() => setConversation("writing")}>{t("当前经历", "Current experience")}</button><button type="button" aria-pressed={conversation === "task"} onClick={() => setConversation("task")}>{t("岗位任务", "Job task")}{taskState?.status==="awaiting_review"?" · 待审阅":taskState?.status==="running"?" · 执行中":""}</button><button type="button" aria-pressed={conversation === "companion"} onClick={() => setConversation("companion")}>{t("自由对话", "Free chat")}</button></div>
        )}
        <div hidden={conversation !== "writing"} className="agent-sidebar-conversation-body"><Slot name="writing" /></div>
        <div hidden={conversation !== "companion"} className="agent-sidebar-conversation-body"><Slot name="companion" /></div>
        <div hidden={conversation !== "task"} className="agent-sidebar-conversation-body"><Slot name="task" /></div>
      </section>
      <section role="tabpanel" id={`${id}-memory-panel`} aria-labelledby={`${id}-memory`} hidden={tab !== "memory"} className="agent-sidebar-memory"><Slot name="memory" /></section>
      {mounted && (
        <section role="tabpanel" id={`${id}-settings-panel`} aria-labelledby={`${id}-settings`} hidden={tab !== "settings"} className="agent-sidebar-settings">
          <div className="agent-sidebar-settings-card">
            <div className="agent-sidebar-settings-head">
              <span className="agent-sidebar-settings-icon" aria-hidden="true"><Settings2 size={16} /></span>
              <div>
                <h3>{t("统一设置", "System settings")}</h3>
                <p>{t("模型、工具与授权统一在系统设置管理。当前对话与任务会保持。", "Manage models, tools and permissions in system settings without losing this conversation.")}</p>
              </div>
            </div>
            <ul className="agent-sidebar-settings-pills" aria-hidden="true">
              <li>{t("模型与供应商", "Models & providers")}</li>
              <li>{t("MCP 与工具权限", "MCP & tool scopes")}</li>
              <li>{t("保持当前任务", "Preserves active tasks")}</li>
            </ul>
            <button type="button" className="agent-sidebar-settings-cta" onClick={() => { hide(); openSystemSettings("tools"); }}>{t("打开系统设置", "Open system settings")}</button>
            {preferenceError && <p role="status" className="agent-sidebar-settings-error">{preferenceError}</p>}
          </div>
        </section>
      )}
      </div>
    </aside>
      <FollowingPetLauncher
        atlasSlot={desktopPage === "atlas" && !mainWindowHidden && atlasSlot ? atlasSlot : undefined}
        hideInline={hideLauncher}
        llmConfig={llmConfig}
        onOpenAiConfig={onOpenAiConfig}
        ref={launcher}
        open={open}
        running={running}
        deepThinking={deepThinking}
        hasError={hasError}
        completedCount={completedCount}
        snapshotReady={Boolean(snapshot)}
        controlsId={id}
        onOpen={() => show()}
      />
  </div></PhoneCollectionNoticeProvider>
    {/* Keep telemetry outside the layout's descendant selectors and within the identity gate. */}
    <AgentRunHost config={llmConfig}/>
    {viewportOverlay && <div className="no-print" hidden={open && coversApp} inert={open && coversApp}>{viewportOverlay}</div>}
  </Context.Provider>;
}
