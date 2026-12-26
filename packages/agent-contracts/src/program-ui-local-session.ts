import {
  ProgramUiBlockSchema, ProgramUiSnapshotSchema, type ProgramUiBlock,
  type ProgramUiSnapshot, type ProgramUiEnv, type ProgramUiEvent, type ProgramUiVerifiedArtifact,
} from "./program-ui.js";
import { prepareProgramUiEvent, finalizeProgramUiEvent, programUiArtifactDigest } from "./program-ui-execution.js";

/** A trusted adapter to a bounded isolated evaluator. Never pass eval, Function
 * or arbitrary host functions here. A new realm per event prevents hidden
 * mutable guest state; the isolated worker/engine may remain warm. */
export interface ProgramUiLocalEvaluator {
  evaluate(input: { artifact: ProgramUiVerifiedArtifact; state: ProgramUiSnapshot["output"]["state"]; event: ProgramUiEvent; env: ProgramUiEnv }, signal: AbortSignal): Promise<unknown>;
  close(): void;
}
export type ProgramUiLocalSessionOptions = {
  /** Authority belongs to the owning renderer/task; this must throw when
   * the owner, reply, surface lease, or program version ceases to be current. */
  assertCurrent: () => void;
  evaluator: ProgramUiLocalEvaluator;
  initialSnapshot?: ProgramUiSnapshot;
};

/** Client-side read-only program execution, no tools and no network. This
 * state machine owns exactly one admitted artifact, one sequence, one flight.
 * Immutable snapshots are returned by value, never writable references. */
export class ProgramUiLocalSession {
  private readonly block: ProgramUiBlock;
  private snapshot: ProgramUiSnapshot;
  private flight?: AbortController;
  private closed=false;
  constructor(raw:unknown,private readonly options:ProgramUiLocalSessionOptions) {
    options.assertCurrent();
    this.block=structuredClone(ProgramUiBlockSchema.parse(raw));
    const {artifactId,revision,codeHash,...draft}=this.block.artifact;
    if(programUiArtifactDigest(draft,{artifactId,revision})!==codeHash)throw Error("program_ui_artifact_integrity");
    const restored=ProgramUiSnapshotSchema.safeParse(options.initialSnapshot);
    this.snapshot=restored.success && restored.data.artifactId===artifactId && restored.data.revision===revision
      && restored.data.codeHash===codeHash ? structuredClone(restored.data) : this.block.snapshot;
  }
  read(): ProgramUiSnapshot { this.assertLive(); return structuredClone(this.snapshot); }
  private assertLive() { if(this.closed)throw Error("program_ui_session_closed"); this.options.assertCurrent(); }
  async dispatch(event: unknown, env: unknown, expectedSequence:number, signal?:AbortSignal):Promise<ProgramUiSnapshot> {
    this.assertLive();
    if(this.flight)throw Error("program_ui_session_busy");
    signal?.throwIfAborted();
    const prepared=prepareProgramUiEvent(this.block.artifact,this.snapshot,event,env,expectedSequence);
    if(prepared.event.type==="toggle"&&!this.block.receipt.toggleIds?.includes(prepared.event.target))throw Error("program_ui_toggle_unverified");
    if(prepared.event.type==="drag"&&(!this.block.receipt.dragChecked||this.block.receipt.dragSceneId!==prepared.event.target||this.block.receipt.dragShapeId!==prepared.event.shapeId))throw Error("program_ui_drag_unverified");
    const controller=new AbortController();
    this.flight=controller;
    const active=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    try{
      // Even the adapter may mutate objects. Keep the admitted snapshot local.
      const output=await this.options.evaluator.evaluate(structuredClone({
        artifact:prepared.artifact,state:prepared.state,event:prepared.event,env:prepared.env,
      }),active);
      active.throwIfAborted();
      this.assertLive();
      if(this.flight!==controller || this.snapshot.sequence!==expectedSequence)throw Error("program_ui_stale_sequence");
      const next=finalizeProgramUiEvent(prepared,output);
      // Publish only after successful validation. Invalid output retains last good.
      this.snapshot=structuredClone(next);
      return this.read();
    }finally{if(this.flight===controller)this.flight=undefined;}
  }
  close():void {
    if(this.closed)return;
    this.closed=true;
    this.flight?.abort();
    this.options.evaluator.close();
  }
}
