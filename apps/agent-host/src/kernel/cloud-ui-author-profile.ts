import { compileProgramUiBodyDraft, compileProgramUiTreeDraft, type ProgramUiAuthorFormat, type ConversationTask } from "@better-me/agent-contracts";
import {compileProgramUiJsxDraft} from "./program-jsx-author.js";
import { rejectedProgramBlock } from "./program-rejection.js";
import { hasExplicitPresentationRequest } from "./reply-document-acceptance.js";
import { isExplicitSourceFreeReply, isSourceFreeReplyCandidate } from "./presentation-coverage.js";
import { canAuthorProgramUi } from "./program-reply.js";

/** Opt-in comparison arm, never a permanent model/domain routing rule.
 * Fresh source-free direct API turns isolate the author protocol from the
 * runner, prior context, and provider permissions. The region arm supports
 * optional UI for natural read-free requests; older arms retain their
 * strictly explicit comparison population. */
export type CloudUiAuthorProfile="program-experiment"|"program-body-experiment"|"program-tree-experiment"|"program-jsx-experiment"|"program-region-experiment";
export function selectCloudUiAuthorProfile(task:ConversationTask,programAdmitted:boolean,flag:string|undefined):CloudUiAuthorProfile|undefined {
  if((flag!=="program-experiment"&&flag!=="program-body-experiment"&&flag!=="program-tree-experiment"&&flag!=="program-jsx-experiment"&&flag!=="program-region-experiment")||!programAdmitted||task.kind!=="free_chat"||
    task.runtimeBinding.location!=="cloud"||!task.runtimeBinding.id.startsWith("model:")||
    task.conversation.messages.length!==1)return;
  if(flag==="program-region-experiment")
    return isSourceFreeReplyCandidate(task)&&canAuthorProgramUi(task)?flag:undefined;
  if(!isExplicitSourceFreeReply(task)||!hasExplicitPresentationRequest(task.conversation.messages[0]?.content??""))return;
  return flag;
}
export const PROGRAM_AUTHOR_EXPERIMENT_VERSION="program-author-experiment-v1" as const;
export const PROGRAM_BODY_AUTHOR_EXPERIMENT_VERSION="program-body-author-experiment-v1" as const;
export const PROGRAM_TREE_AUTHOR_EXPERIMENT_VERSION="program-tree-author-experiment-v1" as const;
export const PROGRAM_JSX_AUTHOR_EXPERIMENT_VERSION="program-jsx-author-experiment-v2" as const;
export const PROGRAM_REGION_AUTHOR_EXPERIMENT_VERSION="program-region-author-experiment-v3.5" as const;
export type AuthorExperimentVersion=typeof PROGRAM_REGION_AUTHOR_EXPERIMENT_VERSION|typeof PROGRAM_AUTHOR_EXPERIMENT_VERSION|typeof PROGRAM_BODY_AUTHOR_EXPERIMENT_VERSION|typeof PROGRAM_TREE_AUTHOR_EXPERIMENT_VERSION|typeof PROGRAM_JSX_AUTHOR_EXPERIMENT_VERSION;
export function authorProtocolVersion(profile:CloudUiAuthorProfile):AuthorExperimentVersion {
  return profile==="program-region-experiment"?PROGRAM_REGION_AUTHOR_EXPERIMENT_VERSION:profile==="program-jsx-experiment"?PROGRAM_JSX_AUTHOR_EXPERIMENT_VERSION:profile==="program-tree-experiment"?PROGRAM_TREE_AUTHOR_EXPERIMENT_VERSION:profile==="program-body-experiment"?PROGRAM_BODY_AUTHOR_EXPERIMENT_VERSION:PROGRAM_AUTHOR_EXPERIMENT_VERSION;
}

/** Only the negotiated body-only profile may enter this adapter. Preserve
 * rejected slots as Host-owned diagnostics and let canonical validation decide
 * partial delivery. A legacy source, undeclared field or second block cannot
 * quietly fall back to another author profile. */
export function lowerProgramBodyReply(wire:unknown,format:ProgramUiAuthorFormat="body-v1"):unknown {
  if(!wire||typeof wire!=="object"||!("kind" in wire)||wire.kind!=="reply"||!("blocks" in wire)||wire.blocks===undefined)return wire;
  if(!Array.isArray(wire.blocks)||wire.blocks.length>1)return {...wire,blocks:[rejectedProgramBlock("program_ui_invalid_draft: body author accepts at most one program block")]};
  const feedback=format==="jsx-v1"?"program_ui_invalid_draft: JSX body must be nonempty, bounded synchronous reducer statements with balanced catalog tags and a return of {state,tree}; no imports, outer function, source, artifact or receipt. The Host supplies the function signature.":"program_ui_invalid_draft: provide body as nonempty JavaScript statements within the source byte limit; the Host supplies the function signature. Use only kind, title, subtitle, runtime, body and initialStateJson; no source, artifact or receipt.";
  return {...wire,blocks:wire.blocks.map(raw=>(format==="jsx-v1"?compileProgramUiJsxDraft(raw):format==="tree-v1"?compileProgramUiTreeDraft(raw):compileProgramUiBodyDraft(raw))??rejectedProgramBlock(feedback))};
}
