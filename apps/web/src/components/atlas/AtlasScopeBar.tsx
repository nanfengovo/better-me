import { Bookmark, ChevronRight, FileSearch, Loader2, X } from "lucide-react";
import { AgentPetAtlasSlot } from "../AgentPetAtlasSlot";
import type { useAtlasFilterState } from "./workspace/useAtlasFilterState";
import type { useAtlasPersonalScope } from "./workspace/useAtlasPersonalScope";
import type { AtlasDataMode } from "./connection-session";
import { useUiPreferences } from "../../lib/ui-preferences";

type Props = {
  scope: ReturnType<typeof useAtlasPersonalScope>;
  filters: ReturnType<typeof useAtlasFilterState>;
  dataMode: AtlasDataMode;
  liveScopeActive: boolean;
  jobs?: number;
  companies?: number;
  located: number;
  cityOnly: number;
  unmapped: number;
  selected?: string;
  onSelect: (key: string) => void;
  onViewOpportunities?: () => void;
};

export function AtlasScopeBar({ scope, filters, dataMode, liveScopeActive, jobs, companies, located, cityOnly, unmapped, selected, onSelect, onViewOpportunities }: Props) {
  const { t, locale } = useUiPreferences();
  const { matches } = scope;
  const format = (n?: number) => n === undefined ? "—" : n.toLocaleString(locale);
  const source = scope.focus ? t("对应记录", "Linked posting") : dataMode === "demo" ? t("演示数据", "Demo") : dataMode === "local" ? t("个人机会库", "My library")
    : liveScopeActive ? t("本轮入库", "This run")
      : filters.activeFilterCount || filters.text.trim() || filters.regionText.trim() || filters.country || filters.chinaFilter.selectedProvince
        ? t("筛选结果", "Filtered") : t("已收录", "Index");
  return <div className="atlas-scope-bar" role="group" aria-label={t("岗位范围", "Job scope")}>
    <span className="atlas-scope-metrics" aria-live="polite">
      <span>{source}</span>
      <span><b>{format(matches.loading ? undefined : jobs)}</b> {t("岗位", "jobs")}</span>
      <span><b>{format(matches.loading ? undefined : companies)}</b> {t("企业", "companies")}</span>
    </span>
    <div className="atlas-plot-scopes" role="group" aria-label={t("岗位上图范围", "Mapped job scope")}>
      {([
        ["located", t("办公点", "Workplace"), located, t("有街道或更精细的办公坐标", "Street-level or more precise coordinates")],
        ["cityOnly", t("仅城市", "City only"), cityOnly, t("仅可按城市查看分布，无法计算上班距离", "Approximate city only, excluded from workplace distance")],
        ["unmapped", t("未上图", "Off map"), unmapped, t("缺少可用地点或完全远程的岗位", "No usable point or fully remote")],
      ] as const).map(([id, label, count, hint]) => (
        <button key={id} data-grade={id} type="button" disabled={matches.loading || jobs === undefined || (!count && selected !== id)}
          title={hint} aria-pressed={selected === id} onClick={() => onSelect(id)}>
          <i aria-hidden="true" />{label} <b>{format(jobs === undefined || matches.loading ? undefined : count)}</b>
        </button>
      ))}
    </div>
    {!scope.focus && <div className="atlas-personal-actions">
      {(matches.available || filters.matchProfile) && <button type="button" aria-pressed={filters.matchProfile}
        title={t("按简历方向和技能筛选，可能在本机索引中检索最多 3 个技能词", "Filter by roles and skills. Up to three skill terms may be checked against the local index.")}
        onClick={() => filters.setMatchProfile(value => !value)}>
        {matches.loading || matches.supplementing ? <Loader2 size={14} className="animate-spin" /> : <FileSearch size={14} aria-hidden />}
        {t("简历相关", "Resume matches")}
      </button>}
      {dataMode !== "demo" && <button type="button" aria-pressed={filters.savedOnly}
        title={t("仅看当前数据源和筛选范围中的收藏", "Show saved jobs in the current scope")}
        onClick={() => filters.setSavedOnly(value => !value)}>
        <Bookmark size={14} aria-hidden />{t("只看收藏", "Saved only")}
      </button>}
      {onViewOpportunities && <button type="button" onClick={onViewOpportunities}>{t("机会库", "My jobs")}<ChevronRight size={13} aria-hidden /></button>}
    </div>}
    <AgentPetAtlasSlot />
  </div>;
}

export function AtlasScopeNotice({ scope, filters, fallback, onReturnToJob, onClearFocus }: Pick<Props, "scope" | "filters"> & {
  fallback?: () => void; onClearFocus: () => void; onReturnToJob?: (id: string) => void;
}) {
  const { saved, matches, focus, linked, focusPending } = scope;
  const missing = !focusPending && !linked?.length;
  const problem = saved.error || matches.error;
  if (!problem && !focus && !filters.matchProfile) return null;
  return <div className="atlas-scope-notice" role={problem ? "alert" : "status"}>
    {problem && <span>{problem}</span>}
    {focus && <>
      <span>{focusPending ? "正在查找机会记录…" : scope.focusFailed ? "当前索引未能完整读取，暂时无法核对来源" : missing ? "当前来源没有这份记录的可靠关联" :
        linked?.length === 1 ? "来自机会库 · 已按来源定位" : "来自机会库 · 多条来源，请核对后选择"}</span>
      {missing && fallback && <button type="button" onClick={fallback}>在个人机会库中定位</button>}
      {onReturnToJob && <button type="button" onClick={() => onReturnToJob(focus.opportunityId)}>返回记录</button>}
      <button type="button" onClick={onClearFocus} title="回到之前的搜索和筛选"><X size={13} aria-hidden />清除定位</button>
    </>}
    {!focus && filters.matchProfile && !matches.error && <span>{!matches.available ? "请补充简历的求职方向或技能" : matches.loading ? "正在核对简历与岗位…" :
      matches.supplementing ? "已核对标题，正在补充部分岗位正文…" : matches.limitedToTitles ?
        matches.supplemented ? "已按标题和部分正文筛选，具体要求请核对 JD" : "仅核对了标题，完整要求请查看 JD" :
        "按简历方向、技能与岗位文字的交集筛选，能力要求请核对 JD"}</span>}
  </div>;
}
