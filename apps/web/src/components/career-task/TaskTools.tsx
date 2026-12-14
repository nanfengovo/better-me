import { useUiPreferences } from "../../lib/ui-preferences";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";

type ToolsProps = {
  session: Pick<TaskSession, "task" | "busy" | "uncertain" | "client" | "act" | "adopt">;
  setup: Pick<TaskSetup, "installed" | "setInstalled" | "installApproval" | "setInstallApproval" | "setToolVersions">;
};

export function TaskTools({ session, setup }: ToolsProps) {
  const { t } = useUiPreferences();
  const { task, busy, uncertain, client, act, adopt } = session;
  const { installed, setInstalled, installApproval, setInstallApproval } = setup;
  if (!task) return null;
  return (
    <>
      {!!task.tools?.length && (
        <div className="ct-section">
          <h3>{t("本任务构建的工具 · 独立安装审批", "Tools built by this task · Separate installation approval")}</h3>
          <small>
            {t(
              "通过测试后可在本任务临时使用；采纳简历不会顺带安装工具。以后任务仍需勾选具体版本。",
              "A tool that passes tests can be used temporarily by this task. Adopting the resume does not install it, and future tasks must select an exact version again.",
            )}
          </small>
          {task.tools.map((tool) => {
            const token = JSON.stringify([task.id, task.revision, tool.versionId, tool.sourceHash]),
              isInstalled = installed.some((t) => t.versionId === tool.versionId);
            return (
              <div className="ct-diff" key={tool.versionId}>
                <strong>
                  {tool.label} · {isInstalled ? t("本账号已安装", "Installed for this account") : t("仅当前任务可用", "Available only to this task")}
                </strong>
                <code>{tool.versionId}</code>
                <p>
                  {tool.profile} · {t(`固定测试 ${tool.testsPassed}/${tool.testsTotal}`, `Fixed tests ${tool.testsPassed}/${tool.testsTotal}`)}
                </p>
                <details>
                  <summary>{t("审阅代码与指纹", "Review code and fingerprint")}</summary>
                  <code>{tool.sourceHash}</code>
                  <pre className="ct-tool-source">{tool.source}</pre>
                </details>
                {!isInstalled && ["awaiting_review", "paused", "completed"].includes(task.status) && (
                  <>
                    <label className="ct-check">
                      <input
                        type="checkbox"
                        checked={installApproval === token}
                        onChange={(e) => setInstallApproval(e.target.checked ? token : "")}
                      />
                      {t(
                        "我单独批准将此版本安装到当前账号工具库",
                        "I separately approve installing this version in the current account’s tool library",
                      )}
                    </label>
                    <button
                      type="button"
                      disabled={busy || uncertain || !client.installTool || installApproval !== token}
                      onClick={() =>
                        void act(t("安装审阅版本", "installing the reviewed version"), async () => {
                          adopt(
                            await client.installTool!(task.id, tool.versionId, {
                              expectedRevision: task.revision,
                              sourceHash: tool.sourceHash,
                              consent: true,
                            }),
                          );
                          if (client.installedTools) setInstalled(await client.installedTools());
                          setInstallApproval("");
                        })
                      }
                    >
                      {t("安装已审阅的精确版本", "Install exact reviewed version")}
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

export function InstalledTools({ session, setup }: ToolsProps) {
  const { t } = useUiPreferences();
  const { task, busy, client, act, adopt } = session;
  const { installed, setInstalled, setToolVersions } = setup;
  return (
    <>
      {installed.length > 0 && (
        <details className="ct-card ct-section">
          <summary>{t(`当前账号工具库（${installed.length}）`, `Current account tool library (${installed.length})`)}</summary>
          {installed.map((tool) => (
            <div className="ct-diff" key={tool.versionId}>
              <strong>{tool.label}</strong>
              <code>{tool.versionId}</code>
              <small>
                {t(
                  "撤销后，使用此版本的活动任务会暂停，不会暗中换版本。",
                  "After revocation, active tasks using this version pause and never switch versions silently.",
                )}
              </small>
              <button
                type="button"
                disabled={busy || !client.revokeTool}
                onClick={() =>
                  void act(t("撤销工具版本", "revoking the tool version"), async () => {
                    setInstalled(await client.revokeTool!(tool.versionId, { sourceHash: tool.sourceHash, consent: true }));
                    setToolVersions((old) => old.filter((id) => id !== tool.versionId));
                    if (task) adopt(await client.get(task.id));
                  })
                }
              >
                {t("撤销此已安装版本", "Revoke installed version")}
              </button>
            </div>
          ))}
        </details>
      )}
    </>
  );
}
