/** @jsxRuntime automatic */
import type { PlatformSearchRequest } from "@better-me/source-adapters/browser-contracts";
import { planAtlasPlatformSearch } from "./atlas-search-plan";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import "./platform-search-links.css";
import { PlatformSearchSessionPanel } from "./PlatformSearchSessionPanel";
import { RealChromeLaunchBar } from "./RealChromeLaunchBar";
import { openUrlInRealChrome, openUrlsInRealChrome } from "../../lib/real-chrome-client";
import { recruitmentProviders, type RecruitmentProvider } from "../../lib/recruitment-accounts-client";
import type { PlatformSearchCard, PlatformSearchReceipt } from "../../lib/platform-search-client";

export type PlatformSearchLinksProps = {
  keyword: string;
  regionText: string;
  countryCode: string;
  districtCode?: string;
  dedicatedBrowserAvailable?: boolean;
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
export function PlatformSearchLinks({ keyword, regionText, countryCode, districtCode, dedicatedBrowserAvailable = true, zhaopinBatchAvailable = false, embedded = false, onOpenRecruitmentAccounts, inline = false, open, onToggleOpen, onOpenSingleJob, onReviewCard, onIndexCard, onIndexCards }: PlatformSearchLinksProps) {
  const { t } = useUiPreferences();
  const { region, regionError, searches } = planAtlasPlatformSearch({ keyword, regionText, countryCode, districtCode });
  const inputError = regionError === "unknown" ? t(
    `地区“${regionText.trim() || countryCode.trim()}”尚无明确的平台映射，请修改地区或补充配置后再搜索。`,
    `No explicit platform mapping is configured for “${regionText.trim() || countryCode.trim()}”. Select a supported region or configure its mapping first.`,
  ) : regionError === "mismatch" ? t(
    `地区“${region?.name}”与所选国家或地区 ${countryCode} 不一致，请先调整筛选条件。`,
    `“${region?.name}” does not match the selected country or region ${countryCode}. Adjust the location filters first.`,
  ) : undefined;
  const availableSearches = searches.filter((s): s is typeof s & { request: PlatformSearchRequest } => Boolean(s.request));
  const openAllSearches = () => {
    for (const item of availableSearches) {
      if (typeof window !== "undefined") {
        window.open(item.request.url, "_blank", "noopener,noreferrer");
      }
    }
  };

  const reader = <PlatformSearchSessionPanel available={dedicatedBrowserAvailable} embedded={embedded} onOpenRecruitmentAccounts={onOpenRecruitmentAccounts} requests={searches.flatMap((search) => search.request && (!embedded || recruitmentProviders.some(provider => provider === search.provider.id)) && (search.provider.id !== "zhaopin" || zhaopinBatchAvailable && Boolean(search.request.keyword)) ? [search.request] : [])} onReviewCard={onReviewCard} onIndexCard={onIndexCard} onIndexCards={onIndexCards} />;
  const content = <>
    {!embedded && <RealChromeLaunchBar />}
    {!inline && embedded && onOpenRecruitmentAccounts && <button className="atlas-auth-hub-trigger" type="button" onClick={() => onOpenRecruitmentAccounts()}>{t("招聘账号", "Recruitment accounts")}</button>}
    <p className="atlas-platform-search-disclosure">{embedded ? t("读取结果后，可核对卡片并收录。", "Review cards before adding results to your index.") : t("打开原站搜索；尚未采集到地图。", "Open the original platform search; no jobs have been collected into the map.")}</p>
    <p className="atlas-platform-search-scope">{t("关键词", "Keyword")}：<strong>{keyword.trim() || "—"}</strong> · {t("地区", "Region")}：{region
      ? `${region.name} (${region.countryCode})`
      : regionText.trim() || countryCode.trim() || t("平台默认地区", "Platform default location")}</p>
    {inputError && <p className="atlas-platform-search-error" role="status">{inputError}</p>}
    {!keyword.trim() && !inputError && <p className="atlas-platform-search-note">{t("未填写关键词，将按所选地区浏览岗位；也可以在上方输入岗位或企业名称。", "No keyword: browse the selected region, or enter a role or employer above.")}</p>}
    {!inputError && !region && <p className="atlas-platform-search-note">{t(
      "未指定地区，原站可能使用默认或上次选择的地区，请打开后确认；这不代表全国或全球搜索。",
      "No location is specified. The platform may use its default or last selected location; confirm it on the opened page. This is not a nationwide or worldwide search.",
    )}</p>}
    {!embedded && availableSearches.length > 1 && (
      <div className="atlas-platform-quick-actions">
        <button
          type="button"
          className="atlas-platform-open-chrome-all-btn"
          onClick={async () => {
            const urls = availableSearches.map((s) => s.request.url);
            const ok = await openUrlsInRealChrome(urls);
            if (!ok) openAllSearches();
          }}
          title={t("在招聘专用 Chrome 中批量打开平台搜索，登录或验证需本人完成", "Open platform searches in Chrome; complete any login or verification yourself")}
        >
          在 Chrome 中打开全部搜索
        </button>
        <button
          type="button"
          className="atlas-platform-open-all-btn"
          onClick={openAllSearches}
          title={t("在新标签页中批量打开所有支持平台的原站搜索", "Open all supported platform searches in new tabs")}
        >
          {t(`普通浏览器打开全部（${availableSearches.length} 个）`, `Open All (${availableSearches.length})`)} ↗
        </button>
      </div>
    )}
    {inline && reader}
    <ul className="atlas-platform-search-grid">
      {searches.map(({ provider, request, error }) => <li key={provider.id} data-platform-search={provider.id} tabIndex={-1}>
        <strong>{provider.name}</strong>
        {request ? (
          <div className="atlas-platform-link-actions">
            {!embedded && <button
              type="button"
              className="atlas-platform-btn-real-chrome"
              onClick={async () => {
                const ok = await openUrlInRealChrome(request.url);
                if (!ok && typeof window !== "undefined") {
                  window.open(request.url, "_blank", "noopener,noreferrer");
                }
              }}
              title={t("在招聘专用 Chrome 中打开，可能需要本人登录或验证", "Open in Chrome; login or verification may be required")}
            >
              🛡️ 真实 Chrome 检索
            </button>}
            <a href={request.url} target="_blank" rel="noopener noreferrer" aria-label={t(`打开 ${provider.name} 原站搜索`, `Open ${provider.name} search on the original site`)}>
              {t("原站直达", "Direct link")} <span aria-hidden="true">↗</span>
            </a>
          </div>
        ) : <span className="atlas-platform-search-unavailable" aria-disabled="true">{t("暂不可搜索", "Search unavailable")}</span>}
        {request && districtCode && provider.id !== "boss" && <small>{t("原站仅支持城市或地区范围。", "The platform accepts only city or region scope.")}</small>}
        {request && platformNote(request, t) && <small>{platformNote(request, t)}</small>}
        {request && provider.id === "zhaopin" && !zhaopinBatchAvailable && <small>{t("智联当前页批量读取尚未启用。", "Zhaopin batch reading is currently disabled.")}</small>}
        {!inputError && error && <small className="atlas-platform-search-error">{buildError(error, t)}</small>}
      </li>)}
      <li key="company-careers" data-platform-search="company-careers" className="atlas-platform-search-official">
        <strong>{t("企业官网直聘", "Company Careers")}</strong>
        <button type="button" onClick={onOpenSingleJob} className="atlas-platform-careers-btn">
          {t("官网直聘与单岗录入", "Company Careers & Job Reader")} ↗
        </button>
        <small>{t("各大企业官网与招聘系统（Workday、Greenhouse 等）直接解析与入库", "Direct parsing and indexing from company career sites and ATS portals.")}</small>
      </li>
    </ul>
    {!inline && reader}
    <div className="atlas-platform-search-followup"><p>{t(
      "在原站选择具体岗位后，可通过单岗读取核对来源并收藏。打开搜索页不会自动导入岗位。",
      "After selecting a specific job on the platform, use the single-job reader to review its source and save it. Opening a search page does not import jobs.",
    )}</p>{onOpenSingleJob && <button type="button" onClick={onOpenSingleJob}>{t("读取 / 收藏单个岗位", "Read / save one job")}</button>}</div>
  </>;
  if (inline) return <div className="atlas-platform-search atlas-platform-search-inline">{content}</div>;
  return <details className="atlas-platform-search" aria-label={t("全网商业平台与官网搜索", "Search commercial platforms and company careers")} {...(typeof open === "boolean" ? { open } : {})} onToggle={(e) => onToggleOpen?.(e.currentTarget.open)}>
    <summary>{t("51JOB · BOSS · 猎聘 · 智联 · LinkedIn · Seek · Indeed · GradConnection · 官网 全网聚合搜索", "Search on 51JOB · BOSS · Liepin · Zhaopin · LinkedIn · Seek · Indeed · GradConnection · Company Careers")}
      <span>{t("全网聚合", "Aggregated search")}</span>
    </summary>
    {content}
  </details>;
}
