import { z } from "zod";
import { ChatGptStateSchema, ChatGptModelSchema, ChatGptIssueSchema, type ChatGptIssue, type ChatGptResponseRequest } from "@better-me/agent-contracts";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { agentOrigin, ownedFetch, IdentityBoundaryError } from "../lib/identity";

export type ChatGptChoice = { profileId: string; model: string };
export type ChatGptSignInOptions = {
  profileId?: string;
  newProfile?: boolean;
  reconsent?: boolean;
  label?: string;
};

export class ChatGptClientError extends Error {
  constructor(message: string, readonly issue?: ChatGptIssue) { super(message); this.name = "ChatGptClientError"; }
}

const TRUSTED_EXTERNAL_ORIGINS = new Set(["https://auth.openai.com", "https://chatgpt.com"]);

/**
 * Safely open an official OpenAI / ChatGPT URL in the user's system browser
 * (via Electron desktopApi.openExternal in BetterMe.app, or a detached browser tab in Web).
 */
export async function openChatGptExternalUrl(rawUrl: string): Promise<boolean> {
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { return false; }
  if (!TRUSTED_EXTERNAL_ORIGINS.has(parsed.origin) || parsed.username || parsed.password) return false;
  if (typeof window !== "undefined" && window.desktopApi?.openExternal) {
    await window.desktopApi.openExternal(parsed.href);
    return true;
  }
  if (typeof window !== "undefined") {
    const popup = window.open(parsed.href, "_blank", "noopener,noreferrer");
    if (popup) popup.opener = null;
    return Boolean(popup);
  }
  return false;
}

export function notifyChatGptStateChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("betterme:chatgpt-state"));
  }
}

export function createChatGptClient(options: { baseUrl?: string; fetch?: typeof fetch } = {}) {
  async function request<Schema extends z.ZodTypeAny>(route: string, schema: Schema, body?: unknown, signal?: AbortSignal): Promise<z.output<Schema>> {
    const connection = readRuntimeConnection();
    const timeout = AbortSignal.timeout(30_000);
    try {
      const response = await ownedFetch(`${options.baseUrl ?? agentOrigin()}/api/v1/agent/chatgpt${route}`, {
        method: body === undefined ? "GET" : "POST", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { Authorization: `Bearer ${connection?.agentToken ?? "better-me-agent-token"}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }, options.fetch ?? fetch);
      const payload: unknown = await response.json();
      if (!response.ok) {
        const issue = payload && typeof payload === "object" && "issue" in payload ? ChatGptIssueSchema.safeParse(payload.issue) : undefined;
        throw new ChatGptClientError(issue?.success ? issue.data.message : "ChatGPT 本机授权服务未接受请求。请检查连接；未改用 API Key。", issue?.success ? issue.data : undefined);
      }
      const parsed = schema.safeParse(payload);
      if (!parsed.success) throw new ChatGptClientError("ChatGPT 服务返回不完整，未采用结果；不会自动切换提供方。");
      return parsed.data;
    } catch (error) {
      if (signal?.aborted || error instanceof ChatGptClientError || error instanceof IdentityBoundaryError) throw error;
      throw new ChatGptClientError(timeout.aborted ? "ChatGPT 请求等待超时，结果尚未确认；输入已保留，不会自动重发。" : "无法连接本机 ChatGPT 授权服务，输入已保留；未切换付费 API。");
    }
  }
  return {
    state: (signal?: AbortSignal) => request("/state", ChatGptStateSchema, undefined, signal),
    signIn: (input?: string | ChatGptSignInOptions, signal?: AbortSignal) => {
      const body = typeof input === "string"
        ? { profileId: input }
        : {
            ...(input?.profileId ? { profileId: input.profileId } : {}),
            ...(input?.newProfile ? { newProfile: true } : {}),
            ...(input?.reconsent ? { reconsent: true } : {}),
            ...(input?.label ? { label: input.label } : {}),
          };
      return request("/sign-in", z.object({ attemptId: z.string(), authorizationUrl: z.string().url() }), body, signal);
    },
    cancelSignIn: (attemptId: string, signal?: AbortSignal) => request("/cancel-sign-in", ChatGptStateSchema, { attemptId }, signal),
    selectProfile: (profileId: string, signal?: AbortSignal) => request("/select-profile", ChatGptStateSchema, { profileId }, signal),
    models: async (profileId: string, signal?: AbortSignal) => (await request("/models", z.object({ models: z.array(ChatGptModelSchema) }), { profileId }, signal)).models,
    signOut: (profileId: string, signal?: AbortSignal) => request("/sign-out", z.object({ remoteRevoked: z.boolean(), state: ChatGptStateSchema }), { profileId }, signal),
    retry: (profileId: string, signal?: AbortSignal) => request("/retry", ChatGptStateSchema, { profileId }, signal),
    /** @deprecated Account inference is a task; state/sign-in/catalogue remain available. */
    respond: async (_input: ChatGptResponseRequest, _signal?: AbortSignal): Promise<{text:string;model:string;profileId:string}> => {
      throw new ChatGptClientError("旧账号推理入口已退役，请使用统一任务；未发送资料、重试或改用 API Key。", {kind:"protocol",code:"chatgpt_response_moved_to_tasks",message:"请使用统一任务入口。",status:410});
    },
  };
}
export type ChatGptClient = ReturnType<typeof createChatGptClient>;
export const defaultChatGptClient = createChatGptClient();
