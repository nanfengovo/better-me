import { z } from "zod";
import { AntigravityEffortLevelSchema } from "./antigravity-acp.js";

/** Public metadata only. OAuth credentials never cross this boundary. */
export const ChatGptIssueSchema = z.object({
  kind: z.enum(["auth", "permission", "eligibility", "limit", "unavailable", "model", "incomplete", "protocol", "cancelled"]),
  code: z.string().max(160), message: z.string().max(1000),
  status: z.number().int().optional(), requestId: z.string().max(160).optional(),
  retryable: z.boolean().optional(),
});
export const ChatGptModelSchema = z.object({ slug: z.string().min(1).max(200), displayName: z.string().min(1).max(300) });
export const ChatGptProfileSchema = z.object({
  id: z.string(),
  label: z.string(),
  state: z.enum(["signed-out", "connected", "plan-disabled", "reauth-required"]),
  name: z.string().max(300).optional(),
  email: z.string().max(320).optional(),
  sharing: z.boolean().optional(),
  pending: z.boolean().optional(),
  requiresNewRegistration: z.boolean().optional(),
  issue: ChatGptIssueSchema.optional(),
  lastCompletedAt: z.string().datetime().optional(),
});
export const ChatGptStateSchema = z.object({
  profiles: z.array(ChatGptProfileSchema),
  activeProfileId: z.string().max(120).optional(),
  attempt: z.object({
    id: z.string(),
    profileId: z.string(),
    phase: z.enum(["waiting", "exchanging", "completed", "cancelled", "error", "expired"]),
    expiresAt: z.string().datetime(),
    issue: ChatGptIssueSchema.optional(),
  }).optional(),
  usageUrl: z.literal("https://chatgpt.com/settings/usage"),
  automaticBillingFallback: z.literal(false),
  authorizationUnavailableReason: z.string().max(1000).optional(),
});
export const ChatGptRuntimeSchema = z.object({ kind: z.literal("chatgpt"), profileId: z.string().min(1).max(100), model: z.string().min(1).max(200), effort: AntigravityEffortLevelSchema.optional() }).strict();
export const ChatGptResponseRequestSchema = z.object({
  profileId: z.string().min(1).max(100), model: z.string().min(1).max(200),
  instructions: z.string().max(20000),
  input: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(100000) }).strict()).min(1).max(50),
  reasoningEffort: AntigravityEffortLevelSchema.optional(),
  consentToSend: z.literal(true),
}).strict();
export type ChatGptIssue = z.infer<typeof ChatGptIssueSchema>;
export type ChatGptModel = z.infer<typeof ChatGptModelSchema>;
export type ChatGptProfile = z.infer<typeof ChatGptProfileSchema>;
export type ChatGptState = z.infer<typeof ChatGptStateSchema>;
export type ChatGptRuntime = z.infer<typeof ChatGptRuntimeSchema>;
export type ChatGptResponseRequest = z.infer<typeof ChatGptResponseRequestSchema>;
