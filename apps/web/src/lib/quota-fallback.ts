import {
  resolveNativeCliDefaultModel,
  type AntigravityAcpState,
  type AntigravityEffortLevel,
  type AntigravityPermissionMode,
  type ChatGptState,
  type NativeProviderId,
  type NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import type { AgentState } from "./betterme-agent/storage";
import {
  NATIVE_PROVIDER_DISPLAY_NAMES,
  resolveNativeSelectionSlot,
} from "./agent-task-runtime";

export type BackupCandidateProviderKind =
  | "antigravity"
  | "chatgpt"
  | "claude-code"
  | "codex"
  | "gemini-cli"
  | "opencode";

export interface BackupAccountCandidate {
  key: string;
  providerKind: BackupCandidateProviderKind;
  providerLabel: string;
  accountId: string;
  accountLabel: string;
  defaultModel: string;
  defaultEffort?: AntigravityEffortLevel;
  badge?: string;
  selection: AgentState["selection"];
}

export interface BuildBackupAccountCandidatesInput {
  currentSelection?:
    | (Pick<AgentState["selection"], "kind" | "profileId" | "model"> & {
        providerId?: NativeProviderId;
        effort?: AntigravityEffortLevel;
        permissionMode?: AntigravityPermissionMode;
      })
    | null;
  acpState?: AntigravityAcpState | null;
  chatGptState?: ChatGptState | null;
  nativeProviders?: readonly NativeProviderProfilesState[] | null;
  chatGptModelsByProfile?: Readonly<Record<string, readonly { slug: string }[]>>;
}

const EXCLUDED_NON_QUOTA_RE =
  /active_time_budget|tool_call_budget|model_call_budget|account_model_budget_exhausted|account_tool_budget_exhausted|private_source_egress_denied|工作区共享额度|Shared workspace budget/i;

const QUOTA_OR_RATE_LIMIT_RE = new RegExp(
  [
    String.raw`(?:^|[\s:([{\/_-])429(?:$|[\s:)\]}.,;\/_-])`,
    String.raw`http\s*429`,
    String.raw`status(?:\s*code)?\s*[:=]?\s*429`,
    String.raw`resource[_\s-]*exhausted`,
    String.raw`quota[_\s-]*(?:exhausted|exceeded)`,
    String.raw`insufficient[_\s-]*quota`,
    String.raw`rate[_\s-]*limit`,
    String.raw`too\s+many\s+requests`,
    String.raw`window[_\s-]*limit`,
    String.raw`usage[_\s-]*limit[_\s-]*exceeded`,
    String.raw`plan\s+limit`,
    "额度已用尽",
    "额度用尽",
    "配额已用尽",
    "配额用尽",
    "请求过于频繁",
  ].join("|"),
  "i",
);

/**
 * Classifies whether a provider error text or machine code represents upstream
 * HTTP 429 / quota exhaustion / rate limiting (eligible for manual backup
 * account switching), while strictly rejecting local task step/time/tool
 * budgets, egress denials, network offline errors, and auth errors.
 */
export function isQuotaOrRateLimitError(textOrCode: string | null | undefined): boolean {
  if (!textOrCode) return false;
  const trimmed = textOrCode.trim();
  if (!trimmed) return false;
  if (EXCLUDED_NON_QUOTA_RE.test(trimmed)) return false;
  return QUOTA_OR_RATE_LIMIT_RE.test(trimmed);
}

const PROVIDER_FALLBACK_ORDER: readonly BackupCandidateProviderKind[] = [
  "antigravity",
  "chatgpt",
  "claude-code",
  "codex",
  "gemini-cli",
  "opencode",
];

function resolveActiveSlot(input: BuildBackupAccountCandidatesInput): {
  providerKind?: BackupCandidateProviderKind;
  accountId?: string;
} {
  const current = input.currentSelection;
  if (!current) return {};
  if (current.kind === "antigravity") {
    const trimmed = current.profileId.trim();
    return {
      providerKind: "antigravity",
      accountId: trimmed || input.acpState?.activeProfileId || "default",
    };
  }
  if (current.kind === "chatgpt") {
    const trimmed = current.profileId.trim();
    return {
      providerKind: "chatgpt",
      accountId: trimmed || input.chatGptState?.activeProfileId || "",
    };
  }
  if (current.kind === "native") {
    const resolved = resolveNativeSelectionSlot(current);
    if (!resolved.providerId) return {};
    return {
      providerKind: resolved.providerId,
      accountId: resolved.profileId || "default",
    };
  }
  return {};
}

/**
 * Deterministically builds an ordered list of ready/authenticated alternative
 * account candidates for explicit user-initiated switching after a 429/quota
 * failure. Same-provider healthy backup profiles always come first, followed by
 * other authenticated subscription providers. Never mutates state or triggers
 * automatic fallback.
 */
export function buildBackupAccountCandidates(
  input: BuildBackupAccountCandidatesInput,
): BackupAccountCandidate[] {
  const active = resolveActiveSlot(input);
  const candidatesByProvider = new Map<BackupCandidateProviderKind, BackupAccountCandidate[]>();
  const pushCandidate = (candidate: BackupAccountCandidate) => {
    const list = candidatesByProvider.get(candidate.providerKind) ?? [];
    if (!list.some((item) => item.key === candidate.key)) {
      list.push(candidate);
      candidatesByProvider.set(candidate.providerKind, list);
    }
  };

  // 1. Antigravity healthy profiles
  const acp = input.acpState;
  if (acp && acp.installed) {
    const defaultModel =
      (input.currentSelection?.kind === "antigravity" ? input.currentSelection.model.trim() : "") ||
      acp.defaultModelId ||
      "gemini-4-neon";
    const defaultEffort =
      (input.currentSelection?.kind === "antigravity" ? input.currentSelection.effort : undefined) ??
      acp.defaultEffort ??
      "high";
    const permissionMode =
      input.currentSelection?.kind === "antigravity"
        ? input.currentSelection.permissionMode
        : undefined;

    if (acp.profiles && acp.profiles.length > 0) {
      const sorted = [...acp.profiles].sort((a, b) => {
        if (a.id === acp.activeProfileId && b.id !== acp.activeProfileId) return -1;
        if (b.id === acp.activeProfileId && a.id !== acp.activeProfileId) return 1;
        return 0;
      });
      for (const profile of sorted) {
        if (!profile.authenticated || profile.status !== "ready") continue;
        if (active.providerKind === "antigravity" && active.accountId === profile.id) continue;
        const normalizedProfileId = profile.id === "default" ? "" : profile.id;
        pushCandidate({
          key: `antigravity:${profile.id}`,
          providerKind: "antigravity",
          providerLabel: "Antigravity",
          accountId: profile.id,
          accountLabel: profile.label,
          defaultModel,
          defaultEffort,
          badge: profile.tier?.name ?? "Antigravity",
          selection: {
            kind: "antigravity",
            profileId: normalizedProfileId,
            model: defaultModel,
            ...(defaultEffort ? { effort: defaultEffort } : {}),
            ...(permissionMode ? { permissionMode } : {}),
          },
        });
      }
    } else if (acp.available && acp.authenticated) {
      const accountId = acp.activeProfileId ?? "default";
      if (!(active.providerKind === "antigravity" && active.accountId === accountId)) {
        const normalizedProfileId = accountId === "default" ? "" : accountId;
        pushCandidate({
          key: `antigravity:${accountId}`,
          providerKind: "antigravity",
          providerLabel: "Antigravity",
          accountId,
          accountLabel: acp.tier?.name ? `默认账号 · ${acp.tier.name}` : "默认主账号",
          defaultModel,
          defaultEffort,
          badge: acp.tier?.name ?? "Antigravity",
          selection: {
            kind: "antigravity",
            profileId: normalizedProfileId,
            model: defaultModel,
            ...(defaultEffort ? { effort: defaultEffort } : {}),
            ...(permissionMode ? { permissionMode } : {}),
          },
        });
      }
    }
  }

  // 2. ChatGPT connected & healthy profiles
  const chatGpt = input.chatGptState;
  if (chatGpt && chatGpt.profiles.length > 0) {
    const sorted = [...chatGpt.profiles].sort((a, b) => {
      if (a.id === chatGpt.activeProfileId && b.id !== chatGpt.activeProfileId) return -1;
      if (b.id === chatGpt.activeProfileId && a.id !== chatGpt.activeProfileId) return 1;
      return 0;
    });
    for (const profile of sorted) {
      if (profile.state !== "connected" || profile.sharing === false || profile.pending || profile.issue) {
        continue;
      }
      if (active.providerKind === "chatgpt" && active.accountId === profile.id) continue;
      const profileModels = input.chatGptModelsByProfile?.[profile.id];
      const defaultModel =
        profileModels?.[0]?.slug ||
        (input.currentSelection?.kind === "chatgpt" ? input.currentSelection.model.trim() : "") ||
        "gpt-5";
      const accountLabel = profile.label || profile.name || profile.email || profile.id;
      pushCandidate({
        key: `chatgpt:${profile.id}`,
        providerKind: "chatgpt",
        providerLabel: "ChatGPT",
        accountId: profile.id,
        accountLabel,
        defaultModel,
        defaultEffort: undefined,
        badge: "ChatGPT 套餐",
        selection: {
          kind: "chatgpt",
          profileId: profile.id,
          model: defaultModel,
        },
      });
    }
  }

  // 3. Native CLI providers (Claude Code, Codex, Gemini CLI, OpenCode)
  for (const provider of input.nativeProviders ?? []) {
    if (!provider.installed || !provider.supported) continue;
    const defaultDescriptor = resolveNativeCliDefaultModel(provider.providerId);
    const providerLabel = NATIVE_PROVIDER_DISPLAY_NAMES[provider.providerId];
    const sorted = [...provider.profiles].sort((a, b) => {
      if (a.id === provider.activeProfileId && b.id !== provider.activeProfileId) return -1;
      if (b.id === provider.activeProfileId && a.id !== provider.activeProfileId) return 1;
      return 0;
    });
    for (const profile of sorted) {
      if (!profile.authorized || profile.status !== "ready") continue;
      if (active.providerKind === provider.providerId && active.accountId === profile.id) continue;
      const defaultModel = profile.model?.trim() || defaultDescriptor?.id || "";
      const defaultEffort = defaultDescriptor?.defaultEffort;
      const normalizedProfileId = profile.id === "default" ? "" : profile.id;
      pushCandidate({
        key: `${provider.providerId}:${profile.id}`,
        providerKind: provider.providerId,
        providerLabel,
        accountId: profile.id,
        accountLabel: profile.label,
        defaultModel,
        defaultEffort,
        badge: profile.authorizationMode === "api-key" ? "API Key" : "CLI 已授权",
        selection: {
          kind: "native",
          providerId: provider.providerId,
          profileId: normalizedProfileId,
          model: defaultModel,
          ...(defaultEffort ? { effort: defaultEffort } : {}),
        },
      });
    }
  }

  const ordered: BackupAccountCandidate[] = [];
  if (active.providerKind) {
    ordered.push(...(candidatesByProvider.get(active.providerKind) ?? []));
  }
  for (const kind of PROVIDER_FALLBACK_ORDER) {
    if (kind === active.providerKind) continue;
    ordered.push(...(candidatesByProvider.get(kind) ?? []));
  }
  return ordered;
}
