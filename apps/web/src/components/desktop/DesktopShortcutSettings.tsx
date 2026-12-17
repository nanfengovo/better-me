/** @jsxRuntime automatic */
import { useEffect, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import {
  SHORTCUT_DEFINITIONS,
  eventToShortcutSpec,
  findShortcutConflict,
  formatShortcutTokens,
  isMacPlatform,
  useShortcuts,
  type ShortcutCategory,
  type ShortcutId,
} from "../../lib/shortcuts";
import { Button } from "../../design-system";

const CATEGORIES: readonly { id: ShortcutCategory; zh: string; en: string }[] = [
  { id: "edit", zh: "编辑与保存", en: "Editing & saving" },
  { id: "view", zh: "视图与效率", en: "View & productivity" },
  { id: "navigation", zh: "工作台切换", en: "Workspace navigation" },
];

function shortcutMatches(def: (typeof SHORTCUT_DEFINITIONS)[number], binding: string, query: string) {
  return `${def.zh} ${def.en} ${def.descZh} ${def.descEn} ${binding}`.toLowerCase().includes(query);
}

export function DesktopShortcutSettings({ active = true }: { active?: boolean } = {}) {
  const { t, locale } = useUiPreferences();
  const { shortcuts, updateShortcut, resetShortcut, resetAll } = useShortcuts();
  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const mac = isMacPlatform();

  useEffect(() => {
    if (!active || !recordingId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        setRecordingId(null);
        setConflictMsg(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecordingId(null);
        setConflictMsg(null);
        return;
      }
      if (event.key === "Backspace" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        resetShortcut(recordingId);
        setRecordingId(null);
        setConflictMsg(null);
        return;
      }
      const spec = eventToShortcutSpec(event, mac);
      if (!spec) return;
      const conflictId = findShortcutConflict(shortcuts, recordingId, spec);
      if (conflictId) {
        const conflictDef = SHORTCUT_DEFINITIONS.find((item) => item.id === conflictId);
        const conflictName = conflictDef ? (locale === "en" ? conflictDef.en : conflictDef.zh) : conflictId;
        setConflictMsg(t(`该组合键已被「${conflictName}」占用，请换一个组合键。`, `Already assigned to "${conflictName}". Choose another combination.`));
        return;
      }
      updateShortcut(recordingId, spec);
      setRecordingId(null);
      setConflictMsg(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, recordingId, shortcuts, mac, locale, t, updateShortcut, resetShortcut]);

  useEffect(() => {
    if (active) return;
    setRecordingId(null);
    setConflictMsg(null);
  }, [active]);

  const hasCustom = SHORTCUT_DEFINITIONS.some((def) => shortcuts[def.id] !== def.defaultSpec);
  const normalizedFilter = filterQuery.trim().toLowerCase();

  return (
    <>
      <div className="bm-shortcut-toolbar">
        <label className="bm-shortcut-filter">
          <Search size={13} aria-hidden="true" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder={t("筛选动作名称或键位…", "Filter shortcuts...")}
            aria-label={t("筛选快捷键", "Filter shortcuts")}
          />
        </label>
        <div className="bm-shortcut-toolbar-actions">
          <small style={{ fontSize: 11, color: "var(--os-muted)" }}>
            {t("Esc 取消 · Backspace 恢复单项默认", "Esc to cancel · Backspace to reset item")}
          </small>
          <Button
            variant="secondary"
            size="xs"
            disabled={!hasCustom}
            onClick={() => { resetAll(); setConflictMsg(null); }}
          >
            <RotateCcw size={12} aria-hidden="true" />
            {t("全部恢复默认", "Reset all")}
          </Button>
        </div>
      </div>

      {conflictMsg && (
        <div role="alert" className="bm-shortcut-conflict">
          {conflictMsg}
        </div>
      )}

      {normalizedFilter && !SHORTCUT_DEFINITIONS.some(def => shortcutMatches(def, shortcuts[def.id], normalizedFilter)) && (
        <p role="status" className="os-setting-note">{t("没有匹配的快捷键", "No matching shortcuts")}</p>
      )}
      {CATEGORIES.map((category) => {
        const items = SHORTCUT_DEFINITIONS.filter((def) => {
          if (def.category !== category.id) return false;
          return shortcutMatches(def, shortcuts[def.id], normalizedFilter);
        });
        if (items.length === 0) return null;
        return (
          <section key={category.id}>
            <h2>{locale === "en" ? category.en : category.zh}</h2>
            <div className="os-settings-card">
              {items.map((def) => {
                const isRecording = recordingId === def.id;
                const isModified = shortcuts[def.id] !== def.defaultSpec;
                const tokens = formatShortcutTokens(shortcuts[def.id], mac);
                return (
                  <div key={def.id} className="os-setting-row">
                    <div className="os-setting-row-copy">
                      <span>{locale === "en" ? def.en : def.zh}</span>
                      <small>{locale === "en" ? def.descEn : def.descZh}</small>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {isModified && (
                        <Button
                          variant="ghost"
                          size="xs"
                          iconOnly
                          aria-label={t(`恢复「${def.zh}」默认快捷键`, `Reset "${def.en}" shortcut`)}
                          title={t("恢复默认", "Reset to default")}
                          onClick={() => { resetShortcut(def.id); setConflictMsg(null); }}
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                        </Button>
                      )}
                      <button
                        type="button"
                        className="bm-shortcut-recorder"
                        data-recording={isRecording ? "true" : undefined}
                        title={t("点击后按下新组合键", "Click and press new shortcut")}
                        aria-label={t(`修改「${def.zh}」快捷键`, `Edit "${def.en}" shortcut`)}
                        onClick={() => { setRecordingId(isRecording ? null : def.id); setConflictMsg(null); }}
                        onBlur={() => { if (isRecording) { setRecordingId(null); setConflictMsg(null); } }}
                      >
                        {isRecording ? (
                          <span className="bm-shortcut-prompt">{t("按下组合键…", "Press keys…")}</span>
                        ) : (
                          tokens.map((tok, i) => <kbd key={`${tok}-${i}`} className="bm-kbd">{tok}</kbd>)
                        )}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}
