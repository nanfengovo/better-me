import type { CSSProperties, ReactNode, RefObject } from "react";
import type {
  AgentRoutingPolicy,
  AntigravityAcpState,
  AntigravityEffortLevel,
  AntigravityLoginResult,
  AntigravityModelDescriptor,
  AntigravityPermissionMode,
  NativeProviderId,
  NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import type { NativeLoginStatus } from "../../services/native-accounts-client";

export type PickerProviderTab =
  | "favorites"
  | "antigravity"
  | "claude"
  | "chatgpt"
  | "gemini"
  | "api"
  | "local";

export type ChatGptSubMode = "direct" | "codex";

export interface ChatGptDirectFooterSummary {
  tone: "online" | "amber" | "muted";
  title: string;
  sub: string;
}

export interface ModelPickerPopoverProps {
  menuId: string;
  align: "left" | "right";
  side: "above" | "below";
  style: CSSProperties;
  popoverRef: RefObject<HTMLDivElement | null>;
  locale: "zh" | "en";
  t: (zh: string, en: string) => string;
  busy: boolean;
  llmConfig: LlmConfig;
  activeTab: PickerProviderTab;
  onSelectTab: (tab: PickerProviderTab) => void;
  chatGptSubMode: ChatGptSubMode;
  onChangeChatGptSubMode: (subMode: ChatGptSubMode) => void;

  /* Antigravity ACP State & Multi-Account Actions */
  acpState?: AntigravityAcpState;
  acpLoading: boolean;
  acpLoginHint: string;
  selectedSelectionKind: "current" | "chatgpt" | "antigravity" | "native";
  selectedAntigravityProfileId: string;
  selectedAntigravityModelId: string;
  selectedEffort: AntigravityEffortLevel;
  permissionMode: AntigravityPermissionMode;
  onSelectAntigravityProfile: (profileId: string) => void;
  onCreateAntigravityProfile: (label: string) => Promise<void>;
  onDeleteAntigravityProfile: (profileId: string) => Promise<void>;
  onSelectAntigravityModel: (modelId: string, effort?: AntigravityEffortLevel) => void;
  onChangeEffort: (effort: AntigravityEffortLevel) => void;
  onChangePermissionMode: (mode: AntigravityPermissionMode) => void;
  onRefreshAntigravity: () => void;
  onLoginAntigravity: (profileId?: string) => Promise<AntigravityLoginResult | void>;

  /* Native Multi-Platform CLI Profiles, Models & Login Actions */
  nativeProviders: readonly NativeProviderProfilesState[];
  nativeLoading: boolean;
  nativeError: string;
  nativeLoginByProvider: Readonly<Partial<Record<"claude-code" | "codex", NativeLoginStatus>>>;
  selectedNativeProviderId?: NativeProviderId;
  selectedNativeProfileId: string;
  selectedNativeModelByProvider: Readonly<Record<"claude-code" | "codex" | "gemini-cli", string>>;
  selectedNativeEffortByProvider: Readonly<Record<"claude-code" | "codex" | "gemini-cli", AntigravityEffortLevel>>;
  onRefreshNativeProviders: () => void;
  onSelectNativeProfile: (providerId: NativeProviderId, profileId: string) => Promise<void>;
  onCreateNativeProfile: (providerId: NativeProviderId, label: string) => Promise<void>;
  onDeleteNativeProfile: (providerId: NativeProviderId, profileId: string) => Promise<void>;
  onSelectNativeModel: (
    providerId: "claude-code" | "codex" | "gemini-cli",
    modelId: string,
    effort: AntigravityEffortLevel,
  ) => void;
  onChangeNativeEffort: (
    providerId: "claude-code" | "codex" | "gemini-cli",
    effort: AntigravityEffortLevel,
  ) => void;
  onStartNativeLogin: (providerId: "claude-code" | "codex", profileId: string) => Promise<void>;
  onSubmitClaudeAuthCode: (code: string, profileId: string) => Promise<void>;
  onCancelNativeLogin: (providerId: "claude-code" | "codex", profileId: string) => Promise<void>;
  onAuthorizeNativeApiKey: (
    providerId: NativeProviderId,
    input: { apiKey: string; model: string; profileId: string },
  ) => Promise<void>;
  onOpenExternalUrl: (url: string) => void;

  /* Configured API & Unified Local CLI Actions */
  isRoutingManaged: boolean;
  routingPolicy?: AgentRoutingPolicy;
  onSelectConfiguredApi: () => void;
  onSelectOpenCodeSlot: () => void;
  onSelectLocalCli: (runtimeId: string) => void;
  onOpenSettings: () => void;
  onClosePopover?: () => void;

  /* ChatGPT SIWC state summary for honest Quota Popover, Footer & Rail Badge */
  chatGptConnected?: boolean;
  chatGptLimitReached?: boolean;
  chatGptProfilesCount?: number;
  chatGptFooterSummary?: ChatGptDirectFooterSummary;

  /* Existing ChatGPT SIWC Panel Content */
  chatGptPaneContent: ReactNode;
}

export function getOtherLocalCliOptions(t: (zh: string, en: string) => string) {
  return [
    { id: "opencode", label: "OpenCode CLI", sub: "CLI" },
    { id: "claude-code", label: t("Claude Code (统一路由)", "Claude Code (Unified policy)"), sub: "Policy" },
    { id: "codex", label: t("OpenAI Codex (统一路由)", "OpenAI Codex (Unified policy)"), sub: "Policy" },
    { id: "gemini-cli", label: t("Gemini CLI (统一路由)", "Gemini CLI (Unified policy)"), sub: "Policy" },
  ] as const;
}

export function compactTierBadge(tierName?: string): { text: string; tone: "ultra" | "pro" | "default" } | null {
  if (!tierName) return null;
  const trimmed = tierName.trim();
  if (!trimmed) return null;
  if (/ultra/i.test(trimmed)) return { text: "Ultra", tone: "ultra" };
  if (/\bpro\b/i.test(trimmed)) return { text: "Pro", tone: "pro" };
  if (/\bmax\b/i.test(trimmed)) return { text: "Max", tone: "ultra" };
  if (/\bplus\b/i.test(trimmed)) return { text: "Plus", tone: "pro" };
  if (/\bteam\b/i.test(trimmed)) return { text: "Team", tone: "pro" };
  return {
    text: trimmed.length > 9 ? `${trimmed.slice(0, 8)}…` : trimmed,
    tone: "default",
  };
}

export function clampEffortForDescriptor(
  descriptor: { isOrchestrator?: boolean; supportedEfforts: readonly AntigravityEffortLevel[]; defaultEffort?: AntigravityEffortLevel },
  desired: AntigravityEffortLevel,
): AntigravityEffortLevel | undefined {
  if (descriptor.isOrchestrator || descriptor.supportedEfforts.length === 0) return undefined;
  if (descriptor.supportedEfforts.includes(desired)) return desired;
  return descriptor.supportedEfforts[descriptor.supportedEfforts.length - 1] ?? descriptor.defaultEffort ?? "high";
}

export function formatModelRowDisplay(descriptor: AntigravityModelDescriptor): {
  title: string;
  orchestratorSub?: string;
  isNew?: boolean;
  capBadge?: string;
} {
  if (descriptor.id === "gemini-pro-orchestrator-neon") {
    return { title: "Orchestrator", orchestratorSub: "Gemini 4 Neon High", isNew: true };
  }
  if (descriptor.id === "gemini-pro-orchestrator") {
    return { title: "Orchestrator", orchestratorSub: "Gemini 4 Carbon High", isNew: true };
  }
  if (descriptor.family === "gemini") {
    return { title: descriptor.name, isNew: true };
  }
  if (descriptor.family === "claude") {
    return { title: descriptor.name, capBadge: "D" };
  }
  return { title: descriptor.name };
}

export function permissionMeta(mode: AntigravityPermissionMode, isZh: boolean): { icon: string; label: string } {
  switch (mode) {
    case "default":
      return { icon: "🛡️", label: isZh ? "询问" : "Ask" };
    case "accept-edits":
      return { icon: "✏️", label: isZh ? "自动编辑" : "Edit" };
    case "plan":
      return { icon: "🧭", label: isZh ? "仅规划" : "Plan" };
    case "auto":
      return { icon: "⚡", label: isZh ? "全权限" : "Auto" };
  }
}

export function hasRightThinkingColumn(tab: PickerProviderTab, chatGptSubMode: ChatGptSubMode): boolean {
  return (
    tab === "favorites"
    || tab === "antigravity"
    || tab === "claude"
    || (tab === "chatgpt" && chatGptSubMode === "codex")
    || tab === "gemini"
  );
}

export function activeNativeProviderForTab(
  tab: PickerProviderTab,
  chatGptSubMode: ChatGptSubMode,
): "claude-code" | "codex" | "gemini-cli" | null {
  if (tab === "claude") return "claude-code";
  if (tab === "chatgpt" && chatGptSubMode === "codex") return "codex";
  if (tab === "gemini") return "gemini-cli";
  return null;
}
