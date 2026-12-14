import { createHash } from "node:crypto";
import type { PhoneJobCollector } from "../phone-use/collector.js";

// Use the collector's existing scoped checkpoint key for retry resolution.
// The original chat message ID and the session cookie stay out of the record.
export function phoneCollectionSessionId(requester: string, requestId: string): string {
  const digest = createHash("sha256").update(JSON.stringify([requester, requestId])).digest("hex");
  return `phone-collect-${digest}`;
}

type Start = () => ReturnType<PhoneJobCollector["startCollection"]>;
const pendingStarts = new WeakMap<PhoneJobCollector, Map<string, ReturnType<Start>>>();

export async function startPhoneCollectionOnce(
  collector: PhoneJobCollector,
  ownerId: string,
  requester: string,
  requestId: string | undefined,
  start: Start,
) {
  if (!requestId) return start();
  const id = phoneCollectionSessionId(requester, requestId);
  const pending = pendingStarts.get(collector) ?? new Map<string, ReturnType<Start>>();
  const inFlight = pending.get(id);
  if (inFlight) return inFlight;
  const { session } = collector.getCollectionStatus(ownerId, id);
  if (session) return { ok: true, session };
  const started = start();
  pending.set(id, started);
  pendingStarts.set(collector, pending);
  try {
    return await started;
  } finally {
    pending.delete(id);
  }
}
