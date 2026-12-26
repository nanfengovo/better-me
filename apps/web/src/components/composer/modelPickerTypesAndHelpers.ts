import type { CSSProperties, RefObject } from "react";
import type {
  AgentRoutingPolicy,
  AntigravityAcpState,
  AntigravityEffortLevel,
  AntigravityLoginResult,
  AntigravityModelDescriptor,
  AntigravityPermissionMode,
  ChatGptModel,
  ChatGptProfile,
  ChatGptState,
  LocalFreeModelDescriptor,
  NativeProviderId,
  NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { NativeLocalSelection } from "../../lib/betterme-agent/kernel";
import type { LlmConfig } from "@better-me/core";
import type { NativeLoginStatus, NativeApiKeyAuthorizationInput } from "../../services/native-accounts-client";
import type { ChatGptSignInOptions } from "../../services/chatgpt-client";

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

export interface ChatGptDirectPickerControllerProps {
  isChatGptSelected: boolean;
  chatGptState?: ChatGptState;
  savedProfiles: readonly ChatGptProfile[];
  activeProfile?: ChatGptProfile;
  connectedWithSharing: boolean;
  isLimitIssue: boolean;
  waiting: boolean;
  operation: string;
  loadingModels: boolean;
  models: readonly ChatGptModel[];
  modelError: string;
  error: string;
  authorizationUrl: string;
  selectedProfileId: string;
  selectedModelSlug: string;
  selectedEffort: AntigravityEffortLevel;
  onRefreshModels: () => void;
  onStartSignIn: (options?: ChatGptSignInOptions) => void;
  onSelectProfile: (profileId: string) => void;
  onRemoveProfile: (profileId: string) => void;
  onSelectChatGptModel: (slug: string) => void;
  onChangeEffort: (effort: AntigravityEffortLevel) => void;
  onToggleChatGptPlan: () => void;
  onManageUsage: () => void;
  onOpenLimitDialog: () => void;
  onRetryLimit: () => void;
  onCancelSignIn: () => void;
  onReopenSignIn?: () => void;
}

export interface ModelPickerPopoverProps {
  menuId: string;
  align: "left" | "right";
  side: "above" | "below";
  style: CSSProperties;
  popoverRef: RefObject<HTMLDivElement | null>;
  locale: "zh" | "en";
  isDark?: boolean;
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
  acpLoginPending?: boolean;
  acpLoginUrl?: string;
  onCancelAntigravityLogin?: () => Promise<void>;
  selectedSelectionKind: "current" | "chatgpt" | "antigravity" | "native" | "native-local";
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
    input: NativeApiKeyAuthorizationInput,
  ) => Promise<void>;
  onOpenExternalUrl: (url: string) => void;

  nativeLocalSelection?:NativeLocalSelection;
  onSelectNativeLocal?:(selection:NativeLocalSelection)=>void;
  onStopNativeLocal?:(leaseId:string)=>void;
  /* Configured API & Unified Local CLI Actions + Auto-Discovered Local Free Models */
  localFreeModels?: readonly LocalFreeModelDescriptor[];
  localFreeLoading?: boolean;
  onRefreshLocalFreeModels?: () => void;
  onEnsureLocalFreeModels?: () => Promise<readonly LocalFreeModelDescriptor[] | undefined>;
  onSelectLocalFreeModel?: (item: LocalFreeModelDescriptor) => void;
  isRoutingManaged: boolean;
  routingPolicy?: AgentRoutingPolicy;
  onSelectConfiguredApi: () => void;
  onSelectOpenCodeSlot: (profileId: string) => void;
  onSelectLocalCli: (runtimeId: string) => void;
  onOpenSettings: () => void;
  onClosePopover?: () => void;
  selectionError?: string;
  agentStorageBlocked?: boolean;
  onReloadAgentAndRetrySelection?: () => Promise<void>;

  /* ChatGPT SIWC state summary & unified Direct controller props */
  chatGptConnected?: boolean;
  chatGptLimitReached?: boolean;
  chatGptProfilesCount?: number;
  chatGptFooterSummary?: ChatGptDirectFooterSummary;
  chatGptDirect: ChatGptDirectPickerControllerProps;
}

export function getOtherLocalCliOptions(t: (zh: string, en: string) => string) {
  return [
    { id: "opencode", label: t("OpenCode (统一路由)", "OpenCode (Unified policy)"), sub: "Policy" },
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

export function supportedChatGptDirectEfforts(modelSlug?: string): readonly AntigravityEffortLevel[] {
  const trimmed = modelSlug?.trim() ?? "";
  if (trimmed && /^(?:gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-3\.5|chatgpt-4o)/i.test(trimmed)) {
    return [];
  }
  return ["low", "medium", "high", "xhigh"];
}

export function clampEffortForDescriptor(
  descriptor: { isOrchestrator?: boolean; supportedEfforts: readonly AntigravityEffortLevel[]; defaultEffort?: AntigravityEffortLevel },
  desired: AntigravityEffortLevel,
): AntigravityEffortLevel | undefined {
  if (descriptor.isOrchestrator || descriptor.supportedEfforts.length === 0) return undefined;
  if (descriptor.supportedEfforts.includes(desired)) return desired;
  return descriptor.supportedEfforts[descriptor.supportedEfforts.length - 1] ?? descriptor.defaultEffort ?? "high";
}

export function extractOrchestratorPlannerName(descriptor: AntigravityModelDescriptor): string {
  if (descriptor.plannerLabel?.trim()) return descriptor.plannerLabel.trim();
  const parenMatch = /\(([^)]+)\)/.exec(descriptor.name);
  if (parenMatch?.[1]?.trim()) return parenMatch[1].trim();
  const stripped = descriptor.name.replace(/^Orchestrator\b[\s:-]*/i, "").trim();
  return stripped || descriptor.shortName || descriptor.id;
}

/**
 * Formats official Antigravity catalog entries dynamically without hardcoded
 * model overrides or synthetic "D" / "New" badges.
 */
export function formatModelRowDisplay(descriptor: AntigravityModelDescriptor): {
  title: string;
  orchestratorSub?: string;
  deprecated?: boolean;
} {
  if (descriptor.isOrchestrator) {
    return {
      title: "Orchestrator",
      orchestratorSub: `Planner · ${extractOrchestratorPlannerName(descriptor)}`,
      ...(descriptor.deprecated ? { deprecated: true } : {}),
    };
  }
  return {
    title: descriptor.name,
    ...(descriptor.deprecated ? { deprecated: true } : {}),
  };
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

export function hasRightThinkingColumn(_tab: PickerProviderTab, _chatGptSubMode: ChatGptSubMode): boolean {
  // Keep every provider tab in the same balanced 3-column anatomy so switching never jumps popover width.
  return true;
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
