import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { activatePrincipal, captureIdentityLease } from "../../src/lib/identity.ts";

/** Exercise the actual signal passed to fetch and the operation's rejection.
 * A transport that ignores cancellation may still return a late response. */
export async function assertAtlasReadCancellation(t: TestContext, read: (signal: AbortSignal) => Promise<unknown>) {
  const owner = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", username: "synthetic", displayName: "Synthetic" };
  t.after(() => activatePrincipal(undefined));
  for (const cause of ["caller", "identity"]) {
    activatePrincipal(owner);
    const lease = captureIdentityLease();
    const caller = new AbortController();
    const reason = new DOMException("synthetic caller cancelled", "AbortError");
    let signal: AbortSignal | null | undefined;
    const transport = t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal;
      assert.equal(signal?.aborted, false);
      assert.equal(new Headers(init?.headers).get("X-BetterMe-Owner"), owner.id);
      if (cause === "caller") caller.abort(reason);
      else activatePrincipal({ ...owner, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
      return new Response("{}");
    });
    await assert.rejects(read(caller.signal), error => error === (cause === "caller" ? reason : lease.signal.reason));
    assert.equal(transport.mock.callCount(), 1);
    assert.equal(signal?.aborted, true);
    assert.equal(signal?.reason, cause === "caller" ? reason : lease.signal.reason);
    assert.equal(caller.signal.aborted, cause === "caller");
    assert.equal(lease.signal.aborted, cause === "identity");
    transport.mock.restore();
  }
}
