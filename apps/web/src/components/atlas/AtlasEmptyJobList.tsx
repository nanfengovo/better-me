import { Sparkles } from "lucide-react";
import { AtlasIllustration } from "./AtlasIllustration";

interface AtlasEmptyJobListProps {
  dataLoading: boolean;
  emptyIndex: boolean;
  hasData: boolean;
  dataMode: string;
  hosted?: boolean;
  connected: boolean;
  hasSearchableSources: boolean;
  hasResumeData: boolean;
  resumeSummaryLabel: string;
  onOpenCollection: () => void;
  onOpenConnectionSettings: () => void;
  onOpenOpportunitySources?: () => void;
  onResetFilters: () => void;
  onOpenPlatformSearch: () => void;
  onApplyResumePrefill: () => void;
}

export function AtlasEmptyJobList({
  dataLoading,
  emptyIndex,
  hasData,
  dataMode,
  hosted,
  connected,
  hasSearchableSources,
  hasResumeData,
  resumeSummaryLabel,
  onOpenCollection,
  onOpenConnectionSettings,
  onOpenOpportunitySources,
  onResetFilters,
  onOpenPlatformSearch,
  onApplyResumePrefill,
}: AtlasEmptyJobListProps) {
  const onboarding = emptyIndex || !hasData;
  return (
    <div className={`atlas-empty${onboarding ? " atlas-empty-onboarding" : ""}`}>
      {!dataLoading && <AtlasIllustration kind={emptyIndex || !hasData ? "discovery" : "search"} />}
      <strong>
        {dataLoading
          ? "正在读取岗位…"
          : emptyIndex
            ? "还没有已收录的岗位"
            : !hasData && dataMode === "live"
              ? hosted ? "暂未连接云端岗位索引" : "暂未连接本机岗位索引"
              : "暂未找到匹配岗位"}
      </strong>
      <p>
        {dataLoading
          ? "已读取的岗位会逐步显示，地图随后更新。"
          : emptyIndex
            ? "从企业官网采集，或手动收录一条招聘信息。"
            : !hasData && dataMode === "live"
              ? "重新连接后可查看已收录岗位。现有数据不会清空。"
              : "已收录岗位中没有匹配项。可以清除筛选、扩大地区范围，或继续读取招聘来源。"}
      </p>
      {!dataLoading && (
        <div className="atlas-empty-actions">
          {emptyIndex || !hasData ? (
            <>
              <button
                className="atlas-empty-primary"
                onClick={() => (connected ? onOpenCollection() : onOpenConnectionSettings())}
              >
                {connected
                  ? hasSearchableSources
                    ? "开始采集"
                    : "配置岗位来源"
                  : "连接岗位索引"}
              </button>
              {onOpenOpportunitySources && (
                <button onClick={onOpenOpportunitySources}>读取并收藏单个岗位</button>
              )}
            </>
          ) : (
            <button className="atlas-empty-primary" onClick={onResetFilters}>
              清除筛选
            </button>
          )}
          <button type="button" className="atlas-empty-btn-platform" onClick={onOpenPlatformSearch}>
            查看招聘来源
          </button>
          {hasResumeData && (
            <button type="button" className="atlas-empty-btn-prefill" onClick={onApplyResumePrefill}>
              <Sparkles size={14} />参考当前简历自动填入（{resumeSummaryLabel}）
            </button>
          )}
        </div>
      )}
    </div>
  );
}
