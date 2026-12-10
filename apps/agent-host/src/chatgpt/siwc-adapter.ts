import type { CredentialEncryption } from "@better-me/agent-contracts";

export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

export interface SdkSessionIdentity {
  name?: string;
  email?: string;
}

export interface SdkSessionState {
  status: "disconnected" | "connecting" | "connected" | "reauth_required";
  sharing: boolean;
  profileId?: string;
  profileLabel?: string;
  identity?: SdkSessionIdentity;
}

export interface SdkLoginProfile {
  id: string;
  label: string;
  status: SdkSessionState["status"];
  sharing: boolean;
  identity?: SdkSessionIdentity;
  requiresNewRegistration?: boolean;
  pending?: boolean;
}

export interface SdkChatGPTModel {
  slug: string;
  displayName: string;
}

export interface SdkResponseUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

export interface SdkResponseInputMessage {
  role: "user" | "assistant" | "developer";
  content: string;
}

export interface SdkChatGPTConfig {
  appName: string;
  appId: string;
  redirectPort: number;
  storageDir?: string;
  credentialEncryption: CredentialEncryption;
  openBrowser?: (url: string) => Promise<void> | void;
  sendHostId?: boolean;
  fetch?: typeof fetch;
  authorizationTimeoutMs?: number;
}

export interface SdkSignInOptions {
  signal?: AbortSignal;
  newProfile?: boolean;
  profileId?: string;
  label?: string;
  reconsent?: boolean;
  onExchanging?: () => void;
}

export interface SdkStreamResponseOptions {
  model: string;
  input: string | SdkResponseInputMessage[];
  instructions?: string;
  reasoningEffort?: "low" | "medium" | "high" | "xhigh";
  profileId?: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

export interface SdkChatGPTClient {
  signIn(options?: SdkSignInOptions): Promise<SdkSessionState>;
  cancelSignIn(): void;
  getSession(): Promise<SdkSessionState>;
  listProfiles(): Promise<SdkLoginProfile[]>;
  getAccounts(): Promise<{ profiles: SdkLoginProfile[]; activeProfileId?: string }>;
  selectProfile(id: string): Promise<SdkSessionState>;
  listModels(options?: { signal?: AbortSignal; profileId?: string }): Promise<SdkChatGPTModel[]>;
  subscribe(listener: (session: SdkSessionState) => void): () => void;
  disconnect(profileId?: string): Promise<void>;
  removeProfile(id: string): Promise<"revoked" | "unconfirmed" | "no-local-session">;
  getGrantFingerprint(profileId?: string): Promise<string>;
  streamResponse(options: SdkStreamResponseOptions): Promise<{ text: string; usage?: SdkResponseUsage }>;
}

export interface SdkChatGPTErrorLike extends Error {
  code: string;
  retryable: boolean;
  status?: number;
  requestId?: string;
}

interface SiwcLocalModule {
  CHATGPT_USAGE_URL?: string;
  ChatGPTError: new (
    code: string,
    message: string,
    retryable?: boolean,
    status?: number,
  ) => SdkChatGPTErrorLike;
  createChatGPT: (config: SdkChatGPTConfig) => SdkChatGPTClient;
}

async function loadOptionalSiwcLocal(): Promise<SiwcLocalModule | undefined> {
  const candidates = [
    new URL("./siwc-local.mjs", import.meta.url).href,
    new URL("../../../../extensions/siwc-local/dist/index.js", import.meta.url).href,
    ["@siwc", "local"].join("/"),
  ];
  for (const specifier of candidates) {
    try {
      const mod = (await import(/* @vite-ignore */ specifier)) as Partial<SiwcLocalModule>;
      if (typeof mod?.createChatGPT === "function" && typeof mod?.ChatGPTError === "function") {
        return mod as SiwcLocalModule;
      }
    } catch {
      // Optional noncommercial extension absent or unbuilt in pure Apache-2.0 distribution.
    }
  }
  return undefined;
}

const siwcLocalModule = await loadOptionalSiwcLocal();

export const SIWC_LOCAL_UNAVAILABLE_REASON =
  "ChatGPT 套餐直连扩展未安装（纯 Apache-2.0 构建）；请改用标准 API Key 或启用可选 @siwc/local 扩展。";

export function isSiwcLocalAvailable(): boolean {
  return siwcLocalModule !== undefined;
}

export function createOptionalChatGPT(config: SdkChatGPTConfig): SdkChatGPTClient | undefined {
  return siwcLocalModule?.createChatGPT(config);
}

export function createSdkCancelledError(message: string): Error {
  if (siwcLocalModule) {
    return new siwcLocalModule.ChatGPTError("cancelled", message);
  }
  const error = new Error(message) as SdkChatGPTErrorLike;
  error.name = "ChatGPTError";
  error.code = "cancelled";
  error.retryable = false;
  return error;
}

export function isSdkChatGPTError(error: unknown): error is SdkChatGPTErrorLike {
  if (siwcLocalModule && error instanceof siwcLocalModule.ChatGPTError) {
    return true;
  }
  return (
    error instanceof Error
    && error.name === "ChatGPTError"
    && typeof (error as { code?: unknown }).code === "string"
  );
}
