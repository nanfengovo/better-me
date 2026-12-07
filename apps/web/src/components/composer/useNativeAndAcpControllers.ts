import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  parseAntigravityModelSlug,
  resolveNativeCliDefaultModel,
  type AntigravityAcpState,
  type AntigravityEffortLevel,
  type AntigravityLoginResult,
  type AntigravityPermissionMode,
  type NativeProviderId,
  type NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import {
  notifyAntigravityStateChanged,
  onAntigravityStateChanged,
  type AntigravityAcpClient,
} from "../../services/acp-client";
import {
  notifyNativeAccountsChanged,
  onNativeAccountsChanged,
  type NativeAccountsClient,
  type NativeLoginStatus,
} from "../../services/native-accounts-client";
import type { useBetterMeAgent } from "../../lib/betterme-agent/react";
import type { AgentState } from "../../lib/betterme-agent/storage";
import { resolveNativeSelectionSlot } from "../../lib/agent-task-runtime";
import { openTrustedNativeAuthUrl } from "./composerPlacementAndHelpers";

type BetterMeAgentController = NonNullable<ReturnType<typeof useBetterMeAgent>["agent"]>;
type ResolvedNativeSelection = ReturnType<typeof resolveNativeSelectionSlot>;

export interface UseNativeAndAcpControllersParams {
  open: boolean;
  alive: React.MutableRefObject<boolean>;
  agent: BetterMeAgentController | null | undefined;
  selection: AgentState["selection"];
  isAntigravitySelected: boolean;
  isNativeSelected: boolean;
  resolvedNativeSelection: ResolvedNativeSelection | undefined;
  acpClient: AntigravityAcpClient;
  nativeAccountsClient: NativeAccountsClient;
  applySelectionWithLegacyGuard: (nextSelection: AgentState["selection"]) => void;
  runAction: (name: string, action: () => Promise<void>) => Promise<void>;
  setNativeError: (msg: string) => void;
}

export function useNativeAndAcpControllers({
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
}: UseNativeAndAcpControllersParams) {
  const [acpState, setAcpState] = useState<AntigravityAcpState>();
  const [acpLoading, setAcpLoading] = useState(false);
  const [acpLoginHint, setAcpLoginHint] = useState("");
  const [stagedAcpProfileId, setStagedAcpProfileId] = useState("");
  const [stagedModelId, setStagedModelId] = useState("gemini-4-neon");
  const [stagedEffort, setStagedEffort] = useState<AntigravityEffortLevel>("high");
  const [stagedPermissionMode, setStagedPermissionMode] = useState<AntigravityPermissionMode>("accept-edits");

  const [nativeProviders, setNativeProviders] = useState<NativeProviderProfilesState[]>([]);
  const [nativeLoaded, setNativeLoaded] = useState(false);
  const [nativeLoading, setNativeLoading] = useState(false);
  const [nativeLoginByProvider, setNativeLoginByProvider] = useState<
    Partial<Record<"claude-code" | "codex", NativeLoginStatus>>
  >({});
  const nativeLoginRef = useRef(nativeLoginByProvider);
  nativeLoginRef.current = nativeLoginByProvider;

  const [stagedNativeProfileByProvider, setStagedNativeProfileByProvider] = useState<Record<NativeProviderId, string>>({
    "claude-code": "",
    codex: "",
    "gemini-cli": "",
    opencode: "",
  });
  const [stagedNativeModelByProvider, setStagedNativeModelByProvider] = useState<
    Record<"claude-code" | "codex" | "gemini-cli", string>
  >({
    "claude-code": "opus",
    codex: "gpt-5.4",
    "gemini-cli": "gemini-2.5-pro",
  });
  const [stagedNativeEffortByProvider, setStagedNativeEffortByProvider] = useState<
    Record<"claude-code" | "codex" | "gemini-cli", AntigravityEffortLevel>
  >({
    "claude-code": "high",
    codex: "high",
    "gemini-cli": "high",
  });

  const shouldHydrateAcp = open || isAntigravitySelected;
  const shouldHydrateNative = open || isNativeSelected;

  useEffect(() => {
    if (!isNativeSelected || !agent || !nativeLoaded) return;
    const providerId = resolvedNativeSelection?.providerId;
    if (!providerId) return;
    const pState = nativeProviders.find(item => item.providerId === providerId);
    if (!pState) return;
    const targetId = resolvedNativeSelection.profileId || pState.activeProfileId || "default";
    const slot = pState.profiles.find(item => item.id === targetId);
    agent.setNativeReady(Boolean(slot?.authorized && slot.status === "ready"));
  }, [agent, isNativeSelected, nativeLoaded, nativeProviders, resolvedNativeSelection]);

  useEffect(() => {
    if (selection.kind === "antigravity") {
      setStagedAcpProfileId(selection.profileId);
      if (selection.model) setStagedModelId(selection.model);
      if (selection.effort) setStagedEffort(selection.effort);
      if (selection.permissionMode) setStagedPermissionMode(selection.permissionMode);
    }
  }, [selection.kind, selection.profileId, selection.model, selection.effort, selection.permissionMode]);

  useEffect(() => {
    if (selection.kind === "native") {
      const resolved = resolveNativeSelectionSlot(selection);
      const pid = resolved.providerId;
      if (!pid) return;
      setStagedNativeProfileByProvider(prev => ({ ...prev, [pid]: resolved.profileId ?? "" }));
      if (pid === "claude-code" || pid === "codex" || pid === "gemini-cli") {
        if (selection.model) setStagedNativeModelByProvider(prev => ({ ...prev, [pid]: selection.model }));
        if (selection.effort) setStagedNativeEffortByProvider(prev => ({ ...prev, [pid]: selection.effort! }));
      }
    }
  }, [selection]);

  const refreshAcpState = useCallback(async (probe = false, signal?: AbortSignal, profileId?: string) => {
    setAcpLoading(true);
    try {
      const next = probe ? await acpClient.probe(signal, profileId) : await acpClient.state(signal, profileId);
      if (signal?.aborted || !alive.current) return next;
      setAcpState(next);
      if (next.authenticated) setAcpLoginHint("");
      return next;
    } catch {
      return undefined;
    } finally {
      if (!signal?.aborted && alive.current) setAcpLoading(false);
    }
  }, [acpClient, alive]);

  const refreshNativeProviders = useCallback(async (signal?: AbortSignal) => {
    setNativeLoading(true);
    try {
      const list = await nativeAccountsClient.listProviders(signal);
      if (signal?.aborted || !alive.current) return list;
      setNativeProviders(list);
      setNativeLoaded(true);
      setNativeError("");
      return list;
    } catch {
      return undefined;
    } finally {
      if (!signal?.aborted && alive.current) setNativeLoading(false);
    }
  }, [alive, nativeAccountsClient, setNativeError]);

  useEffect(() => {
    if (!shouldHydrateAcp) return;
    const controller = new AbortController();
    void refreshAcpState(false, controller.signal);
    const unsubscribe = onAntigravityStateChanged(() => void refreshAcpState(false, controller.signal));
    return () => { controller.abort(); unsubscribe(); };
  }, [shouldHydrateAcp, refreshAcpState]);

  useEffect(() => {
    if (!shouldHydrateNative) return;
    const controller = new AbortController();
    void refreshNativeProviders(controller.signal);
    const unsubscribe = onNativeAccountsChanged(() => void refreshNativeProviders(controller.signal));
    return () => { controller.abort(); unsubscribe(); };
  }, [shouldHydrateNative, refreshNativeProviders]);

  // Single-flight OAuth status polling: reads latest login record from ref and never self-aborts completion refresh!
  const claudeLoginPending = nativeLoginByProvider["claude-code"]?.state === "pending";
  const codexLoginPending = nativeLoginByProvider.codex?.state === "pending";
  useEffect(() => {
    if (!open || (!claudeLoginPending && !codexLoginPending)) return;
    const controller = new AbortController();
    const inFlight = new Set<"claude-code" | "codex">();
    const pendingProviders: Array<"claude-code" | "codex"> = [];
    if (claudeLoginPending) pendingProviders.push("claude-code");
    if (codexLoginPending) pendingProviders.push("codex");

    const timer = setInterval(() => {
      for (const pid of pendingProviders) {
        if (inFlight.has(pid)) continue;
        const currentLogin = nativeLoginRef.current[pid];
        if (!currentLogin || currentLogin.state !== "pending") continue;
        const trackedProfileId = currentLogin.profileId || "default";
        const profileOpt = trackedProfileId !== "default" ? { profileId: trackedProfileId } : undefined;
        inFlight.add(pid);
        void nativeAccountsClient
          .loginStatus(pid, controller.signal, profileOpt)
          .then(nextStatus => {
            if (controller.signal.aborted || !alive.current) return;
            setNativeLoginByProvider(prev => ({
              ...prev,
              [pid]: { ...nextStatus, profileId: nextStatus.profileId ?? trackedProfileId },
            }));
            if (nextStatus.state === "complete") {
              void refreshNativeProviders();
              notifyNativeAccountsChanged();
            }
          })
          .catch(() => undefined)
          .finally(() => {
            inFlight.delete(pid);
          });
      }
    }, 1200);

    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [alive, claudeLoginPending, codexLoginPending, nativeAccountsClient, open, refreshNativeProviders]);

  function commitAntigravitySelection(
    modelId: string,
    effortOverride?: AntigravityEffortLevel,
    permOverride?: AntigravityPermissionMode,
    profileIdOverride?: string,
  ) {
    const catalog = acpState?.models?.length ? acpState.models : DEFAULT_ANTIGRAVITY_MODEL_CATALOG;
    const parsed = parseAntigravityModelSlug(modelId, catalog);
    const descriptor = catalog.find(item => item.id === parsed.baseModelId);
    const nextPerm = permOverride ?? stagedPermissionMode;
    const rawProfile = profileIdOverride !== undefined
      ? profileIdOverride
      : (isAntigravitySelected ? selection.profileId : stagedAcpProfileId);
    const normalizedProfileId = !rawProfile || rawProfile === "default" ? "" : rawProfile;

    let finalEffort: AntigravityEffortLevel | undefined;
    if (!descriptor || (!descriptor.isOrchestrator && descriptor.supportedEfforts.length > 0)) {
      const rawEffort = effortOverride ?? parsed.effort ?? stagedEffort ?? descriptor?.defaultEffort ?? "high";
      finalEffort = descriptor && descriptor.supportedEfforts.length > 0 && !descriptor.supportedEfforts.includes(rawEffort)
        ? (descriptor.defaultEffort ?? descriptor.supportedEfforts[descriptor.supportedEfforts.length - 1] ?? "high")
        : rawEffort;
    }

    setStagedAcpProfileId(normalizedProfileId);
    setStagedModelId(parsed.baseModelId);
    if (finalEffort) setStagedEffort(finalEffort);
    setStagedPermissionMode(nextPerm);

    applySelectionWithLegacyGuard({
      kind: "antigravity",
      profileId: normalizedProfileId,
      model: parsed.baseModelId,
      ...(finalEffort ? { effort: finalEffort } : {}),
      permissionMode: nextPerm,
    });
  }

  function handleSelectAntigravityProfile(profileId: string) {
    const normalized = profileId === "default" ? "" : profileId;
    setStagedAcpProfileId(normalized);
    const targetModel = isAntigravitySelected && selection.model ? selection.model : stagedModelId;
    commitAntigravitySelection(targetModel, stagedEffort, stagedPermissionMode, normalized);
    if (acpClient.selectProfile) {
      void runAction("acp-select-profile", async () => {
        const next = await acpClient.selectProfile!(profileId);
        if (!alive.current) return;
        setAcpState(next);
        notifyAntigravityStateChanged();
      });
    }
  }

  async function handleCreateAntigravityProfile(label: string) {
    await runAction("acp-create-profile", async () => {
      const result = await acpClient.login("oauth-personal", undefined, { newProfile: true, label });
      if (!alive.current) return;
      if (result.message || result.commandHint) {
        setAcpLoginHint(result.commandHint ? `${result.message ?? ""} (${result.commandHint})`.trim() : (result.message ?? ""));
      }
      const createdId = result.profileId;
      if (createdId && acpClient.selectProfile) {
        const next = await acpClient.selectProfile(createdId);
        if (alive.current) setAcpState(next);
      } else {
        await refreshAcpState(true, undefined, createdId);
      }
      if (createdId && alive.current) {
        const targetModel = isAntigravitySelected && selection.model ? selection.model : stagedModelId;
        commitAntigravitySelection(targetModel, stagedEffort, stagedPermissionMode, createdId);
      }
      notifyAntigravityStateChanged();
    });
  }

  async function handleDeleteAntigravityProfile(profileId: string) {
    if (!profileId || profileId === "default" || !acpClient.deleteProfile) return;
    await runAction("acp-delete-profile", async () => {
      const next = await acpClient.deleteProfile!(profileId);
      if (!alive.current) return;
      setAcpState(next);
      if (stagedAcpProfileId === profileId || (isAntigravitySelected && selection.profileId === profileId)) {
        const targetModel = isAntigravitySelected && selection.model ? selection.model : stagedModelId;
        commitAntigravitySelection(targetModel, stagedEffort, stagedPermissionMode, "");
      }
      notifyAntigravityStateChanged();
    });
  }

  function handleChangeAntigravityEffort(nextEffort: AntigravityEffortLevel) {
    setStagedEffort(nextEffort);
    const targetModel = isAntigravitySelected && selection.model ? selection.model : stagedModelId;
    commitAntigravitySelection(targetModel, nextEffort, stagedPermissionMode);
  }

  function handleChangePermissionMode(nextMode: AntigravityPermissionMode) {
    setStagedPermissionMode(nextMode);
    if (isAntigravitySelected) commitAntigravitySelection(selection.model || stagedModelId, stagedEffort, nextMode);
  }

  function commitNativeSelection(
    providerId: NativeProviderId,
    modelId: string,
    effort?: AntigravityEffortLevel,
    profileIdOverride?: string,
  ) {
    const pState = nativeProviders.find(item => item.providerId === providerId);
    const fallbackSlotId = stagedNativeProfileByProvider[providerId] || pState?.activeProfileId || "";
    const rawSlot = profileIdOverride !== undefined ? profileIdOverride : fallbackSlotId;
    const normalizedProfileId = !rawSlot || rawSlot === "default" ? "" : rawSlot;

    setStagedNativeProfileByProvider(prev => ({ ...prev, [providerId]: normalizedProfileId }));
    if (providerId === "claude-code" || providerId === "codex" || providerId === "gemini-cli") {
      setStagedNativeModelByProvider(prev => ({ ...prev, [providerId]: modelId }));
      if (effort) setStagedNativeEffortByProvider(prev => ({ ...prev, [providerId]: effort }));
    }

    applySelectionWithLegacyGuard({
      kind: "native",
      providerId,
      profileId: normalizedProfileId,
      model: modelId,
      ...(effort ? { effort } : {}),
    });
  }

  async function handleSelectNativeProfile(providerId: NativeProviderId, profileId: string) {
    const normalized = profileId === "default" ? "" : profileId;
    const model = providerId === "claude-code" || providerId === "codex" || providerId === "gemini-cli"
      ? stagedNativeModelByProvider[providerId]
      : "";
    const effort = providerId === "claude-code" || providerId === "codex" || providerId === "gemini-cli"
      ? stagedNativeEffortByProvider[providerId]
      : undefined;
    commitNativeSelection(providerId, model, effort, normalized);
    await runAction("native-select-profile", async () => {
      const res = await nativeAccountsClient.selectProfile(providerId, profileId);
      if (!alive.current) return;
      setNativeProviders(prev => prev.some(p => p.providerId === providerId)
        ? prev.map(p => (p.providerId === providerId ? res.provider : p))
        : [...prev, res.provider]);
      notifyNativeAccountsChanged();
    });
  }

  async function handleCreateNativeProfile(providerId: NativeProviderId, label: string) {
    await runAction("native-create-profile", async () => {
      const res = await nativeAccountsClient.createProfile(providerId, label);
      if (!alive.current) return;
      setNativeProviders(prev => prev.some(p => p.providerId === providerId)
        ? prev.map(p => (p.providerId === providerId ? res.provider : p))
        : [...prev, res.provider]);
      setNativeLoaded(true);
      const model = providerId === "claude-code" || providerId === "codex" || providerId === "gemini-cli"
        ? stagedNativeModelByProvider[providerId]
        : "";
      const effort = providerId === "claude-code" || providerId === "codex" || providerId === "gemini-cli"
        ? stagedNativeEffortByProvider[providerId]
        : undefined;
      commitNativeSelection(providerId, model, effort, res.createdProfileId);
      notifyNativeAccountsChanged();
    });
  }

  async function handleDeleteNativeProfile(providerId: NativeProviderId, profileId: string) {
    if (!profileId || profileId === "default") return;
    await runAction("native-delete-profile", async () => {
      const res = await nativeAccountsClient.deleteProfile(providerId, profileId);
      if (!alive.current) return;
      setNativeProviders(prev => prev.map(p => (p.providerId === providerId ? res.provider : p)));
      if (providerId === "claude-code" || providerId === "codex") {
        setNativeLoginByProvider(prev => {
          const cur = prev[providerId];
          return cur && (cur.profileId || "default") === profileId ? { ...prev, [providerId]: undefined } : prev;
        });
      }
      if (stagedNativeProfileByProvider[providerId] === profileId) {
        const model = providerId === "claude-code" || providerId === "codex" || providerId === "gemini-cli"
          ? stagedNativeModelByProvider[providerId]
          : "";
        const effort = providerId === "claude-code" || providerId === "codex" || providerId === "gemini-cli"
          ? stagedNativeEffortByProvider[providerId]
          : undefined;
        commitNativeSelection(providerId, model, effort, "");
      }
      notifyNativeAccountsChanged();
    });
  }

  async function handleStartNativeLogin(providerId: "claude-code" | "codex", profileId: string) {
    await runAction(`native-login-${providerId}`, async () => {
      const normalizedSlot = profileId || "default";
      const opts = normalizedSlot !== "default" ? { profileId: normalizedSlot } : undefined;
      const loginStatus = await nativeAccountsClient.startLogin(providerId, opts);
      if (!alive.current) return;
      setNativeLoginByProvider(prev => ({
        ...prev,
        [providerId]: { ...loginStatus, profileId: loginStatus.profileId ?? normalizedSlot },
      }));
      if (providerId === "claude-code" && loginStatus.verificationUrl) {
        await openTrustedNativeAuthUrl(loginStatus.verificationUrl);
      }
      if (loginStatus.state === "complete") await refreshNativeProviders();
      notifyNativeAccountsChanged();
    });
  }

  async function handleSubmitClaudeAuthCode(code: string, profileId: string) {
    await runAction("native-submit-claude-code", async () => {
      const normalizedSlot = profileId || "default";
      const opts = normalizedSlot !== "default" ? { profileId: normalizedSlot } : undefined;
      await nativeAccountsClient.submitClaudeCode(code, opts);
      const status = await nativeAccountsClient.loginStatus("claude-code", undefined, opts).catch(() => undefined);
      if (!alive.current) return;
      setNativeLoginByProvider(prev => ({
        ...prev,
        "claude-code": status ? { ...status, profileId: status.profileId ?? normalizedSlot } : undefined,
      }));
      await refreshNativeProviders();
      notifyNativeAccountsChanged();
    });
  }

  async function handleCancelNativeLogin(providerId: "claude-code" | "codex", profileId: string) {
    await runAction("native-cancel-login", async () => {
      const opts = profileId && profileId !== "default" ? { profileId } : undefined;
      await nativeAccountsClient.cancelLogin(providerId, undefined, opts);
      if (!alive.current) return;
      setNativeLoginByProvider(prev => ({ ...prev, [providerId]: undefined }));
      await refreshNativeProviders();
    });
  }

  async function handleAuthorizeNativeApiKey(
    providerId: NativeProviderId,
    input: { apiKey: string; model: string; profileId: string },
  ) {
    await runAction("native-authorize-apikey", async () => {
      await nativeAccountsClient.authorizeApiKey(providerId, {
        apiKey: input.apiKey,
        model: input.model,
        ...(input.profileId && input.profileId !== "default" ? { profileId: input.profileId } : {}),
      });
      if (!alive.current) return;
      await refreshNativeProviders();
      notifyNativeAccountsChanged();
    });
  }

  async function handleLoginAntigravity(profileId?: string): Promise<AntigravityLoginResult | void> {
    let result: AntigravityLoginResult | undefined;
    await runAction("acp-login", async () => {
      result = profileId && profileId !== "default"
        ? await acpClient.login("oauth-personal", undefined, { profileId })
        : await acpClient.login("oauth-personal");
      if (!alive.current) return;
      if (result.message || result.commandHint) {
        setAcpLoginHint(result.commandHint ? `${result.message ?? ""} (${result.commandHint})`.trim() : (result.message ?? ""));
      }
      await refreshAcpState(true, undefined, profileId);
      notifyAntigravityStateChanged();
    });
    return result;
  }

  return {
    acpState,
    acpLoading,
    acpLoginHint,
    stagedAcpProfileId,
    stagedModelId,
    stagedEffort,
    stagedPermissionMode,
    nativeProviders,
    nativeLoading,
    nativeLoginByProvider,
    stagedNativeModelByProvider,
    stagedNativeEffortByProvider,
    refreshAcpState,
    refreshNativeProviders,
    commitAntigravitySelection,
    handleSelectAntigravityProfile,
    handleCreateAntigravityProfile,
    handleDeleteAntigravityProfile,
    handleChangeAntigravityEffort,
    handleChangePermissionMode,
    commitNativeSelection,
    handleSelectNativeProfile,
    handleCreateNativeProfile,
    handleDeleteNativeProfile,
    handleSelectNativeModel: (providerId: "claude-code" | "codex" | "gemini-cli", modelId: string, effort: AntigravityEffortLevel) =>
      commitNativeSelection(providerId, modelId, effort),
    handleChangeNativeEffort: (providerId: "claude-code" | "codex" | "gemini-cli", nextEffort: AntigravityEffortLevel) => {
      const modelId = stagedNativeModelByProvider[providerId] || resolveNativeCliDefaultModel(providerId)?.id || "";
      commitNativeSelection(providerId, modelId, nextEffort);
    },
    handleStartNativeLogin,
    handleSubmitClaudeAuthCode,
    handleCancelNativeLogin,
    handleAuthorizeNativeApiKey,
    handleLoginAntigravity,
  };
}
