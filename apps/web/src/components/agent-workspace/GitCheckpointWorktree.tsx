/** @jsxRuntime automatic */
import { useState } from "react";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { GitWorktreeOrigin } from "../../vite-env";

export function GitCheckpointWorktree({ origin }: { origin?: GitWorktreeOrigin }) {
  const { t } = useUiPreferences();
  const [commit, setCommit] = useState("HEAD");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const desktop = typeof window === "undefined" ? undefined : window.desktopApi;
  if (!desktop?.createGitWorktree) return null;
  const create = desktop.createGitWorktree;

  return <details className="px-4 py-2 text-xs">
    <summary>{t("从 Git 断点创建工作副本", "Create a worktree from a Git checkpoint")}</summary>
    <form className="flex flex-wrap items-end gap-2 py-2" onSubmit={event => {
      event.preventDefault();
      setBusy(true);
      setMessage("");
      void create(commit.trim(), note.trim(), origin).then(result => {
        if (result.status === "created") {
          setMessage(t(`已检出 ${result.commit} · ${result.directory}`, `Checked out ${result.commit} · ${result.directory}`));
        } else if (result.status === "error") setMessage(result.message);
      }).catch(() => setMessage(t("无法创建 Git 工作副本。", "Could not create the Git worktree."))).finally(() => setBusy(false));
    }}>
      <label>{t("提交 ID 或 HEAD", "Commit ID or HEAD")}<input required maxLength={64} value={commit} onChange={event => setCommit(event.target.value)} /></label>
      <label>{t("重跑批注", "Rerun note")}<input required maxLength={1200} value={note} onChange={event => setNote(event.target.value)} /></label>
      <button type="submit" className="studio-button" disabled={busy || !commit.trim() || !note.trim()}>{t("选择仓库", "Choose repository")}</button>
    </form>
    {!!message && <p role="status" className="break-all">{message}</p>}
  </details>;
}
