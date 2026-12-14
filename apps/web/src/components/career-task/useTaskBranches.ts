import { useRef } from "react";
import { type CareerCheckpoint } from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { dispatchWithCareerCheckpoint } from "../../lib/career-task-checkpoint";
import { assertTaskScope } from "../../services/agent-task-scope";
import { restorePoint } from "../agent-inspector/trace-model";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskAuthorization } from "./useTaskAuthorization";

/** Keep the same idempotency key across retries until the Host resolves a branch command. */
export function useTaskBranches(props: TaskSessionProps, session: TaskSession, access: TaskAuthorization) {
  const { onReadSourceVersion, onProtectSourceVersion } = props;
  const { client, task, taskRef, act, alive, adopt, scope, rootScopeKey, sourceMatches, uncertain, setError, setConsent } = session;
  const { pending } = session.drafts;
  const { model, runtimeMatches, isCurrent } = access;
  const { t } = useUiPreferences();
  const forkCommand = useRef<{ identity: string; key: string } | undefined>(undefined);
  const canBranch =
    !!client.fork &&
    !!task &&
    !task.directories.length &&
    !task.archivedAt &&
    task.status !== "revoked" &&
    task.status !== "running" &&
    sourceMatches &&
    !pending &&
    !uncertain &&
    !!task.checkpoints?.length &&
    (task.sharedWorkspace || task.rootScopeKey === rootScopeKey);
  const forkFrom = (checkpoint: CareerCheckpoint, note: string, eventSequence?: number, rerun = false) =>
    act(t("创建断点分支", "Creating checkpoint branch"), async () => {
      const current = taskRef.current;
      if (!current || current !== task || !client.fork || !canBranch)
        throw Error(t("请核对当前任务的原稿及岗位。", "Check the task source and job."));
      if (rerun && (!runtimeMatches || !model.runtime || !model.binding)) {
        setError(t("请切回任务绑定的模型后再重跑。也可以先恢复到新分支。", "Select the original model to rerun, or restore a branch first."));
        return;
      }
      if (!current.sharedWorkspace) assertTaskScope(current, rootScopeKey);
      if (!current.sharedWorkspace && current.sourceHistoryId && onReadSourceVersion && !(await onReadSourceVersion(current))) {
        throw Error("原断点版本不可用，请重新选择当前版本比较。");
      }
      scope.lease.assert();
      if (!alive.current || !isCurrent()) return;
      const identity = JSON.stringify([current.id, current.revision, checkpoint.sequence, eventSequence, note]);
      const retry = forkCommand.current?.identity === identity;
      const key = retry ? forkCommand.current!.key : crypto.randomUUID();
      const protect = !current.sharedWorkspace && current.sourceHistoryId ? onProtectSourceVersion : undefined;
      const next = await dispatchWithCareerCheckpoint({
        key,
        retry,
        assertOwner: scope.lease.assert,
        isCurrent: () => alive.current && isCurrent(),
        retain: protect
          ? async (reference, register) => {
              await protect(current, reference, true);
              register(() => protect(current, reference, false));
              return current.sourceHistoryId;
            }
          : undefined,
        prepare: () => ({
          expectedRevision: current.revision,
          sourceFingerprint: current.resume.sourceFingerprint,
          checkpointSequence: checkpoint.sequence,
          eventSequence,
          note,
          idempotencyKey: key,
        }),
        dispatch: (request) => {
          forkCommand.current = { identity, key };
          return client.fork!(current.id, request);
        },
        onRejected: () => {
          forkCommand.current = undefined;
        },
      });
      if (!next) return;
      scope.lease.assert();
      if (!alive.current || taskRef.current?.id !== current.id) return;
      const start =
        rerun &&
        isCurrent() &&
        next.status === "ready" &&
        next.resume.sourceFingerprint === current.resume.sourceFingerprint &&
        next.runtimeBinding.id === current.runtimeBinding.id;
      adopt(next);
      setConsent("");
      forkCommand.current = undefined;
      if (!start || !model.binding || !model.runtime) return;
      const started = await client.run(next.id, "start", {
        expectedRevision: next.revision,
        sourceFingerprint: next.resume.sourceFingerprint,
        runtimeBinding: model.binding,
        runtime: model.runtime,
        consent: true,
      });
      if (alive.current && taskRef.current?.id === next.id) adopt(started);
    });
  const branchFromEvent = (sequence: number, note: string, rerun: boolean) => {
    const event = task?.events.find((item) => item.sequence === sequence);
    if (!task || !event || !canBranch) return;
    const checkpoint = restorePoint(task, event);
    if (!checkpoint) return;
    const exact = event.trace?.restartFrom !== undefined;
    const instruction = exact || note ? note : t("沿用原任务要求", "Keep the original instructions");
    void forkFrom(checkpoint, instruction, exact ? sequence : undefined, rerun);
  };
  const navigateBranch = (id: string) =>
    void act(
      t("读取任务分支", "Loading task branch"),
      async () => {
        const related = await client.get(id);
        if (alive.current && task && (related.id === task.parentTaskId || related.parentTaskId === task.id)) adopt(related);
      },
      false,
    );
  return { canBranch, forkFrom, branchFromEvent, navigateBranch };
}

export type TaskBranches = ReturnType<typeof useTaskBranches>;
