import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import { readAtlasEnvelope, HOSTED_ATLAS_READ_TIMEOUT_MS } from "../src/components/atlas/snapshot-transport";
import { requestDevJobIndex } from "../src/components/atlas/dev-index-bootstrap";
import { SESSION_AUTH_TOKEN } from "../src/lib/runtime-connection";

const origin = "https://atlas-fixture.invalid";
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  mock.restoreAll();
  if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
  else Reflect.deleteProperty(globalThis, "window");
});
function hosted() {
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: new URL(origin), __BETTER_ME_RUNTIME__: { origin, mode: "docker", sessionAuth: true },
  } });
}
const browse = { path: "/api/v1/atlas/browse", body: {} };

test("a stalled hosted index body times out, is canceled, and a read-only retry succeeds", async () => {
  hosted();
  const deadline = new AbortController();
  const timeout = mock.method(AbortSignal, "timeout", () => deadline.signal);
  const caller = new AbortController();
  let cancelled = false;
  let reads = 0;
  mock.method(globalThis, "fetch", async (_url: URL, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get("Authorization"), null);
    assert.equal(options.credentials, "same-origin");
    if (++reads === 1) return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    return Response.json({ ok: true, requestId: "safe-read", value: {} });
  });
  const reading = readAtlasEnvelope(origin, SESSION_AUTH_TOKEN, { signal: caller.signal }, browse);
  await Promise.resolve();
  assert.equal(timeout.mock.calls[0]?.arguments[0], HOSTED_ATLAS_READ_TIMEOUT_MS);
  deadline.abort(new DOMException("Timeout", "TimeoutError"));
  await assert.rejects(reading, /云端岗位索引未及时响应/);
  assert.equal(cancelled, true);
  assert.equal(caller.signal.aborted, false);
  timeout.mock.mockImplementation(() => new AbortController().signal);
  assert.equal((await readAtlasEnvelope(origin, SESSION_AUTH_TOKEN, { signal: caller.signal }, browse)).supported, true);
  assert.equal(reads, 2);
});

test("hosted gateway HTML is not reported as a corrupt job index", async () => {
  hosted();
  mock.method(globalThis, "fetch", async () => new Response("<html>Gateway</html>", { headers: { "Content-Type": "text/html" } }));
  await assert.rejects(readAtlasEnvelope(origin, SESSION_AUTH_TOKEN, {}, browse), /云端入口没有返回岗位索引/);
});

test("a silent hosted bootstrap returns a retryable failure without aborting the caller", async () => {
  hosted();
  const deadline = new AbortController();
  mock.method(AbortSignal, "timeout", () => deadline.signal);
  mock.method(globalThis, "fetch", (_url: URL, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
    signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
  }));
  const controller = new AbortController();
  const result = requestDevJobIndex(controller.signal);
  deadline.abort(new DOMException("Timeout", "TimeoutError"));
  assert.deepEqual(await result, { ok: false, error: "云端岗位服务未及时响应，请重新读取索引。" });
  assert.equal(controller.signal.aborted, false);
});
