import { z } from "zod";

export const recruitmentProviders = ["boss", "zhaopin", "liepin", "51job"] as const;
export type RecruitmentProvider = typeof recruitmentProviders[number];

export const recruitmentProviderNames: Record<RecruitmentProvider, string> = {
  boss: "BOSS直聘", zhaopin: "智联招聘", liepin: "猎聘", "51job": "前程无忧 51JOB",
};

export function recruitmentProviderForPlatform(platform: string): RecruitmentProvider | undefined {
  if (platform === "51JOB") return "51job";
  return recruitmentProviders.find(provider => recruitmentProviderNames[provider] === platform);
}

const account = z.object({
  provider: z.enum(recruitmentProviders),
  state: z.enum(["not_connected", "unchecked", "connected", "login_required", "verification_required", "unavailable"]),
  pending: z.literal(true).optional(),
  sessionSaved: z.literal(true).optional(),
}).strict();
const overview = z.object({ available: z.boolean(), accounts: z.array(account).max(recruitmentProviders.length) }).strict()
  .refine(value => new Set(value.accounts.map(entry => entry.provider)).size === value.accounts.length);

export type RecruitmentAccount = z.infer<typeof account>;
export type RecruitmentOverview = z.infer<typeof overview>;
export type RecruitmentBounds = { x: number; y: number; width: number; height: number };
type AccountAction = { action: "list" }
  | { action: "open" | "open-login" | "resize"; provider: RecruitmentProvider; bounds: RecruitmentBounds }
  | { action: "check" | "hide" | "disconnect"; provider: RecruitmentProvider };

export async function requestRecruitmentAccounts(input: AccountAction, signal?: AbortSignal): Promise<RecruitmentOverview> {
  const response = await fetch("/api/jd/embedded-accounts", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
    signal: input.action === "hide" ? undefined : signal,
    keepalive: input.action === "hide",
  });
  if ((input.action === "list" && response.status === 403) || response.status === 404 || response.status === 405 || response.status === 501 || response.headers.get("content-type")?.includes("text/html")) {
    return { available: false, accounts: [] };
  }
  const payload: unknown = await response.json().catch(() => undefined);
  const result = overview.safeParse(payload);
  if (!response.ok || !result.success) {
    const error = z.object({ error: z.string().trim().min(1).max(1_000) }).safeParse(payload);
    throw new Error(error.success ? error.data.error : "未能读取招聘账号状态，请重试。");
  }
  return result.data;
}
