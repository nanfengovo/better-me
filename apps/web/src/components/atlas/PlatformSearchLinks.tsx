/** @jsxRuntime automatic */
import { useState } from "react";
import type { PlatformSearchRequest } from "@better-me/source-adapters/browser-contracts";
import { planAtlasPlatformSearch } from "./atlas-search-plan";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import "./platform-search-links.css";
import { PlatformSearchSessionPanel } from "./PlatformSearchSessionPanel";
import { RealChromeLaunchBar } from "./RealChromeLaunchBar";
import { openUrlsInRealChrome } from "../../lib/real-chrome-client";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import { recruitmentProviders, type RecruitmentProvider } from "../../lib/recruitment-accounts-client";
import type { PlatformSearchCard, PlatformSearchReceipt } from "../../lib/platform-search-client";

export type PlatformSearchLinksProps = {
  keyword: string;
  regionText: string;
  countryCode: string;
  districtCode?: string;
  dedicatedBrowserAvailable?: boolean;
  standaloneChromeAvailable?: boolean;
  onOpenManualImport?: () => void;
  zhaopinBatchAvailable?: boolean;
  embedded?: boolean;
  onOpenRecruitmentAccounts?: (provider?: RecruitmentProvider) => void;
  inline?: boolean;
  open?: boolean;
  onToggleOpen?: (open: boolean) => void;
  onOpenSingleJob?: () => void;
  onReviewCard?: (card: PlatformSearchCard, capturedAt: string) => void;
  onIndexCard?: (card: PlatformSearchCard, receipt: PlatformSearchReceipt, provider: PlatformSearchRequest["provider"]) => void;
  onIndexCards?: (cards: PlatformSearchCard[], receipt: PlatformSearchReceipt, provider: PlatformSearchRequest["provider"]) => void;
};

function buildError(code: string, t: UiTranslator): string {
  if (code === "unsupported-region") return t(
    "此平台尚无所选地区映射，请选择其他地区或平台。",
    "This platform has no mapping for the selected region. Choose another region or platform.",
  );
  return t("关键词无效：最多 300 个字符，并移除换行或控制字符。", "Use at most 300 characters without line breaks or control characters.");
}

function platformNote(request: PlatformSearchRequest, t: UiTranslator): string | undefined {
  if (request.region?.basis === "parameter-only") return t(
    "BOSS 当前仅核对搜索参数，打开后请确认地区；可能需要登录或人工验证。",
    "BOSS search parameters are checked; confirm the region on the platform. Login or human verification may be required.",
  );
  if (request.provider === "linkedin" && request.region) return t(
    "地区以文本提交，请确认 LinkedIn 解析后的地点范围。",
    "Location is submitted as text. Check the location resolved by LinkedIn.",
  );
  if ((request.provider === "seek" || request.provider === "indeed" || request.provider === "gradconnection") && request.region) return t(
    "地区以文本参数提交，原站将自动匹配附近职位。",
    "Location is submitted as a parameter; the platform will match nearby jobs.",
  );
  return undefined;
}

/** External launch links only; rendering never fetches, imports or updates map results. */
export function PlatformSearchLinks({ keyword, regionText, countryCode, districtCode, dedicatedBrowserAvailable = true, standaloneChromeAvailable = dedicatedBrowserAvailable, onOpenManualImport, zhaopinBatchAvailable = false, embedded = false, onOpenRecruitmentAccounts, inline = false, open, onToggleOpen, onOpenSingleJob, onReviewCard, onIndexCard, onIndexCards }: PlatformSearchLinksProps) {
  const { t } = useUiPreferences();
  const hosted = readRuntimeConnection()?.mode === "docker";
  const canReadBrowser = !hosted && dedicatedBrowserAvailable;
  const canLaunchChrome = !hosted && !embedded && standaloneChromeAvailable;
  const openImport = onOpenManualImport ?? (hosted && onOpenRecruitmentAccounts ? () => onOpenRecruitmentAccounts() : undefined);
  const [opening, setOpening] = useState(false);
  const [launchFailed, setLaunchFailed] = useState(false);
  const [showLauncher, setShowLauncher] = useState(false);
  const { region, regionError, searches } = planAtlasPlatformSearch({ keyword, regionText, countryCode, districtCode });
  const inputError = regionError === "unknown" ? t(
    `地区“${regionText.trim() || countryCode.trim()}”尚无明确的平台映射，请修改地区或补充配置后再搜索。`,
    `No explicit platform mapping is configured for “${regionText.trim() || countryCode.trim()}”. Select a supported region or configure its mapping first.`,
  ) : regionError === "mismatch" ? t(
    `地区“${region?.name}”与所选国家或地区 ${countryCode} 不一致，请先调整筛选条件。`,
    `“${region?.name}” does not match the selected country or region ${countryCode}. Adjust the location filters first.`,
  ) : undefined;
  const availableSearches = searches.filter((s): s is typeof s & { request: PlatformSearchRequest } => Boolean(s.request));
  async function openBatch() {
    setOpening(true); setLaunchFailed(false);
    try { if (!await openUrlsInRealChrome(availableSearches.map(search => search.request.url))) setLaunchFailed(true); }
    finally { setOpening(false); }
  }
  const reader = <PlatformSearchSessionPanel available={canReadBrowser} embedded={embedded} onOpenRecruitmentAccounts={onOpenRecruitmentAccounts}
    requests={searches.flatMap(search => search.request && (!embedded || recruitmentProviders.some(provider => provider === search.provider.id))
      && (search.provider.id !== "zhaopin" || zhaopinBatchAvailable && Boolean(search.request.keyword)) ? [search.request] : [])}
    onReviewCard={onReviewCard} onIndexCard={onIndexCard} onIndexCards={onIndexCards} />;
  const content = <>
    <div className="atlas-platform-search-header">
      <div>
        <strong>{t("原站搜索", "Original job sites")}</strong>
        <p className="atlas-platform-search-scope">{t("关键词", "Keyword")}：<b>{keyword.trim() || t("不限", "Any")}</b> · {t("地区", "Region")}：{region
          ? `${region.name} (${region.countryCode})`
          : regionText.trim() || countryCode.trim() || t("平台默认地区", "Platform default location")}</p>
      </div>
      {openImport && !embedded && <button className="atlas-platform-action" type="button" onClick={openImport}>{t("粘贴岗位正文", "Paste job description")}</button>}
    </div>
    <p className="atlas-platform-search-disclosure">{t("打开原站搜索；尚未采集到地图。", "Opening a job site does not collect jobs into your map.")}
      {hosted && t(" 托管版不接管招聘浏览器。", " The hosted app does not control recruitment browsers.")}</p>
    {inputError && <p className="atlas-platform-search-error" role="status">{inputError}</p>}
    <ul className="atlas-platform-search-grid" aria-label={t("招聘平台原站链接", "Original job-site links")}>
      {searches.map(({ provider, request, error }) => <li key={provider.id} data-platform-search={provider.id} tabIndex={-1}>
        <strong>{provider.name}</strong>
        {request ? (
          <div className="atlas-platform-link-actions">
            <a href={request.url} target="_blank" rel="noopener noreferrer" aria-label={t(`打开 ${provider.name} 原站搜索（新标签页）`, `Open ${provider.name} search in a new tab`)}>
              {t("原站直达", "Open site")} <span aria-hidden="true">↗</span>
            </a>
          </div>
        ) : <span className={`atlas-platform-search-unavailable${!inputError && error ? " atlas-platform-search-error" : ""}`}
          aria-disabled="true" title={error ? buildError(error, t) : undefined}>
          {!inputError && error === "unsupported-region" ? t("无地区映射", "Location unsupported") : t("暂不可搜索", "Search unavailable")}
        </span>}
      </li>)}
    </ul>
    {onOpenSingleJob && <div className="atlas-platform-search-followup">
      <span>{t("已有具体岗位链接？", "Have a specific role link?")}</span>
      <button className="atlas-platform-action" type="button" onClick={onOpenSingleJob}>{t("读取 / 收藏单个岗位", "Read / save one job")}</button>
    </div>}
    {(!inputError && (Boolean(availableSearches.length) || !keyword.trim())) && <details className="atlas-platform-advanced">
      <summary>{t("地区与来源说明", "Location and source details")}</summary>
      {!keyword.trim() && <p>{t("未填写关键词，将按所选地区浏览岗位。", "No keyword: browse roles in the selected region.")}</p>}
      {!region && <p>{t("未指定地区，原站可能使用默认或上次选择的地区，不代表全国或全球搜索。", "No location is specified. The site may use its default or previous location, not a nationwide or worldwide search.")}</p>}
      {districtCode && <p>{t("部分原站只按城市搜索，具体区县需打开岗位原文核对。", "Some sites search by city only. Check the original job text for districts.")}</p>}
      {availableSearches.flatMap(({ provider, request }) => {
        const note = platformNote(request, t);
        return note && (provider.id === "boss" || provider.id === "linkedin") ? [<p key={provider.id}>{note}</p>] : [];
      })}
      {!hosted && availableSearches.some(search => search.provider.id === "zhaopin") && !zhaopinBatchAvailable && <p>{t("智联当前页批量读取尚未启用。", "Zhaopin batch reading is currently disabled.")}</p>}
    </details>}
    {(canReadBrowser || canLaunchChrome || (embedded && onOpenRecruitmentAccounts)) && <details className="atlas-platform-advanced atlas-platform-local-tools"
      onToggle={event => setShowLauncher(event.currentTarget.open)}>
      <summary>{t("本机招聘浏览器", "Local recruitment browser")}</summary>
      {embedded && onOpenRecruitmentAccounts && <button className="atlas-platform-action" type="button" onClick={() => onOpenRecruitmentAccounts()}>{t("招聘账号", "Recruitment accounts")}</button>}
      {canLaunchChrome && showLauncher && <RealChromeLaunchBar />}
      {canLaunchChrome && availableSearches.length > 1 && <button type="button" className="atlas-platform-action atlas-platform-open-chrome-all-btn"
        disabled={opening} onClick={() => void openBatch()}>
        {opening ? t("正在打开…", "Opening…") : t(`在专用 Chrome 打开 ${availableSearches.length} 个平台`, `Open ${availableSearches.length} sites in dedicated Chrome`)}
      </button>}
      {canLaunchChrome && launchFailed && <p className="atlas-platform-search-error" role="alert">{t("专用 Chrome 未打开，可重试连接或使用上方原站链接。", "Dedicated Chrome did not open. Reconnect and retry, or use the original site links above.")}</p>}
      {reader}
    </details>}
  </>;
  if (inline) return <div className="atlas-platform-search atlas-platform-search-inline">{content}</div>;
  return <details className="atlas-platform-search" aria-label={t("全网商业平台与官网搜索", "Search commercial platforms and company careers")} {...(typeof open === "boolean" ? { open } : {})} onToggle={(e) => onToggleOpen?.(e.currentTarget.open)}>
    <summary>{t("招聘平台与原站链接", "Original job-site links")}</summary>
    {content}
  </details>;
}
