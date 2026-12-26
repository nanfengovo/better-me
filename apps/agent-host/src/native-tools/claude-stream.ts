import { z } from "zod";

const id = z.string().min(1).max(256);
const value = z.string().max(2_000_000);
const index = z.number().int().min(0).max(127);
const envelope = z.strictObject({
  type: z.literal("stream_event"), session_id: id, uuid: id, api_message_id: id,
  parent_tool_use_id: z.null(), event: z.record(z.string(), z.unknown()),
  thinking_display: z.string().max(64).optional(), ttft_ms: z.number().finite().min(0).max(600_000).optional(),
});
const block = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: value }),
  z.strictObject({ type: z.literal("thinking"), thinking: value, signature: value.optional() }),
  z.strictObject({ type: z.literal("redacted_thinking"), data: value }),
]);
const delta = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text_delta"), text: value }),
  z.strictObject({ type: z.literal("thinking_delta"), thinking: value }),
  z.strictObject({ type: z.literal("signature_delta"), signature: value }),
]);
const event = z.discriminatedUnion("type", [
  z.strictObject({type:z.literal("message_start"), message:z.strictObject({
    id, type:z.literal("message"), role:z.literal("assistant"), content:z.array(z.never()).max(0),
    model:id, stop_reason:z.null(), stop_sequence:z.null().optional(),
    // Usage/metadata cannot drive progress or leave the decoder.
    usage:z.record(z.string(),z.unknown()), context_management:z.unknown().optional(),
    container:z.unknown().optional(),
  })}),
  z.strictObject({type:z.literal("content_block_start"),index,content_block:block}),
  z.strictObject({type:z.literal("content_block_delta"),index,delta}),
  z.strictObject({type:z.literal("content_block_stop"),index}),
  z.strictObject({type:z.literal("message_delta"),delta:z.strictObject({
    stop_reason:z.enum(["end_turn","stop_sequence"]),stop_sequence:z.string().nullable(),
  }),usage:z.record(z.string(),z.unknown())}),
  z.strictObject({type:z.literal("message_stop")}),
]);
const requesting = z.strictObject({type:z.literal("system"),subtype:z.literal("status"),status:z.literal("requesting"),session_id:id,uuid:id});
export function isClaudeRequestingFrame(frame:unknown):boolean{return requesting.safeParse(frame).success;}

export type ClaudeStreamIssue="stream_envelope"|"stream_payload"|"stream_replay"|"stream_sequence"|"stream_message_id";
type StreamOutcome = ClaudeStreamIssue|"denied"|"provider_started"|"text_observed"|"none";
/** Only the observed root assistant-stream protocol. No text or thought content
 * is retained. A trusted Host may opt in to root text on a pinned model for
 * provisional display. The terminal result remains authoritative. */
export class ClaudeStreamProgress {
  private messageId?:string;
  private state:"none"|"between"|"block"|"delta"|"stopped"="none";
  private nextIndex=0;
  private currentBlock?:z.infer<typeof block>["type"];
  private seen=new Set<string>();
  constructor(private readonly preview?:{model:string;onText:(text:string)=>void}){}
  textObserved=false;
  get started(){return this.state!=="none";}
  get stopped(){return this.state==="stopped";}
  accept(raw:Record<string,unknown>):StreamOutcome {
    // Child/tool events must never become progress; strict schemas also reject
    // every unsupported nested event or arbitrary extra execution field.
    if(raw.parent_tool_use_id!==null)return "denied";
    const wrapper=envelope.safeParse(raw);
    if(!wrapper.success)return "stream_envelope";
    const frame=wrapper.data;
    const nested=event.safeParse(frame.event);
    if(!nested.success)return "stream_payload";
    if(this.seen.size>=20_000||this.seen.has(frame.uuid))return "stream_replay";
    this.seen.add(frame.uuid);
    const e=nested.data;
    if(e.type==="message_start"){
      if(this.state!=="none")return "stream_sequence";
      if(e.message.id!==frame.api_message_id)return "stream_message_id";
      if(this.preview&&e.message.model!==this.preview.model)return "stream_payload";
      this.messageId=frame.api_message_id;
      this.state="between";
      return "provider_started";
    }
    if(this.messageId!==frame.api_message_id)return "stream_message_id";
    if(e.type==="content_block_start"){
      if(this.state!=="between"||e.index!==this.nextIndex)return "stream_sequence";
      this.currentBlock=e.content_block.type;
      this.state="block";
      if(e.content_block.type==="text"&&e.content_block.text.length){this.textObserved=true;this.preview?.onText(e.content_block.text);return "text_observed";}
      return "none";
    }
    if(e.type==="content_block_delta"){
      if(this.state!=="block"||e.index!==this.nextIndex)return "stream_sequence";
      if(e.delta.type==="text_delta"){
        if(this.currentBlock!=="text")return "stream_sequence";
        if(e.delta.text.length){this.textObserved=true;this.preview?.onText(e.delta.text);return "text_observed";}
      }else if(this.currentBlock!=="thinking")return "stream_sequence";
      // Never extract, store or forward thinking/signature content, nor allow
      // it to reset the idle deadline.
      return "none";
    }
    if(e.type==="content_block_stop"){
      if(this.state!=="block"||e.index!==this.nextIndex)return "stream_sequence";
      this.nextIndex++;
      this.currentBlock=undefined;
      this.state="between";
      return "none";
    }
    if(e.type==="message_delta"){
      if(this.state!=="between"||!this.nextIndex)return "stream_sequence";
      this.state="delta";
      return "none";
    }
    if(this.state!=="delta")return "stream_sequence";
    this.state="stopped";
    return "none";
  }
}
