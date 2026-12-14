import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { field, offersCatalog, summaryEvent, summarySurface, uiCapabilities, uiEvent } from "../kernel/a2ui-interop.js";
import { CareerMcpError } from "./grants.js";

const extension = "org.a2ui/ui";
export type StatelessUiRequest = { binding: string; meta: unknown };
export const requestMeta = (request: unknown) => field(field(request, "params"), "_meta");
export function uiMetadata(messages: unknown[]) {
  return { [extension]: { messages } };
}

function negotiated(meta: unknown, session: unknown) {
  const requested = field(meta, "io.modelcontextprotocol/clientCapabilities");
  const settings = requested !== undefined ? field(field(requested, "extensions"), extension)
    : field(meta, "a2ui") ?? field(field(session, "extensions"), extension) ?? field(session, "a2ui");
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  const offered = field(settings, "rendererCapabilities");
  return offered === undefined || offersCatalog(offered, "1.0");
}

type Result = { evidence: string[]; gaps: string[]; limitations: string[]; relevanceScore?: number };
type RunAction = (signal: AbortSignal, event: () => unknown[]) => Promise<CallToolResult>;

/** Only the signed summary controls are available to an opted-in UI client.
 * Raw model-supplied tool names and UI payloads never enter the workspace. */
export function installMatchUi(server: McpServer, stateless: StatelessUiRequest | undefined, run: RunAction) {
  const channel = "mcp:" + (stateless?.binding ?? randomUUID());
  server.server.registerCapabilities({ extensions: {
    [extension]: { agentCapabilities: { "1.0": uiCapabilities("1.0") } },
  } });
  let registered = false;
  const enable = () => {
    if (registered || !negotiated(stateless?.meta, server.server.getClientCapabilities())) return;
    registered = true;
    server.registerTool("a2ui_action", {
      description: "Explain or close a match summary in this UI session.",
      inputSchema: uiEvent, _meta: { [extension]: { visibility: ["app"] }, ui: { visibility: ["app"] } },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    }, (action, extra) => run(extra.signal, () => {
      if (!negotiated(extra._meta, server.server.getClientCapabilities())) throw new CareerMcpError("a2ui_not_negotiated");
      const messages = summaryEvent(channel, "1.0", action, "相关度只衡量现有证据和岗位要求的匹配程度，不代表录用概率。缺少证据的部分仍需核实。");
      if (!messages) throw new CareerMcpError("a2ui_invalid_event");
      return messages;
    }));
  };
  if (stateless) enable();
  else server.server.oninitialized = enable;
  return (data: Result, meta: unknown) => {
    if (!registered || !negotiated(meta, server.server.getClientCapabilities())) return;
    const score = data.relevanceScore === undefined ? "待核实" : Math.round(data.relevanceScore * 100) + "%";
    return summarySurface(channel, "1.0", "岗位相关度 " + score + " · 证据 " + data.evidence.length +
      " 条 · 待核实 " + data.gaps.length + " 条 · 限制 " + data.limitations.length + " 条");
  };
}
