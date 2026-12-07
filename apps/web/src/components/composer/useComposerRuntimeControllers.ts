import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChatGptModel,
  ChatGptProfile,
  ChatGptState,
} from "@better-me/agent-contracts";
import {
  isChatGptSignInUrl,
  notifyChatGptStateChanged,
  onChatGptStateChanged,
  openChatGptExternalUrl,
  type ChatGptClient,
  type ChatGptSignInOptions,
} from "../../services/chatgpt-client";
import type { AntigravityAcpClient } from "../../services/acp-client";
import type { NativeAccountsClient } from "../../services/native-accounts-client";
import type { AgentState } from "../../lib/betterme-agent/storage";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { useAgentRouting } from "../../lib/agent-routing";
import { resolveNativeSelectionSlot } from "../../lib/agent-task-runtime";
import { DEFAULT_EMPTY_SELECTION } from "./composerPlacementAndHelpers";
import { useNativeAndAcpControllers } from "./useNativeAndAcpControllers";

export interface UseComposerRuntimeControllersParams {
  open: boolean;
  disabled: boolean;
  client: ChatGptClient;
  acpClient: AntigravityAcpClient;
  nativeAccountsClient: NativeAccountsClient;
  t: (zh: string, en: string) => string;
  onClosePopover: () => void;
}

export function useComposerRuntimeControllers({
  open,
  disabled,
  client,
  acpClient,
  nativeAccountsClient,
  t,
  onClosePopover,
}: UseComposerRuntimeControllersParams) {
  const { agent, snapshot } = useBetterMeAgent();
  const routing = useAgentRouting();

  const [state, setState] = useState<ChatGptState>();
  const [models, setModels] = useState<ChatGptModel[]>([]);
  const [modelsLoadedFor, setModelsLoadedFor] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [nativeError, setNativeError] = useState("");
  const [modelError, setModelError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [authorizationUrl, setAuthorizationUrl] = useState("");

  const alive = useRef(true);
  const lock = useRef(false);
  const ownedAttempt = useRef<string | undefined>(undefined);
  const latestModelByProfile = useRef<Record<string, string>>({});

  const selection: AgentState["selection"] = snapshot?.data.selection ?? DEFAULT_EMPTY_SELECTION;
  const isRoutingManaged = Boolean(routing?.enabled);
  const isChatGptSelected = !isRoutingManaged && selection.kind === "chatgpt";
  const isAntigravitySelected = !isRoutingManaged && selection.kind === "antigravity";
  const isNativeSelected = !isRoutingManaged && selection.kind === "native";
  const resolvedNativeSelection = useMemo(
    () => (isNativeSelected ? resolveNativeSelectionSlot(selection) : undefined),
    [isNativeSelected, selection],
  );

  const shouldHydrateChatGpt = open || isChatGptSelected;
  const activeProfile: ChatGptProfile | undefined =
    state?.profiles.find(item => !item.pending && item.id === (selection.profileId || state.activeProfileId));

  const waiting = Boolean(state?.attempt && ["waiting", "exchanging"].includes(state.attempt.phase));
  const connectedWithSharing = activeProfile?.state === "connected";
  const isLimitIssue = activeProfile?.issue?.kind === "limit";
  const blocked = Boolean(activeProfile?.issue && ["auth", "limit", "eligibility", "permission"].includes(activeProfile.issue.kind));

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
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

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

  const runAction = useCallback(async (name: string, action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setOperation(name);
    setError("");
    setNativeError("");
    try { await action(); }
    catch (err) {
      if (alive.current) {
        const msg = err instanceof Error ? err.message : t("操作尚未完成，请刷新状态。", "Action did not complete. Please refresh.");
        setError(msg);
        setNativeError(msg);
      }
    } finally {
      lock.current = false;
      if (alive.current) setOperation("");
    }
  }, [t]);

  const applySelectionWithLegacyGuard = useCallback((nextSelection: AgentState["selection"]) => {
    if (!agent) return;
    if (routing?.enabled && routing.policy) {
      void routing.update({ ...routing.policy, mode: "legacy" })
        .then(() => agent.setSelection(nextSelection))
        .catch(err => setError(err instanceof Error ? err.message : t("切换来源失败。", "Could not switch source.")));
      return;
    }
    agent.setSelection(nextSelection);
  }, [agent, routing, t]);

  const switchToLegacyMode = useCallback((kind: "current" | "chatgpt", profileId = "", model = "") => {
    applySelectionWithLegacyGuard({ kind, profileId, model });
  }, [applySelectionWithLegacyGuard]);

  const nativeAndAcp = useNativeAndAcpControllers({
    open,
    alive,
    agent,
    selection,
    isAntigravitySelected,
    isNativeSelected,
    resolvedNativeSelection,
    acpClient,
    nativeAccountsClient,
    applySelectionWithLegacyGuard,
    runAction,
    setNativeError,
  });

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
    if (!shouldHydrateChatGpt) return;
    const controller = new AbortController();
    void refreshState(controller.signal).catch(err => {
      if (!controller.signal.aborted && alive.current) {
        setError(err instanceof Error ? err.message : t("无法读取 ChatGPT 授权状态。", "Could not load ChatGPT connection status."));
      }
    });
    const unsubscribe = onChatGptStateChanged(() => void refreshState(controller.signal).catch(() => undefined));
    return () => { controller.abort(); unsubscribe(); };
  }, [shouldHydrateChatGpt, refreshState, t]);

  const activeProfileId = activeProfile?.id;
  const activeProfileState = activeProfile?.state;
  useEffect(() => {
    if (!shouldHydrateChatGpt) return;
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
      .then(next => { if (!controller.signal.aborted && alive.current) setModels(next); })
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
  }, [shouldHydrateChatGpt, client, activeProfileId, activeProfileState, refreshTick, t]);

  useEffect(() => {
    if (!waiting) return;
    let pollBusy = false;
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (pollBusy) return;
      pollBusy = true;
      void refreshState(controller.signal)
        .catch(() => undefined)
        .finally(() => { pollBusy = false; });
    }, 1500);
    return () => { clearInterval(timer); controller.abort(); };
  }, [waiting, refreshState]);

  const busy = disabled || Boolean(operation);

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
        if (isElectron) await openChatGptExternalUrl(url.href);
        else if (popup && !popup.closed) {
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

  function handleSelectChatGptModel(slug: string) {
    if (!activeProfile || busy) return;
    latestModelByProfile.current[activeProfile.id] = slug;
    switchToLegacyMode("chatgpt", activeProfile.id, slug);
    onClosePopover();
  }

  function handleToggleChatGptPlan() {
    if (busy || !agent) return;
    if (isChatGptSelected) {
      switchToLegacyMode("current");
      return;
    }
    if (!activeProfile || activeProfile.state !== "connected") {
      if (activeProfile?.state === "plan-disabled") startSignIn({ profileId: activeProfile.id, reconsent: true });
      else if (activeProfile && (activeProfile.state === "reauth-required" || activeProfile.state === "signed-out")) {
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

  function handleRemoveProfile(profileId: string) {
    void runAction("remove-profile", async () => {
      const removed = await client.removeProfile(profileId);
      if (!alive.current) return;
      setState(removed.state);
      if (isChatGptSelected && selection.profileId === profileId) {
        const fallback = removed.state.profiles.find(p => !p.pending);
        if (fallback) switchToLegacyMode("chatgpt", fallback.id, latestModelByProfile.current[fallback.id] ?? "");
        else switchToLegacyMode("current");
      }
      notifyChatGptStateChanged();
    });
  }

  function handleRetryLimit() {
    if (!activeProfile) return;
    void runAction("retry", async () => {
      await client.retry(activeProfile.id);
      await refreshState();
      setRefreshTick(c => c + 1);
      notifyChatGptStateChanged();
    });
  }

  function handleCancelSignIn() {
    void runAction("cancel", async () => {
      if (state?.attempt?.id) await client.cancelSignIn(state.attempt.id);
      setAuthorizationUrl("");
      await refreshState();
      notifyChatGptStateChanged();
    });
  }

  return {
    agent,
    routing,
    selection,
    isRoutingManaged,
    isChatGptSelected,
    isAntigravitySelected,
    isNativeSelected,
    resolvedNativeSelection,
    state,
    models,
    loadingModels,
    operation,
    error,
    nativeError,
    modelError,
    authorizationUrl,
    activeProfile,
    waiting,
    connectedWithSharing,
    isLimitIssue,
    busy,
    runAction,
    refreshState,
    setRefreshTick,
    startSignIn,
    switchToLegacyMode,
    handleSelectChatGptModel,
    handleToggleChatGptPlan,
    handleSelectProfile,
    handleRemoveProfile,
    handleRetryLimit,
    handleCancelSignIn,
    ...nativeAndAcp,
  };
}
