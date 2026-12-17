import { useUiPreferences } from "../../lib/ui-preferences";
import {
  CUSTOM_CHOICE_GROUPS, CUSTOM_TEXT_FIELDS, DEFAULT_ATLAS_CUSTOM_CONDITIONS, type useAtlasFilterState,
} from "./workspace/useAtlasFilterState";
import "./atlas-custom-conditions.css";

export function AtlasCustomConditions({ filters }: { filters: ReturnType<typeof useAtlasFilterState> }) {
  const { t } = useUiPreferences();
  const { customConditions: conditions, setCustomConditions: update } = filters;
  const keywordLabel = t("关键词匹配", "Keyword match");
  return <details className="atlas-custom-conditions" open>
    <summary>{t("自定义条件", "Custom conditions")}</summary>
    <div className="atlas-custom-grid">
      {CUSTOM_CHOICE_GROUPS.map(group => {
        const label = t(group.zh, group.en);
        const selected: string[] = conditions[group.key];
        return <div key={group.key} role="group" aria-label={label} className="atlas-custom-options">
          <span>{label}</span>
          {group.items.map(([id, zh, en]) => (
            <button type="button" key={id} aria-label={label + " · " + t(zh, en)} aria-pressed={selected.includes(id)}
              onClick={() => update(prev => {
                const values: string[] = prev[group.key];
                return { ...prev, [group.key]: values.includes(id) ? values.filter(value => value !== id) : [...values, id] };
              })}>{t(zh, en)}</button>
          ))}
        </div>;
      })}
      <div role="group" aria-label={keywordLabel} className="atlas-custom-options">
        <span>{keywordLabel}</span>
        {(["fuzzy", "exact"] as const).map(mode => {
          const label = mode === "exact" ? t("精确", "Exact") : t("模糊", "Fuzzy");
          return <button type="button" key={mode} aria-label={keywordLabel + " · " + label}
            aria-pressed={conditions.searchMode === mode} onClick={() => update(prev => ({ ...prev, searchMode: mode }))}>{label}</button>;
        })}
      </div>
      {CUSTOM_TEXT_FIELDS.map(([key, zh, en]) => (
        <label key={key}>
          <span>{t(zh, en)}</span>
          <input type="text" aria-label={t(zh, en)} maxLength={120} autoComplete="off" value={conditions[key]}
            onChange={event => { const value = event.target.value; update(prev => ({ ...prev, [key]: value })); }} />
        </label>
      ))}
    </div>
    <div className="atlas-custom-foot">
      <span>{t("同组任选，组间同时满足。默认显示在招和待核实岗位。词组用中英文逗号分隔，每栏最多 120 字。", "Match any within a group and all across groups. Open and unknown jobs by default. Separate phrases with commas, up to 120 characters per field.")}</span>
      <button type="button" onClick={() => update(DEFAULT_ATLAS_CUSTOM_CONDITIONS)}>{t("重置自定义条件", "Reset custom conditions")}</button>
    </div>
  </details>;
}
