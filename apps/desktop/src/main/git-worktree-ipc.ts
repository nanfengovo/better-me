import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { createGitCheckpointWorktree, resolveGitCheckpoint, type GitWorktreeOrigin } from "./git-worktree.js";

function parseOrigin(value: unknown): GitWorktreeOrigin | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object") throw new Error("无效的任务断点。");
  const data = value as Partial<GitWorktreeOrigin>;
  if (typeof data.taskId !== "string" || !/^[\w-]{1,160}$/.test(data.taskId) ||
      !Number.isSafeInteger(data.revision) || data.revision! < 1 ||
      !Number.isSafeInteger(data.attempt) || data.attempt! < 1 || data.attempt! > 8 ||
      data.sourceHash !== undefined && (typeof data.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(data.sourceHash))) {
    throw new Error("无效的任务断点。");
  }
  return { taskId: data.taskId, revision: data.revision!, attempt: data.attempt!, sourceHash: data.sourceHash };
}

export function registerGitWorktree(getWindow: () => BrowserWindow | null, trusted: (event: IpcMainInvokeEvent) => boolean) {
  let active = false;
  ipcMain.handle("desktop:create-git-worktree", async (event, candidate: unknown, note: unknown, originValue: unknown) => {
    const window = getWindow();
    if (!window || !trusted(event) || typeof candidate !== "string" || candidate.length > 64 ||
        typeof note !== "string" || !note.trim() || note.length > 1200 || active) return { status: "cancelled" };
    active = true;
    try {
      const origin = parseOrigin(originValue);
      const selection = await dialog.showOpenDialog(window, { title: "选择 Git 仓库根目录", properties: ["openDirectory"] });
      if (selection.canceled || !selection.filePaths[0]) return { status: "cancelled" };
      const checkpoint = await resolveGitCheckpoint(selection.filePaths[0], candidate);
      const decision = await dialog.showMessageBox(window, {
        type: "question", buttons: ["取消", "创建工作副本"], cancelId: 0, defaultId: 0,
        message: "从此 Git 断点创建独立工作副本？",
        detail: [checkpoint.repository, checkpoint.commit, note.trim(), ...(origin ? [`编码任务 ${origin.taskId}，第 ${origin.attempt} 轮。`] : [])].join("\n\n"),
      });
      if (decision.response !== 1 || !trusted(event)) return { status: "cancelled" };
      const result = await createGitCheckpointWorktree(path.join(app.getPath("userData"), "git-checkpoint-worktrees"), checkpoint, note.trim(), origin);
      return { status: "created", ...result };
    } catch (error) {
      const child = error && typeof error === "object" && "cmd" in error;
      return { status: "error", message: child ? "Git 无法读取此提交或创建工作副本，请检查所选仓库。" : error instanceof Error ? error.message : "无法创建工作副本。" };
    } finally {
      active = false;
    }
  });
}
