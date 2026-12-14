import { A2UI_TASK, A2uiCardSchema, validA2uiSubmission, type FreeChatTask, type ChatMessage, type A2uiCard, type A2uiSubmission } from "@better-me/agent-contracts";
import { importedA2ui } from "./a2ui-import.js";
import { CareerTaskError } from "../tasks/evidence.js";

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// Discard superseded values before projecting to the model or reconstructing
// the next reply. Only the latest renderer-authorized state may be carried.
export function currentSurfaceDefinitions(card: A2uiCard, submission: A2uiSubmission): A2uiCard {
  const models = submission.a2uiRendererDataModel?.surfaces ?? {};
  const live = new Map<string, A2uiCard["messages"]>();
  for (const m of card.messages) {
    if (record(m.createSurface)) {
      const key = String(m.createSurface.surfaceId);
      const { dataModel: _old, ...createSurface } = m.createSurface;
      live.set(key, [Object.hasOwn(models, key) ? { version: m.version, createSurface } : m]);
    } else if (record(m.deleteSurface)) {
      live.delete(String(m.deleteSurface.surfaceId));
    } else if (record(m.updateComponents)) {
      live.get(String(m.updateComponents.surfaceId))?.push(m);
    } else if (record(m.updateDataModel)) {
      const key = String(m.updateDataModel.surfaceId);
      if (!Object.hasOwn(models, key)) live.get(key)?.push(m);
    }
  }
  return { type: "a2ui", messages: [...live.values()].flat() };
}

// A reply is a replayable checkpoint. Only an explicitly returned interaction
// can continue the preceding surface scope. Never replay a function invocation.
export function continueA2ui(wire: unknown, history: ChatMessage[]): unknown {
  const imported = importedA2ui(wire);
  if (imported) return imported;
  if (!record(wire)) return wire;
  // An embedded card goes through the same correlation checks as a standalone
  // envelope. Markdown examples and ordinary text remain literal.
  if (typeof wire.content === "string" && wire.content.trimStart().startsWith("{") &&
      (!wire.actions || (Array.isArray(wire.actions) && !wire.actions.length))) {
    let nested: unknown;
    try { nested = JSON.parse(wire.content); } catch { return wire; }
    if (record(nested) && nested.type === "a2ui") return continueA2ui(nested, history);
  }
  const input = history.at(-1)?.a2ui;
  const reply = history.at(-2);
  const prior = input && reply?.id === input.replyId ? reply.actions?.[input.actionIndex] : undefined;
  const cards = Array.isArray(wire.actions) ? wire.actions : [wire];
  const interactions = cards.filter(card => record(card) && card.type === "a2ui");
  if (!interactions.length) return wire;
  if (interactions.length > 1) throw new CareerTaskError("invalid_a2ui_session", 422);
  const card = interactions[0];
  if (!record(card) || !Array.isArray(card.messages)) throw new CareerTaskError("invalid_a2ui_session", 422);
  if (card !== wire && record(card.messages[0]) && card.messages[0].version !== "1.0") {
    const converted = importedA2ui(card);
    if (!converted) throw new CareerTaskError("invalid_a2ui_import", 422);
    return { ...wire, actions: cards.map(item => item === card ? converted : item) };
  }
  const pending = new Set(input?.messages.flatMap(m => record(m.callAgentFunction) ? [m.callAgentFunction.functionCallId] : []));
  let delta = false;
  const created = new Set<unknown>();
  for (const m of card.messages) {
    if (!record(m)) throw new CareerTaskError("invalid_a2ui_session", 422);
    if (record(m.agentFunctionResponse) && !pending.delete(m.agentFunctionResponse.functionCallId)) {
      throw new CareerTaskError("invalid_a2ui_response", 422);
    }
    if (record(m.createSurface)) created.add(m.createSurface.surfaceId);
    const mutation = m.updateComponents ?? m.updateDataModel ?? m.deleteSurface ?? m.callRendererFunction;
    if (record(mutation) && mutation.surfaceId && !created.has(mutation.surfaceId)) delta = true;
  }
  if (!delta || !input || prior?.type !== "a2ui") return wire;
  const base = currentSurfaceDefinitions(prior, input).messages;
  const sync = Object.entries(input.a2uiRendererDataModel?.surfaces ?? {}).map(([surfaceId, value]) =>
    ({ version: "1.0", updateDataModel: { surfaceId, path: "/", value } }));
  const merged = A2uiCardSchema.safeParse({ ...card, messages: [...base, ...sync, ...card.messages] });
  if (!merged.success) throw new CareerTaskError("invalid_a2ui_session", 422);
  return card === wire ? merged.data : { ...wire, actions: cards.map(c => c === card ? merged.data : c) };
}

// RPC replies must reach the very same processor that owns the pending
// promise. This read-only endpoint cannot start a new turn, model or tool.
export function answerA2uiFunctions(task: Pick<FreeChatTask, "reply" | "turn">, input: A2uiSubmission) {
  if (!validA2uiSubmission(task.reply, input)) throw new CareerTaskError("invalid_a2ui_session", 422);
  return input.messages.map(({ callAgentFunction: call }) => {
    if (!record(call) || !record(call.callFunction)) throw new CareerTaskError("invalid_a2ui_call", 422);
    const fn = call.callFunction;
    const allowed = fn.catalogId === A2UI_TASK && fn["@call"] === "taskTurn" &&
      (!fn.args || (record(fn.args) && !Object.keys(fn.args).length));
    return { version: "1.0", agentFunctionResponse: {
      functionCallId: call.functionCallId,
      ...(allowed ? { value: String(task.turn) } : {
        error: { code: "INVALID_FUNCTION_CALL", message: "Unsupported agent function or arguments" },
      }),
    } };
  });
}
