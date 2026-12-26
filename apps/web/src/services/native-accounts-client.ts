import { z } from "zod";
import {
  NativeProfileIdSchema,
  NativeProviderProfilesStateSchema,
  type NativeProviderId,
  type NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import { readRuntimeConnection } from "../lib/runtime-connection";
import {
  agentOrigin,
  captureIdentityLease,
  currentPrincipal,
  IdentityBoundaryError,
  identityGenerationSnapshot,
  ownedFetch,
} from "../lib/identity";
import { invalidateProbeCache } from "./probe-cache";

export class NativeAccountsClientError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "NativeAccountsClientError";
  }
}

const NativeLoginStatusSchema = z.object({
  state: z.enum(["pending", "complete", "failed"]),
  verificationUrl: z
    .string()
    .max(6000)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          /^https:\/\/auth\.openai\.com\/(?:codex\/)?device$/.test(value) ||
          (url.protocol === "https:" &&
            !url.username &&
            !url.password &&
            !url.hash &&
            !url.port &&
            ((url.hostname === "claude.ai" && url.pathname === "/oauth/authorize") ||
              (url.hostname === "claude.com" && url.pathname === "/cai/oauth/authorize")))
        );
      } catch {
        return false;
      }
    })
    .optional(),
  userCode: z
    .string()
    .regex(/^[A-Z0-9]{4,6}-[A-Z0-9]{4,6}$/)
    .optional(),
  expiresAt: z.number().optional(),
  runtimeId: z.enum(["codex", "claude-code"]).optional(),
  profileId: NativeProfileIdSchema.optional(),
  acceptsCode: z.boolean().optional(),
  errorCode: z.string().max(80).optional(),
  message: z.string().max(1000).optional(),
});

export type NativeLoginStatus = z.infer<typeof NativeLoginStatusSchema>;

export type NativeApiKeyAuthorizationInput = {
  apiKey: string; model: string; endpoint?: string; profileId?: string;
} | {modelProfileId:string;expectedRevision:string;profileId?:string};

export interface NativeAccountsClient {
  listProviders(signal?: AbortSignal): Promise<NativeProviderProfilesState[]>;
  createProfile(
    providerId: NativeProviderId,
    label: string,
    signal?: AbortSignal,
  ): Promise<{ provider: NativeProviderProfilesState; createdProfileId: string }>;
  selectProfile(
    providerId: NativeProviderId,
    profileId: string,
    signal?: AbortSignal,
  ): Promise<{ provider: NativeProviderProfilesState }>;
  deleteProfile(
    providerId: NativeProviderId,
    profileId: string,
    signal?: AbortSignal,
  ): Promise<{ provider: NativeProviderProfilesState }>;
  startLogin(
    providerId: "claude-code" | "codex",
    options?: { profileId?: string },
    signal?: AbortSignal,
  ): Promise<NativeLoginStatus>;
  submitClaudeCode(
    code: string,
    options?: { profileId?: string },
    signal?: AbortSignal,
  ): Promise<{ submitted: boolean }>;
  loginStatus(
    providerId: "claude-code" | "codex",
    signal?: AbortSignal,
    options?: { profileId?: string },
  ): Promise<NativeLoginStatus>;
  cancelLogin(
    providerId: "claude-code" | "codex",
    signal?: AbortSignal,
    options?: { profileId?: string },
  ): Promise<void>;
  authorizeApiKey(
    providerId: NativeProviderId,
    input: NativeApiKeyAuthorizationInput,
    signal?: AbortSignal,
  ): Promise<void>;
  disconnect(
    providerId: NativeProviderId,
    profileId?: string,
    signal?: AbortSignal,
  ): Promise<void>;
}

const NATIVE_ACCOUNTS_EVENT = "betterme:native-accounts-state";
const NATIVE_ACCOUNTS_STORAGE_KEY = "betterme.native-accounts-state-change";

export function notifyNativeAccountsChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(NATIVE_ACCOUNTS_EVENT));
    try {
      window.localStorage.setItem(NATIVE_ACCOUNTS_STORAGE_KEY, crypto.randomUUID());
    } catch {
      /* Same-window notification still works. */
    }
  }
}

export function onNativeAccountsChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === NATIVE_ACCOUNTS_STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(NATIVE_ACCOUNTS_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(NATIVE_ACCOUNTS_EVENT, listener);
  };
}

function attachCallerSignal<T>(
  shared: { promise: Promise<T>; controller: AbortController; waiters: number },
  callerSignal?: AbortSignal,
  assertLease?: () => void,
): Promise<T> {
  if (callerSignal?.aborted) {
    return Promise.reject(
      callerSignal.reason ?? new DOMException("The operation was aborted.", "AbortError"),
    );
  }
  shared.waiters += 1;
  let released = false;
  const release = (aborted: boolean) => {
    if (released) return;
    released = true;
    shared.waiters = Math.max(0, shared.waiters - 1);
    if (aborted && shared.waiters === 0) {
      shared.controller.abort();
    }
  };
  if (!callerSignal) {
    return shared.promise
      .then((val) => {
        assertLease?.();
        return val;
      })
      .finally(() => release(false));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      release(true);
      reject(callerSignal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    shared.promise.then(
      (val) => {
        callerSignal.removeEventListener("abort", onAbort);
        release(false);
        try {
          assertLease?.();
          resolve(val);
        } catch (err) {
          reject(err);
        }
      },
      (err) => {
        callerSignal.removeEventListener("abort", onAbort);
        release(false);
        reject(err);
      },
    );
  });
}

const ProvidersListResponseSchema = z.object({
  providers: z.array(NativeProviderProfilesStateSchema),
});
const CreatedProfileResponseSchema = z.object({
  provider: NativeProviderProfilesStateSchema,
  createdProfileId: z.string().min(1),
});
const ProviderResponseSchema = z.object({
  provider: NativeProviderProfilesStateSchema,
});
const SubmittedCodeResponseSchema = z.object({
  submitted: z.boolean(),
});

export function createNativeAccountsClient(
  options: { baseUrl?: string; fetch?: typeof fetch } = {},
): NativeAccountsClient {
  const inflightProviders = new Map<
    string,
    {
      promise: Promise<NativeProviderProfilesState[]>;
      controller: AbortController;
      waiters: number;
    }
  >();

  async function request<Schema extends z.ZodTypeAny>(
    route: string,
    schema: Schema,
    reqOptions?: { method?: "GET" | "POST" | "DELETE"; body?: unknown; signal?: AbortSignal },
  ): Promise<z.output<Schema>> {
    const connection = readRuntimeConnection();
    const method = reqOptions?.method ?? (reqOptions?.body === undefined ? "GET" : "POST");
    const signal = reqOptions?.signal;
    const timeoutMs = route.endsWith("/login") && method === "POST" ? 60_000 : 20_000;
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await ownedFetch(
        `${options.baseUrl ?? agentOrigin()}/api/v1/agent/understanding/native${route}`,
        {
          method,
          credentials: "include",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          headers: {
            Authorization: `Bearer ${connection?.agentToken ?? "better-me-agent-token"}`,
            "Content-Type": "application/json",
          },
          ...(reqOptions?.body === undefined ? {} : { body: JSON.stringify(reqOptions.body) }),
        },
        options.fetch ?? fetch,
      );
      const payload: unknown = await response.json().catch((error: unknown) => {
        if (error instanceof IdentityBoundaryError) throw error;
        return undefined;
      });
      if (!response.ok) {
        const record =
          payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined;
        const code = typeof record?.error === "string" ? record.error : undefined;
        const message =
          typeof record?.message === "string"
            ? record.message
            : "本机 CLI 多账号服务未接受请求。请检查本机服务连接或账号授权状态；不会切换付费 API。";
        throw new NativeAccountsClientError(message, code, response.status);
      }
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        throw new NativeAccountsClientError(
          "本机 CLI 多账号服务返回格式不完整，未采用结果；不会自动切换提供方。",
          "invalid_response",
          response.status,
        );
      }
      return parsed.data;
    } catch (error) {
      if (
        signal?.aborted ||
        error instanceof NativeAccountsClientError ||
        error instanceof IdentityBoundaryError
      ) {
        throw error;
      }
      throw new NativeAccountsClientError(
        timeout.aborted
          ? "本机 CLI 账号请求超时，状态尚未确认；输入已保留，不会自动重发。"
          : "暂时无法连接本机 CLI 账号服务，输入已保留；不会切换付费 API。",
        timeout.aborted ? "timeout" : "unavailable",
      );
    }
  }

  return {
    listProviders: (signal?: AbortSignal) => {
      const lease = captureIdentityLease();
      const dedupKey = `${currentPrincipal()?.id ?? "anon"}:${identityGenerationSnapshot()}`;
      let entry = inflightProviders.get(dedupKey);
      if (!entry) {
        const controller = new AbortController();
        const created = {
          controller,
          waiters: 0,
          promise: request("/profiles", ProvidersListResponseSchema, {
            method: "GET",
            signal: controller.signal,
          })
            .then((res) => res.providers)
            .finally(() => {
              if (inflightProviders.get(dedupKey) === created) inflightProviders.delete(dedupKey);
            }),
        };
        void created.promise.catch(() => undefined);
        inflightProviders.set(dedupKey, created);
        entry = created;
      }
      return attachCallerSignal(entry, signal, lease.assert);
    },

    createProfile: async (providerId, label, signal) => {
      const result = await request(
        `/${encodeURIComponent(providerId)}/profiles`,
        CreatedProfileResponseSchema,
        { method: "POST", body: { label }, signal },
      );
      invalidateProbeCache("understanding:capabilities");
      return result;
    },

    selectProfile: async (providerId, profileId, signal) => {
      const result = await request(
        `/${encodeURIComponent(providerId)}/profiles/select`,
        ProviderResponseSchema,
        { method: "POST", body: { profileId }, signal },
      );
      invalidateProbeCache("understanding:capabilities");
      return result;
    },

    deleteProfile: async (providerId, profileId, signal) => {
      const result = await request(
        `/${encodeURIComponent(providerId)}/profiles/${encodeURIComponent(profileId)}`,
        ProviderResponseSchema,
        { method: "DELETE", signal },
      );
      invalidateProbeCache("understanding:capabilities");
      return result;
    },

    startLogin: async (providerId, loginOptions, signal) => {
      const profileId = loginOptions?.profileId?.trim();
      const result = await request(
        `/${encodeURIComponent(providerId)}/login`,
        NativeLoginStatusSchema,
        {
          method: "POST",
          body: { consent: true, ...(profileId ? { profileId } : {}) },
          signal,
        },
      );
      invalidateProbeCache("understanding:capabilities");
      return result;
    },

    submitClaudeCode: async (code, submitOptions, signal) => {
      const profileId = submitOptions?.profileId?.trim();
      const result = await request(
        "/claude-code/login-code",
        SubmittedCodeResponseSchema,
        {
          method: "POST",
          body: { code, ...(profileId ? { profileId } : {}) },
          signal,
        },
      );
      invalidateProbeCache("understanding:capabilities");
      return result;
    },

    loginStatus: (providerId, signal, statusOptions) => {
      const profileId = statusOptions?.profileId?.trim();
      const query = profileId ? `?profileId=${encodeURIComponent(profileId)}` : "";
      return request(`/${encodeURIComponent(providerId)}/login${query}`, NativeLoginStatusSchema, {
        method: "GET",
        signal,
      });
    },

    cancelLogin: async (providerId, signal, cancelOptions) => {
      const profileId = cancelOptions?.profileId?.trim();
      const query = profileId ? `?profileId=${encodeURIComponent(profileId)}` : "";
      await request(`/${encodeURIComponent(providerId)}/login${query}`, z.unknown(), {
        method: "DELETE",
        signal,
      });
      invalidateProbeCache("understanding:capabilities");
    },

    authorizeApiKey: async (providerId, input, signal) => {
      const profileId = input.profileId?.trim();
      await request(`/${encodeURIComponent(providerId)}/authorization`, z.unknown(), {
        method: "POST",
        body: "modelProfileId" in input ? {
          mode:"saved-model-profile",consent:true,modelProfileId:input.modelProfileId,expectedRevision:input.expectedRevision,
          ...(profileId?{profileId}:{})
        } : {
          mode: "api-key",
          consent: true,
          apiKey: input.apiKey,
          model: input.model,
          ...(input.endpoint ? { endpoint: input.endpoint } : {}),
          ...(profileId ? { profileId } : {}),
        },
        signal,
      });
      invalidateProbeCache("understanding:capabilities");
    },

    disconnect: async (providerId, profileId, signal) => {
      const trimmed = profileId?.trim();
      const query = trimmed ? `?profileId=${encodeURIComponent(trimmed)}` : "";
      await request(`/${encodeURIComponent(providerId)}/authorization${query}`, z.unknown(), {
        method: "DELETE",
        signal,
      });
      invalidateProbeCache("understanding:capabilities");
    },
  };
}

export const defaultNativeAccountsClient: NativeAccountsClient = createNativeAccountsClient();
