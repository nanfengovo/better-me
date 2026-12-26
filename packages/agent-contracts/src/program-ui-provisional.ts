import { z } from "zod";
import { ProgramUiBlockSchema, ProgramUiSnapshotSchema, type ProgramUiBlock, type ProgramUiSnapshot } from "./program-ui.js";
import { canonicalProgramUiJson, programUiArtifactDigest } from "./program-ui-execution.js";
import { ProgramUiLocalSession, type ProgramUiLocalEvaluator } from "./program-ui-local-session.js";
import { matchesCommittedReplyManifest, ReplyPresentationReceiptSchema } from "./reply-presentation-runtime.js";

/** Correlation only, not permission. The actual owner/session and current
 * generation must be supplied by the authenticated renderer/Host boundary.
 * No code or snapshot belongs in a public progress event. */
export const ProgramUiPreviewIdentitySchema=z.strictObject({
  taskId:z.string().regex(/^ct_[a-f0-9]{32}$/),
  turn:z.number().int().positive(),
  attemptId:z.string().uuid(),
  blockIndex:z.number().int().min(0).max(5),
  candidateDigest:z.string().regex(/^[a-f0-9]{64}$/),
  codeHash:z.string().regex(/^[a-f0-9]{64}$/),
});
export type ProgramUiPreviewIdentity=z.infer<typeof ProgramUiPreviewIdentitySchema>;

export function exactProgramUiPreview(identity:ProgramUiPreviewIdentity,raw:unknown):ProgramUiBlock{
  const block=ProgramUiBlockSchema.parse(raw);
  const {artifactId,revision,codeHash,...draft}=block.artifact;
  if(artifactId!==`program:${identity.taskId}:${identity.turn}:${identity.blockIndex}`||revision!==identity.turn||
    codeHash!==identity.codeHash||draft.modelDraftDigest!==identity.candidateDigest||
    programUiArtifactDigest(draft,{artifactId,revision})!==codeHash)throw Error("program_ui_preview_identity");
  if(!block.receipt.interactionChecked||(block.receipt.failedEvents??0)>0)throw Error("program_ui_preview_not_interactive");
  return block;
}
type CommittedReply=Parameters<typeof matchesCommittedReplyManifest>[3];
type Options={
  assertPreviewCurrent:(identity:ProgramUiPreviewIdentity)=>void;
  assertCommittedCurrent:(taskId:string,turn:number,replyId:string)=>void;
  evaluator:ProgramUiLocalEvaluator;
  /** Trusted renderer only: the snapshot returned by an authorized region migration. */
  initialSnapshot?:ProgramUiSnapshot;
};

/** A provisional program owns the same bounded LOCAL session used by a
 * committed program, but cannot create a persisted progress checkpoint or
 * send a Host action. Promotion requires the exact authoritative manifest
 * plus the exact program/snapshot/receipt that was actually previewed. */
export class ProgramUiProvisionalSession {
  private readonly identity:ProgramUiPreviewIdentity;
  private readonly block:ProgramUiBlock;
  private readonly session:ProgramUiLocalSession;
  private committedReplyId?:string;
  private busy=false;
  private closed=false;
  constructor(rawIdentity:unknown,rawBlock:unknown,private readonly options:Options){
    try{
      this.identity=Object.freeze(ProgramUiPreviewIdentitySchema.parse(rawIdentity));
      options.assertPreviewCurrent(this.identity);
      this.block=structuredClone(exactProgramUiPreview(this.identity,rawBlock));
      const initial=ProgramUiSnapshotSchema.safeParse(options.initialSnapshot);
      // Unlike a regular optional persisted checkpoint, invalid explicit
      // migration state must not silently reset the visible edited surface.
      if(options.initialSnapshot!==undefined&&(!initial.success||!this.block.artifact.regionManifest||
        initial.data.artifactId!==this.block.artifact.artifactId||initial.data.revision!==this.block.artifact.revision||
        initial.data.codeHash!==this.block.artifact.codeHash))throw Error("program_ui_preview_region_binding");
      this.session=new ProgramUiLocalSession(this.block,{evaluator:options.evaluator,assertCurrent:()=>this.assertCurrent(),
        ...(initial.success?{initialSnapshot:initial.data}:{})});
    }catch(error){options.evaluator.close();throw error;}
  }
  private assertCurrent(){
    if(this.closed)throw Error("program_ui_preview_closed");
    if(this.committedReplyId)this.options.assertCommittedCurrent(this.identity.taskId,this.identity.turn,this.committedReplyId);
    else this.options.assertPreviewCurrent(this.identity);
  }
  read():ProgramUiSnapshot{return this.session.read();}
  async dispatch(event:unknown,env:unknown,expectedSequence:number,signal?:AbortSignal){
    this.assertCurrent();
    if(this.busy)throw Error("program_ui_session_busy");
    this.busy=true;
    try{return await this.session.dispatch(event,env,expectedSequence,signal);}
    finally{this.busy=false;}
  }

  /** Called only after a committed task GET, not on stream metadata alone.
   * If the preview lease has expired at model completion, the caller must
   * still establish local continuity and authenticate the committed task;
   * assertion closures own that policy, not a candidate-supplied digest. */
  promote(rawReceipt:unknown,reply:CommittedReply):ProgramUiSnapshot{
    this.assertCurrent();
    if(this.busy)throw Error("program_ui_preview_busy");
    const receipt=ReplyPresentationReceiptSchema.parse(rawReceipt);
    const {taskId,turn,blockIndex}=this.identity;
    this.options.assertCommittedCurrent(taskId,turn,reply.id);
    if(this.committedReplyId&&this.committedReplyId!==reply.id)throw Error("program_ui_preview_commit_mismatch");
    if(!matchesCommittedReplyManifest(receipt,taskId,turn,reply))throw Error("program_ui_preview_commit_mismatch");
    const final=exactProgramUiPreview(this.identity,reply.blocks?.[blockIndex]);
    // Host may assign the canonical blockId/version while sealing the reply.
    // The executable artifact, checked initial output and probe receipt must
    // remain exact; never adopt a different verified-but-not-identical program.
    if(canonicalProgramUiJson([final.artifact,final.snapshot,final.receipt])!==
      canonicalProgramUiJson([this.block.artifact,this.block.snapshot,this.block.receipt]))throw Error("program_ui_preview_commit_mismatch");
    this.committedReplyId=reply.id;
    return this.read();
  }
  committedSnapshot():ProgramUiSnapshot|undefined{
    if(!this.committedReplyId)return undefined;
    return this.read();
  }
  close(){if(this.closed)return;this.closed=true;this.session.close();}
}
