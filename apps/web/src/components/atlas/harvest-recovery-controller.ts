import { isGatedHarvestProvider, type HarvestCheckpoint, type HarvestJournal, type HarvestLease, type HarvestRunInput } from "./harvest-checkpoint";

export type HarvestRecoveryState = {
  phase: "idle" | "checking" | "ready" | "running" | "recovering" | "stopping" | "elsewhere" | "error";
  message?: string;
  canResume?: boolean;
  recoveryId?: string;
};
type Connection = { endpoint: string; token: string };
type Dependencies = {
  open: (connection: Connection) => Promise<HarvestJournal>;
  acquire: (scope: string, options: { signal: AbortSignal }) => Promise<HarvestLease | undefined>;
};
type Operation = { abort: AbortController; checkpoint?: HarvestCheckpoint; cancelled: boolean; finished?: Promise<unknown> };
type Resume = (input: HarvestRunInput, checkpoint: HarvestCheckpoint, signal: AbortSignal) => Promise<unknown>;
const defaults: Dependencies = {
  open: async connection => (await import("./harvest-journal")).openHarvestJournal(connection),
  acquire: async (scope, options) => (await import("./harvest-journal")).acquireHarvestLease(scope, options),
};

/** Owns one browser-side capture. Disposal is an interruption, explicit cancel is terminal. */
export class HarvestRecoveryController {
  private journal?: Promise<HarvestJournal>;
  private operation?: Operation;
  private disposed = false;
  private closing?: Promise<void>;

  constructor(
    private readonly connection: Connection,
    private readonly dependencies: Dependencies = defaults,
    private readonly onState: (state: HarvestRecoveryState) => void = () => {},
  ) {}

  private publish(state: HarvestRecoveryState) { if (!this.disposed) this.onState(state); }
  private open() {
    if (!this.journal) {
      const pending = this.dependencies.open(this.connection).catch(error => {
        if (this.journal === pending) this.journal = undefined;
        throw error;
      });
      this.journal = pending;
    }
    return this.journal;
  }

  private async run<T>(
    input: HarvestRunInput | undefined,
    execute: (input: HarvestRunInput, checkpoint: HarvestCheckpoint, signal: AbortSignal) => Promise<T>,
    externalSignal?: AbortSignal,
    explicitContinuation = false,
  ): Promise<T | undefined> {
    if (this.operation?.cancelled) await this.operation.finished?.catch(() => {});
    if (this.disposed) throw new Error("采集页面已关闭，尚未确认的进度保留供下次恢复。");
    if (this.operation) throw new Error("本轮采集尚未结束，请等待本轮收尾。");
    const operation: Operation = { abort: new AbortController(), cancelled: false };
    this.operation = operation;
    const signal = externalSignal ? AbortSignal.any([externalSignal, operation.abort.signal]) : operation.abort.signal;
    const finished = (async () => {
      let lease: HarvestLease | undefined;
      try {
        this.publish({ phase: "checking", message: "正在检查本机采集断点…" });
        const journal = await this.open();
        if (signal.aborted) return;
        lease = await this.dependencies.acquire(journal.scope, { signal });
        if (signal.aborted) return;
        if (!lease) {
          const message = "另一个标签页正在采集；当前页面继续展示索引，不重复启动采集。";
          this.publish({ phase: "elsewhere", message });
          if (input) throw new Error(message);
          return;
        }
        const checkpoint = input ? await journal.create(input)
          : explicitContinuation ? await journal.findRecoverable() : await journal.findResumable();
        if (!checkpoint) {
          const recoverable = await journal.findRecoverable();
          this.publish({ phase: "ready", ...(recoverable ? { canResume: true, recoveryId: recoverable.id,
            message: "有尚未完成的采集，可先核对原提交回执，再继续。" } : {}) });
          return;
        }
        operation.checkpoint = checkpoint;
        if (signal.aborted) return;
        if (explicitContinuation) await checkpoint.resume();
        const saved = await checkpoint.read();
        if (signal.aborted) return;
        if (!input && !explicitContinuation && saved.providers.some(entry => isGatedHarvestProvider(entry.result))) {
          await checkpoint.settle("needs-attention");
          this.publish({ phase: "ready", canResume: true, recoveryId: checkpoint.id, message: "上次平台采集正在等待登录、验证或解除限制，请处理后继续。" });
          return;
        }
        this.publish(input
          ? { phase: "running", message: "采集断点自动保存；刷新后将核对入库回执并继续未完成的平台。" }
          : { phase: "recovering", message: "正在恢复上次采集：先核对入库回执，再继续未完成的平台。" });
        const result = await execute(saved.run.input, checkpoint, signal);
        if (!signal.aborted) {
          const saved = await checkpoint.read();
          const recoverable = saved.run.state === "needs-attention" || saved.run.state === "cancelled"
            ? checkpoint : await journal.findRecoverable();
          this.publish({ phase: "ready", canResume: Boolean(recoverable), recoveryId: recoverable?.id, message: recoverable
            ? "有尚未完成的采集，可先核对原提交回执，再继续。"
            : "本轮断点已保存；已入库岗位的后台补全会独立继续。" });
        }
        return result;
      } catch (error) {
        if (signal.aborted) return;
        if (operation.checkpoint) {
          // A pipeline may already have settled its durable outcome. UI errors
          // must not overwrite a terminal receipt or re-enable cancellation.
          try {
            const saved = await operation.checkpoint.read();
            if (saved.run.state === "running") await operation.checkpoint.settle("needs-attention");
          } catch { /* Never report a failed journal write as a confirmed settlement. */ }
        }
        const recoverable = operation.checkpoint ?? await this.journal?.then(journal => journal.findRecoverable()).catch(() => undefined);
        this.publish({ phase: "error", canResume: Boolean(recoverable), recoveryId: recoverable?.id,
          message: error instanceof Error ? error.message : "无法保存或恢复采集断点，请检查浏览器存储空间。" });
        throw error;
      } finally {
        let stopped: HarvestRecoveryState | undefined;
        if (operation.cancelled) {
          const checkpoint = operation.checkpoint;
          try {
            if (checkpoint && (await checkpoint.read()).run.state === "running") await checkpoint.settle("cancelled");
            const recoverable = await this.journal?.then(journal => journal.findRecoverable());
            stopped = { phase: "ready", canResume: Boolean(recoverable), recoveryId: recoverable?.id,
              message: "本轮已停止。已确认入库和后台补全保留。" };
          } catch {
            stopped = { phase: "error", message: "本轮已退出，但停止状态未能保存，请重新核对采集断点。" };
          }
        }
        lease?.release();
        if (this.operation === operation) this.operation = undefined;
        if (stopped) this.publish(stopped);
      }
    })();
    operation.finished = finished;
    return finished;
  }

  /** Recovery never creates another run and does not replay completed/cancelled runs. */
  async resume(execute: Resume): Promise<void> {
    if (this.operation || this.disposed) return;
    await this.run(undefined, execute);
  }

  /** Login/errors/cancellation require this explicit action, never an automatic retry loop. */
  async continue(execute: Resume): Promise<void> { await this.run(undefined, execute, undefined, true); }

  async start<T>(input: HarvestRunInput, execute: (checkpoint: HarvestCheckpoint, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    return this.run(input, (_input, checkpoint, combined) => execute(checkpoint, combined), signal);
  }

  async cancel(): Promise<void> {
    const operation = this.operation;
    if (!operation) return;
    operation.cancelled = true;
    this.publish({ phase: "stopping", message: "正在结束平台读取并核对已发送的提交…" });
    operation.abort.abort();
    await operation.finished?.catch(() => {});
  }

  async discardRecovery(runId: string): Promise<void> {
    if (this.disposed || this.operation) return;
    const journal = await this.open();
    if (!journal.discardRecovery || this.disposed || this.operation) return;
    const lease = await this.dependencies.acquire(journal.scope, { signal: new AbortController().signal });
    if (!lease) { this.publish({ phase: "elsewhere", message: "另一个标签页正在采集，请结束后再处理旧记录。" }); return; }
    try {
      await journal.discardRecovery(runId);
      const remaining = await journal.findRecoverable();
      this.publish({ phase: "ready", canResume: Boolean(remaining), recoveryId: remaining?.id,
        message: remaining ? "已丢弃选定的恢复记录；还有一轮可核对。" : "已丢弃选定的恢复记录。已写入的岗位仍可在索引中核对。" });
    } catch (error) {
      this.publish({ phase: "error", message: error instanceof Error ? error.message : "未能丢弃采集恢复记录。" });
    } finally { lease.release(); }
  }

  /** Keep the lock and database alive until every already-accepted write drains. */
  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.disposed = true;
    const operation = this.operation;
    operation?.abort.abort();
    this.closing = (async () => {
      await operation?.finished?.catch(() => {});
      const journal = await this.journal?.catch(() => undefined);
      journal?.close();
      this.journal = undefined;
    })();
    return this.closing;
  }
}
