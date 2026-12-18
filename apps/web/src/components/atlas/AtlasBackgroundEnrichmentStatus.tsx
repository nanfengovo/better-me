import type { BackgroundEnrichmentState } from "./use-background-enrichment";
import { AlertCircle, ChevronDown, Layers3 } from "lucide-react";

export function AtlasBackgroundEnrichmentStatus({ state }: { state: BackgroundEnrichmentState }) {
  const { status, loading, refreshingSnapshot } = state;
  if (!status && !loading && !state.error) return null;
  const error = state.error ?? (status?.workerState === "error" || status?.workerError
    ? "后台补全暂不可用，将自动重试。" : undefined);
  const pending = (status?.pending ?? 0) + (status?.running ?? 0);
  const completed = status?.completed ?? 0;
  const failed = status?.failed ?? 0;
  const stopped = status?.workerState === "stopped";
  if (!loading && !refreshingSnapshot && !error && !stopped && !pending && !completed && !failed) return null;
  const attention = Boolean(error || stopped || failed);
  const working = loading || refreshingSnapshot || pending > 0;
  const activity = loading ? "正在读取后台状态"
    : error ? "状态暂不可用"
    : stopped ? "服务已暂停 · 任务已保留"
    : refreshingSnapshot ? "正在更新岗位视图"
    : (status?.running ?? 0) > 0 ? "后台处理中"
    : pending > 0 ? "等待后台处理"
    : failed > 0 ? status?.nextRetryAt ? "部分任务等待自动重试" : "有异常任务需关注" : "处理完毕";

  return (
    <details className="atlas-background-enrichment" data-state={attention ? "attention" : working ? "working" : "idle"} aria-label="地区与企业后台补全状态">
      <summary className="atlas-background-enrichment-heading">
        <span className="atlas-background-enrichment-icon">{attention ? <AlertCircle size={14} aria-hidden="true" /> : <Layers3 size={14} aria-hidden="true" />}</span>
        <strong>地区/企业后台补全</strong>
        <span className="atlas-background-enrichment-activity" role="status">{activity}</span>
        <ChevronDown size={14} aria-hidden="true" className="atlas-disclosure-chevron" />
      </summary>
      {error && <p className="atlas-background-enrichment-error">{error}{status ? " 以下为最近一次状态。" : ""}</p>}
      {status && <dl aria-label="后台任务项状态">
          <div><dt>待处理</dt><dd>{pending}</dd></div>
          <div><dt>已完成</dt><dd>{completed}</dd></div>
          <div data-warning={failed > 0}><dt>异常</dt><dd>{failed}</dd></div>
        </dl>}
      <p className="atlas-background-enrichment-note">按地区/企业任务项，不是岗位总数；待处理含正在执行。无来源真实坐标，不生成办公点。</p>
    </details>
  );
}
