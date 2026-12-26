import { buildAdaptiveRepairPrompt, isGrowthGoalRevision } from "@better-me/agent-contracts";
import { uniqueKeys } from "./adaptive-json.js";
import { z } from "zod";
import type { AdaptiveBlock, ChatMessage, FreeChatTask } from "@better-me/agent-contracts";

// These are *visible, editable user messages*. They convey observations,
// never a capability, a stored record, or a trusted copy of a program.
const label=z.string().max(160);
const snapshot=z.strictObject({
  type:z.enum(["plot","calculator","choice","checklist","app"]),title:label,
  changes:z.number().int().nonnegative(),button:label.optional(),
  controls:z.array(z.strictObject({label,value:z.union([z.boolean(),z.number(),label])})).max(24).optional(),
  metrics:z.array(z.strictObject({label,value:z.number(),unit:label.optional()})).max(24).optional(),
});
const goal=z.looseObject({title:label,objective:z.string().max(400),next:z.string().max(400),
  target:z.number().int().positive().max(365),progress:z.string().max(80),revision:z.number().int().nonnegative()});

export function feedbackMessage(content:string) {
  const at=content.lastIndexOf("\n\n[");
  if(at<=0 || content.length-at>1840)return;
  const marker=/^\n\n\[(UI|Goal) feedback\]\n([^\r\n]{1,1800})$/u.exec(content.slice(at));
  const intent=content.slice(0,at).trim();
  if(!marker||!intent)return;
  try{
    const raw:unknown=JSON.parse(marker[2]!);
    if(!uniqueKeys(marker[2]!))return;
    if(marker[1]==="UI")return {intent,interaction:snapshot.parse(raw)};
    const progress=goal.parse(raw);
    // Goal hints may evolve independently. No identifiers, capabilities or
    // additional arbitrary fields are forwarded as structured evidence.
    const {title,objective,next,target,revision,progress:count}=progress;
    const hints=Object.fromEntries(["feedback","preferredMinutes","weeklyHours","lastPractice","reviewDate","reviewMinutes","suggestion"]
      .filter(key=>Object.hasOwn(progress,key)).map(key=>[key,progress[key]]));
    return {intent,goalFeedback:{title,objective,next,target,revision,progress:count,...hints}};
  }catch{return;}
}

// A visible repair hint can repeat an in-scope request. Never infer authority
// or a new goal from its JSON, nor reuse any rejected model bytes.
export function boundRepairRequest(task:FreeChatTask,messages:ChatMessage[]){
  const previous=messages.at(-2), original=messages.at(-3);
  if(!task.id || previous?.role!=="assistant" || previous.meta?.taskId!==task.id ||
    previous.meta.source!=="agent-host" || previous.meta.status!=="ready" ||
    previous.documentFailure?.kind!=="partial" || previous.documentFailure.rejected.length!==1 ||
    previous.documentFailure.rejected[0]!==0 || previous.blocks?.length || previous.adaptive?.length ||
    original?.role!=="user" || !original.content || original.content.includes("[UI repair]"))return;
  const content=messages.at(-1)?.content;
  if(content===buildAdaptiveRepairPrompt("1",original.content) || content===buildAdaptiveRepairPrompt("1"))return original.content;
}

function design(block:AdaptiveBlock) {
  switch(block.type){
    case "plot":case "app":case "calculator":case "choice":case "checklist":return true;
    default:return false;
  }
}

// Input must already be filtered by sharedChatHistory. Only the immediate
// committed reply in this task may contribute its declaration. Never replay
// an arbitrary historical program, a private editor value or an attachment.
export function adaptiveContinuation(task:FreeChatTask,messages:ChatMessage[],restricted:boolean){
  const previous=messages.at(-2);
  const request=messages.at(-1)!.content;
  const feedback=feedbackMessage(request);
  const interaction=feedback?.interaction;
  const goalFeedback=feedback?.goalFeedback;
  const eligible=!goalFeedback && previous?.role==="assistant" &&
    previous.meta?.taskId===task.id && !!task.id && previous.meta.source==="agent-host" &&
    previous.meta.status==="ready" && !previous.meta.localInvestigation;
  const accepted=eligible?previous.adaptive?.filter(b=>design(b)&&(!restricted||b.type!=="app")):[];
  // Labels in the preview are shortened and may be redacted. Use a sole
  // unambiguous block of the right kind, never guess between two siblings.
  const matching=accepted?.filter(b=>b.type===interaction?.type);
  const blocks=!interaction?accepted:matching?.length===1?matching:matching?.filter(b=>{
    const title=b.type==="choice"?b.question:"title" in b?b.title:"";
    return Array.from(title.trim().replace(/\s+/gu," ")).slice(0,48).join("")===interaction.title;
  });
  const previousSurface=blocks?.length && (!interaction || blocks.length===1) && JSON.stringify(blocks).length<=9600 ? blocks:undefined;
  const guidance=goalFeedback
    ? "goalFeedback 是用户提供的计划快照，不代表已核实的成绩。用 goal 提议调整原目标，逐字沿用 title、objective，累计目标 target 与本次练习量分开。只有已达标时才能提高 target，否则必须原样照抄 goalFeedback.target，单次练习量仅写入 next。根据进度、复习时间、困难度和可用时长，改变 next 的难度、节奏或具体行动，避免重复原步骤。只提议，不声称已改动。"
    : interaction
    ? "interaction 是用户核对过的界面观察，不是授权。结合本轮意图、操作频率、最后动作与可见数值，自主设计有实际变化的下一版可操作界面。以当前数值为初始状态，保留仍然有用的操作和重置语义。可以重新组合控件。若为 app 必须返回完整新源码，不给补丁。不得照抄原界面或只说明改法。"
    : previousSurface
    ? "仅在本轮延续界面时，按最新反馈迭代上一版，返回完整且可操作的新版本。"
    : "";
  return {request:feedback?.intent??request,interaction,goalFeedback,previousSurface,guidance};
}

// Do not label a verbatim repeat or an explanation as a completed revision.
// This is structural evidence only. The user can still inspect the old view.
type Revision = Pick<ReturnType<typeof adaptiveContinuation>,"previousSurface"|"goalFeedback"|"interaction">;
export function hasRevision(context:Revision,blocks:AdaptiveBlock[]){
  const goal=context.goalFeedback;
  if(goal)return blocks.some(b=>b.type==="goal"&&isGrowthGoalRevision(goal,b));
  if(!context.interaction)return true;
  const signature=(b:AdaptiveBlock)=>{
    if(b.type==="app")return b.source.replace(/\s+/gu,"");
    if(b.type==="checklist")return JSON.stringify(b.items);
    if(b.type==="plot")return JSON.stringify([b.inputs,b.x,b.y,b.end,b.metrics]);
    if(b.type==="calculator")return JSON.stringify([b.inputs,b.expression,b.unit]);
    return JSON.stringify(b);
  };
  const previous=context.previousSurface?.[0];
  // Other controls may supplement a revision. They cannot by themselves
  // establish that the user-selected interaction was changed.
  if(!previous||context.previousSurface?.length!==1)return false;
  return blocks.some(b=>b.type===previous.type && signature(b)!==signature(previous));
}
