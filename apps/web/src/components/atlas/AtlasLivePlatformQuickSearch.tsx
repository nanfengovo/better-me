/** @jsxRuntime automatic */
import { ShieldCheck, Sparkles, Layers, Globe2, MapPin } from "lucide-react";
import { AtlasIllustration } from "./AtlasIllustration";
import { planAtlasPlatformSearch } from "./atlas-search-plan";
import "./atlas-live-platform-quick-search.css";

export type AtlasLivePlatformQuickSearchProps = {
  keyword: string;
  regionText: string;
  countryCode: string;
  districtCode?: string;
  onOpenAggregator: () => void;
  onLiveCaptureNow?: () => void;
  onOpenManualImport?: () => void;
  liveCapturing?: boolean;
  onResetFilters: () => void;
  broaderMatches?: {
    domesticCount: number;
    globalCount: number;
    onExpandDomestic: () => void;
    onExpandGlobal: () => void;
  };
  resumePrefill?: {
    hasResumeData: boolean;
    summaryLabel: string;
    apply: () => void;
  };
};

export function AtlasLivePlatformQuickSearch({
  keyword,
  regionText,
  countryCode,
  districtCode,
  onOpenAggregator,
  onLiveCaptureNow,
  onOpenManualImport,
  liveCapturing = false,
  onResetFilters,
  broaderMatches,
  resumePrefill,
}: AtlasLivePlatformQuickSearchProps) {
  const { region } = planAtlasPlatformSearch({ keyword, regionText, countryCode, districtCode });

  const displayRegion = region?.name || regionText.trim() || "全国/当前地区";
  const displayKeyword = keyword.trim() || "全部岗位";
  const hasBroaderMatches = Boolean(broaderMatches && (broaderMatches.domesticCount > 0 || broaderMatches.globalCount > 0));

  return (
    <div className="atlas-live-quick-search" role="region" aria-label="全网平台实时聚合搜索">
      <div className="atlas-live-quick-search-header">
        <AtlasIllustration kind="search" />
        <h3 className="atlas-live-title">这个范围内，暂未找到匹配岗位</h3>
        <p className="atlas-live-desc">
          已收录数据中没有 <strong>{displayRegion} · {displayKeyword}</strong> 的匹配项。
          可以放宽条件，或继续读取招聘来源。未读取的来源不代表没有岗位。
        </p>
      </div>
      <div className="atlas-live-empty-actions">
        <button type="button" onClick={onResetFilters}>清除当前筛选</button>
        {onLiveCaptureNow && <button type="button" disabled={liveCapturing} onClick={onLiveCaptureNow}>
          <ShieldCheck size={14} />{liveCapturing ? "正在读取来源…" : "继续从来源获取"}
        </button>}
      </div>
      {hasBroaderMatches && broaderMatches && (
        <div className="atlas-live-broader-box" role="region" aria-label="跨区域索引匹配提示">
          <div className="atlas-live-broader-head">
            <strong>其他地区有匹配岗位</strong>
            <span>仅放宽工作地区，保留其他筛选条件。</span>
          </div>
          <div className="atlas-live-broader-actions">
            {broaderMatches.domesticCount > 0 && (
              <button
                type="button"
                className="atlas-live-broader-btn primary"
                onClick={broaderMatches.onExpandDomestic}
              >
                <MapPin size={13} /> 查看全国{keyword.trim() ? `「${displayKeyword}」` : "匹配"}岗位（{broaderMatches.domesticCount} 岗）
              </button>
            )}
            {broaderMatches.globalCount > 0 && (
              <button
                type="button"
                className="atlas-live-broader-btn"
                onClick={broaderMatches.onExpandGlobal}
              >
                <Globe2 size={13} /> 查看全球{keyword.trim() ? `「${displayKeyword}」` : "匹配"}岗位（{broaderMatches.globalCount} 岗）
              </button>
            )}
          </div>
        </div>
      )}

      <div className="atlas-live-batch-bar">
        <button type="button" className="atlas-live-btn-batch-secondary" onClick={onOpenAggregator}>
          <Layers size={13} aria-hidden /> 查看原站搜索
        </button>
        {onOpenManualImport && <button className="atlas-live-btn-batch-secondary" type="button" onClick={onOpenManualImport}>粘贴岗位正文</button>}
      </div>

      <div className="atlas-live-footer-actions">
        {resumePrefill?.hasResumeData && (
          <button
            type="button"
            className="atlas-live-btn-link"
            onClick={resumePrefill.apply}
          >
            <Sparkles size={13} /> 参考当前简历自动填入（{resumePrefill.summaryLabel}）
          </button>
        )}
      </div>
    </div>
  );
}
