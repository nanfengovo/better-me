import { randomUUID } from "node:crypto";
import { JdExtractionError } from "../../../web/src/lib/jd-errors.js";

const unavailable = () => new JdExtractionError({
  code: "browser_unavailable",
  stage: "service",
  message: "BetterMe 内嵌浏览器暂不可用，请重试。",
});

export function createRecruitmentIpcClient() {
  type Pending = (result: { ok: true; value: unknown } | { ok: false }) => void;
  const pending = new Map<string, Pending>();

  process.on("message", (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const reply = message as { type?: unknown; id?: unknown; ok?: unknown; value?: unknown };
    if (reply.type !== "betterme:recruitment-result" || typeof reply.id !== "string") return;
    pending.get(reply.id)?.(reply.ok === true ? { ok: true, value: reply.value } : { ok: false });
  });
  process.once("disconnect", () => {
    for (const finish of pending.values()) finish({ ok: false });
  });

  return (payload: unknown, signal?: AbortSignal): Promise<unknown> => {
    signal?.throwIfAborted();
    if (!process.connected || !process.send || pending.size >= 32) return Promise.reject(unavailable());
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        pending.delete(id);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => { cleanup(); reject(signal?.reason ?? unavailable()); };
      const finish: Pending = reply => {
        cleanup();
        if (reply.ok) resolve(reply.value);
        else reject(unavailable());
      };
      const timeout = setTimeout(() => finish({ ok: false }), 15_000);
      timeout.unref();
      pending.set(id, finish);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      try {
        process.send!({ type: "betterme:recruitment", id, payload }, error => { if (error) finish({ ok: false }); });
      } catch { finish({ ok: false }); }
    });
  };
}
