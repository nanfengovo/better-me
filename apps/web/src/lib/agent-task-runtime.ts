import { useMemo, useRef } from "react";
import {
  DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
  formatNativeRuntimeSlot,
  getNativeCliModelCatalog,
  parseAntigravityModelSlug,
  parseNativeRuntimeSlot,
  type AgentRoutingPolicy,
  type AntigravityEffortLevel,
  type AntigravityPermissionMode,
  type NativeProviderId,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import { understandingModelRuntime, type UnderstandingRuntime } from "../services/understanding-client";
import { useAgentRouting } from "./agent-routing";
import type { NativeLocalSelection, NativeLocalExecutorId } from "./betterme-agent/kernel";
import { useBetterMeAgent } from "./betterme-agent/react";

export const NATIVE_PROVIDER_DISPLAY_NAMES: Readonly<Record<NativeProviderId, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "gemini-cli": "Gemini CLI",
  opencode: "OpenCode",
};

export function formatNativeLocalExecutorName(id:NativeLocalExecutorId):string {
  return id==="os-agent"?"OSAgent":NATIVE_PROVIDER_DISPLAY_NAMES[id];
}
type AccountSelection = {
  kind: "current" | "chatgpt" | "antigravity" | "native";
  providerId?: NativeProviderId;
  profileId: string;
  model: string;
  effort?: AntigravityEffortLevel;
  permissionMode?: AntigravityPermissionMode;
  ready: boolean;
};
type RoutingSelection = { enabled: boolean; blocked: boolean; policy?: Pick<AgentRoutingPolicy, "revision" | "preferred"> };

export function formatReasoningEffortBadge(effort?: AntigravityEffortLevel): string {
  if (effort === "low") return "Low";
  if (effort === "medium") return "Med";
  if (effort === "high") return "High";
  if (effort === "xhigh") return "Extra";
  return "";
}

export function resolveNativeSelectionSlot(selection: {
  providerId?: NativeProviderId;
  profileId?: string;
}): {
  providerId?: NativeProviderId;
  profileId?: string;
  runtimeId: string;
} {
  const rawProfile = (selection.profileId ?? "").trim();
  const parsedFromProfile = rawProfile ? parseNativeRuntimeSlot(rawProfile) : null;
  const baseProviderId = selection.providerId ?? parsedFromProfile?.providerId;
  if (!baseProviderId) {
    return { runtimeId: rawProfile };
  }
  const normalizedProfileId =
    parsedFromProfile && parsedFromProfile.providerId === baseProviderId
      ? parsedFromProfile.profileId === "default"
        ? undefined
        : parsedFromProfile.profileId
      : !rawProfile || rawProfile === "default"
        ? undefined
        : rawProfile;
  return {
    providerId: baseProviderId,
    profileId: normalizedProfileId,
    runtimeId: formatNativeRuntimeSlot(baseProviderId, normalizedProfileId),
  };
}

export function formatAntigravitySelectionLabel(
  model: string,
  effort?: AntigravityEffortLevel,
): string {
  const trimmed = model.trim();
  if (!trimmed) return "Antigravity · 未选择模型";
  const parsed = parseAntigravityModelSlug(trimmed);
  const descriptor = DEFAULT_ANTIGRAVITY_MODEL_CATALOG.find(item => item.id === parsed.baseModelId);
  const shortName = descriptor?.shortName ?? trimmed;
  if (descriptor?.isOrchestrator) return `Antigravity · ${shortName}`;
  const effortLabel = formatReasoningEffortBadge(effort ?? parsed.effort);
  return effortLabel ? `Antigravity · ${shortName} · ${effortLabel}` : `Antigravity · ${shortName}`;
}

export function formatNativeSelectionLabel(selection: {
  providerId?: NativeProviderId;
  profileId?: string;
  model?: string;
  effort?: AntigravityEffortLevel;
}): string {
  const resolved = resolveNativeSelectionSlot(selection);
  const providerName = resolved.providerId
    ? NATIVE_PROVIDER_DISPLAY_NAMES[resolved.providerId]
    : (resolved.runtimeId || "CLI");
  const trimmedModel = (selection.model ?? "").trim();
  const catalog = resolved.providerId ? getNativeCliModelCatalog(resolved.providerId) : [];
  const descriptor = trimmedModel ? catalog.find(item => item.id === trimmedModel) : undefined;
  const modelLabel = descriptor?.shortName ?? trimmedModel;
  const effortLabel = resolved.providerId === "gemini-cli" ? "" : formatReasoningEffortBadge(selection.effort);
  const parts = [providerName];
  if (modelLabel) parts.push(modelLabel);
  if (effortLabel) parts.push(effortLabel);
  return parts.join(" · ");
}

/** Select only the explicitly chosen transport. Readiness never changes billing
 * or credentials; an unavailable selection remains selected and fails closed. */
export function selectAgentTaskRuntime(config: LlmConfig, routing?: RoutingSelection, account?: AccountSelection, local?:NativeLocalSelection) {
  // Explicit local consent is independent of the account and routing policy;
  // an expired/closed local selection never falls through to a cloud slot.
  if(local){
    const runtime:UnderstandingRuntime={kind:"native-local",executorId:local.executorId,leaseId:local.leaseId,model:local.model};
    const error=local.closed||local.expiresAt<=Date.now()?"本地模型会话已结束或过期；请重新明确启用，未切换云端模型。":undefined;
    return {runtime,preferredRuntimeId:undefined,label:`${formatNativeLocalExecutorName(local.executorId)} · ${local.model}（本地）`,error};
  }
  let runtime: UnderstandingRuntime;
  if (routing?.enabled) {
    runtime = { kind: "unified", expectedRevision: routing.policy?.revision ?? 0 };
  } else if (account?.kind === "chatgpt") {
    runtime = {
      kind: "chatgpt",
      profileId: account.profileId,
      model: account.model,
      ...(account.effort ? { effort: account.effort } : {}),
    };
  } else if (account?.kind === "antigravity") {
    const trimmedProfileId = account.profileId.trim();
    const explicitProfileId = trimmedProfileId && trimmedProfileId !== "default" ? trimmedProfileId : undefined;
    runtime = {
      kind: "antigravity",
      ...(explicitProfileId ? { profileId: explicitProfileId } : {}),
      model: account.model,
      ...(account.effort ? { effort: account.effort } : {}),
      ...(account.permissionMode ? { permissionMode: account.permissionMode } : {}),
    };
  } else if (account?.kind === "native") {
    const resolved = resolveNativeSelectionSlot(account);
    const trimmedModel = account.model.trim();
    runtime = {
      kind: "native",
      runtimeId: resolved.runtimeId,
      ...(trimmedModel ? { model: trimmedModel } : {}),
      ...(account.effort && resolved.providerId !== "gemini-cli" ? { effort: account.effort } : {}),
    };
  } else {
    runtime = understandingModelRuntime(config);
  }

  const error = routing?.blocked || routing?.enabled && !routing.policy
    ? "底座状态尚未确认；未使用旧 API 配置补发。"
    : runtime.kind === "chatgpt" && (!runtime.profileId || !runtime.model)
      ? "请在模型菜单选择 ChatGPT 账号和模型。"
      : runtime.kind === "chatgpt" && !account?.ready
        ? "所选 ChatGPT 账号和模型尚未确认可用，请在模型菜单查看状态。"
        : runtime.kind === "antigravity" && !runtime.model.trim()
          ? "请先选择 Antigravity 模型；不会改用当前 API 配置。"
          : runtime.kind === "native" && !runtime.runtimeId.trim()
            ? "请先选择本机 CLI 引擎与账号；不会改用当前 API 配置。"
            : undefined;

  const label = runtime.kind === "chatgpt"
    ? `ChatGPT · ${runtime.model || "未选择模型"}`
    : runtime.kind === "antigravity"
      ? formatAntigravitySelectionLabel(runtime.model, runtime.effort)
      : runtime.kind === "native"
        ? formatNativeSelectionLabel({
            providerId: account?.providerId,
            profileId: runtime.runtimeId,
            model: runtime.model,
            effort: runtime.effort,
          })
        : runtime.kind === "unified"
          ? `Agent 底座 · ${routing?.policy?.preferred || "待确认"}`
          : config.model;

  return { runtime, preferredRuntimeId: routing?.enabled ? routing.policy?.preferred : undefined, label, error };
}

/** Shared frontend selection seam, not another inference executor. Call the
 * assertion both before dispatch and before accepting a possibly late result. */
export function useAgentTaskRuntime(config: LlmConfig, account?: AccountSelection) {
  const routing = useAgentRouting();
  const { snapshot } = useBetterMeAgent();
  const choice = account ?? (snapshot ? {
    ...snapshot.data.selection,
    ready:
      snapshot.data.selection.kind === "antigravity"
        ? snapshot.antigravityReady
        : snapshot.data.selection.kind === "native"
          ? snapshot.nativeReady
          : snapshot.chatGptReady,
  } : undefined);
  const local=snapshot?.nativeLocalSelection;
  const selected = useMemo(() => selectAgentTaskRuntime(config, routing, choice, local),
    // Only actual selection changes invalidate a frozen request, not a task's
    // unrelated display/history updates in the same provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config, routing?.enabled, routing?.blocked, routing?.policy?.revision, routing?.policy?.preferred,
      choice?.kind, choice?.providerId, choice?.profileId, choice?.model, choice?.effort, choice?.permissionMode, choice?.ready,
      local?.executorId,local?.leaseId,local?.model,local?.expiresAt,local?.closed]);
  const key = JSON.stringify(selected);
  const current = useRef(key); current.current = key;
  return useMemo(() => ({ ...selected, key, assertSelected: () => {
    if (current.current !== key) throw new Error("账号或底座选择已变化，未采用旧请求结果；原记录和草稿保留。");
    if (selected.runtime.kind==="native-local") {
      if(!local||local.closed||local.expiresAt<=Date.now())throw new Error("本地模型会话已结束或过期，未切换云端模型。");
    } else routing?.assertSelected();
    if (selected.error) throw new Error(selected.error);
  } }), [selected, key, routing,local]);
}
