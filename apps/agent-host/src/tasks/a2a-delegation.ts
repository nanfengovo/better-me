import { createHash, randomUUID } from "node:crypto";
import type http from "node:http";
import { z } from "zod";
import { disclosureViolations, redactDisclosureText } from "../privacy/content-guard.js";
import type { StudioArtifactStore } from "../career-studio/storage.js";
import type { ControlledRemoteTransport } from "../sources/remote-transport.js";
import { CareerTaskError } from "./evidence.js";

const publicJd = z.string().trim().min(20).max(60_000);
const peerId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const A2aPeerSchema = z.object({
  id: peerId,
  endpoint: z.url().max(2000).refine(value => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  }),
  tokenEnvironment: z.string().regex(/^BETTERME_A2A_PEER_[A-Z0-9_]+_TOKEN$/).optional(),
}).strict();
export type A2aPeer = z.infer<typeof A2aPeerSchema>;

const command = z.object({ peerId, messageId: z.uuid(), publicJd, consent: z.literal(true) }).strict();
const remoteTask = z.object({
  id: z.string().min(1).max(240), contextId: z.string().min(1).max(240),
  status: z.object({ state: z.string().regex(/^TASK_STATE_[A-Z_]{1,40}$/) }).passthrough(),
}).passthrough();
const responseHeader = { jsonrpc: z.literal("2.0"), id: z.string() };
const resultEnvelope = z.object({
  ...responseHeader,
  result: z.union([
    z.object({ task: remoteTask }).strict(),
    z.object({ message: z.object({ role: z.literal("ROLE_AGENT"), parts: z.array(z.object({ data: z.unknown().optional(),
      text: z.string().optional() }).passthrough()).min(1).max(30) }).passthrough() }).strict(),
  ]),
}).strict();

// Only errors that explicitly reject the request establish a terminal receipt.
// Internal errors may have occurred after a task was created.
const refusalEnvelope = z.object({
  ...responseHeader,
  error: z.object({
    code: z.int().refine(code => [-32600, -32601, -32602, -32003, -32004, -32005, -32006, -32007, -32008, -32009].includes(code)),
    message: z.string(), data: z.unknown().optional(),
  }).strict(),
}).strict();
const taskEnvelope = z.object({ ...responseHeader, result: remoteTask }).strict();
const pollableTaskStates = new Set(["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED"]);
const recordKind = "a2a-outbound-jd";
type Delegation = {
  requestHash: string;
  peerId: string;
  peerHash?: string;
  nextPollAt?: number;
  phase: "outcome_unknown" | "received" | "rejected";
  errorCode?: number;
  result?: z.infer<typeof resultEnvelope>["result"];
};
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

type Dependencies = {
  peers: () => Promise<readonly A2aPeer[]>;
  transport: Pick<ControlledRemoteTransport, "request">;
  store: () => Pick<StudioArtifactStore, "get" | "put">;
  readBody: (request: http.IncomingMessage) => Promise<unknown>;
  sendJson: (response: http.ServerResponse, status: number, value: unknown) => void;
};

export function createA2aDelegationHandler(deps: Dependencies) {
  async function configuredPeer(id: string) {
    const peer = (await deps.peers()).find(item => item.id === id);
    if (!peer) throw new CareerTaskError("a2a_peer_not_configured", 404);
    return A2aPeerSchema.parse(peer);
  }
  async function verifyPeer(selected: A2aPeer, assertLease: () => Promise<void>) {
    if (fingerprint(await configuredPeer(selected.id)) !== fingerprint(selected)) {
      throw new CareerTaskError("a2a_peer_configuration_changed", 409);
    }
    await assertLease();
  }
  function credential(selected: A2aPeer) {
    const token = selected.tokenEnvironment && process.env[selected.tokenEnvironment];
    if (selected.tokenEnvironment && (!token || token.length > 8192 || /[\r\n]/.test(token))) {
      throw new CareerTaskError("a2a_peer_auth_unavailable", 503);
    }
    return token;
  }
  async function exchange(
    res: http.ServerResponse, selected: A2aPeer, token: string | undefined,
    id: string, method: "SendMessage" | "GetTask", params: unknown, assertLease: () => Promise<void>,
  ): Promise<unknown> {
    const cancellation = new AbortController();
    const onClose = () => cancellation.abort();
    res.once("close", onClose);
    try {
      await verifyPeer(selected, assertLease);
      if (res.destroyed) return;
      let received: unknown;
      try {
        const response = await deps.transport.request({
          url: selected.endpoint, method: "POST", followRedirects: false, maxRedirects: 0, timeoutMs: 9000,
          maxResponseBytes: 256_000, signal: cancellation.signal,
          headers: { "Content-Type": "application/json", "A2A-Version": "1.0", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        });
        if (response.status === 200) received = response.json();
        else if (response.status >= 400 && response.status < 500) {
          received = refusalEnvelope.safeParse(response.json()).data;
        }
      } catch {
        // A transport error cannot establish whether a remote task was created.
      }
      await verifyPeer(selected, assertLease);
      if (!cancellation.signal.aborted) return received;
    } finally {
      res.off("close", onClose);
    }
  }
  function send(res: http.ServerResponse, id: string, saved: Delegation) {
    if (res.destroyed) return;
    deps.sendJson(res, saved.phase === "outcome_unknown" ? 202 : 200, {
      delegationId: id, peerId: saved.peerId, status: saved.phase, trust: "external_untrusted",
      ...(saved.phase === "rejected" ? { errorCode: saved.errorCode } : {}),
      ...(saved.result ? { result: saved.result } : {}),
    });
  }
  return async (req: http.IncomingMessage, res: http.ServerResponse, suffix: string, assertLease: () => Promise<void>) => {
    if (suffix === "/peers" && req.method === "GET") {
      const peers = await deps.peers();
      await assertLease();
      deps.sendJson(res, 200, { peers: peers.map(({ id, endpoint }) => ({ id, endpoint })), operation: "public-jd" });
      return true;
    }
    if (suffix === "/delegations" && (req.method === "GET" || req.method === "POST")) {
      const id = z.uuid().parse(new URL(req.url ?? "", "http://localhost").searchParams.get("id"));
      const store = deps.store();
      const saved = store.get<Delegation>(recordKind, id);
      if (!saved) throw new CareerTaskError("a2a_delegation_not_found", 404);
      const current = saved.value;
      const task = current.result && "task" in current.result ? current.result.task : undefined;
      if (req.method === "GET" || !task || !pollableTaskStates.has(task.status.state) || (current.nextPollAt ?? 0) > Date.now()) {
        await assertLease();
        send(res, id, current);
        return true;
      }
      const selected = await configuredPeer(current.peerId);
      if (current.peerHash !== fingerprint(selected)) throw new CareerTaskError("a2a_peer_configuration_changed", 409);
      const token = credential(selected);
      await assertLease();
      const active = store.put(recordKind, id, saved.revision, { ...current, nextPollAt: Date.now() + 5000 });
      const rpcId = randomUUID();
      const refreshed = taskEnvelope.safeParse(await exchange(res, selected, token, rpcId, "GetTask",
        { id: task.id, historyLength: 0 }, assertLease));
      if (!refreshed.success || refreshed.data.id !== rpcId ||
          refreshed.data.result.id !== task.id || refreshed.data.result.contextId !== task.contextId) {
        send(res, id, store.get<Delegation>(recordKind, id)?.value ?? current);
        return true;
      }
      const latest = store.get<Delegation>(recordKind, id);
      const result = latest?.revision === active.revision
        ? store.put(recordKind, id, active.revision, { ...active.value, result: { task: refreshed.data.result } }).value
        : latest?.value ?? current;
      send(res, id, result);
      return true;
    }
    if (suffix !== "/delegate" || req.method !== "POST") return false;

    const input = command.parse(await deps.readBody(req));
    if (disclosureViolations(input.publicJd).length || /^[^\n]*\b(?:NDA|Confidential)\b/im.test(input.publicJd) ||
        redactDisclosureText(input.publicJd, []).redactions.length) throw new CareerTaskError("a2a_public_jd_required", 422);
    const selected = await configuredPeer(input.peerId);
    await assertLease();
    const store = deps.store();
    const requestHash = fingerprint([selected, input.publicJd]);
    const previous = store.get<Delegation>(recordKind, input.messageId);
    if (previous) {
      if (previous.value.requestHash !== requestHash) throw new CareerTaskError("a2a_delegation_changed", 409);
      send(res, input.messageId, previous.value);
      return true;
    }
    const token = credential(selected);
    const pending: Delegation = { phase: "outcome_unknown", requestHash, peerId: input.peerId, peerHash: fingerprint(selected) };
    // Persist intent before the send. A timeout or crash leaves a receipt
    // with unknown outcome and never replays the external request.
    try { store.put(recordKind, input.messageId, 0, pending); }
    catch (error) {
      const concurrent = store.get<Delegation>(recordKind, input.messageId);
      if (!concurrent) throw error;
      if (concurrent.value.requestHash !== requestHash) throw new CareerTaskError("a2a_delegation_changed", 409);
      send(res, input.messageId, concurrent.value);
      return true;
    }
    const value = await exchange(res, selected, token, input.messageId, "SendMessage", {
      message: { messageId: input.messageId, role: "ROLE_USER", parts: [{ text: input.publicJd, mediaType: "text/plain" }] },
      configuration: { returnImmediately: true, acceptedOutputModes: ["application/json"] },
    }, assertLease);
    const parsed = resultEnvelope.safeParse(value);
    if (!parsed.success || parsed.data.id !== input.messageId) {
      const refusal = refusalEnvelope.safeParse(value);
      if (refusal.success && refusal.data.id === input.messageId) {
        const rejected: Delegation = { ...pending, phase: "rejected", errorCode: refusal.data.error.code };
        store.put(recordKind, input.messageId, 1, rejected);
        send(res, input.messageId, rejected);
        return true;
      }
      send(res, input.messageId, pending);
      return true;
    }
    const saved: Delegation = { ...pending, phase: "received", result: parsed.data.result };
    store.put(recordKind, input.messageId, 1, saved);
    send(res, input.messageId, saved);
    return true;
  };
}
