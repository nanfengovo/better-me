import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Languages, Moon, Sun } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { WORKSPACE_THEMES, isWorkspaceThemeId } from "../themes/workspace-theme";

export function WorkspacePreferences({ richPaletteMenu = false }: { richPaletteMenu?: boolean } = {}) {
  const { locale, theme, workspaceThemeId, setLocale, setTheme, setWorkspaceThemeId, t, persistenceError } = useUiPreferences();
  const activeTheme = WORKSPACE_THEMES.find(item => item.id === workspaceThemeId) ?? WORKSPACE_THEMES[0]!;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteWrapRef = useRef<HTMLDivElement>(null);
  const paletteTriggerRef = useRef<HTMLButtonElement>(null);
  const paletteListRef = useRef<HTMLDivElement>(null);
  const paletteListId = useId();

  useEffect(() => {
    if (!paletteOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !paletteWrapRef.current?.contains(event.target)) {
        setPaletteOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [paletteOpen]);

  function focusPaletteOption(edge: "selected" | "first" | "last") {
    requestAnimationFrame(() => {
      const options = Array.from(paletteListRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
      if (!options.length) return;
      if (edge === "last") options[options.length - 1]?.focus();
      else if (edge === "selected") (options.find(item => item.getAttribute("aria-selected") === "true") ?? options[0])?.focus();
      else options[0]?.focus();
    });
  }

  function handlePaletteListKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setPaletteOpen(false);
      paletteTriggerRef.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const options = Array.from(paletteListRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    if (!options.length) return;
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? options.length - 1
          : (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    options[nextIndex]?.focus();
  }

  return <div className="workspace-preferences">
    <div className="workspace-preference-group" role="group" aria-label={t("界面语言", "Interface language")} title={t("只切换工作台界面，简历语言单独设置", "Changes the workspace interface. Resume language is set separately.")}>
      <span className="workspace-preference-label"><Languages size={13} /><span>{t("界面", "UI")}</span></span>
      <button type="button" lang="zh-CN" aria-pressed={locale === "zh"} onClick={() => setLocale("zh")}>中文</button>
      <button type="button" lang="en" aria-label="English" aria-pressed={locale === "en"} onClick={() => setLocale("en")}>EN</button>
    </div>
    {richPaletteMenu ? (
      <div
        ref={paletteWrapRef}
        className="workspace-theme-dropdown"
        data-open={paletteOpen ? "true" : undefined}
        onKeyDown={event => {
          if (event.key === "Escape" && paletteOpen) {
            event.preventDefault();
            event.stopPropagation();
            setPaletteOpen(false);
            paletteTriggerRef.current?.focus();
          }
        }}
      >
        <button
          ref={paletteTriggerRef}
          type="button"
          role="combobox"
          className="workspace-preference-group workspace-theme-picker workspace-theme-trigger"
          aria-label={t("工作台配色", "Workspace color palette")}
          aria-haspopup="listbox"
          aria-expanded={paletteOpen}
          aria-controls={paletteListId}
          title={t("工作台配色独立于简历主题，浅深模式单独切换", "Workspace colors are independent of resume themes. Choose light or dark separately.")}
          onClick={() => {
            const next = !paletteOpen;
            setPaletteOpen(next);
            if (next) focusPaletteOption("selected");
          }}
          onKeyDown={event => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setPaletteOpen(true);
              focusPaletteOption(event.key === "ArrowUp" ? "last" : "first");
            }
          }}
        >
          <span className="workspace-theme-dot" aria-hidden="true" />
          <span className="workspace-theme-caption">{t("工作台配色", "Workspace color palette")}</span>
          <span className="workspace-theme-value" aria-hidden="true">
            <span>{activeTheme.name[locale]}</span>
            <ChevronDown size={13} className="workspace-theme-chevron" />
          </span>
        </button>
        {paletteOpen && (
          <div
            ref={paletteListRef}
            id={paletteListId}
            className="workspace-theme-menu"
            role="listbox"
            aria-label={t("选择工作台配色", "Choose workspace color palette")}
            onKeyDown={handlePaletteListKeyDown}
          >
            {WORKSPACE_THEMES.map(item => {
              const selected = item.id === workspaceThemeId;
              const swatch = item[theme];
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className="workspace-theme-option"
                  onClick={() => {
                    setWorkspaceThemeId(item.id);
                    setPaletteOpen(false);
                    paletteTriggerRef.current?.focus();
                  }}
                >
                  <span
                    className="workspace-theme-swatch"
                    aria-hidden="true"
                    style={{
                      background: swatch.surface,
                      borderColor: swatch.borderStrong,
                    }}
                  >
                    <i style={{ background: swatch.accentSoft }} />
                    <b style={{ background: swatch.action }} />
                  </span>
                  <span className="workspace-theme-option-copy">
                    <strong>{item.name[locale]}</strong>
                    <small>{item.description[locale]}</small>
                  </span>
                  <span className="workspace-theme-option-check" aria-hidden="true">
                    {selected && <Check size={14} />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    ) : (
      <label className="workspace-preference-group workspace-theme-picker" title={t("工作台配色独立于简历主题，浅深模式单独切换", "Workspace colors are independent of resume themes. Choose light or dark separately.")}>
        <span className="workspace-theme-dot" aria-hidden="true" />
        <span className="sr-only">{t("工作台配色", "Workspace color palette")}</span>
        <span className="workspace-theme-value" aria-hidden="true"><span>{activeTheme.name[locale]}</span><ChevronDown size={13} /></span>
        <select aria-label={t("工作台配色", "Workspace color palette")} value={workspaceThemeId} onChange={event => {
          if (isWorkspaceThemeId(event.target.value)) setWorkspaceThemeId(event.target.value);
        }}>
          {WORKSPACE_THEMES.map(item => <option value={item.id} key={item.id}>{item.name[locale]}</option>)}
        </select>
      </label>
    )}
    <div className="workspace-preference-group" role="group" aria-label={t("界面主题", "Workspace theme")} title={t("切换工作台明暗，简历纸张和导出配色保持不变", "Changes the workspace appearance. Resume paper and export colors stay the same.")}>
      <button type="button" aria-label={t("浅色主题", "Light theme")} aria-pressed={theme === "light"} onClick={() => setTheme("light")}><Sun size={14} /><span>{t("浅色", "Light")}</span></button>
      <button type="button" aria-label={t("深色主题", "Dark theme")} aria-pressed={theme === "dark"} onClick={() => setTheme("dark")}><Moon size={14} /><span>{t("深色", "Dark")}</span></button>
    </div>
    {persistenceError && <span className="workspace-preference-error" role="status">{t("本次切换已生效，偏好未能保存", "Applied for this session; preferences could not be saved")}</span>}
  </div>;
}
