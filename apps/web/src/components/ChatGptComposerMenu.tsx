import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronUp, Cpu, Info, Loader2, Plus, RefreshCw, Settings2, Zap } from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import type { ChatGptModel, ChatGptProfile, ChatGptState } from "@better-me/agent-contracts";
import {
  ChatGPTUsageIndicator,
  ChatGPTRecoveryDialog,
  ContinueWithChatGPTButton,
} from "@siwc/react";
import {
  defaultChatGptClient,
  isChatGptSignInUrl,
  notifyChatGptStateChanged,
  onChatGptStateChanged,
  openChatGptExternalUrl,
  type ChatGptClient,
  type ChatGptSignInOptions,
} from "../services/chatgpt-client";
import { useBetterMeAgent } from "../lib/betterme-agent/react";
import { useAgentRouting } from "../lib/agent-routing";
import { useUiPreferences } from "../lib/ui-preferences";
import { openSystemSettings } from "../lib/settings-navigation";
import "./siwc-theme.css";
import "./chatgpt-composer-menu.css";

/** Minimalist 3-tier brain outline icons matching OpenAI's official composer speed/model menu aesthetic. */
function ModelTierBrainIcon({ tier }: { tier: "instant" | "medium" | "high" }) {
  if (tier === "instant") {
    return (
      <svg className="siwc-tier-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 3.5c-2.6 0-4.5 1.8-4.5 4.2 0 .7.2 1.4.5 2-.5.7-.8 1.5-.8 2.4 0 2.3 1.9 4.4 4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10 3.5c2.6 0 4.5 1.8 4.5 4.2 0 .7-.2 1.4-.5 2 .5.7.8 1.5.8 2.4 0 2.3-1.9 4.4-4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tier === "medium") {
    return (
      <svg className="siwc-tier-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 3.5c-2.6 0-4.5 1.8-4.5 4.2 0 .7.2 1.4.5 2-.5.7-.8 1.5-.8 2.4 0 2.3 1.9 4.4 4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10 3.5c2.6 0 4.5 1.8 4.5 4.2 0 .7-.2 1.4-.5 2 .5.7.8 1.5.8 2.4 0 2.3-1.9 4.4-4.8 4.4V3.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M7.5 8.2c.6.4 1.2.4 1.8 0M12.5 8.2c-.6.4-1.2.4-1.8 0M7.4 12.2c.6-.3 1.2-.2 1.8.2M12.6 12.2c-.6-.3-1.2-.2-1.8.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="siwc-tier-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M10 3.2c-2.7 0-4.7 1.8-4.7 4.2 0 .7.2 1.4.5 2-.6.7-.9 1.6-.9 2.5 0 2.4 2 4.6 5.1 4.6V3.2Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10 3.2c2.7 0 4.7 1.8 4.7 4.2 0 .7-.2 1.4-.5 2 .6.7.9 1.6.9 2.5 0 2.4-2 4.6-5.1 4.6V3.2Z" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7.2 6.8c.7.5 1.5.5 2.1 0M12.8 6.8c-.7.5-1.5.5-2.1 0M6.8 10.1c.9.4 1.8.3 2.5-.2M13.2 10.1c-.9.4-1.8.3-2.5-.2M7.3 13.4c.7-.4 1.5-.3 2 .2M12.7 13.4c-.7-.4-1.5-.3-2 .2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

/** Compact OpenAI blossom mark for the composer trigger pill. */
function ChatGptPillMark() {
  return (
    <svg className="chatgpt-composer-mark" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073ZM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494ZM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646ZM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872Zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667Zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66Zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681Zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
    </svg>
  );
}

function inferModelTier(model: ChatGptModel, index: number, total: number): "instant" | "medium" | "high" {
  const s = `${model.slug} ${model.displayName}`.toLowerCase();
  if (/(mini|nano|instant|flash|fast|lite|spark)/.test(s)) return "instant";
  if (/(pro|high|max|ultra|reasoning|thinking|\bo1\b|\bo3\b|\bo4\b)/.test(s)) return "high";
  if (total === 3) return index === 0 ? "instant" : index === 1 ? "medium" : "high";
  return "medium";
}

function compactModelLabel(model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return "";
  return trimmed.length > 20 ? `${trimmed.slice(0, 19)}…` : trimmed;
}

type ComposerPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number; side: "above" | "below" };

/** Use viewport coordinates instead of an overflow-clipped sidebar ancestor. */
export function composerPopoverPlacement(anchor: Pick<DOMRect, "left" | "right" | "top" | "bottom">, viewport: { width: number; height: number }, preferredWidth: number, align: "left" | "right", sidebar?: Pick<DOMRect, "left" | "right">): ComposerPlacement {
  const margin = 12, gap = 8;
  let leftBound = margin, rightBound = viewport.width - margin;
  if (sidebar) {
    const left = Math.max(leftBound, sidebar.left + margin), right = Math.min(rightBound, sidebar.right - margin);
    if (right - left >= Math.min(280, preferredWidth)) { leftBound = left; rightBound = right; }
  }
  const width = Math.max(0, Math.min(preferredWidth, rightBound - leftBound));
  const proposedLeft = align === "right" ? anchor.right - width : anchor.left;
  const left = Math.max(leftBound, Math.min(proposedLeft, rightBound - width));
  const above = Math.max(0, anchor.top - margin - gap), below = Math.max(0, viewport.height - anchor.bottom - margin - gap);
  return above >= below
    ? { left, width, maxHeight: above, bottom: Math.max(margin, viewport.height - anchor.top + gap), side: "above" }
    : { left, width, maxHeight: below, top: Math.max(margin, anchor.bottom + gap), side: "below" };
}

export interface ChatGptComposerMenuProps {
  llmConfig: LlmConfig;
  disabled?: boolean;
  compact?: boolean;
  align?: "left" | "right";
  client?: ChatGptClient;
  onOpenAiConfig?: () => void;
}

export function ChatGptComposerMenu({
  llmConfig,
  disabled = false,
  compact = false,
  align = "right",
  client = defaultChatGptClient,
  onOpenAiConfig,
}: ChatGptComposerMenuProps) {
  const { agent, snapshot } = useBetterMeAgent();
  const routing = useAgentRouting();
  const { t, locale, theme } = useUiPreferences();
  const isDark = theme === "dark";
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<ComposerPlacement>();
  const [showInfo, setShowInfo] = useState(false);
  const [state, setState] = useState<ChatGptState>();
  const [models, setModels] = useState<ChatGptModel[]>([]);
  const [modelsLoadedFor, setModelsLoadedFor] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [modelError, setModelError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  const [limitDialogOpen, setLimitDialogOpen] = useState(false);

  const alive = useRef(true);
  const lock = useRef(false);
  const ownedAttempt = useRef<string | undefined>(undefined);
  const latestModelByProfile = useRef<Record<string, string>>({});

  const selection = snapshot?.data.selection ?? { kind: "current" as const, profileId: "", model: "" };
  const isRoutingManaged = Boolean(routing?.enabled);
  const isChatGptSelected = !isRoutingManaged && selection.kind === "chatgpt";
  const shouldHydrate = open || isChatGptSelected;

  const activeProfile: ChatGptProfile | undefined =
    state?.profiles.find(item => !item.pending && item.id === (selection.profileId || state.activeProfileId));

  const waiting = Boolean(state?.attempt && ["waiting", "exchanging"].includes(state.attempt.phase));
  const connectedWithSharing = activeProfile?.state === "connected";
  const isLimitIssue = activeProfile?.issue?.kind === "limit";
  const blocked = Boolean(activeProfile?.issue && ["auth", "limit", "eligibility", "permission"].includes(activeProfile.issue.kind));

  // Keep BetterMeAgent chatGptReady synchronized whenever this menu owns active ChatGPT state.
  const ready = isChatGptSelected
    && connectedWithSharing
    && !blocked
    && !loadingModels
    && !modelError
    && !error
    && !waiting
    && !operation
    && Boolean(selection.profileId)
    && activeProfile?.id === selection.profileId
    && models.some(item => item.slug === selection.model);

  useEffect(() => {
    if (!isChatGptSelected || !agent || state === undefined) return;
    if (!connectedWithSharing || blocked || Boolean(error) || Boolean(modelError) || modelsLoadedFor === activeProfile?.id) {
      agent.setChatGptReady(ready);
    }
  }, [agent, activeProfile?.id, blocked, connectedWithSharing, error, isChatGptSelected, modelError, modelsLoadedFor, ready, state]);

  useEffect(() => {
    if (selection.kind === "chatgpt" && selection.profileId && selection.model) {
      latestModelByProfile.current[selection.profileId] = selection.model;
    }
  }, [selection.kind, selection.profileId, selection.model]);

  const refreshState = useCallback(async (signal?: AbortSignal) => {
    const next = await client.state(signal);
    if (signal?.aborted || !alive.current) return next;
    setState(next);
    setError("");
    if (next.attempt && next.attempt.id === ownedAttempt.current && next.attempt.phase === "completed") {
      ownedAttempt.current = undefined;
      setAuthorizationUrl("");
      const completedId = next.attempt.profileId;
      if (completedId && agent) {
        if (routing?.enabled && routing.policy) {
          void routing.update({ ...routing.policy, mode: "legacy" }).catch(() => undefined);
        }
        agent.setSelection({ kind: "chatgpt", profileId: completedId, model: latestModelByProfile.current[completedId] ?? "" });
      }
      notifyChatGptStateChanged();
    }
    return next;
  }, [agent, client, routing]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!shouldHydrate) return;
    const controller = new AbortController();
    void refreshState(controller.signal).catch(err => {
      if (!controller.signal.aborted && alive.current) {
        setError(err instanceof Error ? err.message : t("无法读取 ChatGPT 授权状态。", "Could not load ChatGPT connection status."));
      }
    });
    const onExternalUpdate = () => {
      void refreshState(controller.signal).catch(() => undefined);
    };
    const unsubscribe = onChatGptStateChanged(onExternalUpdate);
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [shouldHydrate, refreshState, t]);

  const activeProfileId = activeProfile?.id;
  const activeProfileState = activeProfile?.state;
  useEffect(() => {
    if (!shouldHydrate) return;
    const controller = new AbortController();
    setModels([]);
    setModelError("");
    if (!activeProfileId || activeProfileState !== "connected") {
      setLoadingModels(false);
      setModelsLoadedFor("");
      return () => controller.abort();
    }
    setLoadingModels(true);
    const targetId = activeProfileId;
    void client.models(targetId, controller.signal)
      .then(next => {
        if (!controller.signal.aborted && alive.current) setModels(next);
      })
      .catch(err => {
        if (!controller.signal.aborted && alive.current) {
          setModelError(err instanceof Error ? err.message : t("模型目录暂不可读。", "Could not load models."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && alive.current) {
          setLoadingModels(false);
          setModelsLoadedFor(targetId);
        }
      });
    return () => controller.abort();
  }, [shouldHydrate, client, activeProfileId, activeProfileState, refreshTick, t]);

  useEffect(() => {
    if (!waiting) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void refreshState(controller.signal).catch(() => undefined);
    }, 1500);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [waiting, refreshState]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const sidebar = trigger.closest<HTMLElement>(".agent-sidebar");
    const place = () => {
      const next = composerPopoverPlacement(trigger.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, compact ? 332 : 344, align, sidebar?.getBoundingClientRect());
      setPlacement(previous => previous && Object.keys(next).every(key => next[key as keyof ComposerPlacement] === previous[key as keyof ComposerPlacement]) && previous.side === next.side ? previous : next);
    };
    place();
    const observer = typeof window.ResizeObserver === "function" ? new window.ResizeObserver(place) : undefined;
    observer?.observe(trigger);
    if (sidebar) observer?.observe(sidebar);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { observer?.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, align, compact]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node) && !popoverRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setShowInfo(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        setShowInfo(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const busy = disabled || Boolean(operation);

  async function runAction(name: string, action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setOperation(name);
    setError("");
    try { await action(); }
    catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : t("操作尚未完成，请刷新状态。", "Action did not complete. Please refresh."));
    } finally {
      lock.current = false;
      if (alive.current) setOperation("");
    }
  }

  function startSignIn(options?: ChatGptSignInOptions) {
    if (disabled || lock.current || state?.authorizationUnavailableReason) return;
    const isElectron = Boolean(typeof window !== "undefined" && window.desktopApi?.openExternal);
    const popup = !isElectron ? window.open("about:blank", "_blank") : null;
    void runAction("sign-in", async () => {
      try {
        const result = await client.signIn(options);
        const url = new URL(result.authorizationUrl);
        if (!isChatGptSignInUrl(url)) {
          throw new Error(t("授权地址未通过官方来源校验，未打开。", "Authorization URL failed official origin check."));
        }
        ownedAttempt.current = result.attemptId;
        if (alive.current) setAuthorizationUrl(url.href);
        if (isElectron) {
          await openChatGptExternalUrl(url.href);
        } else if (popup && !popup.closed) {
          popup.location.href = url.href;
          try { popup.opener = null; } catch { /* cross-origin already detached */ }
        } else {
          window.open(url.href, "_blank", "noopener,noreferrer");
        }
        await refreshState();
        notifyChatGptStateChanged();
      } catch (err) {
        popup?.close();
        throw err;
      }
    });
  }

  function switchToLegacyMode(kind: "current" | "chatgpt", profileId = "", model = "") {
    if (!agent) return;
    if (routing?.enabled && routing.policy) {
      void routing.update({ ...routing.policy, mode: "legacy" })
        .then(() => agent.setSelection({ kind, profileId, model }))
        .catch(err => setError(err instanceof Error ? err.message : t("切换来源失败。", "Could not switch source.")));
      return;
    }
    agent.setSelection({ kind, profileId, model });
  }

  function handleSelectChatGptModel(slug: string) {
    if (!activeProfile || busy) return;
    latestModelByProfile.current[activeProfile.id] = slug;
    switchToLegacyMode("chatgpt", activeProfile.id, slug);
    setOpen(false);
  }

  function handleToggleChatGptPlan() {
    if (busy || !agent) return;
    if (isChatGptSelected) {
      switchToLegacyMode("current");
      return;
    }
    if (!activeProfile || activeProfile.state !== "connected") {
      if (activeProfile && activeProfile.state === "plan-disabled") {
        startSignIn({ profileId: activeProfile.id, reconsent: true });
      } else if (activeProfile && (activeProfile.state === "reauth-required" || activeProfile.state === "signed-out")) {
        startSignIn({ profileId: activeProfile.id });
      } else {
        startSignIn();
      }
      return;
    }
    const remembered = latestModelByProfile.current[activeProfile.id];
    const validRemembered = remembered && models.some(item => item.slug === remembered) ? remembered : "";
    switchToLegacyMode("chatgpt", activeProfile.id, validRemembered);
  }

  function handleSelectProfile(nextProfileId: string) {
    if (!nextProfileId || busy) return;
    void runAction("select-profile", async () => {
      const next = await client.selectProfile(nextProfileId);
      if (!alive.current) return;
      setState(next);
      setModels([]);
      if (isChatGptSelected) {
        switchToLegacyMode("chatgpt", nextProfileId, latestModelByProfile.current[nextProfileId] ?? "");
      }
      notifyChatGptStateChanged();
    });
  }

  function handleManageUsage() {
    void openChatGptExternalUrl(state?.usageUrl ?? "https://chatgpt.com/settings/usage");
  }

  const selectedModelDisplay = models.find(item => item.slug === selection.model)?.displayName ?? selection.model;
  const triggerLabel = isRoutingManaged
    ? compactModelLabel(routing?.policy?.preferred || t("统一底座", "Unified"))
    : isChatGptSelected
      ? compactModelLabel(selectedModelDisplay || (waiting ? t("连接中…", "Connecting…") : t("选择 ChatGPT 模型", "Select model")))
      : compactModelLabel(llmConfig.model || t("模型", "Model"));

  const savedProfiles = state?.profiles.filter(item => !item.pending) ?? [];
  const hasAttention = isChatGptSelected && (!connectedWithSharing || isLimitIssue || !selection.model);

  return (
    <div className={`chatgpt-composer-menu ${compact ? "is-compact" : ""} ${open ? "is-open" : ""}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`chatgpt-composer-trigger ${isChatGptSelected ? "is-chatgpt" : ""} ${hasAttention ? "needs-attention" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen(current => !current)}
        title={isChatGptSelected
          ? t(`当前使用 ChatGPT 套餐：${selectedModelDisplay || "待选模型"}`, `Using ChatGPT plan: ${selectedModelDisplay || "choose model"}`)
          : t(`当前模型：${llmConfig.model || "未配置"}（点击切换或登录 ChatGPT）`, `Current model: ${llmConfig.model || "not set"} (click to switch or Sign in with ChatGPT)`)}
      >
        {isChatGptSelected ? <ChatGptPillMark /> : <Cpu size={13} className="chatgpt-composer-cpu-icon" aria-hidden="true" />}
        <span className="chatgpt-composer-trigger-label">{triggerLabel}</span>
        {waiting && <Loader2 size={12} className="is-spinning" aria-hidden="true" />}
        <ChevronUp size={13} className={`chatgpt-composer-chevron ${open ? "is-open" : ""}`} aria-hidden="true" />
      </button>

      {open && placement && createPortal(
        <div
          ref={popoverRef}
          id={menuId}
          role="dialog"
          aria-label={t("模型与 ChatGPT 套餐选择", "Model & ChatGPT plan selector")}
          className={`chatgpt-composer-popover align-${align} ${placement.side === "below" ? "opens-below" : "opens-above"}`}
          style={{ left: placement.left, width: placement.width, maxHeight: placement.maxHeight, top: placement.top, bottom: placement.bottom }}
        >
          {/* Section 1: Header (mirrors official "Model speed (i)" header) */}
          <div className="chatgpt-composer-popover-header">
            <div className="chatgpt-composer-popover-title">
              <span>{connectedWithSharing ? t("ChatGPT 模型", "ChatGPT models") : t("Agent 模型", "Agent model")}</span>
              <button
                type="button"
                className="chatgpt-composer-info-btn"
                aria-label={t("了解 ChatGPT 套餐使用说明", "About ChatGPT plan usage")}
                aria-expanded={showInfo}
                onClick={() => setShowInfo(v => !v)}
              >
                <Info size={13} />
              </button>
            </div>
            <div className="chatgpt-composer-popover-header-actions">
              {connectedWithSharing && (
                <button
                  type="button"
                  className="chatgpt-composer-icon-action"
                  disabled={busy || loadingModels}
                  aria-label={t("刷新 ChatGPT 模型列表", "Refresh ChatGPT models")}
                  title={t("刷新模型列表", "Refresh models")}
                  onClick={() => void runAction("refresh", async () => { await refreshState(); setRefreshTick(c => c + 1); })}
                >
                  <RefreshCw size={13} className={loadingModels ? "is-spinning" : ""} />
                </button>
              )}
              <button
                type="button"
                className="chatgpt-composer-icon-action"
                aria-label={t("打开完整模型与授权设置", "Open full model and connection settings")}
                title={t("更多设置", "More settings")}
                onClick={() => {
                  setOpen(false);
                  if (onOpenAiConfig && !isChatGptSelected) onOpenAiConfig();
                  else openSystemSettings("tools");
                }}
              >
                <Settings2 size={13} />
              </button>
            </div>
          </div>

          {showInfo && (
            <p className="chatgpt-composer-info-note" role="note">
              {t(
                "连接后使用你已授权的 ChatGPT 套餐额度运行 Agent，不读取网页聊天记录，也不会在额度不足或失败时静默切换到付费 API Key。",
                "Uses your authorized ChatGPT plan allowance to power Agent tasks. Your ChatGPT chats are never imported and BetterMe never falls back to a paid API key.",
              )}
            </p>
          )}

          {savedProfiles.length > 0 && (
            <div className="chatgpt-composer-account-row">
              <select
                aria-label={t("切换已连接的 ChatGPT 账号", "Switch connected ChatGPT account")}
                value={activeProfile?.id ?? ""}
                disabled={busy || waiting}
                onChange={event => handleSelectProfile(event.target.value)}
              >
                <option value="" disabled>{t("请选择账号", "Choose an account")}</option>
                {savedProfiles.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.label}{item.state !== "connected" ? t(" · 需授权", " · reconnect") : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="chatgpt-composer-add-account"
                disabled={busy || waiting}
                title={t("添加另一个 ChatGPT 账号", "Add another ChatGPT account")}
                onClick={() => startSignIn({ newProfile: true })}
              >
                <Plus size={13} />
              </button>
            </div>
          )}

          {/* Section 2: Model list (mirrors official Instant / Medium / High selectable list) */}
          <div className="chatgpt-composer-options" role="listbox" aria-label={t("可用模型列表", "Available models")}>
            {connectedWithSharing ? (
              loadingModels ? (
                <div className="chatgpt-composer-loading" role="status">
                  <Loader2 size={14} className="is-spinning" />
                  <span>{t("正在读取账号可用模型…", "Loading available models…")}</span>
                </div>
              ) : models.length > 0 ? (
                models.map((item, idx) => {
                  const selected = isChatGptSelected && selection.profileId === activeProfile.id && selection.model === item.slug;
                  const tier = inferModelTier(item, idx, models.length);
                  return (
                    <button
                      key={item.slug}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      disabled={busy}
                      className={`chatgpt-composer-option ${selected ? "is-selected" : ""}`}
                      onClick={() => handleSelectChatGptModel(item.slug)}
                    >
                      <span className="chatgpt-composer-option-main">
                        <ModelTierBrainIcon tier={tier} />
                        <span className="chatgpt-composer-option-label">{item.displayName}</span>
                      </span>
                      {selected && <Check size={15} strokeWidth={2.2} className="chatgpt-composer-option-check" aria-hidden="true" />}
                    </button>
                  );
                })
              ) : (
                <p className="chatgpt-composer-empty" role="status">
                  {modelError || t("该账号暂未返回可用模型，请点击右上角刷新。", "No models returned for this account yet. Try refreshing.")}
                </p>
              )
            ) : (
              <>
                <button
                  type="button"
                  role="option"
                  aria-selected={!isChatGptSelected && !isRoutingManaged}
                  disabled={busy}
                  className={`chatgpt-composer-option ${!isChatGptSelected && !isRoutingManaged ? "is-selected" : ""}`}
                  onClick={() => { switchToLegacyMode("current"); setOpen(false); }}
                >
                  <span className="chatgpt-composer-option-main">
                    <ModelTierBrainIcon tier="medium" />
                    <span className="chatgpt-composer-option-label">
                      {llmConfig.model || t("当前配置模型", "Configured model")}
                    </span>
                  </span>
                  {!isChatGptSelected && !isRoutingManaged && (
                    <Check size={15} strokeWidth={2.2} className="chatgpt-composer-option-check" aria-hidden="true" />
                  )}
                </button>

                <div className="chatgpt-composer-signin-box">
                  <ContinueWithChatGPTButton
                    data-oai-siwc-composer-button=""
                    locale={locale}
                    appearance={isDark ? "white" : "black"}
                    label="continue"
                    loading={waiting || operation === "sign-in"}
                    disabled={busy || waiting || Boolean(state?.authorizationUnavailableReason)}
                    onClick={() => {
                      if (activeProfile?.state === "plan-disabled") startSignIn({ profileId: activeProfile.id, reconsent: true });
                      else if (activeProfile?.state === "reauth-required" || activeProfile?.state === "signed-out") startSignIn({ profileId: activeProfile.id });
                      else startSignIn({ newProfile: true });
                    }}
                  />
                  {activeProfile?.state === "plan-disabled" && (
                    <p className="chatgpt-composer-subhint">{t("账号已登录，但尚未开启套餐共享；点击上方按钮授权。", "Signed in with usage sharing off. Click above to enable.")}</p>
                  )}
                  {activeProfile?.state === "reauth-required" && (
                    <p className="chatgpt-composer-subhint">{t("授权已过期，重新登录后即可恢复使用。", "Connection expired. Reconnect to resume.")}</p>
                  )}
                  {waiting && (
                    <div className="chatgpt-composer-waiting-actions">
                      {authorizationUrl && (
                        <button type="button" className="chatgpt-composer-link-btn" onClick={() => void openChatGptExternalUrl(authorizationUrl)}>
                          {t("重新打开浏览器授权页", "Reopen sign-in page")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="chatgpt-composer-link-btn"
                        disabled={busy}
                        onClick={() => void runAction("cancel", async () => {
                          if (state?.attempt?.id) await client.cancelSignIn(state.attempt.id);
                          setAuthorizationUrl("");
                          await refreshState();
                          notifyChatGptStateChanged();
                        })}
                      >
                        {t("取消授权", "Cancel")}
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {state?.authorizationUnavailableReason && (
            <p className="chatgpt-composer-alert" role="alert">{state.authorizationUnavailableReason}</p>
          )}
          {(error || state?.attempt?.issue?.message || (activeProfile?.issue && !isLimitIssue ? activeProfile.issue.message : "")) && (
            <p className="chatgpt-composer-alert" role="alert">
              {error || state?.attempt?.issue?.message || activeProfile?.issue?.message}
            </p>
          )}

          {/* Section 3: Divider + Plan Toggle Row (mirrors official "⚡ Fast · Uses your plan faster [toggle]") */}
          <div className="chatgpt-composer-divider" />
          <div className="chatgpt-composer-toggle-row">
            <div className="chatgpt-composer-toggle-copy">
              <Zap size={16} strokeWidth={1.8} className="chatgpt-composer-zap" aria-hidden="true" />
              <strong>{t("ChatGPT 套餐", "ChatGPT plan")}</strong>
              <span>
                {isChatGptSelected
                  ? t("使用订阅额度", "Uses plan")
                  : t("免 API Key", "No API key")}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isChatGptSelected}
              aria-label={t("使用 ChatGPT 套餐", "Use ChatGPT plan")}
              className={`chatgpt-composer-switch ${isChatGptSelected ? "is-on" : ""}`}
              disabled={busy || waiting || !agent || Boolean(state?.authorizationUnavailableReason)}
              onClick={handleToggleChatGptPlan}
            >
              <span className="chatgpt-composer-switch-thumb" />
            </button>
          </div>

          {/* Section 4: Official @siwc/react Usage Indicator Banner (matches "#e5f3ff Using ChatGPT plan [Manage usage ↗]") */}
          {activeProfile && (connectedWithSharing || activeProfile.state === "plan-disabled") && (
            <div className="chatgpt-composer-usage-banner">
              <ChatGPTUsageIndicator
                locale={locale}
                source={connectedWithSharing ? "plan" : "unknown"}
                limitReached={isLimitIssue}
                limitWindow="unknown"
                onManageUsage={handleManageUsage}
              />
              {isLimitIssue && (
                <div className="chatgpt-composer-limit-actions">
                  <button
                    type="button"
                    className="chatgpt-composer-link-btn"
                    onClick={() => setLimitDialogOpen(true)}
                  >
                    {t("查看额度说明", "View details")}
                  </button>
                  <button
                    type="button"
                    className="chatgpt-composer-link-btn"
                    disabled={busy}
                    onClick={() => void runAction("retry", async () => {
                      await client.retry(activeProfile.id);
                      await refreshState();
                      setRefreshTick(c => c + 1);
                      notifyChatGptStateChanged();
                    })}
                  >
                    {t("我已检查，允许重试", "Allow manual retry")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>, document.body
      )}

      {isLimitIssue && activeProfile && (
        <ChatGPTRecoveryDialog
          open={limitDialogOpen}
          kind="usage_limit"
          locale={locale}
          appName="BetterMe"
          limitWindow="unknown"
          primaryActionLabel={t("管理用量", "Manage usage")}
          onPrimaryAction={() => { handleManageUsage(); setLimitDialogOpen(false); }}
          secondaryActionLabel={t("我已检查，允许下次重试", "I checked usage — allow retry")}
          onSecondaryAction={() => {
            void runAction("retry", async () => {
              await client.retry(activeProfile.id);
              await refreshState();
              setRefreshTick(c => c + 1);
              notifyChatGptStateChanged();
            });
            setLimitDialogOpen(false);
          }}
          onDismiss={() => setLimitDialogOpen(false)}
        />
      )}
    </div>
  );
}
