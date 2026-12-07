import type {
  AgentRoutingPolicy,
  AgentRoutingTrace,
  AntigravityEffortLevel,
  NativeProviderId,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { LocalRuntimeInfo } from "../../services/agent-client";
import {
  NATIVE_PROVIDER_DISPLAY_NAMES,
  formatAntigravitySelectionLabel,
  formatNativeSelectionLabel,
  resolveNativeSelectionSlot,
} from "../../lib/agent-task-runtime";
import { AGENT_KERNELS, type AgentKernelConfig } from "./AutopilotAgentSprites";
import type { SettingsSection } from "../../lib/settings-navigation";

export type StudioAgentSourceKind =
  | "native-routing"
  | "native-cli"
  | "chatgpt-plan"
  | "antigravity-acp"
  | "configured-api"
  | "local-ollama"
  | "unconfigured"
  | "syncing"
  | "standalone-runtime";

export interface StudioAgentResolverInput {
  routing?: {
    enabled: boolean;
    blocked: boolean;
    policy?: AgentRoutingPolicy;
    trace?: AgentRoutingTrace;
    error?: string;
  };
  accountSelection?: {
    kind: "current" | "chatgpt" | "antigravity" | "native";
    providerId?: NativeProviderId;
    profileId: string;
    model: string;
    effort?: AntigravityEffortLevel;
    ready: boolean;
  };
  llmConfig?: LlmConfig;
  hasProjectAgentContext: boolean;
  localRuntime: {
    runtimes: LocalRuntimeInfo[];
    selectedRuntime?: LocalRuntimeInfo;
    selectedRuntimeId: string;
    ready: boolean;
    loading: boolean;
    online: boolean | null;
  };
  t: (zh: string, en: string) => string;
}

export interface ResolvedStudioAgent {
  sourceKind: StudioAgentSourceKind;
  iconId: string;
  /** Concise label for outer-ring card #01 so narrow viewports never truncate. */
  cardName: string;
  /** Subtitle shown on outer-ring card #01. */
  cardSub: string;
  /** Header title shown in the central console toolbar. */
  consoleTitle: string;
  /** Short badge shown in console footer & bottom dock. */
  shortLabel: string;
  /** Status text shown in header/console status pills. */
  statusLabel: string;
  /** Detailed model or runtime spec shown in #01 inspector. */
  detailSpec: string;
  /** Source description shown in Welcome banner & #01 inspector. */
  sourceDescription: string;
  /** Whether the currently selected project Agent is ready to execute. */
  ready: boolean;
  /** Primary System Settings tab to open when clicking the Agent trigger. */
  settingsSection: SettingsSection;
  /** Accessible high-contrast accent hex for light mode. */
  lightAccentHex: string;
  /** Visual kernel config consumed by Autopilot cards & 3D vault. */
  kernel: AgentKernelConfig;
}

const KNOWN_RUNTIME_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "gemini-cli": "Gemini CLI",
  opencode: "OpenCode",
  "deepseek-harness": "DeepSeek",
  pi: "Pi",
  antigravity: "Antigravity",
  ollama: "Ollama",
};

function pickKernelPalette(presetKey: "opus-5.5" | "deepseek-r2" | "gpt-5.2" | "ollama-qwen3"): {
  base: AgentKernelConfig;
  lightAccentHex: string;
} {
  switch (presetKey) {
    case "gpt-5.2":
      return { base: AGENT_KERNELS["gpt-5.2"]!, lightAccentHex: "#047857" };
    case "deepseek-r2":
      return { base: AGENT_KERNELS["deepseek-r2"]!, lightAccentHex: "#0369A1" };
    case "ollama-qwen3":
      return { base: AGENT_KERNELS["ollama-qwen3"]!, lightAccentHex: "#7E22CE" };
    case "opus-5.5":
    default:
      return { base: AGENT_KERNELS["opus-5.5"]!, lightAccentHex: "#925509" };
  }
}

function runtimePaletteKey(runtimeId: string): "opus-5.5" | "deepseek-r2" | "gpt-5.2" | "ollama-qwen3" {
  if (runtimeId === "codex" || runtimeId === "chatgpt" || runtimeId === "betterme") return "gpt-5.2";
  if (runtimeId === "opencode" || runtimeId === "deepseek-harness" || runtimeId === "gemini-cli") return "deepseek-r2";
  if (runtimeId === "ollama" || runtimeId === "pi" || runtimeId === "antigravity") return "ollama-qwen3";
  return "opus-5.5";
}

function compactModelLabel(rawModel: string): string {
  const trimmed = rawModel.trim();
  if (!trimmed) return "";
  const cleaned = trimmed.replace(/^models\//i, "");
  if (cleaned.length <= 22) return cleaned;
  return `${cleaned.slice(0, 20)}…`;
}

function detectConfiguredModelIdentity(config: LlmConfig, t: (zh: string, en: string) => string): {
  familyName: string;
  iconId: string;
  palette: "opus-5.5" | "deepseek-r2" | "gpt-5.2" | "ollama-qwen3";
} {
  const modelLower = (config.model || "").toLowerCase();
  const urlLower = (config.baseUrl || "").toLowerCase();

  if (config.provider === "ollama") {
    return { familyName: "Ollama", iconId: "ollama", palette: "ollama-qwen3" };
  }
  if (config.provider === "gemini" || modelLower.includes("gemini") || urlLower.includes("generativelanguage.googleapis.com")) {
    return { familyName: "Gemini", iconId: "gemini-cli", palette: "deepseek-r2" };
  }
  if (modelLower.includes("deepseek") || urlLower.includes("deepseek")) {
    return { familyName: "DeepSeek", iconId: "deepseek-harness", palette: "deepseek-r2" };
  }
  if (modelLower.includes("claude") || urlLower.includes("anthropic")) {
    return { familyName: "Claude", iconId: "claude-code", palette: "opus-5.5" };
  }
  if (urlLower.includes("openai.com") || /^(gpt-|o1|o3|o4|chatgpt)/i.test(config.model.trim())) {
    return { familyName: "OpenAI", iconId: "codex", palette: "gpt-5.2" };
  }
  if (modelLower.includes("qwen") || urlLower.includes("dashscope")) {
    return { familyName: "Qwen", iconId: "ollama", palette: "ollama-qwen3" };
  }
  if (modelLower.includes("kimi") || urlLower.includes("moonshot")) {
    return { familyName: "Kimi", iconId: "betterme", palette: "deepseek-r2" };
  }
  if (modelLower.includes("glm") || urlLower.includes("bigmodel")) {
    return { familyName: "GLM", iconId: "betterme", palette: "gpt-5.2" };
  }
  if (urlLower.includes("openrouter")) {
    return { familyName: "OpenRouter", iconId: "betterme", palette: "ollama-qwen3" };
  }
  if (urlLower.includes("siliconflow")) {
    return { familyName: "SiliconFlow", iconId: "betterme", palette: "deepseek-r2" };
  }
  return { familyName: t("BetterMe Agent", "BetterMe Agent"), iconId: "betterme", palette: "gpt-5.2" };
}

function buildKernel(
  paletteKey: "opus-5.5" | "deepseek-r2" | "gpt-5.2" | "ollama-qwen3",
  fields: {
    iconId: string;
    shortLabel: string;
    consoleTitle: string;
    detailSpec: string;
    statusLabel: string;
    sourceDescription: string;
    t: (zh: string, en: string) => string;
  },
): { kernel: AgentKernelConfig; lightAccentHex: string } {
  const { base, lightAccentHex } = pickKernelPalette(paletteKey);
  return {
    lightAccentHex,
    kernel: {
      ...base,
      id: fields.iconId,
      shortName: fields.shortLabel,
      brandName: fields.shortLabel,
      fullTitle: fields.consoleTitle,
      cliHeaderTitle: fields.consoleTitle,
      cliVersion: fields.detailSpec,
      heroBannerPrefix: `${fields.shortLabel} + FACTBASE`,
      mascotName: fields.shortLabel,
      mascotRole: fields.sourceDescription,
      modelSpec: fields.detailSpec,
      computeBadge: fields.statusLabel,
      signatureQuote: fields.t("执行入口与当前项目所选 Agent 实时同步。", "Synchronized with the project's currently selected Agent."),
    },
  };
}

/**
 * Resolves the active Agent shown across Autopilot Studio (#01 card, console header,
 * status bar, 3D vault, and bottom dock) using the exact same priority chain as
 * `selectAgentTaskRuntime`:
 *   1. Unified Native Agent Routing (`manual` / `auto` CLI base)
 *   2. ChatGPT Plan Sharing (`selection.kind === "chatgpt"`)
 *   3. Project-configured API / Ollama LLM (`llmConfig`)
 *   4. Honest `BetterMe Agent · 待配置模型` when inside the app with no source configured
 *   5. Standalone `LocalAgentRuntimeProvider` fallback for isolated UI-lab / unit fixtures
 */
export function resolveStudioActiveAgent(input: StudioAgentResolverInput): ResolvedStudioAgent {
  const { routing, accountSelection, llmConfig, hasProjectAgentContext, localRuntime, t } = input;

  // 1. Unified Agent Routing is still confirming initial host state
  if (routing?.blocked) {
    const cardName = "BetterMe Agent";
    const statusLabel = t("同步底座中", "Syncing Agent");
    const detailSpec = t("正在核对当前账号的统一 Agent 底座配置", "Verifying unified Agent source settings");
    const sourceDescription = t("统一 Agent 底座 · 正在同步", "Unified Agent source · syncing");
    const { kernel, lightAccentHex } = buildKernel("gpt-5.2", {
      iconId: "betterme",
      shortLabel: cardName,
      consoleTitle: cardName,
      detailSpec,
      statusLabel,
      sourceDescription,
      t,
    });
    return {
      sourceKind: "syncing",
      iconId: "betterme",
      cardName,
      cardSub: t("正在同步当前项目 Agent 设置", "Syncing project Agent settings"),
      consoleTitle: cardName,
      shortLabel: cardName,
      statusLabel,
      detailSpec,
      sourceDescription,
      ready: false,
      settingsSection: "tools",
      lightAccentHex,
      kernel,
    };
  }

  // 2. Unified Native Agent Routing explicitly enabled (`manual` or `auto`)
  if (routing?.enabled && routing.policy) {
    const activeRuntimeId =
      routing.policy.mode === "auto" && routing.trace?.runtimeId
        ? routing.trace.runtimeId
        : routing.policy.preferred;
    const matchedLocal = localRuntime.runtimes.find((r) => r.id === activeRuntimeId);
    const runtimeLabel =
      matchedLocal?.name ??
      KNOWN_RUNTIME_NAMES[activeRuntimeId] ??
      (activeRuntimeId || "BetterMe Agent");
    const isAuto = routing.policy.mode === "auto";
    const ready =
      localRuntime.online !== false &&
      (!matchedLocal || matchedLocal.status === "available") &&
      !routing.error;
    const statusLabel = localRuntime.loading
      ? t("正在检测", "Detecting")
      : localRuntime.online === false
        ? t("Host 未连接", "Host not connected")
        : matchedLocal && matchedLocal.status !== "available"
          ? t("底座暂不可用", "Agent unavailable")
          : routing.error
            ? t("需核对授权", "Check authorization")
            : t("本机底座就绪", "Native Agent ready");
    const consoleTitle = isAuto
      ? t(`${runtimeLabel} · 自动底座`, `${runtimeLabel} · Auto`)
      : runtimeLabel;
    const cardSub = isAuto
      ? t(`自动底座 · 首选 ${runtimeLabel}`, `Auto source · ${runtimeLabel}`)
      : t(`统一底座 · ${statusLabel}`, `Native source · ${statusLabel}`);
    const detailSpec = matchedLocal?.version
      ? `${runtimeLabel} (${matchedLocal.version})`
      : isAuto
        ? t(`自动备援链 · 首选 ${runtimeLabel}`, `Auto fallback chain · preferred ${runtimeLabel}`)
        : runtimeLabel;
    const sourceDescription = isAuto
      ? t("统一 Agent 来源：自动底座与已批准备援", "Agent source: automatic native base")
      : t("统一 Agent 来源：手动固定原生 Agent", "Agent source: pinned native Agent");
    const palette = runtimePaletteKey(activeRuntimeId);
    const { kernel, lightAccentHex } = buildKernel(palette, {
      iconId: activeRuntimeId || "betterme",
      shortLabel: runtimeLabel,
      consoleTitle,
      detailSpec,
      statusLabel,
      sourceDescription,
      t,
    });
    return {
      sourceKind: "native-routing",
      iconId: activeRuntimeId || "betterme",
      cardName: runtimeLabel,
      cardSub,
      consoleTitle,
      shortLabel: runtimeLabel,
      statusLabel,
      detailSpec,
      sourceDescription,
      ready,
      settingsSection: "tools",
      lightAccentHex,
      kernel,
    };
  }

  // 3. ChatGPT Plan Sharing selected in BetterMeAgent
  if (accountSelection?.kind === "chatgpt") {
    const modelTag = compactModelLabel(accountSelection.model);
    const ready = Boolean(accountSelection.ready && accountSelection.profileId && modelTag);
    const cardName = "ChatGPT";
    const consoleTitle = modelTag ? `ChatGPT · ${modelTag}` : "ChatGPT";
    const shortLabel = modelTag ? `ChatGPT · ${modelTag}` : "ChatGPT";
    const statusLabel = ready
      ? t("套餐已就绪", "Plan ready")
      : t("待完成登录/选模", "Sign in / pick model");
    const cardSub = modelTag
      ? `${modelTag} · ${statusLabel}`
      : t(`套餐共享 · ${statusLabel}`, `Plan sharing · ${statusLabel}`);
    const detailSpec = modelTag
      ? `BetterMe Agent + ChatGPT (${modelTag})`
      : t("BetterMe Agent + ChatGPT 套餐共享", "BetterMe Agent + ChatGPT plan");
    const sourceDescription = t(
      "BetterMe Agent 编排任务 · ChatGPT 订阅套餐提供推理",
      "BetterMe Agent orchestrates tasks · ChatGPT plan provides reasoning",
    );
    const { kernel, lightAccentHex } = buildKernel("gpt-5.2", {
      iconId: "chatgpt",
      shortLabel,
      consoleTitle,
      detailSpec,
      statusLabel,
      sourceDescription,
      t,
    });
    return {
      sourceKind: "chatgpt-plan",
      iconId: "chatgpt",
      cardName,
      cardSub,
      consoleTitle,
      shortLabel,
      statusLabel,
      detailSpec,
      sourceDescription,
      ready,
      settingsSection: "connections",
      lightAccentHex,
      kernel,
    };
  }

  // 3b. Antigravity ACP selected in BetterMeAgent
  if (accountSelection?.kind === "antigravity") {
    const modelTag = compactModelLabel(accountSelection.model);
    const formattedLabel = modelTag
      ? formatAntigravitySelectionLabel(accountSelection.model, accountSelection.effort)
      : "Antigravity";
    const ready = Boolean(modelTag);
    const cardName = "Antigravity";
    const consoleTitle = formattedLabel;
    const shortLabel = formattedLabel;
    const statusLabel = ready
      ? t("ACP 已就绪", "ACP ready")
      : t("待选择模型", "Pick model");
    const cardSub = modelTag
      ? `${modelTag} · ${statusLabel}`
      : t(`Antigravity ACP · ${statusLabel}`, `Antigravity ACP · ${statusLabel}`);
    const detailSpec = modelTag
      ? `BetterMe Agent + ${formattedLabel}`
      : t("BetterMe Agent + Antigravity ACP", "BetterMe Agent + Antigravity ACP");
    const sourceDescription = t(
      "BetterMe Agent 编排任务 · 本机 Antigravity ACP 提供推理",
      "BetterMe Agent orchestrates tasks · Local Antigravity ACP provides reasoning",
    );
    const { kernel, lightAccentHex } = buildKernel("ollama-qwen3", {
      iconId: "antigravity",
      shortLabel,
      consoleTitle,
      detailSpec,
      statusLabel,
      sourceDescription,
      t,
    });
    return {
      sourceKind: "antigravity-acp",
      iconId: "antigravity",
      cardName,
      cardSub,
      consoleTitle,
      shortLabel,
      statusLabel,
      detailSpec,
      sourceDescription,
      ready,
      settingsSection: "tools",
      lightAccentHex,
      kernel,
    };
  }

  // 3c. Native multi-account CLI selected directly in BetterMeAgent
  if (accountSelection?.kind === "native") {
    const resolved = resolveNativeSelectionSlot(accountSelection);
    const providerId = resolved.providerId;
    const providerName = providerId
      ? NATIVE_PROVIDER_DISPLAY_NAMES[providerId]
      : (KNOWN_RUNTIME_NAMES[resolved.runtimeId] ?? (resolved.runtimeId || "CLI"));
    const formattedLabel = formatNativeSelectionLabel(accountSelection);
    const modelTag = compactModelLabel(accountSelection.model);
    const ready = Boolean(resolved.runtimeId);
    const iconId = providerId ?? (resolved.runtimeId || "betterme");
    const statusLabel = ready
      ? t("本机 CLI 就绪", "Local CLI ready")
      : t("待选择引擎", "Pick engine");
    const cardSub = modelTag
      ? `${modelTag} · ${statusLabel}`
      : t(`本机 CLI · ${statusLabel}`, `Local CLI · ${statusLabel}`);
    const detailSpec = `BetterMe Agent + ${formattedLabel}`;
    const sourceDescription = t(
      `BetterMe Agent 编排任务 · 本机 ${providerName} 授权通道提供推理`,
      `BetterMe Agent orchestrates tasks · Local ${providerName} CLI provides reasoning`,
    );
    const { kernel, lightAccentHex } = buildKernel(runtimePaletteKey(iconId), {
      iconId,
      shortLabel: formattedLabel,
      consoleTitle: formattedLabel,
      detailSpec,
      statusLabel,
      sourceDescription,
      t,
    });
    return {
      sourceKind: "native-cli",
      iconId,
      cardName: providerName,
      cardSub,
      consoleTitle: formattedLabel,
      shortLabel: formattedLabel,
      statusLabel,
      detailSpec,
      sourceDescription,
      ready,
      settingsSection: "tools",
      lightAccentHex,
      kernel,
    };
  }

  // 4. Inside project Agent context: use configured API / Ollama model, or honest BetterMe Agent unconfigured state
  if (hasProjectAgentContext) {
    const isOllamaReady = Boolean(llmConfig && llmConfig.provider === "ollama" && llmConfig.baseUrl.trim());
    const isApiReady = Boolean(llmConfig && llmConfig.provider !== "ollama" && llmConfig.apiKey.trim());

    if (llmConfig && (isOllamaReady || isApiReady)) {
      const { familyName, iconId, palette } = detectConfiguredModelIdentity(llmConfig, t);
      const modelTag = compactModelLabel(llmConfig.model);
      const consoleTitle =
        modelTag && modelTag.toLowerCase() !== familyName.toLowerCase()
          ? `${familyName} · ${modelTag}`
          : familyName;
      const statusLabel = isOllamaReady
        ? t("本机模型就绪", "Local model ready")
        : t("模型已配置", "Model configured");
      const cardSub = modelTag
        ? `${modelTag} · ${statusLabel}`
        : statusLabel;
      const detailSpec = isOllamaReady
        ? `Ollama · ${llmConfig.model || "local"} (${llmConfig.baseUrl})`
        : `BetterMe Agent · ${llmConfig.model || familyName}`;
      const sourceDescription = isOllamaReady
        ? t("BetterMe Agent 编排任务 · Ollama 本机模型推理", "BetterMe Agent · local Ollama inference")
        : t("BetterMe Agent 编排任务 · 已配置 API 模型推理", "BetterMe Agent · configured API model");
      const { kernel, lightAccentHex } = buildKernel(palette, {
        iconId,
        shortLabel: familyName,
        consoleTitle,
        detailSpec,
        statusLabel,
        sourceDescription,
        t,
      });
      return {
        sourceKind: isOllamaReady ? "local-ollama" : "configured-api",
        iconId,
        cardName: familyName,
        cardSub,
        consoleTitle,
        shortLabel: familyName,
        statusLabel,
        detailSpec,
        sourceDescription,
        ready: true,
        settingsSection: "connections",
        lightAccentHex,
        kernel,
      };
    }

    // Unconfigured inside project: never spoof a random installed CLI binary like Claude Code!
    const cardName = "BetterMe Agent";
    const statusLabel = t("待配置模型", "Needs setup");
    const cardSub = t("未选底座或 API · 点击配置", "No Agent/API set · click to configure");
    const detailSpec = t("尚未配置 API Key、ChatGPT 套餐或统一 CLI 底座", "No API key, ChatGPT plan, or native CLI source selected yet");
    const sourceDescription = t("BetterMe 内置编排器 · 待选择推理模型或 CLI 底座", "Built-in orchestrator · select a model or CLI Agent");
    const { kernel, lightAccentHex } = buildKernel("gpt-5.2", {
      iconId: "betterme",
      shortLabel: cardName,
      consoleTitle: cardName,
      detailSpec,
      statusLabel,
      sourceDescription,
      t,
    });
    return {
      sourceKind: "unconfigured",
      iconId: "betterme",
      cardName,
      cardSub,
      consoleTitle: cardName,
      shortLabel: cardName,
      statusLabel,
      detailSpec,
      sourceDescription,
      ready: false,
      settingsSection: "tools",
      lightAccentHex,
      kernel,
    };
  }

  // 5. Standalone fallback (isolated UI-lab / unit test fixtures without BetterMeAgentProvider or llmConfig)
  const { selectedRuntime, selectedRuntimeId, ready: runtimeReady, loading: runtimeLoading, online } = localRuntime;
  const runtimeName =
    selectedRuntime?.name ??
    (selectedRuntimeId
      ? t("所选 Agent 暂不可用", "Selected Agent is unavailable")
      : t("未配置 Agent", "No Agent configured"));
  const statusLabel = runtimeLoading
    ? t("正在检测", "Detecting")
    : online === false
      ? t("Host 未连接", "Host not connected")
      : runtimeReady
        ? t("本机可用", "Available locally")
        : selectedRuntimeId
          ? t("暂不可用", "Unavailable")
          : t("待配置", "Needs setup");
  const iconId = selectedRuntimeId || "unconfigured";
  const detailSpec = selectedRuntime?.version ?? t("模型由运行时配置", "Model set by the runtime");
  const sourceDescription = t("跟随系统设置 · 本机执行入口", "Follows system settings · local run entry");
  const { kernel, lightAccentHex } = buildKernel(runtimePaletteKey(iconId), {
    iconId,
    shortLabel: runtimeName,
    consoleTitle: runtimeName,
    detailSpec,
    statusLabel,
    sourceDescription,
    t,
  });
  return {
    sourceKind: "standalone-runtime",
    iconId,
    cardName: runtimeName,
    cardSub: t(`系统设置 · ${statusLabel}`, `System settings · ${statusLabel}`),
    consoleTitle: runtimeName,
    shortLabel: runtimeName,
    statusLabel,
    detailSpec,
    sourceDescription,
    ready: runtimeReady,
    settingsSection: "tools",
    lightAccentHex,
    kernel,
  };
}
