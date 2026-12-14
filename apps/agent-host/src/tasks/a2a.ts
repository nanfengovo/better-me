import { createHash } from "node:crypto";
import type http from "node:http";
import { z } from "zod";
import type { StudioArtifactStore } from "../career-studio/storage.js";
import { A2UI_MEDIA } from "../kernel/a2ui-interop.js";
import { a2uiExtensions, jdPresentation, uiPart } from "./a2ui-a2a.js";
import { structureMatchJd } from "../kernel/jd-match.js";

const supportedVersion = "1.0";
const rpc = z.object({
  jsonrpc: z.literal("2.0"), id: z.union([z.string().max(200), z.number().int(), z.null()]),
  method: z.string().max(120), params: z.unknown().optional(),
}).strict();
const messageRequest = z.object({
  message: z.object({
    messageId: z.string().min(1).max(200),
    role: z.literal("ROLE_USER"),
    metadata: z.record(z.string(), z.unknown()).optional(),
    contextId: z.string().min(1).max(200).optional(),
    extensions: z.array(z.string().max(512)).max(16).optional(),
    parts: z.tuple([z.union([uiPart, z.object({
      text: z.string().trim().min(20).max(120_000), mediaType: z.literal("text/plain").optional(),
    }).strict()])]),
  }).strict(),
  configuration: z.object({
    acceptedOutputModes: z.array(z.string().max(80)).max(10).optional(),
    returnImmediately: z.boolean().optional(),
  }).optional(),
}).strict();

const a2aDelegationKind = "a2a-jd-delegation";
const delegationId = z.string().regex(/^a2a_[0-9a-f]{64}$/);
const taskReference = z.object({ id: delegationId, historyLength: z.number().int().nonnegative().optional() }).strict();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Delegation = {
  requestHash: string;
  task: {
    id: string;
    contextId: string;
    status: { state: "TASK_STATE_COMPLETED"; timestamp: string };
    artifacts: Array<{ artifactId: string; parts: Array<{ data: ReturnType<typeof structureMatchJd>; mediaType: "application/json" }> }>;
  };
};

type Dependencies = {
  serverOrigin?: () => string;
  ownerId: string;
  a2aDelegations?: () => Pick<StudioArtifactStore, "get" | "put">;
  readBody: (req: http.IncomingMessage) => Promise<unknown>;
  sendJson: (res: http.ServerResponse, status: number, value: unknown) => void;
};

export async function handleA2a(
  req: http.IncomingMessage, res: http.ServerResponse, pathname: string, root: string,
  deps: Dependencies, assertLease: () => Promise<void>,
) {
  const endpoint = `${root}/a2a`;
  if (pathname === `${endpoint}/agent-card.json` && req.method === "GET" && deps.serverOrigin) {
    await assertLease();
    deps.sendJson(res, 200, {
      name: "BetterMe JD Parser", description: "Structures a caller-supplied job description.",
      version: "1.0.0", capabilities: { streaming: false, pushNotifications: false, extensions: a2uiExtensions },
      supportedInterfaces: [{
        url: new URL(endpoint, deps.serverOrigin()).href, protocolBinding: "JSONRPC", protocolVersion: supportedVersion,
      }],
      defaultInputModes: ["text/plain", A2UI_MEDIA], defaultOutputModes: ["application/json", A2UI_MEDIA],
      skills: [{ id: "structure-job-description", name: "Structure job description", description: "Extracts job requirements from supplied text.", tags: ["jobs"] }],
    });
    return true;
  }
  if (pathname !== endpoint || req.method !== "POST") return false;
  const failure = (id: string | number | null, code: number, message: string) => {
    deps.sendJson(res, 200, { jsonrpc: "2.0", id, error: { code, message } });
    return true;
  };
  let body: unknown;
  try { body = await deps.readBody(req); } catch (error) {
    if (error instanceof SyntaxError) return failure(null, -32700, "Invalid JSON payload");
    throw error;
  }
  const request = rpc.safeParse(body);
  if (!request.success) return failure(null, -32600, "Invalid Request");
  const { id, method, params } = request.data;
  if (req.headers["a2a-version"] !== supportedVersion) return failure(id, -32009, "A2A version not supported");
  if (method === "GetTask" || method === "CancelTask") {
    const reference = taskReference.safeParse(params);
    if (!reference.success) return failure(id, -32602, "Invalid delegated task reference");
    await assertLease();
    const record = deps.a2aDelegations?.().get<Delegation>(a2aDelegationKind, reference.data.id);
    if (!record) return failure(id, -32001, "Task not found");
    if (method === "CancelTask") return failure(id, -32002, "Task is already complete");
    deps.sendJson(res, 200, { jsonrpc: "2.0", id, result: record.value.task });
    return true;
  }
  if (method !== "SendMessage") return failure(id, -32601, "Method not found");
  const parsed = messageRequest.safeParse(params);
  if (!parsed.success) return failure(id, -32602, "Expected one user message containing a plain-text job description");
  const { message, configuration } = parsed.data;
  const modes = configuration?.acceptedOutputModes;
  const json = !modes?.length || modes.includes("application/json");
  // Durable delegation artifacts remain JSON. UI capabilities are turn-local.
  const contextId = message.contextId ?? hash([deps.ownerId, message.messageId]);
  const ui = !configuration?.returnImmediately && jdPresentation(deps.ownerId, contextId, message.metadata, modes);
  if (!json && !ui) return failure(id, -32005, "Unsupported output media type");
  await assertLease();
  const part = message.parts[0];
  if ("data" in part) {
    const response = ui && message.contextId && ui.respond(part);
    if (!ui || !response) return failure(id, -32602, "Invalid or expired UI event");
    await assertLease();
    deps.sendJson(res, 200, { jsonrpc: "2.0", id, result: { message: {
      messageId: hash([supportedVersion, contextId, message.messageId, part]), role: "ROLE_AGENT", contextId,
      extensions: [ui.uri], parts: [response],
    } } });
    return true;
  }
  const input = part.text;
  if (configuration?.returnImmediately) {
    const store = deps.a2aDelegations?.();
    if (!store) return failure(id, -32004, "Delegated tasks are unavailable");
    const taskId = "a2a_" + hash([supportedVersion, deps.ownerId, message.messageId]);
    const fingerprint = hash(input);
    let saved = store.get<Delegation>(a2aDelegationKind, taskId);
    if (!saved) {
      const value: Delegation = {
        requestHash: fingerprint,
        task: { id: taskId, contextId: taskId, status: { state: "TASK_STATE_COMPLETED", timestamp: new Date().toISOString() },
          artifacts: [{ artifactId: hash([taskId, "structured-jd"]), parts: [{ data: structureMatchJd(input), mediaType: "application/json" }] }] },
      };
      try {
        saved = store.put(a2aDelegationKind, taskId, 0, value);
      } catch {
        saved = store.get<Delegation>(a2aDelegationKind, taskId);
        if (!saved) return failure(id, -32603, "The delegated task could not be recorded");
      }
    }
    if (saved.value.requestHash !== fingerprint) return failure(id, -32602, "Message ID is already bound to a different request");
    await assertLease();
    deps.sendJson(res, 200, { jsonrpc: "2.0", id, result: { task: saved.value.task } });
    return true;
  }
  const result = structureMatchJd(input);
  const messageId = hash([supportedVersion, message.messageId, input]);
  const parts: unknown[] = json ? [{ data: result, mediaType: "application/json" }] : [];
  if (ui) parts.push(ui.create(result));
  await assertLease();
  deps.sendJson(res, 200, {
    jsonrpc: "2.0", id,
    result: { message: { messageId, role: "ROLE_AGENT", ...(ui ? { contextId, extensions: [ui.uri] } : {}), parts } },
  });
  return true;
}
