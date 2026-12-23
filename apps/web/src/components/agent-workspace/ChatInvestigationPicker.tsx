/** @jsxRuntime automatic */
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FolderOpen, Loader2, ShieldCheck, X } from "lucide-react";
import { captureIdentityLease } from "../../lib/identity";
import type { UiTranslator } from "../../lib/ui-preferences";
import { folderKey, grantInvestigationFolder, investigationForMessage, listInvestigationFolders, revokeInvestigationFolder, type InvestigationFolder } from "../../services/chat-investigation";
import { AgentTaskClientError } from "../../services/agent-task-transport";
import type { ChatInvestigationPicker } from "./useChatInvestigation";
import "./chat-investigation-picker.css";

type Props = { picker: ChatInvestigationPicker; t: UiTranslator; disabled?: boolean };

export function ChatInvestigationControl({ picker, t, disabled }: Props) {
  const count = picker.selected.length;
  return <div className="bm-turn-sources" data-selected={count > 0}>
    <button type="button" aria-haspopup="dialog" aria-expanded={picker.open} disabled={disabled} onClick={picker.show}>
      <FolderOpen size={13} aria-hidden />{t("本轮资料", "Turn sources")}{count > 0 && <strong>{count}</strong>}
    </button>
    {count > 0 && <>
      <span title={picker.selected.map(f => f.path).join("\n")}>{picker.selected.map(f => f.label).join(" · ")}</span>
      <small>
        {picker.allowExternalModel
          ? t("仅本轮只读 · 已授权当前云端模型", "This turn only · cloud allowed")
          : picker.allowComputation
            ? t("本轮只读 · 隔离计算", "Read & compute this turn")
            : t("仅本轮只读", "This turn only")}
      </small>
      <button type="button" disabled={disabled} aria-label={t("移除本轮资料", "Remove turn sources")} onClick={picker.clear}><X size={13} /></button>
    </>}
    {picker.open && !disabled && <FolderDialog key={picker.key} picker={picker} t={t} />}
  </div>;
}

function FolderDialog({ picker, t }: Props) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | undefined>(undefined);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [error, setError] = useState("");
  const [items, setItems] = useState<InvestigationFolder[]>([]);
  const [chosen, setChosen] = useState(() => picker.selected.map(folderKey));
  const [compute, setCompute] = useState(picker.allowComputation);
  const [allowCloud, setAllowCloud] = useState(picker.allowExternalModel);
  const [confirm, setConfirm] = useState("");
  const checked = items.filter(item => item.selectable && chosen.includes(folderKey(item)));
  const { workspaceKey, rootScopeKey, binding, isExternalModel } = picker;
  const needsCloudConsent = isExternalModel && checked.length > 0 && !allowCloud;
  async function refresh(action?: "grant" | InvestigationFolder) {
    if (controller.current) return;
    const op = controller.current = new AbortController();
    const signal = AbortSignal.any([op.signal, captureIdentityLease().signal]);
    setBusy(true);
    setMutating(Boolean(action));
    setError("");
    setConfirm("");
    try {
      let added: InvestigationFolder | undefined;
      if (action === "grant" && binding) {
        added = await grantInvestigationFolder({ workspaceKey, rootScopeKey }, binding, path, signal);
        signal.throwIfAborted();
        setPath("");
      } else if (action && action !== "grant") {
        await revokeInvestigationFolder(action, signal);
        signal.throwIfAborted();
        picker.select(picker.selected.filter(f => f.sessionId !== action.sessionId));
      }
      const rows = await listInvestigationFolders({ workspaceKey, rootScopeKey }, signal);
      signal.throwIfAborted();
      setItems(rows);
      const stillGranted = picker.selected.filter(previous => rows.some(item => item.selectable &&
        folderKey(previous) === folderKey(item) && item.path === previous.path));
      if (stillGranted.length !== picker.selected.length) picker.select(stillGranted);
      // Our own grant increments the project revision. Keep prior checks only in that exact revision.
      const selected = rows.filter(item => {
        if (!item.selectable) return false;
        if (chosen.includes(folderKey(item))) return true;
        if (!added || item.sessionId !== added.sessionId || item.revision !== added.revision) return false;
        return item.grantId === added.grantId || items.some(old => old.sessionId === item.sessionId &&
          old.grantId === item.grantId && old.path === item.path && chosen.includes(folderKey(old)));
      });
      setChosen(selected.map(folderKey));
      if (action === "grant" && !added) setError(t("请核对授权列表，勾选要使用的目录。", "Check the granted folders and select the ones to use."));
    } catch (err) {
      if (!signal.aborted) setError(err instanceof AgentTaskClientError ? err.message :
        t("未能核对目录授权。请刷新列表再选择。", "Unable to verify access. Refresh the list and select again."));
    } finally {
      if (controller.current === op) {
        controller.current = undefined;
        if (!signal.aborted) { setBusy(false); setMutating(false); }
      }
    }
  }
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (binding) void refresh();
    return () => { controller.current?.abort(); controller.current = undefined; dialog.close(); };
    // Parent keys this dialog by owner-bound thread, turn and model. Open only reads existing permissions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const groups = investigationForMessage("preview", checked)?.projects ?? [];
  const tooMany = groups.length > 12 || groups.some(group => group.grantIds.length > 12);
  return createPortal(<dialog className="bm-turn-folder-dialog no-print" ref={ref} aria-labelledby={id}
    onCancel={e => { e.preventDefault(); if (!mutating) picker.close(); }} onKeyDown={e => e.stopPropagation()}>
    <header><h2 id={id}><FolderOpen size={18} />{t("本轮资料", "Turn sources")}</h2>
      <button type="button" disabled={mutating} onClick={picker.close} aria-label={t("关闭资料选择", "Close sources")}><X size={16}/></button>
    </header>
    {!binding ? <p>{t("当前模型配置暂不可用，请先在「模型与工具」中选好模型后再选择目录。", "Finish configuring a model in Models & tools before selecting folders.")}</p>
    : <>
      <p>
        {isExternalModel
          ? t(
              `发送后，当前商业/云端模型（${binding.label}）可按问题查阅所选目录中的必要片段。仅用于这一条消息，下次需要重新勾选确认；简历仍需单独共享。`,
              `After explicit consent below, ${binding.label} may inspect excerpts from selected folders for this message only. Resume access is separate.`,
            )
          : t("发送后，本机模型可按问题查阅所选目录。仅用于这一条消息，下次需要重新选择。简历需单独共享。", "The local model may inspect selected folders for this message. Select again for future requests. Resume access is separate.")}
      </p>
      <label htmlFor={id + "-path"}>{t("本机项目目录的完整路径", "Full path to a local project folder")}</label>
      <div className="bm-turn-folder-path">
        <input id={id + "-path"} value={path} maxLength={2000} onChange={e => setPath(e.target.value)}
          disabled={busy} spellCheck={false} autoComplete="off" placeholder={t("粘贴项目目录路径", "Paste a folder path")} />
        <button type="button" disabled={busy || !path.trim()} onClick={() => void refresh("grant")}><ShieldCheck size={14}/>{t("授权并勾选", "Grant & select")}</button>
      </div>
      <small>{t("授权只读后会保存在本机。取消选择不会撤销授权，可在下方单独撤销。", "Read-only permissions stay on this device until revoked below. Cancelling only dismisses the selection.")}</small>
      <div className="bm-turn-folder-head"><b>{t("已授权目录", "Granted folders")}</b>
        <button type="button" disabled={busy} onClick={() => void refresh()}>{busy && <Loader2 size={13} />}{t("刷新", "Refresh")}</button></div>
      {!busy && !error && !items.length && <small>{t("当前会话还没有可选目录。", "No folders available in this conversation yet.")}</small>}
      <ul>{items.map(item => {
        const key = folderKey(item), active = chosen.includes(key);
        return <li key={key}>
          <label>
            <input type="checkbox" checked={active} disabled={busy || !item.selectable}
              onChange={() => setChosen(active ? chosen.filter(id => id !== key) : [...chosen, key])} />
            <span>{item.label}<small>{item.path} · {item.project}{!item.selectable && t("（单个文件不可用）", " (file unavailable)")}</small></span>
          </label>
          <button type="button" disabled={busy} className={confirm === key ? "is-danger" : undefined}
            onClick={() => confirm === key ? void refresh(item) : setConfirm(key)}>
            {confirm === key ? t("确认撤销授权", "Confirm revoke") : t("撤销", "Revoke")}
          </button>
        </li>;
      })}</ul>
      {checked.length > 0 && isExternalModel && <label className="bm-turn-compute">
        <input type="checkbox" checked={allowCloud} disabled={busy} onChange={e => setAllowCloud(e.currentTarget.checked)} />
        <span>{t(`允许本轮将读取的项目片段发送给当前模型（${binding.label} · 云端）`, `Allow sending retrieved excerpts to ${binding.label} (cloud) for this turn`)}
          <small>{t("仅针对这一条消息及当前选中的模型生效；不会授权其他云端模型或写入磁盘。", "Scoped strictly to this single message and selected model.")}</small>
        </span>
      </label>}
      {checked.length > 0 && <label className="bm-turn-compute">
        <input type="checkbox" checked={compute} disabled={busy} onChange={e => setCompute(e.currentTarget.checked)} />
        <span>{t("允许本轮创建临时计算工具", "Allow temporary calculation tools this turn")}
          <small>{t("在本机隔离运行，只处理已读取的片段。不能联网、打开文件或修改项目。", "Runs locally on retrieved excerpts only. No network, file access or project edits.")}</small>
        </span>
      </label>}
      {error && <p role="alert">{error}</p>}
      {tooMany && <p role="alert">{t("本轮最多选 12 个项目，每个项目最多 12 个目录。", "Choose up to 12 projects and 12 folders per project.")}</p>}
    </>}
    <footer>
      <button type="button" disabled={mutating} onClick={picker.close}>{t("取消", "Cancel")}</button>
      {binding && <button type="button" disabled={busy || tooMany || needsCloudConsent || Boolean(error && !items.length)}
        onClick={() => { picker.select(checked, compute && checked.length > 0, isExternalModel && allowCloud && checked.length > 0); picker.close(); }}>
        {checked.length ? t(`仅本轮使用 · ${checked.length}`, `Use for this turn · ${checked.length}`) : t("不附加目录", "Continue without folders")}
      </button>}
    </footer>
  </dialog>, document.body);
}
