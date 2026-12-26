import { ProgramCandidateTimingSchema, type ProgramCandidateTiming, type ConversationValidationStage, type ConversationValidationStageTiming } from "@better-me/agent-contracts";
import { event, type AnyStore } from "./kernel-helpers.js";
import { lastMatching } from "./career-execution-trace.js";

/** Exact attempt-local numeric evidence, with no raw input or error string. */
export class ConversationValidationTiming {
  private readonly values: ConversationValidationStageTiming[] = [];
  private candidate?:ProgramCandidateTiming;
  noteProgramCandidate(raw:ProgramCandidateTiming|undefined){
    const checked=ProgramCandidateTimingSchema.safeParse(raw);
    if(checked.success)this.candidate=checked.data;
  }
  constructor(readonly generation: number, readonly call: number, private readonly now = () => performance.now()) {}

  sync<T>(stage: ConversationValidationStage, fn: () => T): T {
    const started = this.now();
    let outcome: "returned" | "threw" = "threw";
    try {
      const result = fn();
      outcome = "returned";
      return result;
    } finally {
      this.save(stage, started, "sync_wall", outcome);
    }
  }

  async probe<T>(stage: "program_probe"|"presentation_semantics", fn: () => Promise<T>): Promise<T> {
    const started = this.now();
    let outcome: "returned" | "threw" = "threw";
    try {
      const result = await fn();
      outcome = "returned";
      return result;
    } finally {
      this.save(stage, started, "async_probe_wall", outcome);
    }
  }

  private save(stage: ConversationValidationStage, started: number, basis: ConversationValidationStageTiming["basis"], outcome: ConversationValidationStageTiming["outcome"]) {
    const delta = this.now() - started;
    if (this.values.length >= 24 || !Number.isFinite(delta) || delta < 0) return;
    // Keep sub-ms observations, but not excess precision or negative values.
    this.values.push({ stage, elapsedMs: Math.ceil(delta * 1000) / 1000, basis, outcome });
  }

  /** Called only inside the already-required answer/decision writer transaction.
   * Never edits a previously committed event, never writes on lease failure,
   * and never introduces another model receipt/resultOf. */
  record(store: AnyStore, beforeSequence: number, validationOutcome: "accepted" | "rejected" | "partial"): void {
    if ((!this.values.length&&!this.candidate) || this.generation !== store.runGeneration) return;
    const model = lastMatching(store.task.events, e => e.kind === "model" && e.trace?.generation === this.generation && e.trace?.call === this.call);
    if (!model || !store.task.events.some(e => e.trace?.resultOf === model.sequence && e.kind === "receipt")) return;
    if (store.task.events.some(e => e.trace?.parentSequence === model.sequence && e.trace?.validationStages)) return;
    const fresh = lastMatching(store.task.events, e => e.kind === "decision" && e.sequence > beforeSequence && e.sequence > model.sequence && e.sequence > (store.lastTracedSequence ?? 0));
    if (!fresh) event(store.task, "decision", "Conversation validation timing recorded.");
    const entry = fresh ?? store.task.events.at(-1)!;
    entry.trace = {
      ...entry.trace, generation: this.generation, call: this.call,
      attempt: model.trace?.attempt, parentSequence: model.sequence, validationOutcome,
      validationStages: this.values.map(x => ({ ...x })),
      ...(this.candidate?{programCandidateTiming:{...this.candidate}}:{}),
    };
  }
}
export const decisionSequence = (store: AnyStore) => store.task.events.at(-1)?.sequence ?? 0;
