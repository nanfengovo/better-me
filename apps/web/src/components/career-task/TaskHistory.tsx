import { useState } from "react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { updateCheckpointPin } from "../../lib/career-task-checkpoint";
import { CareerCheckpointHistory } from "../CareerCheckpointHistory";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskBranches } from "./useTaskBranches";
import type { TaskReview } from "./taskReview";

export function TaskHistory({
  session,
  branches,
  review,
  onShareSource,
  onReadSourceVersion,
  onProtectSourceVersion,
}: Pick<TaskSessionProps, "onShareSource" | "onReadSourceVersion" | "onProtectSourceVersion"> & {
  session: TaskSession;
  branches: TaskBranches;
  review: Pick<TaskReview, "missingEnglish">;
}) {
  const { t } = useUiPreferences();
  const { task, busy, uncertain, client, alive, scope, adopt, act, localSourceMatches } = session;
  const { canBranch, forkFrom, navigateBranch } = branches;
  const { pending, omitted } = session.drafts;
  const { missingEnglish } = review;
  const [shareApproved, setShareApproved] = useState("");
  if (!task) return null;
  return (
    <>
      <CareerCheckpointHistory
        key={task.id}
        task={task}
        busy={busy}
        t={t}
        onFork={canBranch && task.workflow ? (node, note) => void forkFrom(node, note) : undefined}
        onReadVersion={
          task.sourceHistoryId && !task.sourceHistoryRevoked && task.status !== "revoked" && onReadSourceVersion
            ? () => onReadSourceVersion(task)
            : undefined
        }
        onPin={
          task.sourceHistoryId && !task.sourceHistoryRevoked && task.status !== "revoked" && client.pinCheckpoint && onProtectSourceVersion
            ? (sequence, pinned) =>
                void act(t("更新断点保护", "Updating checkpoint protection"), async () => {
                  const next = await updateCheckpointPin(task, sequence, pinned, scope.lease, client, onProtectSourceVersion);
                  if (alive.current) adopt(next);
                })
            : undefined
        }
        onOpenParent={task.branch && task.parentTaskId ? () => navigateBranch(task.parentTaskId!) : undefined}
      />
      {task.sourceHistoryRevoked && (
        <p role="status">
          {t(
            "原稿历史版本已撤回。可在当前工作区选择可用版本重新发起比较。",
            "The source version was revoked. Choose an available version for a new comparison.",
          )}
        </p>
      )}
      {task.sharedWorkspace ? (
        <p role="status">{t("此任务使用同账号的本机共享工作区。", "This task uses your account’s shared local workspace.")}</p>
      ) : (
        onShareSource &&
        task.workflow &&
        !task.sourceHistoryRevoked &&
        (localSourceMatches || task.sourceHistoryId) &&
        !task.directories.length &&
        !["running", "revoked", "completed"].includes(task.status) &&
        !pending && (
          <details className="ct-section">
            <summary>{t("本机跨端审阅", "Review on this Mac across apps")}</summary>
            <label className="ct-check">
              <input
                type="checkbox"
                checked={shareApproved === `${task.id}:${task.revision}`}
                onChange={(event) => setShareApproved(event.target.checked ? `${task.id}:${task.revision}` : "")}
              />
              {t(
                "将所选简历及其事实快照保存在本机 Agent Host，供同一账号在 Web 与桌面端审阅。",
                "Save the selected resume and its facts in the local Agent Host for this account to review in Web and Desktop.",
              )}
            </label>
            {(!!omitted.length || !!missingEnglish.length) && (
              <p role="status">
                {t(
                  "请先在当前设备保存筛选后的成稿，或补齐缺译内容。",
                  "Save the filtered edition on this device or complete missing translations first.",
                )}
              </p>
            )}
            <button
              type="button"
              disabled={busy || uncertain || !!omitted.length || !!missingEnglish.length || shareApproved !== `${task.id}:${task.revision}`}
              onClick={() =>
                void act(t("绑定共享工作区", "Binding the shared workspace"), async () => {
                  const next = await onShareSource(task);
                  if (alive.current) adopt(next);
                })
              }
            >
              {t("启用本机跨端审阅", "Enable shared local review")}
            </button>
          </details>
        )
      )}
      {task.sharedWorkspace && window.desktopApi?.isElectron && (
        <a className="studio-button" href={window.location.href} target="_blank" rel="noopener noreferrer">
          {t("用本机浏览器打开同一工作区", "Open this workspace in the local browser")}
        </a>
      )}
    </>
  );
}
