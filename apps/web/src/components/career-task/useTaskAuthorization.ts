import { localCareerStudio } from "../../services/career-studio-client";
import { useEffect, useRef, useState } from "react";
import { type LlmConfig } from "@better-me/core";
import { careerRuntimeBinding, type CareerTask } from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { useAgentRouting } from "../../lib/agent-routing";
import { resolveNativeSelectionSlot } from "../../lib/agent-task-runtime";
import { careerRunAccess, type LocalPlanGrant } from "../../lib/career-task-run";
import { understandingModelRuntime, type UnderstandingRuntime } from "../../services/understanding-client";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";

const ALLOWED_CAREER_NATIVE_PROVIDERS = new Set(["codex", "claude-code", "opencode", "gemini-cli"]);
function useSelectedRuntime(config: LlmConfig | undefined) {
  const { t } = useUiPreferences(),
    routing = useAgentRouting(),
    { agent, snapshot } = useBetterMeAgent();
  let runtime: UnderstandingRuntime | undefined, endpoint: string | undefined, preferred: string | undefined;
  if (routing?.blocked || routing?.error || routing?.busy || (agent && (!snapshot?.ready || snapshot.error)))
    return { error: t("当前底座尚未核实，请在模型与工具中检查。", "The current runtime has not been verified. Check Models & Tools.") };
  if (routing?.enabled && routing.policy) {
    if (routing.policy.mode !== "manual")
      return {
        error: t(
          "这项任务不接受自动切换模型。请在模型与工具中手动选定一个底座。",
          "This task does not allow automatic model switching. Select a runtime manually in Models & Tools.",
        ),
      };
    // A generic routing ID is not necessarily an owner-isolated task adapter.
    // The host independently checks installation, isolation and the live authorization before dispatch.
    if (!ALLOWED_CAREER_NATIVE_PROVIDERS.has(routing.policy.preferred))
      return {
        error: t(
          "所选底座没有已识别的职业任务适配，不能发送资料，也不会改用其他通道。",
          "The selected runtime has no recognized career-task adapter. Sources cannot be sent, and no alternate channel will be used.",
        ),
      };
    runtime = { kind: "unified", expectedRevision: routing.policy.revision };
    preferred = routing.policy.preferred;
  } else if (snapshot?.data.selection.kind === "chatgpt") {
    return {
      error: t(
        "此任务支持已配置的模型或手动选定的账号隔离 CLI。ChatGPT 套餐独立通道尚未接入；不会自动改用 API。",
        "This task supports configured models or a manually selected account-isolated CLI. The separate ChatGPT subscription channel is not connected; it will not fall back to an API.",
      ),
    };
  } else if (snapshot?.data.selection.kind === "antigravity") {
    const selection = snapshot.data.selection;
    const trimmedModel = selection.model.trim();
    if (!trimmedModel)
      return {
        error: t(
          "请先选择 Antigravity 模型；不会改用当前 API 配置。",
          "Select an Antigravity model first; BetterMe will not fall back to the API configuration.",
        ),
      };
    const trimmedProfileId = selection.profileId.trim();
    const explicitProfileId = trimmedProfileId && trimmedProfileId !== "default" ? trimmedProfileId : undefined;
    runtime = {
      kind: "antigravity",
      ...(explicitProfileId ? { profileId: explicitProfileId } : {}),
      model: trimmedModel,
      ...(selection.effort ? { effort: selection.effort } : {}),
      ...(selection.permissionMode ? { permissionMode: selection.permissionMode } : {}),
    };
  } else if (snapshot?.data.selection.kind === "native") {
    const selection = snapshot.data.selection;
    const resolved = resolveNativeSelectionSlot(selection);
    if (!resolved.runtimeId.trim())
      return {
        error: t(
          "请先选择本机 CLI 引擎与账号；不会改用当前 API 配置。",
          "Select a local CLI engine and account first; BetterMe will not fall back to the API configuration.",
        ),
      };
    if (!resolved.providerId || !ALLOWED_CAREER_NATIVE_PROVIDERS.has(resolved.providerId))
      return {
        error: t(
          "所选底座没有已识别的职业任务适配，不能发送资料，也不会改用其他通道。",
          "The selected runtime has no recognized career-task adapter. Sources cannot be sent, and no alternate channel will be used.",
        ),
      };
    const trimmedModel = selection.model.trim();
    runtime = {
      kind: "native",
      runtimeId: resolved.runtimeId,
      ...(trimmedModel ? { model: trimmedModel } : {}),
      ...(selection.effort ? { effort: selection.effort } : {}),
    };
  } else if (config?.model.trim() && config.baseUrl.trim()) {
    try {
      const url = new URL(config.baseUrl);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (url.username || url.password || url.search || url.hash || !(url.protocol === "https:" || (url.protocol === "http:" && loopback)))
        throw Error();
      if (!loopback && config.provider !== "ollama" && !config.apiKey?.trim())
        return {
          error: t(
            "所选云端模型尚未配置凭据；未尝试其他通道。",
            "Credentials are missing for the selected cloud model; no other channel was attempted.",
          ),
        };
      endpoint = url.origin + url.pathname;
      runtime = understandingModelRuntime(config);
    } catch {
      return { error: t("模型端点无法安全辨认，未启用任务。", "The model endpoint could not be identified safely, so the task was not enabled.") };
    }
  } else
    return {
      error: t(
        "没有明确选择可用的模型；不会自动改用付费服务。",
        "No available model was explicitly selected; BetterMe will not switch to a paid service automatically.",
      ),
    };
  try {
    return { runtime, binding: careerRuntimeBinding(runtime, preferred), endpoint, error: undefined };
  } catch {
    return {
      error: t("所选模型或槽位标识无效，请在模型与工具中重新选择。", "The selected model or account slot is invalid. Reselect it in Models & Tools."),
    };
  }
}

/** Bind consent to the effective request. Rotate a generation for key changes without serializing credentials. */
export function useTaskAuthorization(props: TaskSessionProps, session: TaskSession, setup: TaskSetup) {
  const { llmConfig, job, sourceProjection } = props;
  const { scope, consent, setConsent, sourceSignature, sourceMatches, uncertain, sharedRoot, task } = session;
  const { answer, budget } = session.drafts;
  const {
    memoryReference,
    carryFieldId,
    objective,
    selected,
    materials,
    textWorkflow,
    autoMemory,
    activeDirectoryLines,
    activeRemoteSources,
    toolPolicy,
    investigation,
    focus,
  } = setup;
  const model = useSelectedRuntime(llmConfig);
  const credentials = useRef({ key: llmConfig?.apiKey, generation: 0 });
  if (credentials.current.key !== llmConfig?.apiKey) credentials.current = { key: llmConfig?.apiKey, generation: credentials.current.generation + 1 };
  const selectedRuntime = JSON.stringify([
      model.binding,
      model.endpoint,
      credentials.current.generation,
      llmConfig?.temperature,
      llmConfig?.thinkingMode,
      llmConfig?.reasoningEffort,
      llmConfig?.maxTokens,
    ]),
    scopeToken = JSON.stringify([
      sourceSignature,
      selectedRuntime,
      task?.id,
      task?.revision,
      memoryReference,
      carryFieldId,
      task
        ? undefined
        : [objective, selected, materials, textWorkflow, autoMemory, activeDirectoryLines, activeRemoteSources, budget, toolPolicy, investigation],
      task?.status === "awaiting_answer" ? answer : undefined,
    ]);
  const latestToken = useRef(scopeToken);
  latestToken.current = scopeToken;
  useEffect(() => {
    setConsent("");
  }, [sourceSignature, llmConfig?.apiKey, selectedRuntime, setConsent]);
  const quickGrant = useRef<LocalPlanGrant | null>(null);
  const [verifiedModel, setVerifiedModel] = useState<{ runtime: string; digest: string }>();
  const checkLocal =
    !task &&
    !!job?.version &&
    !!sourceProjection &&
    model.binding?.location === "local" &&
    model.runtime?.kind === "model" &&
    model.runtime.modelSettings.provider === "ollama" &&
    /^http:\/\/127\.0\.0\.1:11434\/v1\/?$/.test(model.endpoint ?? "")
      ? model.runtime.modelSettings.model
      : undefined;
  useEffect(() => {
    if (!checkLocal || !scope.lease.ownerId) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, scope.lease.signal]);
    void (async () => {
      try {
        const runtimes = await localCareerStudio().runtimes(signal);
        const installed = runtimes.find((item) => item.model === checkLocal);
        if (!signal.aborted && installed) setVerifiedModel({ runtime: selectedRuntime, digest: installed.modelDigest });
      } catch {
        /* An unverifiable endpoint needs explicit approval, even on loopback. */
      }
    })();
    return () => controller.abort();
  }, [scope, checkLocal, selectedRuntime]);
  const access = careerRunAccess({
    task,
    ownerId: scope.lease.ownerId,
    binding: model.binding,
    runtimeReady: !!model.runtime,
    selectedRuntime,
    sourceSignature,
    sourceMatches,
    verified: verifiedModel,
    grant: quickGrant.current,
    localSetup: !!checkLocal && textWorkflow && !memoryReference && !materials.length && !focus && !investigation && !sharedRoot,
    consent: consent === scopeToken,
    uncertain,
  });
  const pinnedLocal = !!task?.localModelDigest && verifiedModel?.runtime === selectedRuntime && task.localModelDigest === verifiedModel.digest;

  function grantLocalPlan(current: CareerTask) {
    quickGrant.current = { id: current.id, runtime: selectedRuntime, source: sourceSignature, budget: JSON.stringify(current.budget) };
  }

  return {
    ...access,
    model,
    pinnedLocal,
    scopeToken,
    grantLocalPlan,
    isCurrent: () => latestToken.current === scopeToken,
  };
}

export type TaskAuthorization = ReturnType<typeof useTaskAuthorization>;
