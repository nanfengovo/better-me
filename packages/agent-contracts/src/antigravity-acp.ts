import { z } from "zod";

/**
 * Official Antigravity CLI (`agy acp`, protocolVersion 1) shared contracts.
 *
 * Security & ToS boundary:
 * - Only public catalog, capability, tier, and runtime selection metadata cross
 *   this contract. OAuth tokens (`~/.gemini/oauth_creds.json`) are NEVER read,
 *   copied, decrypted, or transported by BetterMe.
 * - Permission modes strictly match `agy acp` 1.5.18 (`default | accept-edits | plan | auto`);
 *   unlisted values such as `yolo` are rejected at schema parse time.
 */

export const ANTIGRAVITY_EFFORT_LEVELS = ["low", "medium", "high", "xhigh"] as const;
export const AntigravityEffortLevelSchema = z.enum(ANTIGRAVITY_EFFORT_LEVELS);
export type AntigravityEffortLevel = z.infer<typeof AntigravityEffortLevelSchema>;

export const ANTIGRAVITY_PERMISSION_MODES = ["default", "accept-edits", "plan", "auto"] as const;
export const AntigravityPermissionModeSchema = z.enum(ANTIGRAVITY_PERMISSION_MODES);
export type AntigravityPermissionMode = z.infer<typeof AntigravityPermissionModeSchema>;

export const ANTIGRAVITY_AUTH_METHOD_IDS = [
  "oauth-personal",
  "oauth-business",
  "gemini-api-key",
  "agent-platform",
] as const;
export const AntigravityAuthMethodIdSchema = z.enum(ANTIGRAVITY_AUTH_METHOD_IDS);
export type AntigravityAuthMethodId = z.infer<typeof AntigravityAuthMethodIdSchema>;

export const AntigravityAuthMethodSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(400).optional(),
}).strict();
export type AntigravityAuthMethod = z.infer<typeof AntigravityAuthMethodSchema>;

export const AntigravityTierInfoSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(160),
  upgradeUri: z.string().trim().max(500).optional(),
}).strict();
export type AntigravityTierInfo = z.infer<typeof AntigravityTierInfoSchema>;
export const AntigravityTierSchema = AntigravityTierInfoSchema;
export type AntigravityTier = AntigravityTierInfo;

export const AntigravityProfileIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^(?:default|agy_[a-z0-9]{4,24})$/);
export type AntigravityProfileId = z.infer<typeof AntigravityProfileIdSchema>;

export const ANTIGRAVITY_PROFILE_STATUSES = ["ready", "needs_login", "rate_limited", "error"] as const;
export const AntigravityProfileStatusSchema = z.enum(ANTIGRAVITY_PROFILE_STATUSES);
export type AntigravityProfileStatus = z.infer<typeof AntigravityProfileStatusSchema>;

export const AntigravityProfileSchema = z.object({
  id: AntigravityProfileIdSchema,
  label: z.string().trim().min(1).max(60),
  isDefault: z.boolean(),
  authenticated: z.boolean(),
  status: AntigravityProfileStatusSchema,
  tier: AntigravityTierSchema.optional(),
  lastError: z.string().max(500).optional(),
  rateLimitedAt: z.string().max(80).optional(),
  createdAt: z.string().max(80),
}).strict();
export type AntigravityProfile = z.infer<typeof AntigravityProfileSchema>;

export const AntigravityModelFamilySchema = z.enum(["gemini", "claude", "orchestrator"]);
export type AntigravityModelFamily = z.infer<typeof AntigravityModelFamilySchema>;

export const AntigravityModelDescriptorSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(200),
  shortName: z.string().trim().min(1).max(80),
  family: AntigravityModelFamilySchema,
  supportedEfforts: z.array(AntigravityEffortLevelSchema).max(4),
  defaultEffort: AntigravityEffortLevelSchema.optional(),
  isOrchestrator: z.boolean().default(false),
  plannerLabel: z.string().trim().min(1).max(80).optional(),
  recommended: z.boolean().optional(),
  deprecated: z.boolean().optional(),
}).strict();
export type AntigravityModelDescriptor = z.infer<typeof AntigravityModelDescriptorSchema>;

export const AntigravityAcpStateSchema = z.object({
  available: z.boolean(),
  installed: z.boolean(),
  binaryPath: z.string().trim().min(1).max(500).optional(),
  version: z.string().trim().min(1).max(80).optional(),
  authenticated: z.boolean(),
  tier: AntigravityTierInfoSchema.optional(),
  activeProfileId: AntigravityProfileIdSchema.optional(),
  profiles: z.array(AntigravityProfileSchema).max(16).optional(),
  authMethods: z.array(AntigravityAuthMethodSchema).max(12).optional(),
  availableModes: z.array(AntigravityPermissionModeSchema).max(8).optional(),
  models: z.array(AntigravityModelDescriptorSchema).max(64),
  defaultModelId: z.string().trim().min(1).max(120),
  defaultEffort: AntigravityEffortLevelSchema.optional(),
  checkedAt: z.string().datetime().optional(),
  error: z.string().max(1000).optional(),
}).strict();
export type AntigravityAcpState = z.infer<typeof AntigravityAcpStateSchema>;

export const AntigravityRuntimeSchema = z.object({
  kind: z.literal("antigravity"),
  profileId: AntigravityProfileIdSchema.optional(),
  model: z.string().trim().min(1).max(120),
  effort: AntigravityEffortLevelSchema.optional(),
  permissionMode: AntigravityPermissionModeSchema.optional(),
}).strict();
export type AntigravityRuntime = z.infer<typeof AntigravityRuntimeSchema>;
export type AntigravityRuntimeInput = z.input<typeof AntigravityRuntimeSchema>;

export const AntigravityLoginResultSchema = z.object({
  status: z.enum(["completed", "pending", "manual_terminal_required", "cancelled", "failed"]),
  authenticated: z.boolean(),
  profileId: AntigravityProfileIdSchema.optional(),
  profiles: z.array(AntigravityProfileSchema).max(16).optional(),
  verificationUrl: z.string().url().max(2048).optional(),
  expiresAt: z.number().int().positive().optional(),
  commandHint: z.string().trim().max(240).optional(),
  tier: AntigravityTierInfoSchema.optional(),
  message: z.string().trim().max(1000).optional(),
}).strict();
export type AntigravityLoginResult = z.infer<typeof AntigravityLoginResultSchema>;

export function formatAntigravityRuntimeSlot(profileId?: AntigravityProfileId | string): string {
  return profileId === undefined || profileId === "default"
    ? "antigravity"
    : `antigravity:${profileId}`;
}

/**
 * Verified baseline catalog from `agy acp` 1.5.18 (`session/new` + `session/set_config_option`).
 * Used as deterministic fallback before live ACP session probe completes.
 */
const DEFAULT_CATALOG_ITEMS: AntigravityModelDescriptor[] = [
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    shortName: "4 Neon",
    family: "gemini",
    supportedEfforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
    isOrchestrator: false,
    recommended: true,
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini 4 Carbon",
    shortName: "4 Carbon",
    family: "gemini",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    isOrchestrator: false,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini 4 Hydrogen",
    shortName: "4 Hydrogen",
    family: "gemini",
    supportedEfforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "high",
    isOrchestrator: false,
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    shortName: "Opus 5.5",
    family: "claude",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    isOrchestrator: false,
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    shortName: "Sonnet 5.5",
    family: "claude",
    supportedEfforts: ["low", "medium", "high"],
    defaultEffort: "high",
    isOrchestrator: false,
  },
  {
    id: "gemini-pro-orchestrator-neon",
    name: "Orchestrator (Neon)",
    shortName: "Orch · Neon",
    family: "orchestrator",
    supportedEfforts: [],
    isOrchestrator: true,
  },
  {
    id: "gemini-pro-orchestrator",
    name: "Orchestrator (Carbon)",
    shortName: "Orch · Carbon",
    family: "orchestrator",
    supportedEfforts: [],
    isOrchestrator: true,
  },
  {
    id: "gemini-pro-orchestrator-argon",
    name: "Orchestrator (Argon)",
    shortName: "Orch · Argon",
    family: "orchestrator",
    supportedEfforts: [],
    isOrchestrator: true,
    deprecated: true,
  },
];

export const DEFAULT_ANTIGRAVITY_MODEL_CATALOG: readonly AntigravityModelDescriptor[] = Object.freeze(
  DEFAULT_CATALOG_ITEMS.map((item) => Object.freeze({ ...item, supportedEfforts: [...item.supportedEfforts] })),
);

const EFFORT_SUFFIX_RE = /^(.*)-(low|medium|high|xhigh)$/;

/**
 * Splits a composite Antigravity model slug (e.g. `gemini-4-neon-xhigh`) into its
 * base `configOptions` model ID (`gemini-4-neon`) and `thought_level` (`xhigh`),
 * while keeping orchestrator IDs (`gemini-pro-orchestrator-neon`) intact.
 */
export function parseAntigravityModelSlug(
  slug: string,
  catalog: readonly AntigravityModelDescriptor[] = DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
): { baseModelId: string; effort?: AntigravityEffortLevel } {
  const trimmed = slug.trim();
  const direct = catalog.find((entry) => entry.id === trimmed);
  if (direct) {
    return {
      baseModelId: direct.id,
      ...(direct.defaultEffort ? { effort: direct.defaultEffort } : {}),
    };
  }
  const match = EFFORT_SUFFIX_RE.exec(trimmed);
  if (match) {
    return {
      baseModelId: match[1]!,
      effort: match[2] as AntigravityEffortLevel,
    };
  }
  return { baseModelId: trimmed };
}

/**
 * Resolves the canonical composite model slug (`gemini-4-neon-high`,
 * `claude-opus-5-5-high`, `gemini-pro-orchestrator-neon`) for telemetry,
 * task runtimeBinding pinning, and display.
 */
export function resolveAntigravityModelSlug(
  model: string,
  effort?: AntigravityEffortLevel,
  catalog: readonly AntigravityModelDescriptor[] = DEFAULT_ANTIGRAVITY_MODEL_CATALOG,
): string {
  const trimmed = model.trim();
  const parsed = parseAntigravityModelSlug(trimmed, catalog);
  const descriptor = catalog.find((entry) => entry.id === parsed.baseModelId);
  if (descriptor) {
    if (descriptor.isOrchestrator || descriptor.supportedEfforts.length === 0) {
      return descriptor.id;
    }
    const desired = effort ?? (EFFORT_SUFFIX_RE.test(trimmed) ? parsed.effort : undefined) ?? descriptor.defaultEffort ?? "high";
    const clamped = descriptor.supportedEfforts.includes(desired)
      ? desired
      : (descriptor.supportedEfforts.at(-1) ?? "high");
    return `${descriptor.id}-${clamped}`;
  }
  if (EFFORT_SUFFIX_RE.test(trimmed)) {
    return effort ? `${parsed.baseModelId}-${effort}` : trimmed;
  }
  return effort ? `${trimmed}-${effort}` : trimmed;
}
