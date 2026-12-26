import type { ClaudeRelayPlan } from "./claude-public-relay.js";
import type { CodexRelayPlan } from "./codex-public-relay.js";
import type { NativeLocalRelayPlan } from "./local-ollama-relay.js";

type Plan = CodexRelayPlan | ClaudeRelayPlan | NativeLocalRelayPlan;
type ObserveText = (text: string) => void;

// The callback belongs to one in-process dispatch. It is never an HTTP
// parameter, part of the CLI environment, or serialized into a receipt.
const observers = new WeakMap<Plan, ObserveText>();
export function watchRelayText(plan: Plan, observe: ObserveText): () => void {
  observers.set(plan, observe);
  return () => { observers.delete(plan); };
}

export function observeRelayText(plan: Plan, text: string): void {
  if (text) observers.get(plan)?.(text);
}

type Frame = Record<string, unknown>;
const object = (v: unknown): Frame | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Frame : undefined;
const fields = (v: Frame, allowed: readonly string[]) => Object.keys(v).every(key => allowed.includes(key));
const eventFields = ["type","sequence_number","response_id","obfuscation"];
const responseFields = [...eventFields,"response"];
const itemFields = [...eventFields,"output_index","item"];
const textFields = [...eventFields,"item_id","output_index","content_index"];
const partFields = [...textFields,"part"];
const deltaFields = [...textFields,"delta","logprobs"];

/** A narrower subset of the already accepted Responses SSE protocol for
 * early display. Require exact model, response and assistant item binding,
 * then a single ordinary output_text part. Unsupported variants continue
 * through the normal terminal checks but cannot produce a preview. */
export class ResponsesTextPreview {
  private state: "created" | "item" | "part" | "text" | "closed" = "created";
  private responseId?: string;
  private itemId?: string;
  private outputIndex?: number;
  private sequence?: number;

  constructor(private readonly plan: CodexRelayPlan | ClaudeRelayPlan) {}

  accept(frame: Frame): void {
    if (this.state === "closed" || !observers.has(this.plan)) return;
    const close = () => { this.state = "closed"; };
    if (frame.sequence_number !== undefined) {
      const seq = frame.sequence_number;
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0 ||
          (this.sequence !== undefined && seq !== this.sequence + 1)) return close();
      this.sequence = seq;
    } else if (this.sequence !== undefined) return close();

    if (this.state === "created") {
      const response = object(frame.response);
      if (frame.type !== "response.created" || !fields(frame,responseFields) || response?.model !== this.plan.model ||
          response.status !== "in_progress" || !Array.isArray(response.output) || response.output.length ||
          (frame.response_id !== undefined && frame.response_id !== response.id) ||
          typeof response.id !== "string" || !response.id || response.id.length > 256) return close();
      this.responseId = response.id;
      this.state = "item";
      return;
    }
    if (frame.response_id !== undefined && frame.response_id !== this.responseId) return close();
    if (this.state === "item") {
      if (frame.type === "response.in_progress") {
        const response = object(frame.response);
        if (!fields(frame,responseFields) || response?.id !== this.responseId || response?.model !== this.plan.model ||
            response.status !== "in_progress" || !Array.isArray(response.output) || response.output.length) return close();
        return;
      }
      // Empty reasoning envelopes are allowed by the outer protocol, but
      // they never supply text or count as progress for this observer.
      const item = object(frame.item);
      if (!fields(frame,itemFields)) return close();
      if ((frame.type === "response.output_item.added" || frame.type === "response.output_item.done") &&
          item?.type === "reasoning") return;
      const index = frame.output_index;
      if (frame.type !== "response.output_item.added" || item?.type !== "message" || item.role !== "assistant" ||
          !fields(item,["id","type","role","status","content","phase"]) ||
          (item.phase !== undefined && item.phase !== null && item.phase !== "final_answer") ||
          item.status !== "in_progress" || !Array.isArray(item.content) || item.content.length ||
          typeof item.id !== "string" || !item.id || item.id.length > 256 ||
          typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return close();
      this.itemId = item.id;
      this.outputIndex = index;
      this.state = "part";
      return;
    }
    if (frame.item_id !== this.itemId || frame.output_index !== this.outputIndex || frame.content_index !== 0) return close();
    if (this.state === "part") {
      const part = object(frame.part);
      if (frame.type !== "response.content_part.added" || !fields(frame,partFields) || part?.type !== "output_text" ||
          !fields(part,["type","text","annotations","logprobs"]) || part.text !== "") return close();
      this.state = "text";
      return;
    }
    if (frame.type !== "response.output_text.delta" || !fields(frame,deltaFields) || typeof frame.delta !== "string") return close();
    observeRelayText(this.plan, frame.delta);
  }
}
