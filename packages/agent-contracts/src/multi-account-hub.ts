import { z } from "zod";
import {
  AntigravityEffortLevelSchema,
  type AntigravityEffortLevel,
} from "./antigravity-acp.js";

/**
 * First-class multi-platform CLI catalog & multi-account slot contracts.
 *
 * Security & ToS boundary:
 * - Only public slot identifiers, labels, verification status, and model/effort
 *   selection metadata cross this contract. Raw CLI auth files and API keys
 *   remain strictly inside host-isolated profile directories.
 */

export const NATIVE_PROVIDER_IDS = ["claude-code", "codex", "gemini-cli", "opencode"] as const;
export const NativeProviderIdSchema = z.enum(NATIVE_PROVIDER_IDS);
export type NativeProviderId = z.infer<typeof NativeProviderIdSchema>;

export const NativeProfileIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^(?:default|acct_[a-z0-9]{4,24})$/);
export type NativeProfileId = z.infer<typeof NativeProfileIdSchema>;

const NATIVE_RUNTIME_SLOT_RE = /^(claude-code|codex|gemini-cli|opencode)(?:@(acct_[a-z0-9]{4,24}))?$/;

/**
 * Formats a canonical native runtime slot identifier (`"codex"` for `"default"`
 * or omitted profile, `"codex@acct_xxxx"` for non-default isolated profiles).
 */
export function formatNativeRuntimeSlot(
  providerId: NativeProviderId,
  profileId?: NativeProfileId | string,
): string {
  return profileId === undefined || profileId === "default"
    ? providerId
    : `${providerId}@${profileId}`;
}

/**
 * Parses and strictly validates a canonical native runtime slot identifier.
 * Returns `{ providerId, profileId }` or `null` if invalid.
 */
export function parseNativeRuntimeSlot(
  slot: string,
): { providerId: NativeProviderId; profileId: NativeProfileId } | null {
  const match = NATIVE_RUNTIME_SLOT_RE.exec(slot);
  if (!match) return null;
  return {
    providerId: match[1] as NativeProviderId,
    profileId: (match[2] ?? "default") as NativeProfileId,
  };
}

export const NativeRuntimeModelSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9_.:/-]+$/);
export type NativeRuntimeModel = z.infer<typeof NativeRuntimeModelSchema>;

export const NativeRuntimeSchema = z.object({
  kind: z.literal("native"),
  runtimeId: z.string().trim().min(1).max(120),
  model: NativeRuntimeModelSchema.optional(),
  effort: AntigravityEffortLevelSchema.optional(),
}).strict();
export type NativeRuntime = z.infer<typeof NativeRuntimeSchema>;
export type NativeRuntimeInput = z.input<typeof NativeRuntimeSchema>;
/** Explicit ephemeral local inference, separate from all saved account slots. */
export const NativeLocalModelSchema=NativeRuntimeModelSchema.refine(value=>value.includes(":")&&!value.includes("..")&&!value.startsWith("/")&&!value.endsWith(":")&&!/(?:-cloud|:cloud)(?:$|[:/])/i.test(value));
export const NativeLocalExecutorSchema=z.union([NativeProviderIdSchema,z.literal("os-agent")]);
export type NativeLocalExecutor=z.infer<typeof NativeLocalExecutorSchema>;
export const NativeLocalRuntimeSchema=z.object({kind:z.literal("native-local"),executorId:NativeLocalExecutorSchema,leaseId:z.uuid(),model:NativeLocalModelSchema}).strict();
export type NativeLocalRuntime=z.infer<typeof NativeLocalRuntimeSchema>;
export const NativeLocalStartSchema=z.object({model:NativeLocalModelSchema,expectedDigest:z.string().regex(/^[a-f0-9]{64}$/i),consent:z.literal(true)}).strict();
export const NativeLocalLeaseSchema=z.object({id:z.uuid(),model:NativeLocalModelSchema,expiresAt:z.number().int().nonnegative()}).strict();
export const NativeLocalStatusSchema=z.object({available:z.boolean(),models:z.array(z.object({model:NativeLocalModelSchema,digest:z.string().regex(/^[a-f0-9]{64}$/i)}).strict()).max(2000),lease:NativeLocalLeaseSchema.optional()}).strict();


export const NativeAuthorizationModeSchema = z.enum(["native", "api-key"]);
export type NativeAuthorizationMode = z.infer<typeof NativeAuthorizationModeSchema>;

export const NATIVE_ACCOUNT_PROFILE_STATUSES = [
  "ready",
  "needs_verification",
  "needs_authorization",
  "authorization_pending",
  "rate_limited",
  "unavailable",
] as const;
export const NativeAccountProfileStatusSchema = z.enum(NATIVE_ACCOUNT_PROFILE_STATUSES);
export type NativeAccountProfileStatus = z.infer<typeof NativeAccountProfileStatusSchema>;

export const NativeAccountProfileSchema = z.object({
  id: NativeProfileIdSchema,
  providerId: NativeProviderIdSchema,
  label: z.string().trim().min(1).max(60),
  isDefault: z.boolean(),
  authorized: z.boolean(),
  authorizationMode: NativeAuthorizationModeSchema.optional(),
  status: NativeAccountProfileStatusSchema,
  model: z.string().max(120).optional(),
  effortMode: z.literal("provider-default").optional(),
  verifiedAt: z.string().max(80).optional(),
  rateLimitedAt: z.string().max(80).optional(),
  lastError: z.string().max(500).optional(),
  createdAt: z.string().max(80),
}).strict();
export type NativeAccountProfile = z.infer<typeof NativeAccountProfileSchema>;

export const NativeCliModelDescriptorSchema = z.object({
  id: NativeRuntimeModelSchema,
  name: z.string().trim().min(1).max(200),
  shortName: z.string().trim().min(1).max(80),
  supportedEfforts: z.array(AntigravityEffortLevelSchema).max(4),
  defaultEffort: AntigravityEffortLevelSchema,
  recommended: z.boolean().optional(),
}).strict();
export type NativeCliModelDescriptor = z.infer<typeof NativeCliModelDescriptorSchema>;

export const NativeProviderProfilesStateSchema = z.object({
  providerId: NativeProviderIdSchema,
  installed: z.boolean(),
  supported: z.boolean(),
  activeProfileId: NativeProfileIdSchema,
  profiles: z.array(NativeAccountProfileSchema).max(16),
  unavailableReason: z.string().max(500).optional(),
  models: z.array(NativeCliModelDescriptorSchema).max(64).optional(),
  cliVersion: z.string().max(80).optional(),
}).strict();
export type NativeProviderProfilesState = z.infer<typeof NativeProviderProfilesStateSchema>;

export const LocalFreeModelSourceSchema = z.enum(["ollama", "lmstudio", "opencode-free"]);
export type LocalFreeModelSource = z.infer<typeof LocalFreeModelSourceSchema>;

export const LocalFreeModelDescriptorSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  source: LocalFreeModelSourceSchema,
  baseUrl: z.string().max(300),
  parameterSize: z.string().max(40).optional(),
  quantization: z.string().max(40).optional(),
  family: z.string().max(60).optional(),
  isLocalWeights: z.boolean(),
}).strict();
export type LocalFreeModelDescriptor = z.infer<typeof LocalFreeModelDescriptorSchema>;

export const LocalFreeModelsResponseSchema = z.object({
  models: z.array(LocalFreeModelDescriptorSchema).max(64),
  probedAt: z.string(),
}).strict();
export type LocalFreeModelsResponse = z.infer<typeof LocalFreeModelsResponseSchema>;

const RAW_NATIVE_CLI_MODEL_CATALOGS: Record<NativeProviderId, NativeCliModelDescriptor[]> = {
  "claude-code": [
    {
      id: "opus",
      name: "Claude Opus",
      shortName: "Claude Opus",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
      recommended: true,
    },
    {
      id: "sonnet",
      name: "Claude Sonnet",
      shortName: "Claude Sonnet",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "high",
    },
    {
      id: "haiku",
      name: "Claude Haiku",
      shortName: "Claude Haiku",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
  codex: [
    {
      id: "gpt-6.2-sol",
      name: "GPT-6.2-Sol",
      shortName: "GPT-6.2-Sol",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
      recommended: true,
    },
    {
      id: "gpt-6.2-astra",
      name: "GPT-6.2-Astra",
      shortName: "GPT-6.2-Astra",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-6.1-terra",
      name: "GPT-6.1-Terra",
      shortName: "GPT-6.1-Terra",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
  "gemini-cli": [
    {
      id: "gemini-3.1-pro-preview",
      name: "Gemini 3.1 Pro",
      shortName: "3.1 Pro",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "high",
      recommended: true,
    },
    {
      id: "gemini-3-flash-preview",
      name: "Gemini 3 Flash",
      shortName: "3 Flash",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    {
      id: "gemini-2.5-pro",
      name: "Gemini 2.5 Pro",
      shortName: "2.5 Pro",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "high",
    },
    {
      id: "gemini-2.5-flash",
      name: "Gemini 2.5 Flash",
      shortName: "2.5 Flash",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
  opencode: [],
};

function freezeCatalogList(
  items: readonly NativeCliModelDescriptor[],
): readonly NativeCliModelDescriptor[] {
  return Object.freeze(
    items.map((item) =>
      Object.freeze({
        ...item,
        supportedEfforts: Object.freeze([...item.supportedEfforts]) as unknown as AntigravityEffortLevel[],
      }),
    ),
  );
}

export const NATIVE_CLI_MODEL_CATALOGS: Readonly<
  Record<NativeProviderId, readonly NativeCliModelDescriptor[]>
> = Object.freeze({
  "claude-code": freezeCatalogList(RAW_NATIVE_CLI_MODEL_CATALOGS["claude-code"]),
  codex: freezeCatalogList(RAW_NATIVE_CLI_MODEL_CATALOGS.codex),
  "gemini-cli": freezeCatalogList(RAW_NATIVE_CLI_MODEL_CATALOGS["gemini-cli"]),
  opencode: freezeCatalogList(RAW_NATIVE_CLI_MODEL_CATALOGS.opencode),
});

export function getNativeCliModelCatalog(
  providerId: NativeProviderId,
): readonly NativeCliModelDescriptor[] {
  return NATIVE_CLI_MODEL_CATALOGS[providerId] ?? [];
}

export function resolveNativeCliDefaultModel(
  providerId: NativeProviderId,
): NativeCliModelDescriptor | undefined {
  const catalog = NATIVE_CLI_MODEL_CATALOGS[providerId] ?? [];
  return catalog.find((entry) => entry.recommended) ?? catalog[0];
}
