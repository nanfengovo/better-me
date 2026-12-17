import { Activity, AlertTriangle, Check, ChevronDown, Circle, Pause } from "lucide-react";
import type { LlmConfig } from "@better-me/core";
import type { HarvestProgressState } from "./harvest-progress-presentation";
import { finiteProgressStat, harvestStageHeadline, harvestStageName, harvestStepState, stringProgressStat, unconfirmedImportCount } from "./harvest-progress-presentation";
import type { LiveHarvestProvider } from "./live-harvest-view";
import { summarizeHarvestIssues, sanitizeHarvestDiagnostic, type HarvestIssueInput } from "./harvest-issue-presentation";
import { AtlasHarvestAdvisor } from "./AtlasHarvestAdvisor";
import type { ReactNode } from "react";

const STAGE_COUNT = 5;

export function AtlasHarvestProgress({
  progress,
  busy,
  cancelled = false,
  failed = false,
  onCancel,
  discoveredCards,
  providers,
  onResume,
  onDiscardRecovery,
  onOpenLogin,
  visualConsent,
  recoveryMessage,
  recoveryPhase,
  importFailures,
  failureMessage,
  addressCoverage,
  onReviewAddresses,
  onViewLiveCards,
  agentConfig,
  active = true,
  onAskAgent,
}: {
  progress: HarvestProgressState | null;
  busy: boolean;
  cancelled?: boolean;
  failed?: boolean;
  onCancel?: () => void;
  /** Source-identity distinct live cards; do not infer this from saved job rows. */
  discoveredCards?: number;
  providers?: readonly LiveHarvestProvider[];
  onResume?: () => void;
  onDiscardRecovery?: () => void;
  onOpenLogin?: () => void;
  visualConsent?: ReactNode;
  recoveryMessage?: string;
  recoveryPhase?: string;
  importFailures?: HarvestIssueInput["importFailures"];
  failureMessage?: string;
  /** Current-run indexed jobs only. Counts describe distinct jobs, not card receipts. */
  addressCoverage?: { indexedJobs: number; mappableJobs: number };
  onReviewAddresses?: () => void;
  onViewLiveCards?: () => void;
  agentConfig?: LlmConfig;
  active?: boolean;
  onAskAgent?: (prompt: string) => void;
}) {
  // Changing market scope prepares an intent without starting a harvest. That
  // empty placeholder is not a completed task or a source receipt.
  const preparedOnly = !busy && !cancelled && !failed && progress?.stage === "intent-expansion"
    && discoveredCards === undefined && !Object.keys(progress.stats ?? {}).length;
  const showCurrentRun = !preparedOnly && Boolean(progress || busy || cancelled || failed || discoveredCards !== undefined);
  const recoveryError = recoveryPhase === "error" && Boolean(recoveryMessage);
  if (!showCurrentRun && !onResume && !onDiscardRecovery && !recoveryError) return null;

  const activeIndex = Math.max(1, Math.min(STAGE_COUNT, progress?.stageIndex ?? 1));
  const stopped = cancelled && !busy;
  const stats = progress?.stats;
  const queryTermIndex = finiteProgressStat(stats, "queryTermIndex");
  const queryTermTotal = finiteProgressStat(stats, "queryTermTotal");
  const queryTerm = stringProgressStat(stats, "queryTerm");
  const failedTerms = finiteProgressStat(stats, "failedQueryTerms");
  const cardsFetched = finiteProgressStat(stats, "cardsFetched");
  const discovered = discoveredCards !== undefined && Number.isFinite(discoveredCards) && discoveredCards >= 0 ? discoveredCards : cardsFetched;
  const committedCards = finiteProgressStat(stats, "committedCards");
  const pendingCards = finiteProgressStat(stats, "pendingCards");
  const failedCards = finiteProgressStat(stats, "failedCards");
  const cancelledCards = finiteProgressStat(stats, "cancelledCards");
  const pendingBatches = finiteProgressStat(stats, "pendingBatches");
  const totalAdded = finiteProgressStat(stats, "totalAdded");
  const totalUpdated = finiteProgressStat(stats, "totalUpdated");
  const totalUnchanged = finiteProgressStat(stats, "totalUnchanged");
  const failedPlatforms = finiteProgressStat(stats, "failedPlatforms");
  const blockedPlatforms = finiteProgressStat(stats, "blockedPlatforms");
  const partialPlatforms = finiteProgressStat(stats, "partialPlatforms");
  const completedQueryTerms = finiteProgressStat(stats, "completedQueryTerms");
  const skippedTerms = finiteProgressStat(stats, "skippedQueryTerms") ?? 0;
  const shownTerms = skippedTerms ? completedQueryTerms : queryTermIndex ?? completedQueryTerms;
  const collectionFinished = queryTermTotal !== undefined && completedQueryTerms !== undefined && completedQueryTerms + skippedTerms >= queryTermTotal;
  const concurrentIngestion = busy && !collectionFinished && (activeIndex === 3 || activeIndex === 2 && (pendingCards ?? 0) > 0);
  const cancelledBeforeSubmit = finiteProgressStat(stats, "cancelledBeforeSubmit") ?? 0;
  const unconfirmedCards = unconfirmedImportCount(stats);
  const enrichmentSkipped = progress?.stage === "completed" && finiteProgressStat(stats, "enrichmentSkipped") === 1;
  const enrichmentBackground = finiteProgressStat(stats, "enrichmentBackground") === 1;
  const noImports = progress?.stage === "completed" && committedCards === 0;
  const issues = summarizeHarvestIssues({ providers, progress, failed, cancelled, importFailures, failureMessage });
  const visibleIssues = issues.slice(0, 2);
  const needsLogin = issues.some(issue => issue.action.kind === "login");
  const needsReceiptCheck = unconfirmedCards > 0 || Boolean(importFailures?.some(failure => !failure.conflict));
  const hasPendingCards = (pendingCards ?? 0) > 0;
  const partialCoverage = (partialPlatforms ?? 0) > 0 || Boolean(providers?.some(provider =>
    provider.status !== "queued" && provider.status !== "running" && provider.coverage.partial));
  const sourceIncomplete = partialCoverage || (failedTerms ?? 0) > 0
    || issues.some(issue => issue.scope === "source" || issue.scope === "query" || issue.action.kind === "login");
  const ingestionIncomplete = needsReceiptCheck || hasPendingCards || issues.some(issue => issue.scope === "ingestion");
  const needsAttention = !busy && (!showCurrentRun || failed || recoveryError || partialCoverage || hasPendingCards || issues.length > 0);
  const state = busy ? "running" : stopped ? "stopped" : needsAttention ? "attention" : "settled";
  const headline = (() => {
    if (busy) return progress ? harvestStageHeadline(progress.stage) : "正在准备实时采集";
    if (stopped) return "已请求停止本轮采集";
    if (!showCurrentRun) return recoveryError ? "恢复上次采集未成功" : "可继续上次采集";
    if (failed) return "本轮采集未完成";
    if (needsReceiptCheck) return "本轮入库回执待核对";
    if (hasPendingCards) return "本轮仍有卡片待处理";
    if (needsLogin) return "部分来源需登录或验证";
    if (issues.some(issue => issue.severity === "error")) return "本轮采集未完成";
    if (partialCoverage) return "本轮仅覆盖部分来源";
    return progress ? harvestStageHeadline(progress.stage) : "已收到本轮原站卡片";
  })();
  const showResume = !busy && Boolean(onResume);
  const addressSummary = !busy && addressCoverage && addressCoverage.indexedJobs > 0 ? addressCoverage : undefined;
  const addressesToReview = addressSummary ? Math.max(0, addressSummary.indexedJobs - addressSummary.mappableJobs) : 0;
  const runningProviders = busy ? providers?.filter(provider => provider.status === "running") ?? [] : [];
  const settledProviders = providers?.filter(provider => !["queued", "running"].includes(provider.status)) ?? [];
  const affectedSources = issues.filter(issue => issue.scope === "source" && issue.severity !== "info").length;
  const showAdvisor = !busy && issues.some(issue => issue.severity !== "info");

  return (
    <section className={`atlas-harvest-progress ${busy ? "is-busy" : "is-settled"}${stopped ? " is-cancelled" : ""}`} data-state={state} aria-label="实时采集与入库阶段" aria-busy={busy}>
      <header className="atlas-harvest-progress-heading">
        <span className="atlas-harvest-progress-indicator" aria-hidden="true">
          {stopped ? <Pause size={16} /> : needsAttention ? <AlertTriangle size={16} /> : busy ? <Activity size={17} /> : <Check size={17} />}
        </span>
        <div className="atlas-harvest-progress-copy">
          <strong role="status" aria-live="polite" aria-atomic="true">{headline}</strong>
          {(queryTermTotal !== undefined || Boolean(providers?.length) || busy && progress?.message) && <div className="atlas-harvest-progress-overview" role="status" aria-live="polite">
            {queryTermTotal !== undefined && <span>检索词 {shownTerms ?? 0} / {queryTermTotal}{skippedTerms ? ` · 跳过 ${skippedTerms}` : queryTerm ? ` · 当前 ${queryTerm}` : ""}</span>}
            {!busy && affectedSources > 0 ? <span>{affectedSources} 个来源需关注</span>
              : providers && providers.length > 0 && <span>平台 {settledProviders.length} / {providers.length} 已结束{runningProviders.length ? ` · ${runningProviders.map(provider => provider.platform).slice(0, 2).join("、")}读取中` : ""}</span>}
            {failedTerms !== undefined && failedTerms > 0 && <span>失败检索词 {failedTerms}</span>}
            {busy && progress?.message && <span className="atlas-harvest-progress-current">{sanitizeHarvestDiagnostic(progress.message)}</span>}
          </div>}
        </div>
        {showCurrentRun && <dl className="atlas-harvest-progress-summary" aria-label="本轮卡片处理状态">
          <div><dt>发现</dt><dd>{discovered ?? "—"}</dd></div>
          <div><dt>已确认入库</dt><dd>{committedCards ?? "—"}</dd></div>
          {(busy || hasPendingCards) && <div><dt>待处理</dt><dd>{pendingCards ?? "—"}</dd></div>}
          {needsReceiptCheck && <div data-warning="true"><dt>入库待核对</dt><dd>{unconfirmedCards || "—"}</dd></div>}
        </dl>}
        {busy && onCancel && <button type="button" className="atlas-harvest-progress-cancel" onClick={onCancel}>停止采集</button>}
        {(onViewLiveCards || !busy && (showResume || onDiscardRecovery || needsLogin && onOpenLogin || addressesToReview > 0 && onReviewAddresses)) && <div className="atlas-harvest-actions" aria-label="采集后续操作">
          {showResume && <button type="button" onClick={onResume} title="从保存的断点继续。若有未确认的提交，会先核对回执。">后台核对并继续</button>}
          {!busy && onDiscardRecovery && <button type="button" onClick={onDiscardRecovery}>丢弃恢复记录</button>}
          {!busy && needsLogin && onOpenLogin && <button type="button" onClick={onOpenLogin}>处理登录 / 验证</button>}
          {onViewLiveCards && <button type="button" onClick={onViewLiveCards}>查看原站卡片</button>}
          {addressesToReview > 0 && onReviewAddresses && <button type="button" onClick={onReviewAddresses}>核对待补办公地址</button>}
        </div>}
      </header>

      {addressSummary && <p className="atlas-harvest-address-status">
        <strong>办公地址</strong> · {addressSummary.mappableJobs} / {addressSummary.indexedJobs} 岗可上图{addressesToReview > 0 && ` · ${addressesToReview} 岗待核对`}
      </p>}
      {showResume && recoveryMessage && !recoveryError && <p className="atlas-harvest-progress-message" role="status">{sanitizeHarvestDiagnostic(recoveryMessage)}</p>}
      {!busy && needsReceiptCheck && <p className="atlas-harvest-progress-count-note">查看回执不会自动重试平台、登录、处理验证码。</p>}
      {showResume && visualConsent}
      {visibleIssues.length > 0 && <ul className="atlas-harvest-issues" aria-label="本轮未完成原因">
        {visibleIssues.map(issue => <li className="atlas-harvest-issue" key={issue.id} data-severity={issue.severity}>
          <span className="atlas-harvest-issue-source">{issue.source}</span>
          <div className="atlas-harvest-issue-copy"><p className="atlas-harvest-issue-reason">{issue.title}</p></div>
        </li>)}
      </ul>}
      {recoveryPhase === "error" && recoveryMessage && <p className="atlas-harvest-progress-error" role="alert">恢复上次采集未成功，请查看下面的处理详情。</p>}

      <div className="atlas-harvest-footer">
      <details className="atlas-harvest-progress-details">
        <summary>
          <ChevronDown size={16} aria-hidden="true" /><span>{needsReceiptCheck || hasPendingCards ? "查看入库回执" : partialCoverage || needsLogin ? "查看来源状态" : issues.length ? "原因与处理详情" : "查看处理详情"}</span>
          {showAdvisor && <small>Agent 诊断{issues.length > visibleIssues.length ? ` · 另有 ${issues.length - visibleIssues.length} 项` : ""}</small>}
        </summary>
        {showAdvisor && <AtlasHarvestAdvisor issues={issues} saved={committedCards} config={agentConfig} active={active} onAskAgent={onAskAgent} />}
        {issues.length > 0 && <ul className="atlas-harvest-issue-details" aria-label="完整原因与处理建议">
          {issues.map(issue => <li key={issue.id}>
            <details className="atlas-harvest-issue-entry">
              <summary><strong>{issue.source} · {issue.title}</strong><span>查看原因与建议</span></summary>
              <p>{issue.reason}</p><p>{issue.advice}</p>
              {issue.rawDetails.length > 0 && <details><summary>原始诊断</summary><ul>{issue.rawDetails.map((detail, index) => <li key={index}>{detail}</li>)}</ul></details>}
            </details>
          </li>)}
        </ul>}
        {recoveryPhase === "error" && recoveryMessage && <p className="atlas-harvest-progress-message">恢复诊断：{sanitizeHarvestDiagnostic(recoveryMessage)}</p>}
        {progress?.message && !stopped && !(failed && !busy && progress.stage !== "completed") && <p className="atlas-harvest-progress-message">{sanitizeHarvestDiagnostic(progress.message)}</p>}
        {(progress || busy) && showCurrentRun && <ol className="atlas-harvest-progress-stages" aria-label="采集处理阶段">
          {Array.from({ length: STAGE_COUNT }, (_, offset) => {
            const index = offset + 1;
            const skipped = (enrichmentSkipped && index === 4) || (noImports && (index >= 4 || index === 3 && discovered === 0));
            const state = skipped ? "skipped" : progress?.stage === "completed" ? "complete" : harvestStepState(index, activeIndex, concurrentIngestion);
            const incomplete = index === 2 && sourceIncomplete || index === 3 && ingestionIncomplete;
            const stepState = (stopped || failed && !busy) && state === "current" ? "stopped"
              : !busy && incomplete && state === "complete" ? "attention" : state;
            return (
              <li key={index} data-state={stepState}>
                <span className="atlas-harvest-progress-step-icon" aria-hidden="true">
                  {stepState === "attention" ? <AlertTriangle size={11} /> : state === "complete" ? <Check size={12} /> : state === "current" ? <Circle size={10} /> : <span />}
                </span>
                <span>{harvestStageName(index)}{skipped ? noImports ? "（跳过）" : enrichmentBackground ? "（后台）" : "（可补全）" : ""}</span>
              </li>
            );
          })}
        </ol>}

        <dl className="atlas-harvest-progress-metrics" aria-label="已确认的采集统计">
          {shownTerms !== undefined && queryTermTotal !== undefined && (
            <div><dt>检索词</dt><dd>{shownTerms} / {queryTermTotal}{skippedTerms ? ` · 跳过 ${skippedTerms}` : queryTerm ? `：${queryTerm}` : ""}</dd></div>
          )}
          {failedTerms !== undefined && <div data-warning={failedTerms > 0}><dt>失败检索词</dt><dd>{failedTerms}</dd></div>}
          {failedPlatforms !== undefined && <div data-warning={failedPlatforms > 0}><dt>平台失败</dt><dd>{failedPlatforms}</dd></div>}
          {blockedPlatforms !== undefined && <div data-warning={blockedPlatforms > 0}><dt>需登录 / 验证</dt><dd>{blockedPlatforms}</dd></div>}
          {partialPlatforms !== undefined && <div data-warning={partialPlatforms > 0}><dt>部分覆盖平台</dt><dd>{partialPlatforms}</dd></div>}
          {cardsFetched !== undefined && <div><dt>已抓取卡片</dt><dd>{cardsFetched}</dd></div>}
          {totalAdded !== undefined && <div><dt>新增入库</dt><dd>{totalAdded}</dd></div>}
          {totalUpdated !== undefined && <div><dt>更新入库</dt><dd>{totalUpdated}</dd></div>}
          {totalUnchanged !== undefined && <div><dt>未变入库</dt><dd>{totalUnchanged}</dd></div>}
          {pendingBatches !== undefined && <div><dt>待处理批次</dt><dd>{pendingBatches}</dd></div>}
          {pendingCards !== undefined && <div><dt>待处理卡片</dt><dd>{pendingCards}</dd></div>}
          {failedCards !== undefined && <div data-warning={failedCards > 0}><dt>失败 / 未确认</dt><dd>{failedCards}</dd></div>}
          {finiteProgressStat(stats, "conflictedCards") !== undefined && <div data-warning={(finiteProgressStat(stats, "conflictedCards") ?? 0) > 0}><dt>公司冲突 / 已隔离</dt><dd>{finiteProgressStat(stats, "conflictedCards")}</dd></div>}
          {cancelledBeforeSubmit > 0 && <div><dt>取消前未提交</dt><dd>{cancelledBeforeSubmit}</dd></div>}
          {cancelledCards !== undefined && <div data-warning={cancelledCards > cancelledBeforeSubmit}><dt>取消 / 未确认</dt><dd>{Math.max(0, cancelledCards - cancelledBeforeSubmit)}</dd></div>}
        </dl>
        {showCurrentRun && <p className="atlas-harvest-progress-count-note">发现按来源卡片去重。已确认入库按成功回执的输入卡片计数，包含未变记录。新增、更新和未变按岗位计数。— 表示尚无确认值。</p>}
        {!showResume && !recoveryError && recoveryMessage && <p className="atlas-harvest-progress-count-note">{sanitizeHarvestDiagnostic(recoveryMessage)}</p>}
        {!!partialPlatforms && <p className="atlas-harvest-progress-count-note">部分覆盖平台数包含读取失败、需要验证和达到采集上限的平台。</p>}
        {!busy && needsReceiptCheck && <p className="atlas-harvest-progress-count-note">{showResume ? "继续采集时会先核对断点保存的回执。" : "可重新读取岗位索引核对已经保存的结果。"}</p>}
        {!busy && hasPendingCards && <p className="atlas-harvest-progress-count-note">尚有 {pendingCards} 张卡片待处理。{showResume ? "可从已保存的断点继续。" : "当前没有可用的继续入口。"}</p>}
        {failed && !busy && <p className="atlas-harvest-progress-count-note">未返回的平台或页面不计作已覆盖。</p>}
        {stopped && <p className="atlas-harvest-progress-count-note">已请求停止，保留本轮已收到的实时岗位和入库结果；未返回的页面不计作已覆盖。</p>}
      </details>
      </div>
    </section>
  );
}
