import { z } from "zod";

const SocialHttpUrlSchema = z.string().url().refine((value) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}, "URL must use http: or https: without embedded credentials");

export const SocialProviderIdSchema = z.enum(["wechat", "qq", "github", "google", "microsoft", "gitlab", "discord"]);
export type SocialProviderId = z.infer<typeof SocialProviderIdSchema>;
export const SOCIAL_PROVIDERS = [
  { id: "wechat", label: "微信", type: "WeChat", primary: true },
  { id: "qq", label: "QQ", type: "QQ", primary: true },
  { id: "github", label: "GitHub", type: "GitHub", primary: true },
  { id: "google", label: "Google", type: "Google", primary: true },
  // Exact adapter names in the pinned Casdoor v4.25.0, not display names.
  { id: "microsoft", label: "Microsoft", type: "AzureAD", primary: false },
  { id: "gitlab", label: "GitLab", type: "GitLab", primary: false },
  { id: "discord", label: "Discord", type: "Discord", primary: false },
] as const;

export const SocialChannelSchema = z.object({
  id: SocialProviderIdSchema,
  label: z.string().max(30),
  state: z.enum(["available", "not_configured", "disabled", "unsafe_binding", "unsupported_context", "unavailable"]),
  message: z.string().max(300),
  canSignUp: z.boolean(),
}).strict();
export type SocialChannel = z.infer<typeof SocialChannelSchema>;

/** Public capability metadata, never upstream profiles, provider IDs or credentials. */
export const SocialLoginCatalogSchema = z.object({
  casdoor: z.boolean(),
  service: z.enum(["ready", "offline", "not_configured"]),
  message: z.string().max(300),
  authorizeOrigin: SocialHttpUrlSchema.optional(),
  unifiedLoginAvailable: z.boolean(),
  // Accept self-hosted deployments with >= 1 available OIDC provider (e.g., GitHub/Google only)
  // while preserving legacy four-channel requirement when no channel is available.
  channels: z.array(SocialChannelSchema).min(1).max(SOCIAL_PROVIDERS.length).superRefine((channels, context) => {
    const ids = new Set(channels.map(channel => channel.id));
    const hasEnabledProvider = channels.some(channel => channel.state === "available");
    if (ids.size !== channels.length || (!hasEnabledProvider && SOCIAL_PROVIDERS.some(provider => provider.primary && !ids.has(provider.id)))) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Login catalog must include unique channels (and each primary channel when none are available)" });
    }
  }),
}).strict();
export type SocialLoginCatalog = z.infer<typeof SocialLoginCatalogSchema>;
export const LoginMethodsSchema = z.object({ localPassword: z.boolean(), unifiedLinked: z.boolean() }).strict();
export type LoginMethods = z.infer<typeof LoginMethodsSchema>;
