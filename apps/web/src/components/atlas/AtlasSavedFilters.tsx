import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Bookmark, Check, Settings2 } from "lucide-react";
import {
  capturePrivateStorage, identityGenerationSnapshot, privateStorageEvent, subscribeIdentityChange,
} from "../../lib/identity";
import { useUiPreferences } from "../../lib/ui-preferences";
import { AtlasSettingsDialog } from "./AtlasSettingsDialog";
import {
  ATLAS_SAVED_FILTERS_KEY, MAX_FILTER_NAME, MAX_FILTER_SETS, applyAtlasFilters, captureAtlasFilters, comparableName,
  filterSummary, readFilterArchive, requiresAnchor, writeFilterArchive, type AtlasFilters, type AtlasFilterSet,
} from "./atlas-saved-filters";
import "./atlas-saved-filters.css";

type Props = { filters: AtlasFilters; onBeforeApply: () => void; hasDistanceAnchor?: boolean; exploring?: boolean };
type Pending = { kind: "rename" | "delete" | "update"; item: AtlasFilterSet };

export function AtlasSavedFilters(props: Props) {
  const owner = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  return <OwnerFilters key={owner} {...props} owner={owner} />;
}

function OwnerFilters({ filters, onBeforeApply, hasDistanceAnchor, exploring = true, owner }: Props & { owner: string }) {
  const { locale, t } = useUiPreferences();
  const invalid = t("请先检查筛选条件及薪资、距离范围。", "Check your filters, salary range and distance.");
  const nameInput = useRef<HTMLInputElement>(null);
  const [storage] = useState(capturePrivateStorage);
  const [archive, setArchive] = useState(() => readFilterArchive(storage));
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<Pending>();
  const [lastId, setLastId] = useState("");
  const dialogId = useId();
  const current = open || archive.entries.length ? captureAtlasFilters(filters) : undefined;
  const signature = JSON.stringify(current);
  const signatures = useMemo(() => archive.entries.map(e => JSON.stringify(e.conditions)), [archive.entries]);
  const matches = archive.entries.filter((_, i) => signatures[i] === signature);
  const active = exploring ? matches.find(entry => entry.id === lastId) ?? matches[0] : undefined;
  const issue = archive.error ? t(archive.error, "Saved filters changed or are unavailable. Your data was preserved. Reload to continue.") : error;

  useEffect(() => {
    if (pending?.kind === "rename") {
      nameInput.current?.focus();
      nameInput.current?.select();
    }
  }, [pending]);

  useEffect(() => {
    const listen = (event: StorageEvent) => {
      if (owner !== identityGenerationSnapshot()) return;
      const change = privateStorageEvent(event);
      if (!change || (change.key !== null && change.key !== ATLAS_SAVED_FILTERS_KEY)) return;
      setArchive(readFilterArchive(storage));
      setPending(undefined);
      setMessage(t("已同步其他窗口的筛选方案。", "Synced filter sets from another window."));
      setError("");
    };
    window.addEventListener("storage", listen);
    return () => window.removeEventListener("storage", listen);
  }, [owner, storage, t]);

  function resetEdit(action?: Pending) {
    setPending(action);
    setName(action?.kind === "rename" ? action.item.name : "");
    setError(""); setMessage("");
  }
  function close() { resetEdit(); setOpen(false); }
  function reload() { resetEdit(); setArchive(readFilterArchive(storage)); }

  function apply(item: AtlasFilterSet) {
    if (owner !== identityGenerationSnapshot()) return;
    const latest = readFilterArchive(storage);
    if (latest.error || latest.raw !== archive.raw) {
      resetEdit(); setArchive(latest); setError(t("方案已变化，请重新选择。", "Filters have changed. Please select again.")); return;
    }
    if (requiresAnchor(item.conditions) && !hasDistanceAnchor) {
      setError(t("请先设置距离参照点，再套用这组条件。", "Set a reference point to use these distance filters.")); return;
    }
    onBeforeApply();
    applyAtlasFilters(filters, item.conditions);
    setLastId(item.id);
    close();
  }

  function commit() {
    if (owner !== identityGenerationSnapshot() || archive.error) return;
    const title = name.trim();
    const existing = pending?.item;
    if (!pending || pending.kind === "rename") {
      if (!title) { setError(t("请输入方案名称。", "Enter a filter set name.")); return; }
      if (archive.entries.some(entry => entry.id !== existing?.id && comparableName(entry.name) === comparableName(title))) {
        setError(t("已有同名方案，请改名或选择更新条件。", "Name already in use. Choose a different name or update the saved filters.")); return;
      }
    }
    if (!pending && archive.entries.length >= MAX_FILTER_SETS) {
      setError(t(`最多保存 ${MAX_FILTER_SETS} 个方案，请先删除不再使用的方案。`, `Limit of ${MAX_FILTER_SETS} sets reached. Delete an unused set first.`)); return;
    }
    const removing = pending?.kind === "delete";
    const conditions = pending && pending.kind !== "update" ? pending.item.conditions : current;
    if (!conditions) { setError(invalid); return; }
    try {
      const item = { id: existing?.id ?? crypto.randomUUID(), name: existing && pending?.kind !== "rename" ? existing.name : title, conditions };
      const entries = existing
        ? removing ? archive.entries.filter(e => e.id !== item.id) : archive.entries.map(e => e.id === item.id ? item : e)
        : [item, ...archive.entries];
      const next = writeFilterArchive(storage, archive, entries);
      setArchive(next);
      resetEdit();
      if (next.error) return;
      if (!removing) setLastId(item.id);
      const operation = removing ? t("已删除", "Deleted") : pending?.kind === "update" ? t("已更新", "Updated")
        : pending ? t("已重命名为", "Renamed to") : t("已保存", "Saved");
      setMessage(operation + t(`「${item.name}」`, ` “${item.name}”`));
    } catch {
      setError(t("未能保存。请检查本机存储权限或可用空间后重试。", "Could not save. Check local storage access and available space."));
    }
  }

  const editor = <form className="atlas-saved-editor" onSubmit={event => { event.preventDefault(); commit(); }}>
    <input ref={nameInput} aria-label={t("方案名称", "Filter set name")} placeholder={t("例如 上海 · 美企 · 研发", "e.g. Shanghai · US · R&D")} autoComplete="off" maxLength={MAX_FILTER_NAME}
      value={name} onChange={event => { setName(event.target.value); setMessage(""); setError(""); }} />
    <button type="submit" className="is-action">{pending ? t("确认重命名", "Rename") : t("保存为新方案", "Save as new")}</button>
    {pending && <button type="button" onClick={() => resetEdit()}>{t("取消", "Cancel")}</button>}
  </form>;

  return <div className="atlas-saved-filters">
    {archive.entries.length > 0 && !archive.error && (
      <select className="atlas-saved-picker" aria-label={t("套用筛选方案", "Apply saved filters")} value={active?.id ?? ""}
        title={active ? active.name : t("套用筛选方案", "Apply saved filters")} data-selected={Boolean(active)}
        onChange={event => {
          const item = archive.entries.find(entry => entry.id === event.currentTarget.value);
          if (item) apply(item);
        }}>
        <option value="" disabled>{lastId && archive.entries.some(e => e.id === lastId) ? t("自定义条件", "Custom filters") : t("套用方案", "Apply preset")}</option>
        {archive.entries.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select>
    )}
    <button type="button" className="atlas-saved-manage" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? dialogId : undefined} aria-label={t("筛选方案", "Saved filters")} title={t("保存与管理筛选方案", "Save and manage filters")}
      onClick={() => { reload(); setOpen(true); }}>
      {archive.entries.length && !archive.error ? <Settings2 size={15} aria-hidden /> : <><Bookmark size={14} aria-hidden />{t("筛选方案", "Saved filters")}</>}
    </button>
    {!open && issue && <span role="alert" className="atlas-saved-issue">{issue}</span>}
    {open && <AtlasSettingsDialog id={dialogId} title={t("筛选方案", "Saved filters")} className="atlas-saved-dialog" closeLabel={t("关闭筛选方案", "Close saved filters")} onClose={close}>
      <section className="atlas-saved-current">
        <h3>{t("当前条件", "Current filters")}</h3>
        <p>{current ? filterSummary(current, locale) : invalid}</p>
        {!pending && !archive.error && current && editor}
        <small>{t("仅保存在本机当前账号下。套用后回到岗位探索，替换筛选并清除地图选点。距离沿用当前参照点。",
          "Saved for this account on this device. Applying returns to Jobs, replaces filters and clears the map selection. Distances use the current reference point.")}</small>
      </section>
      {issue && <p role="alert" className="atlas-saved-issue">{issue}</p>}
      {archive.error ? <button type="button" onClick={reload}>{t("重新读取", "Reload")}</button> : <>
        <p role="status" className="atlas-saved-status">{message}</p>
        <h3>{t("已保存", "Saved")} · {archive.entries.length}</h3>
        {!archive.entries.length && <p>{t("还没有方案。先设置筛选条件，再为它取个名字。", "No saved filters yet. Choose your filters, then give them a name.")}</p>}
        <ul className="atlas-saved-list">
          {archive.entries.map(item => (
            <li key={item.id} data-selected={item === active}>
              <div className="atlas-saved-name">
                <strong>{item.name}</strong>
                {item === active && <span><Check size={13} aria-hidden />{t("当前使用", "Active")}</span>}
              </div>
              <p>{filterSummary(item.conditions, locale)}</p>
              {pending?.item === item ? pending.kind === "rename" ? editor : (
                <div className="atlas-saved-actions">
                  <span>{pending.kind === "delete" ? t("删除后无法撤销，当前筛选会保留。", "Deletion is permanent. Current filters will be retained.") : t("用上方当前条件替换这组条件？", "Replace these settings with your current filters?")}</span>
                  <button type="button" onClick={commit} className={pending.kind === "delete" ? "is-danger" : "is-action"}>
                    {pending.kind === "delete" ? t("确认删除", "Delete permanently") : t("确认更新", "Confirm update")}
                  </button>
                  <button type="button" onClick={() => resetEdit()}>{t("取消", "Cancel")}</button>
                </div>
              ) : (
                <div className="atlas-saved-actions" role="group" aria-label={item.name}>
                  <button type="button" className="is-action" onClick={() => apply(item)}>{t("套用", "Apply")}</button>
                  <button type="button" onClick={() => resetEdit({ kind: "rename", item })}>{t("重命名", "Rename")}</button>
                  <button type="button" disabled={!current || matches.includes(item)} onClick={() => resetEdit({ kind: "update", item })}>{t("更新条件", "Update filters")}</button>
                  <button type="button" onClick={() => resetEdit({ kind: "delete", item })}>{t("删除", "Delete")}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </>}
    </AtlasSettingsDialog>}
  </div>;
}
