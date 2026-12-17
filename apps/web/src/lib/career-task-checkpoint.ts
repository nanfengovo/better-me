import type { CareerTask } from "@better-me/agent-contracts";
import type { captureIdentityLease } from "./identity";
import { CareerTaskError, type CareerTaskClient } from "../services/career-task-client";

type ReleaseCheckpoint = () => Promise<void>;

export type CareerCheckpointCommand<Request, Result> = {
  key: string;
  retry: boolean;
  assertOwner: () => void;
  isCurrent: () => boolean;
  retain?: (reference: string, registerRollback: (release: ReleaseCheckpoint) => void) => Promise<string | undefined>;
  prepare: (historyId?: string) => Request;
  dispatch: (request: Request) => Promise<Result>;
  isDefinitiveRejection?: (error: unknown) => boolean;
  onRejected: () => void;
};

// A timeout, invalid response or mismatched acknowledgement can follow a
// committed write. Keep those references until the task has been reconciled.
export function checkpointRejected(error: unknown) {
  return error instanceof CareerTaskError && !!error.code && error.code !== "wrong_task" &&
    error.code !== "idempotency_conflict" && [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status ?? 0);
}

/** Run inside the panel's serialized action. The same command key may already
 * protect a committed task if a previous attempt lost its acknowledgement. */
export async function dispatchWithCareerCheckpoint<Request, Result>(
  command: CareerCheckpointCommand<Request, Result>,
): Promise<Result | undefined> {
  let release: ReleaseCheckpoint | undefined;
  let keep = command.retry;
  try {
    command.assertOwner();
    const historyId = command.retain
      ? await command.retain(`career:${command.key}`, rollback => { release = rollback; })
      : undefined;
    command.assertOwner();
    if (!command.isCurrent()) return;
    const request = command.prepare(historyId);
    keep = true;
    try {
      return await command.dispatch(request);
    } catch (error) {
      if (!command.retry && (command.isDefinitiveRejection ?? checkpointRejected)(error)) {
        keep = false;
        command.onRejected();
      }
      throw error;
    }
  } finally {
    if (!keep) await release?.();
  }
}

export async function updateCheckpointPin(
  task: CareerTask,
  sequence: number,
  pinned: boolean,
  lease: ReturnType<typeof captureIdentityLease>,
  client: Pick<CareerTaskClient, "get" | "pinCheckpoint">,
  protect: (task: CareerTask, reference: string, retain: boolean) => Promise<void>,
) {
  const reference = `pin:${task.id}:${sequence}`;
  // The Host revision controls the remote write. Keep the local pin protected
  // through the response and IndexedDB commit before another window reuses it.
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) throw Error("当前环境不支持跨窗口写锁，无法安全更新断点保护。");
  const name = JSON.stringify(["career-checkpoint", task.ownerId, reference]);
  return locks.request(name, { mode: "exclusive", signal: lease.signal }, async () => {
    lease.assert();
    if (pinned) await protect(task, reference, true);
    lease.assert();
    let next: CareerTask;
    try {
      next = await client.pinCheckpoint!(task.id, task.revision, sequence, pinned);
    } catch (error) {
      if (pinned && checkpointRejected(error)) {
        // Do not discard a reference still owned by another client.
        const latest = await client.get(task.id, lease.signal).catch(() => undefined);
        lease.assert();
        if (latest && latest.id === task.id && latest.ownerId === task.ownerId &&
            latest.sourceHistoryId === task.sourceHistoryId && !latest.pinnedCheckpoints?.includes(sequence)) {
          await protect(task, reference, false);
        }
      }
      throw error;
    }
    lease.assert();
    if (next.id !== task.id || next.ownerId !== task.ownerId || next.sourceHistoryId !== task.sourceHistoryId ||
        Boolean(next.pinnedCheckpoints?.includes(sequence)) !== pinned) {
      throw Error("断点保护回执与当前原稿不一致，请刷新任务。");
    }
    if (!pinned) await protect(task, reference, false);
    return next;
  });
}
