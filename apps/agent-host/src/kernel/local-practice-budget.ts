import { z } from "zod";
import { practiceInstructions } from "./model-protocol.js";

/** The model sees short, per-send references. The Host alone resolves these
 * to real evidence / grant IDs, then runs the ordinary decision validators. */
export function practiceBudget(mode:keyof typeof practiceInstructions, nativeWindow:number,
  prompt:string, output:z.ZodType, minimum:number) {
  const input = Math.ceil(Buffer.byteLength(practiceInstructions[mode]+prompt)/2)+160;
  // Match the Host's ordinary local decision policy. Reserve enough room
  // for a complete receipt, even if the warm runner started at 4K.
  const required=input+minimum+256;
  if(required>nativeWindow)nativeWindow=Math.min(16384,2**Math.ceil(Math.log2(required)));
  const replyTokens = Math.min(4096,nativeWindow-input-256);
  if (replyTokens<minimum) return;
  const responseSchema = z.toJSONSchema(output,{target:"draft-7"});
  return {mode,nativeWindow,replyTokens,responseSchema};
}
export const practiceText=z.string().min(1);
