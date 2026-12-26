import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AntigravityEffortLevel,
  ChatGptModel,
  ChatGptProfile,
  ChatGptState,
  LocalFreeModelDescriptor,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import { persistAndBroadcastLlmConfig } from "../../lib/llm-config";
import { fetchLocalFreeModels } from "../../services/local-models-client";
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
import type { NativeLocalSelection } from "../../lib/betterme-agent/kernel";
import type { AgentState } from "../../lib/betterme-agent/storage";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { useAgentRouting } from "../../lib/agent-routing";
import { resolveNativeSelectionSlot } from "../../lib/agent-task-runtime";
import { DEFAULT_EMPTY_SELECTION } from "./composerPlacementAndHelpers";
import {
  clampEffortForDescriptor,
  supportedChatGptDirectEfforts,
} from "./modelPickerTypesAndHelpers";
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
  const [localFreeModels, setLocalFreeModels] = useState<LocalFreeModelDescriptor[]>([]);
  const [localFreeLoading, setLocalFreeLoading] = useState(false);
  const [selectionError, setSelectionError] = useState("");
  const [stagedChatGptEffort, setStagedChatGptEffort] = useState<AntigravityEffortLevel>("medium");
  const pendingSelectionRef = useRef<AgentState["selection"] | null>(null);

  const alive = useRef(true);
  const lock = useRef(false);
  const ownedAttempt = useRef<string | undefined>(undefined);
  const lastSignInOptionsRef = useRef<ChatGptSignInOptions | undefined>(undefined);
  const latestModelByProfile = useRef<Record<string, string>>({});

  const selection: AgentState["selection"] = snapshot?.data.selection ?? DEFAULT_EMPTY_SELECTION;
  const agentStorageBlocked = Boolean(snapshot?.storageIssue || (snapshot?.ready && snapshot.error));
  const nativeLocalSelection=snapshot?.nativeLocalSelection;
  const isRoutingManaged = Boolean(routing?.enabled&&!nativeLocalSelection);
  const isChatGptSelected = !nativeLocalSelection && !isRoutingManaged && selection.kind === "chatgpt";
  const isAntigravitySelected = !nativeLocalSelection && !isRoutingManaged && selection.kind === "antigravity";
  const isNativeSelected = !nativeLocalSelection && !isRoutingManaged && selection.kind === "native";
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
  const busy = disabled || Boolean(operation);

  const ready = isChatGptSelected
    && connectedWithSharing
    && !blocked
    && !loadingModels
    && !modelError
    && !error
    && !waiting
    && Boolean(selection.profileId)
    && activeProfile?.id === selection.profileId
    && modelsLoadedFor === selection.profileId
    && models.some(item => item.slug === selection.model);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!open || !agentStorageBlocked) {
      setSelectionError("");
    }
  }, [open, agentStorageBlocked]);

  useEffect(() => {
    if (!isChatGptSelected || !agent || state === undefined) return;
    if (!connectedWithSharing || blocked || Boolean(error) || Boolean(modelError) || modelsLoadedFor === activeProfile?.id) {
      agent.setChatGptReady(ready);
    }
  }, [agent, activeProfile?.id, blocked, connectedWithSharing, error, isChatGptSelected, modelError, modelsLoadedFor, ready, selection.model, state]);

  useEffect(() => {
    if (selection.kind === "chatgpt") {
      if (selection.profileId && selection.model) {
        latestModelByProfile.current[selection.profileId] = selection.model;
      }
      if (selection.effort) {
        setStagedChatGptEffort(selection.effort);
      }
    }
  }, [selection.kind, selection.profileId, selection.model, selection.effort]);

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

  const commitToAgent = useCallback((sel: AgentState["selection"]): boolean => {
    if (!agent) {
      setSelectionError(t("当前面板尚未连接 Agent 状态，暂时无法切换模型。", "Agent controller unavailable; cannot switch models."));
      return false;
    }
    if (!snapshot?.ready) {
      pendingSelectionRef.current = sel;
      void agent.ready.then(() => {
        if (!alive.current) return;
        try {
          agent.setSelection(sel);
          pendingSelectionRef.current = null;
          setSelectionError("");
        } catch (err) {
          setSelectionError(
            err instanceof Error
              ? err.message
              : t("切换模型失败，请同步最新状态后重试。", "Failed to switch model; reload sync and retry."),
          );
        }
      });
      return true;
    }
    try {
      agent.setSelection(sel);
      pendingSelectionRef.current = null;
      setSelectionError("");
      return true;
    } catch (err) {
      pendingSelectionRef.current = sel;
      setSelectionError(
        err instanceof Error
          ? err.message
          : t("切换模型失败，请同步最新状态后重试。", "Failed to switch model; reload sync and retry."),
      );
      return false;
    }
  }, [agent, snapshot?.ready, t]);

  const applySelectionWithLegacyGuard = useCallback((nextSelection: AgentState["selection"]): boolean => {
    if (!agent) {
      setSelectionError(t("当前面板尚未连接 Agent 状态，暂时无法切换模型。", "Agent controller unavailable; cannot switch models."));
      return false;
    }
    if (routing?.enabled && routing.policy) {
      void routing.update({ ...routing.policy, mode: "legacy" })
        .then(() => {
          commitToAgent(nextSelection);
        })
        .catch(err => {
          pendingSelectionRef.current = nextSelection;
          const msg = err instanceof Error ? err.message : t("切换来源失败。", "Could not switch source.");
          setError(msg);
          setSelectionError(msg);
        });
      return true;
    }
    return commitToAgent(nextSelection);
  }, [agent, commitToAgent, routing, t]);

  const switchToLegacyMode = useCallback((
    kind: "current" | "chatgpt",
    profileId = "",
    model = "",
    effort?: AntigravityEffortLevel,
  ) => {
    return applySelectionWithLegacyGuard({
      kind,
      profileId,
      model,
      ...(kind === "chatgpt" && effort ? { effort } : {}),
    });
  }, [applySelectionWithLegacyGuard]);

  const handleReloadAndRetrySelection = useCallback(async () => {
    if (!agent) return;
    await runAction("reload-agent-selection", async () => {
      await agent.reload();
      if (!alive.current) return;
      setSelectionError("");
      const pending = pendingSelectionRef.current;
      pendingSelectionRef.current = null;
      if (pending) {
        agent.setSelection(pending);
      }
    });
  }, [agent, runAction]);

  const catalogRequest = useRef<{
    controller: AbortController;
    result: Promise<LocalFreeModelDescriptor[] | undefined>;
    pending: boolean;
  } | undefined>(undefined);
  const refreshLocalFreeModels = useCallback((forceRefresh = false) => {
    if (!forceRefresh && catalogRequest.current) return catalogRequest.current.result;
    catalogRequest.current?.controller.abort();
    const controller = new AbortController();
    setLocalFreeLoading(true);
    const result = fetchLocalFreeModels({ forceRefresh, signal: controller.signal }).then(models => {
      if (controller.signal.aborted || !alive.current) return undefined;
      setLocalFreeModels(models);
      setLocalFreeLoading(false);
      if (catalogRequest.current?.controller === controller) catalogRequest.current.pending = false;
      return models;
    });
    catalogRequest.current = { controller, result, pending: true };
    return result;
  }, []);
  const cancelPendingLocalModels = useCallback(() => {
    if (catalogRequest.current?.pending) {
      catalogRequest.current.controller.abort();
      catalogRequest.current = undefined;
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    return () => {
      catalogRequest.current?.controller.abort();
      catalogRequest.current = undefined;
    };
  }, [open]);

  const handleSelectLocalFreeModel = useCallback(
    (item: LocalFreeModelDescriptor, currentLlmConfig: LlmConfig) => {
      if (busy) return;
      if (item.source === "opencode-free") {
        const applied = applySelectionWithLegacyGuard({
          kind: "native",
          providerId: "opencode",
          profileId: "",
          model: item.id,
        });
        if (applied) onClosePopover();
        return;
      }
      const switched = switchToLegacyMode("current");
      if (!switched) return;
      persistAndBroadcastLlmConfig({
        ...currentLlmConfig,
        provider: item.source === "ollama" ? "ollama" : "openai-compatible",
        baseUrl: item.baseUrl || "http://127.0.0.1:11434/v1",
        apiKey: "",
        model: item.id,
      });
      onClosePopover();
    },
    [applySelectionWithLegacyGuard, busy, onClosePopover, switchToLegacyMode],
  );

  const handleSelectNativeLocal=useCallback((next:NativeLocalSelection)=>{
    if(!agent)throw new Error(t("Agent 状态未就绪。","Agent state is not ready."));
    agent.setNativeLocalSelection(next);
    onClosePopover();
  },[agent,onClosePopover,t]);
  const handleStopNativeLocal=useCallback((id:string)=>agent?.closeNativeLocalSelection(id),[agent]);
  const clearNativeLocalSelection=useCallback(()=>agent?.clearNativeLocalSelection(),[agent]);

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
        const current = agent.getSnapshot().data.selection;
        if (current.kind !== "chatgpt" || current.profileId !== completedId) {
          agent.setSelection({ kind: "chatgpt", profileId: completedId, model: latestModelByProfile.current[completedId] ?? "" });
        }
        setRefreshTick(tick => tick + 1);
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
      .then(next => {
        if (controller.signal.aborted || !alive.current) return;
        setModels(next);
        if (activeProfile?.issue?.kind === "auth") void refreshState(controller.signal).catch(() => undefined);
      })
      .catch(err => {
        if (!controller.signal.aborted && alive.current) {
          setModelError(err instanceof Error ? err.message : t("模型目录暂不可读。", "Could not load models."));
          void refreshState(controller.signal).catch(() => undefined);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && alive.current) {
          setLoadingModels(false);
          setModelsLoadedFor(targetId);
        }
      });
    return () => controller.abort();
    // The current issue only decides whether to reread Host status after this lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldHydrateChatGpt, client, activeProfileId, activeProfileState, refreshState, refreshTick, t]);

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

  async function executeSignIn(options?: ChatGptSignInOptions) {
    lastSignInOptionsRef.current = options;
    const isElectron = Boolean(typeof window !== "undefined" && window.desktopApi?.openExternal);
    const useSystemBrowser = options?.openInSystemBrowser ?? !isElectron;
    const requestOptions: ChatGptSignInOptions | undefined = useSystemBrowser
      ? { ...options, openInSystemBrowser: true }
      : options;
    const result = await client.signIn(requestOptions);
    const url = new URL(result.authorizationUrl);
    if (!isChatGptSignInUrl(url)) {
      throw new Error(t("授权地址未通过官方来源校验，未打开。", "Authorization URL failed official origin check."));
    }
    ownedAttempt.current = result.attemptId;
    if (alive.current) setAuthorizationUrl(url.href);
    if (isElectron || !result.openedInSystemBrowser) {
      await openChatGptExternalUrl(url.href);
    }
    await refreshState();
    notifyChatGptStateChanged();
  }

  function startSignIn(options?: ChatGptSignInOptions) {
    if (disabled || lock.current || state?.authorizationUnavailableReason) return;
    void runAction("sign-in", () => executeSignIn(options));
  }

  function handleReopenSignIn() {
    if (disabled || lock.current || state?.authorizationUnavailableReason) return;
    const fallbackOptions: ChatGptSignInOptions | undefined =
      lastSignInOptionsRef.current
      ?? (activeProfile?.state === "plan-disabled"
        ? { profileId: activeProfile.id, reconsent: true }
        : activeProfile?.state === "reauth-required" || activeProfile?.state === "signed-out"
          ? { profileId: activeProfile.id }
          : state?.attempt?.profileId
            ? { profileId: state.attempt.profileId }
            : { newProfile: true });
    void runAction("sign-in", async () => {
      if (state?.attempt?.id) {
        await client.cancelSignIn(state.attempt.id).catch(() => undefined);
      }
      if (alive.current) setAuthorizationUrl("");
      await executeSignIn(fallbackOptions);
    });
  }

  function handleSelectChatGptModel(slug: string) {
    if (!activeProfile || busy) return;
    latestModelByProfile.current[activeProfile.id] = slug;
    const supported = supportedChatGptDirectEfforts(slug);
    const nextEffort = clampEffortForDescriptor({ supportedEfforts: supported, defaultEffort: "medium" }, stagedChatGptEffort);
    if (nextEffort) setStagedChatGptEffort(nextEffort);
    switchToLegacyMode("chatgpt", activeProfile.id, slug, nextEffort);
    onClosePopover();
  }

  function handleChangeChatGptEffort(nextEffort: AntigravityEffortLevel) {
    if (busy) return;
    setStagedChatGptEffort(nextEffort);
    if (isChatGptSelected && activeProfile) {
      const activeSlug = selection.model || latestModelByProfile.current[activeProfile.id] || "";
      switchToLegacyMode("chatgpt", activeProfile.id, activeSlug, nextEffort);
    }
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
    const supported = supportedChatGptDirectEfforts(validRemembered);
    const nextEffort = clampEffortForDescriptor({ supportedEfforts: supported, defaultEffort: "medium" }, stagedChatGptEffort);
    switchToLegacyMode("chatgpt", activeProfile.id, validRemembered, nextEffort);
  }

  function handleSelectProfile(nextProfileId: string) {
    if (!nextProfileId || busy || (nextProfileId === activeProfile?.id && nextProfileId === state?.activeProfileId)) return;
    void runAction("select-profile", async () => {
      const next = await client.selectProfile(nextProfileId);
      if (!alive.current) return;
      setState(next);
      if (isChatGptSelected && nextProfileId !== selection.profileId) {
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
    nativeLocalSelection,
    handleSelectNativeLocal,
    handleStopNativeLocal,
    clearNativeLocalSelection,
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
    localFreeModels,
    localFreeLoading,
    selectionError,
    agentStorageBlocked,
    agentStorageIssueTitle: snapshot?.storageIssue?.title ?? "",
    handleReloadAndRetrySelection,
    activeProfile,
    waiting,
    connectedWithSharing,
    isLimitIssue,
    busy,
    runAction,
    refreshState,
    refreshLocalFreeModels,
    cancelPendingLocalModels,
    handleSelectLocalFreeModel,
    setRefreshTick,
    startSignIn,
    handleReopenSignIn,
    switchToLegacyMode,
    handleSelectChatGptModel,
    stagedChatGptEffort,
    handleChangeChatGptEffort,
    handleToggleChatGptPlan,
    handleSelectProfile,
    handleRemoveProfile,
    handleRetryLimit,
    handleCancelSignIn,
    ...nativeAndAcp,
  };
}
