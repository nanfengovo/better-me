import type { AgentExecutionSummary, AgentTask, ChatMessage } from "@better-me/agent-contracts";

/** Legacy snapshots may contain raw provider reasoning. Never return it as an
 * execution summary; preserve only measured counters, status and public tools. */
export function publicExecutionSummary(summary:AgentExecutionSummary):AgentExecutionSummary {
  const {thoughtPreview:_preview,thoughtSummary:_summary,thoughtNodeCount:_nodes,...rest}=summary;
  const facts=[
    ...(rest.thoughtDurationMs!==undefined?[`已观察推理 ${(rest.thoughtDurationMs/1000).toFixed(1)}s`]:[]),
    ...(rest.thoughtTokens!==undefined?[`${rest.thoughtTokens} tok`]:[]),
  ];
  return {...rest,...(facts.length?{thoughtSummary:facts.join(" · ")}:{})};
}

/** In-memory, exact typed projection only. Do not rewrite unrelated user data
 * or rewrite the persisted journal merely because it was read. */
export function redactTaskPrivateThought(task:AgentTask):void {
  const redact=(message:ChatMessage)=> {
    if(message.meta?.executionSummary)message.meta.executionSummary=publicExecutionSummary(message.meta.executionSummary);
  };
  if("conversation" in task)task.conversation.messages.forEach(redact);
  if("reply" in task&&task.reply)redact(task.reply);
}
