/** In-process provenance for a failed sandbox block. Preserve its original
 * position without retaining executable source or trusting a model-authored
 * diagnostic. This marker never becomes a published ReplyUiBlock. */
const diagnostics=new WeakMap<object,string>();
export function rejectedProgramBlock(feedback:string){
  const marker={kind:"program_invalid"};
  diagnostics.set(marker,feedback.slice(0,640));
  return marker;
}
export function programRejectionFeedback(block:unknown):string|undefined{
  return block!==null&&typeof block==="object"?diagnostics.get(block):undefined;
}
