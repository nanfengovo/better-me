import { LOCAL_CHAT_ESTIMATE_MARGIN, type LocalChatBudgetReceipt } from "@better-me/agent-contracts";

/** Applies only to a source-free, explicitly requested native surface. A ceiling
 * is not a reservation: keep the actual admitted input and safety margin first. */
export function localCanvasOutputCeiling(window:number,kind?:string) {
  return window>=4096 && (kind==="canvas" || kind==="composition") ? Math.min(3072,Math.floor(window/2)) : undefined;
}

export function reserveLocalCanvasHeadroom(budget:LocalChatBudgetReceipt,kind:string|undefined,nativeInput:number|undefined):LocalChatBudgetReceipt {
  const {windowTokens,replyTokens}=budget;
  const limit=localCanvasOutputCeiling(windowTokens,kind);
  if(!limit || !budget.fits || nativeInput===undefined || !Number.isSafeInteger(nativeInput) || nativeInput<0) return budget;
  const input=Math.max(budget.estimatedInputTokens,nativeInput);
  const margin=Math.min(LOCAL_CHAT_ESTIMATE_MARGIN,Math.floor(windowTokens/16));
  const reserved=Math.min(limit,windowTokens-margin-input);
  if(reserved<replyTokens) return budget;
  return {...budget,replyTokens:reserved,estimatedInputTokens:input,inputLimit:windowTokens-reserved-margin};
}
