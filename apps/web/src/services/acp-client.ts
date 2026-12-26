import type { z } from "zod";
import {
  AgentExecutionEventSchema,
  AntigravityAcpStateSchema,
  AntigravityLoginResultSchema,
  type AgentExecutionEvent,
  type AntigravityAcpState,
  type AntigravityAuthMethodId,
  type AntigravityLoginResult,
} from "@better-me/agent-contracts";
import { readRuntimeConnection } from "../lib/runtime-connection";
import { beginBmuiStaticTransport,type BmuiTransportScope } from "../lib/bmui-static-preview";
import {beginOfflineHtmlPreviewTransport,type OfflineHtmlTransportScope} from "../lib/offline-html-preview-transport";
import { recordPetExecutionProgress, recordPetTaskEffort } from "../lib/pet-task-activity";
import {
  agentOrigin,
  captureIdentity,
  captureIdentityLease,
  currentPrincipal,
  IdentityBoundaryError,
  identityGenerationSnapshot,
  ownedFetch,
} from "../lib/identity";

export class AntigravityAcpClientError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AntigravityAcpClientError";
  }
}

export interface AntigravityLoginOptions {
  profileId?: string;
  newProfile?: boolean;
  label?: string;
}

export interface AntigravityAcpClient {
  state(signal?: AbortSignal, profileId?: string): Promise<AntigravityAcpState>;
  probe(signal?: AbortSignal, profileId?: string): Promise<AntigravityAcpState>;
  models(signal?: AbortSignal): Promise<AntigravityAcpState>;
  login(
    method?: AntigravityAuthMethodId,
    signal?: AbortSignal,
    options?: AntigravityLoginOptions,
  ): Promise<AntigravityLoginResult>;
  loginStatus?(signal?: AbortSignal, profileId?: string): Promise<AntigravityLoginResult>;
  cancelLogin?(signal?: AbortSignal): Promise<AntigravityLoginResult>;
  createProfile?(label: string, signal?: AbortSignal): Promise<AntigravityAcpState>;
  selectProfile?(profileId: string, signal?: AbortSignal): Promise<AntigravityAcpState>;
  deleteProfile?(profileId: string, signal?: AbortSignal): Promise<AntigravityAcpState>;
}

const ANTIGRAVITY_STATE_EVENT = "betterme:antigravity-state";
const ANTIGRAVITY_STORAGE_KEY = "betterme.antigravity-state-change";

export function notifyAntigravityStateChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ANTIGRAVITY_STATE_EVENT));
    try {
      window.localStorage.setItem(ANTIGRAVITY_STORAGE_KEY, crypto.randomUUID());
    } catch {
      /* Same-window notification still works. */
    }
  }
}

export function onAntigravityStateChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === ANTIGRAVITY_STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(ANTIGRAVITY_STATE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(ANTIGRAVITY_STATE_EVENT, listener);
  };
}

function attachCallerSignal<T>(
  shared: { promise: Promise<T>; controller: AbortController; waiters: number },
  callerSignal?: AbortSignal,
  assertLease?: () => void,
): Promise<T> {
  if (callerSignal?.aborted) {
    return Promise.reject(callerSignal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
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

export function createAntigravityAcpClient(
  options: { baseUrl?: string; fetch?: typeof fetch } = {},
): AntigravityAcpClient {
  const inflightStates = new Map<
    string,
    {
      promise: Promise<AntigravityAcpState>;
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
    const timeoutMs = route === "/login" ? 120_000 : route === "/probe" || route === "/models" ? 45_000 : 20_000;
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await ownedFetch(
        `${options.baseUrl ?? agentOrigin()}/api/v1/agent/antigravity${route}`,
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
      const payload: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined;
        const code = typeof record?.error === "string" ? record.error : undefined;
        const message =
          typeof record?.message === "string"
            ? record.message
            : "Antigravity ACP 本机服务未接受请求。请检查连接或登录状态；不会切换付费 API。";
        throw new AntigravityAcpClientError(message, code, response.status);
      }
      const parsed = schema.safeParse(payload);
      if (!parsed.success) {
        throw new AntigravityAcpClientError(
          "Antigravity ACP 服务返回格式不完整，未采用结果；不会自动切换提供方。",
          "invalid_response",
          response.status,
        );
      }
      return parsed.data;
    } catch (error) {
      if (signal?.aborted || error instanceof AntigravityAcpClientError || error instanceof IdentityBoundaryError) {
        throw error;
      }
      throw new AntigravityAcpClientError(
        timeout.aborted
          ? "Antigravity ACP 请求超时，状态尚未确认；输入已保留，不会自动重发。"
          : "无法连接本机 Antigravity ACP 服务，输入已保留；不会切换付费 API。",
        timeout.aborted ? "timeout" : "unavailable",
      );
    }
  }

  return {
    state: (signal?: AbortSignal, profileId?: string) => {
      const lease = captureIdentityLease();
      const trimmed = profileId?.trim() || "";
      const dedupKey = `${currentPrincipal()?.id ?? "anon"}:${identityGenerationSnapshot()}:${trimmed}`;
      const route = trimmed ? `/state?profileId=${encodeURIComponent(trimmed)}` : "/state";
      let entry = inflightStates.get(dedupKey);
      if (!entry) {
        const controller = new AbortController();
        const created = {
          controller,
          waiters: 0,
          promise: request(route, AntigravityAcpStateSchema, {
            method: "GET",
            signal: controller.signal,
          }).finally(() => {
            if (inflightStates.get(dedupKey) === created) inflightStates.delete(dedupKey);
          }),
        };
        void created.promise.catch(() => undefined);
        inflightStates.set(dedupKey, created);
        entry = created;
      }
      return attachCallerSignal(entry, signal, lease.assert);
    },
    probe: (signal?: AbortSignal, profileId?: string) => {
      const trimmed = profileId?.trim() || "";
      return request("/probe", AntigravityAcpStateSchema, {
        method: "POST",
        body: trimmed ? { profileId: trimmed } : {},
        signal,
      });
    },
    models: (signal?: AbortSignal) =>
      request("/models", AntigravityAcpStateSchema, { method: "POST", body: {}, signal }),
    createProfile: (label: string, signal?: AbortSignal) =>
      request("/profiles", AntigravityAcpStateSchema, {
        method: "POST",
        body: { label },
        signal,
      }),
    selectProfile: (profileId: string, signal?: AbortSignal) =>
      request("/profiles/select", AntigravityAcpStateSchema, {
        method: "POST",
        body: { profileId },
        signal,
      }),
    deleteProfile: (profileId: string, signal?: AbortSignal) =>
      request(`/profiles/${encodeURIComponent(profileId)}`, AntigravityAcpStateSchema, {
        method: "DELETE",
        signal,
      }),
    login: (
      method?: AntigravityAuthMethodId,
      signal?: AbortSignal,
      loginOptions?: AntigravityLoginOptions,
    ) => {
      const body: Record<string, unknown> = {
        ...(method ? { method } : {}),
        ...(loginOptions?.profileId ? { profileId: loginOptions.profileId } : {}),
        ...(loginOptions?.newProfile ? { newProfile: true } : {}),
        ...(loginOptions?.label ? { label: loginOptions.label } : {}),
      };
      return request("/login", AntigravityLoginResultSchema, {
        method: "POST",
        body,
        signal,
      });
    },
    loginStatus: (signal?: AbortSignal, profileId?: string) => {
      const trimmed = profileId?.trim() || "";
      const route = trimmed ? `/login/status?profileId=${encodeURIComponent(trimmed)}` : "/login/status";
      return request(route, AntigravityLoginResultSchema, { method: "GET", signal });
    },
    cancelLogin: (signal?: AbortSignal) =>
      request("/login/cancel", AntigravityLoginResultSchema, { method: "POST", body: {}, signal }),
  };
}

export const defaultAntigravityAcpClient: AntigravityAcpClient = createAntigravityAcpClient();

function emitExecutionSseFrame(frame: string, onEvent: (event: AgentExecutionEvent) => void, onMalformed?:()=>void): void {
  const dataLines: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return;
  try {
    const raw: unknown = JSON.parse(dataLines.join("\n"));
    const parsed = AgentExecutionEventSchema.safeParse(raw);
    if (parsed.success) {
      onEvent(parsed.data);
    }else onMalformed?.();
  } catch {
    // Keep ordinary observation tolerant, but a static author consumer must
    // not retain its last view across a malformed/unknown observation gap.
    onMalformed?.();
  }
}

/**
 * Connects to `GET /api/v1/agent/tasks/:taskId/stream?after=<seq>` and streams
 * validated `AgentExecutionEvent`s to `onEvent`.
 *
 * Silently resolves on 404/unsupported/network/abort so callers and unit tests
 * without a live SSE endpoint never fail or block task completion.
 */
export async function streamTaskExecutionEvents(
  taskId: string,
  onEvent: (event: AgentExecutionEvent) => void,
  options?: { after?: number; signal?: AbortSignal; baseUrl?: string; fetch?: typeof fetch; onHistoryReset?: () => void; bmuiStaticPreview?:BmuiTransportScope; offlineHtmlPreview?:OfflineHtmlTransportScope },
): Promise<void> {
  if (!taskId || options?.signal?.aborted) return;
  let assertIdentity: (() => void) | undefined;
  try {
    assertIdentity = captureIdentity();
  } catch {
    return;
  }
  const connection = readRuntimeConnection();
  const after = typeof options?.after === "number" && options.after >= 0 ? Math.floor(options.after) : 0;
  const query = new URLSearchParams({ after: String(after) });
  const baseUrl = options?.baseUrl ?? agentOrigin();
  const url = `${baseUrl}/api/v1/agent/tasks/${encodeURIComponent(taskId)}/stream?${query.toString()}`;

  let response: Response;
  try {
    response = await ownedFetch(
      url,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${connection?.agentToken ?? "better-me-agent-token"}`,
          Accept: "text/event-stream",
        },
        signal: options?.signal,
      },
      options?.fetch ?? fetch,
    );
  } catch {
    return;
  }

  if (!response.ok || !response.body) return;

  const reader = response.body.getReader();
  // Static transport permission is issued only for an explicitly opted-in,
  // already authenticated task snapshot. Never infer it from a wire token.
  const bmui=options?.bmuiStaticPreview?.taskId===taskId&&response.headers.get("content-type")?.startsWith("text/event-stream")
    ?beginBmuiStaticTransport(options.bmuiStaticPreview,options.signal):undefined;
  const offline=options?.offlineHtmlPreview?.taskId===taskId&&response.headers.get("content-type")?.startsWith("text/event-stream")
    ?beginOfflineHtmlPreviewTransport(options.offlineHtmlPreview,options.signal):undefined;
  const closeTemporary=()=>{bmui?.close();offline?.close();};
  let lastSeen = after;
  const observe = (event: AgentExecutionEvent) => {
    if (event.taskId && event.taskId !== taskId || event.seq <= lastSeen) return;
    lastSeen = event.seq;
    if(event.type==="bmui_static_preview"){
      if(bmui?.bind(event))onEvent(event);
      return;
    }
    if(event.type==="offline_html_preview"){
      if(offline?.bind(event))onEvent(event);
      return;
    }
    if(event.type==="completed"||event.type==="error")closeTemporary();
    if (event.type === "effort_applied") recordPetTaskEffort(taskId, event);
    else recordPetExecutionProgress(taskId, event);
    onEvent(event);
  };
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      assertIdentity();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      if (buffer.length > 256_000) break;
      for (const frame of frames) {
        if (frame.length > 256_000) throw Error("execution_event_too_large");
        assertIdentity();
        if (/^event:\s*history_reset\s*$/m.test(frame)) {
          lastSeen = 0;
          closeTemporary(); // unknown observation gap cannot revive a temporary author unit
          options?.onHistoryReset?.();
        }
        else emitExecutionSseFrame(frame, observe,closeTemporary);
        assertIdentity();
      }
    }
    buffer += decoder.decode();
    assertIdentity();
    if (buffer.trim()) {
      emitExecutionSseFrame(buffer, observe,closeTemporary);
    }
  } catch {
    // Aborted, identity-switched, or closed SSE stream ends cleanly.
  } finally {
    closeTemporary();
    void reader.cancel().catch(() => undefined);
    try {
      reader.releaseLock();
    } catch {
      /* Reader already released. */
    }
  }
}
