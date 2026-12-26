import { normalizePlotSlot, uniqueKeys } from "../kernel/adaptive-json.js";
import { AdaptiveBlockSchema, AdaptiveTypeSchema, type AdaptiveBlock } from "@better-me/agent-contracts";
import { hasUnverifiedPlainReplyAuthorityClaim } from "../kernel/model-protocol.js";

type Kind = AdaptiveBlock["type"];
type Progress = {
  blockIndex: number;
  adaptiveType: Kind;
  status: "declared" | "awaiting_commit" | "ready" | "degraded";
  adaptive?: AdaptiveBlock;
};

/** Never infer this mode, or a message ID, from provider bytes or an earlier
 * task snapshot. The current Host contract and protocol must both opt in. */
export function adaptiveTurnId(protocol: string, contract?: Record<string, unknown>) {
  const id = contract?.adaptiveUserId;
  return protocol === "agent_adaptive_reply" && contract?.adaptive === true &&
    typeof id === "string" && id.length > 0 && id.length <= 256 ? id : undefined;
}

function unsafeField(value: unknown): boolean {
  if (typeof value === "string") return hasUnverifiedPlainReplyAuthorityClaim(value)
    || /<\||\|>|(?:\\?\x60){3}|(?:\\?~){3}|<\/?[a-z!]|\b(?:javascript|vbscript|data|file):/iu.test(value)
    || /\b(?:tool_calls?|function_call|load_skills|plan_delivery)|["'](?:kind|blocks|documentOrder|actions?)["']\s*:/iu.test(value)
    || /\b(?:eval|alert|fetch|exec|require|useState)\s*\(|\b(?:window|document|process|localStorage)\s*\.|=>|(?:^|\n)\s*(?:const|let|var|function|import|export)\s/iu.test(value);
  return !!value && typeof value === "object" && Object.values(value).some(unsafeField);
}

/** Observe the dedicated {blocks:[...]} stream once. Only a recognized type
 * may be mentioned before closure. No provisional data authorizes execution. */
export class AdaptiveReplyPreview {
  private wire = "";
  private cursor = 0;
  private index = 0;
  private accepted = 0;
  private start = -1;
  private depth = 0;
  private quoted = false;
  private escaped = false;
  private mode: "prefix" | "block" | "separator" | "end" | "closed" | "invalid" = "prefix";
  private declared?: Kind;
  constructor(private readonly allowData:boolean) {}

  push(delta: string): Progress[] {
    if (!delta || this.mode === "invalid") return [];
    if (this.wire.length + delta.length > 126_000) return this.stop();
    const previous = this.wire.length;
    this.wire += delta;
    if (this.mode === "prefix") {
      const prefix = /^\s*\{\s*"blocks"\s*:\s*\[/u.exec(this.wire.slice(0,512));
      if (!prefix) return this.wire.length >= 512 ? this.stop() : [];
      this.cursor = prefix[0].length;
      this.mode = "block";
    }
    const updates: Progress[] = [];
    while (this.cursor < this.wire.length) {
      // Index only the incoming part, avoiding a copy of the full growing
      // reply for every single-character frame.
      const ch = delta[this.cursor++ - previous]!;
      if (this.start < 0) {
        if (/\s/u.test(ch)) continue;
        if (this.mode === "separator" && ch === "]") { this.mode = "end"; continue; }
        if (this.mode === "end" && ch === "}") { this.mode = "closed"; continue; }
        if (this.mode === "separator" && ch === ",") { this.mode = "block"; continue; }
        if (this.mode !== "block" || ch !== "{" || this.index >= 6) return this.stop();
        this.start = this.cursor - 1;
        this.depth = 1;
        continue;
      }
      if (this.cursor - this.start > 32768) return this.stop();
      if (this.quoted) {
        if (this.escaped) this.escaped = false;
        else if (ch === "\\") this.escaped = true;
        else if (ch === '"') this.quoted = false;
      } else if (ch === '"') this.quoted = true;
      else if (ch === "{" || ch === "[") { if (++this.depth > 12) return this.stop(); }
      else if ((ch === "}" || ch === "]") && --this.depth === 0) {
        const source = this.wire.slice(this.start,this.cursor);
        let value: unknown;
        try { value = JSON.parse(source); } catch { return this.stop(); }
        if (!uniqueKeys(source)) return this.stop();
        const parsed = AdaptiveBlockSchema.safeParse(normalizePlotSlot(value));
        const blockIndex = this.index++;
        if (!parsed.success) {
          // The terminal parser drops individual invalid slots. Preserve the
          // wire index so a valid sibling can still become visible.
          const type=AdaptiveTypeSchema.safeParse((value as {type?:unknown}).type);
          if (type.success) updates.push({blockIndex, adaptiveType:type.data, status:"degraded"});
        } else {
          const data = parsed.data;
          this.accepted++;
          if (!this.declared) updates.push({blockIndex, adaptiveType:data.type, status:"declared"});
          if (this.allowData && data.type !== "app" && data.type !== "plot" && !unsafeField(data)) {
            updates.push({blockIndex, adaptiveType:data.type, status:"ready", adaptive:data});
          } else updates.push({blockIndex, adaptiveType:data.type, status:"awaiting_commit"});
        }
        this.start = -1;
        this.mode = "separator";
        this.declared = undefined;
      }
    }
    if (this.start >= 0 && !this.declared && previous - this.start < 128) {
      const head = this.wire.slice(this.start,this.start+128);
      const kind = /^\{\s*"type"\s*:\s*"([a-z]+)"/u.exec(head)?.[1];
      if (kind && AdaptiveTypeSchema.safeParse(kind).success) {
        this.declared = kind as Kind;
        updates.push({blockIndex:this.index, adaptiveType:this.declared, status:"declared"});
      }
    }
    return updates;
  }
  private stop(): Progress[] {
    this.mode = "invalid";
    this.wire = "";
    return this.declared ? [{blockIndex:this.index,adaptiveType:this.declared,status:"degraded"}] : [];
  }
  reconcile(finalWire:string):boolean {
    return this.mode === "closed" && this.accepted > 0 && this.wire === finalWire;
  }
}
