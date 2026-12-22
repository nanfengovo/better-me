import { isCompactPay } from "./card-badges";
/** @jsxRuntime automatic */
import { lazy, Suspense, useEffect, useId, useMemo, useRef, type ReactNode } from "react";
import { ArrowDown, ArrowUpRight, BookmarkPlus, Building2, FileSearch, Languages, Loader2, MapPin, Navigation, Search, Sparkles, X } from "lucide-react";
import {
  extractForeignDecisionSignals,
  hasForeignDecisionSignals,
  HttpUrlSchema,
  type AtlasDataset,
  type ForeignDecisionSignals,
  type JobLocation,
  type JobSearchItem,
} from "@better-me/opportunities";
import { useUiPreferences, type UiTranslator } from "../../lib/ui-preferences";
import { AtlasJobContext, AtlasSavedAction, AtlasSaveReceipt, useAtlasCareer } from "./AtlasCareerBridge";
import { AtlasListingBadges } from "./JobSourceBadges";
import type { AtlasListingPresentation } from "./presentation";
import { validMapFocus } from "./map-focus";
import { analyzeAiJobRelevance } from "./ai-job-relevance";
import { atlasSnapshotOutsideSources } from "./atlas-journey";
import { AtlasWorkingConditions } from "./AtlasWorkingConditions";
import { ProductResponsibility } from "./ProductResponsibility";
import { getDatasetIndex } from "./dataset-index";
import type { LlmConfig } from "@better-me/core";
import { useJdReading } from "./use-jd-reading";
import { AtlasOriginalPosting } from "./AtlasOriginalPosting";
import { usableCommuteOfficeLocation } from "./commute-destinations";
import { compensationAtOffice } from "./office-compensation";
import { AtlasJobDetailOfficeContext, type OfficeDecisionContext } from "./AtlasJobDetailOfficeContext";
import "./AtlasJobDetail.css";

const displayNamesCache = new Map<string, Intl.DisplayNames | null>();
function getRegionDisplayNames(locale: string): Intl.DisplayNames | undefined {
  if (!displayNamesCache.has(locale)) {
    let instance: Intl.DisplayNames | null = null;
    if (typeof Intl.DisplayNames === "function") {
      try { instance = new Intl.DisplayNames([locale], { type: "region" }); } catch { instance = null; }
    }
    displayNamesCache.set(locale, instance);
  }
  return displayNamesCache.get(locale) ?? undefined;
}

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
function getDateFormatter(locale: string): Intl.DateTimeFormat {
  let fmt = dateFormatterCache.get(locale);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
    dateFormatterCache.set(locale, fmt);
  }
  return fmt;
}

const numberFormatterCache = new Map<string, Intl.NumberFormat>();
function getIntegerNumberFormatter(locale: string): Intl.NumberFormat {
  let fmt = numberFormatterCache.get(locale);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    numberFormatterCache.set(locale, fmt);
  }
  return fmt;
}

const AtlasLivingEnvCard = lazy(() =>
  import("./AtlasLivingEnvCard").then((m) => ({ default: m.AtlasLivingEnvCard })),
);

export type AtlasJobDetailProps = {
  active?: boolean;
  agentConfig?: LlmConfig;
  item: JobSearchItem;
  officeContext?: OfficeDecisionContext;
  data: AtlasDataset;
  demo: boolean;
  originalCurrency: boolean;
  presentations: readonly AtlasListingPresentation[];
  searchQuery?: string;
  evidenceLoading?: boolean;
  evidenceError?: string;
  onClose: () => void;
  onLocate: (locationId?: string) => void;
  onSave: () => void;
  onAnalyze: () => void;
  onConfirmLocation?: (location: JobLocation) => void;
  onConfirmOffice?: (location: JobLocation) => void;
  onReverseLookupOffice?: (location: JobLocation) => void;
  onReadLocations?: () => void;
  initialScrollTop?: number;
  onScrollTopChange?: (scrollTop: number) => void;
  /** Root owns city-candidate requests, their selection and their status. */
  children?: ReactNode;
};

function annual(value: NonNullable<JobSearchItem["salary"]>["originalAnnual"], t: UiTranslator, locale: string) {
  if (!value) return t("薪资待核实", "Salary not disclosed or comparable");
  const format = (amount?: number) => amount === undefined ? "?" : value.currency === "CNY"
    ? (amount / 10000).toFixed(1) : getIntegerNumberFormatter(locale).format(amount);
  const range = value.min !== undefined && value.min === value.max ? format(value.min) : `${format(value.min)}–${format(value.max)}`;
  return `${value.currency} ${range}${value.currency === "CNY" ? t(" 万", " × 10,000") : ""}${t(" / 年", " / year")}`;
}

function usableCoordinates(location: JobLocation) {
  return location.kind !== "remote-region" && location.precision !== "unknown" && location.coordinates?.coordinateSystem === "WGS84"
    && validMapFocus(location.coordinates) ? location.coordinates : undefined;
}

function locationPrecision(location: JobLocation, t: UiTranslator) {
  if (location.officeResolution) return t("本机记录 · 办公位置 · 待核实，非来源认证", "Local office record · unverified by publisher");
  if (location.kind === "remote-region") return t("远程资格范围 · 非办公地点", "Remote eligibility region · not an office");
  if (!usableCoordinates(location)) return location.streetAddress
    ? t("来源街址 · 尚未解析到街道或办公楼坐标", "Source street text · not resolved to a street or building coordinate")
    : t("位置原文 · 尚未解析坐标", "Source location text · coordinates not resolved");
  const label = {
    country: t("国家级概略位置", "Country-level overview"), region: t("地区级概略位置", "Regional overview"),
    city: t("城市估算 · 非办公地址", "City estimate · not an office address"),
    street: t("街道 · 非精确办公地址", "Street estimate · not an exact office address"),
    address: t("地址坐标 · 非已核办公楼", "Address coordinates · not a confirmed office building"), manual: t("手动设置位置", "Manually set location"),
    unknown: t("位置精度未说明", "Location precision unknown"),
  }[location.precision];
  return location.verification === "verified" ? label : `${label} · ${location.verification === "conflicting"
    ? t("来源有冲突", "conflicting sources") : t("待核实", "unverified")}`;
}

/** Presentation URLs must still belong to this job's listing and pass the shared URL contract. */
function sourcesForDetail(item: JobSearchItem, data: AtlasDataset, presentations: readonly AtlasListingPresentation[]) {
  const listings = getDatasetIndex(data).getListings();
  return presentations.filter((presentation) => item.job.listingIds.includes(presentation.listingId)
    && item.sources.some((source) => source.listingId === presentation.listingId && source.sourceId === presentation.sourceId))
    .map((presentation) => {
      const candidate = listings.get(presentation.listingId);
      const listing = candidate && candidate.sourceId === presentation.sourceId
        && (!candidate.canonicalJobId || candidate.canonicalJobId === item.job.id)
        ? candidate : undefined;
      const safe = listing?.canonicalUrl === presentation.url && HttpUrlSchema.safeParse(presentation.url).success;
      return { ...presentation, url: safe ? presentation.url : undefined };
    });
}

/** A non-modal reading pane. It never moves focus, locks the page or intercepts card clicks. */
// Keep the exact source buffer, including separators, available for selection
// and copying. Only decorate standalone headings found in the source text.
function JobDescription({ text }: { text: string }) {
  const content = useMemo(() => {
    const headings = /^(?:(?:岗位职责|职位职责|工作职责)(?:\s*[/／]\s*(?:职位简介|岗位简介|职位概述|岗位概述))?|主要职责|岗位描述|工作内容|职位描述|职位简介|岗位简介|任职资格|岗位要求|任职要求|职位要求|技能要求|任职条件|基本要求|基本资格|优先资格|优先条件|加分项|加分条件|核心能力|公司介绍|公司简介|关于公司|关于团队|关于我们|团队介绍|工作背景|我们提供|薪酬福利|福利待遇|其他信息|职责描述|职责与要求|工作地点|职位概述|为什么加入我们|Company (?:Introduction|Description|Overview|Profile)|Job (?:Description|Summary|Requirements|Brief|Overview|Responsibilities(?:\s*\/\s*Job Brief)?)|(?:Key |Main |Core |Primary )?Responsibilities|(?:Required |Preferred |Minimum |Basic |Desired )?(?:Qualifications|Skills|Requirements)|Requirements|Qualifications|Skills(?: & Experience)?|Benefits(?: & Perks)?|Compensation(?: & Benefits)?|Additional Information|About (?:Us|the Role|the Team|the Company)|What You(?:’|')ll Do|What We(?:’|')re Looking For|What We Offer|Who You Are|Nice to Have|Preferred Experience|Why Join Us)[:：]?$/gimu;
    const parts: ReactNode[] = [];
    let end = 0;
    for (const match of text.matchAll(headings)) {
      if (match.index > end) parts.push(text.slice(end, match.index));
      parts.push(<strong key={match.index}>{match[0]}</strong>);
      end = match.index + match[0].length;
    }
    if (!end) return text;
    if (end < text.length) parts.push(text.slice(end));
    return parts;
  }, [text]);
  return <>{content}</>;
}

export function AtlasJobDetail({ item, officeContext, data, demo, active = true, agentConfig, originalCurrency, presentations, searchQuery, evidenceLoading, evidenceError, onClose, onLocate, onSave, onAnalyze, onConfirmLocation, onConfirmOffice, onReverseLookupOffice, onReadLocations, initialScrollTop, onScrollTopChange, children }: AtlasJobDetailProps) {
  const { t, locale } = useUiPreferences();
  const career = useAtlasCareer();
  const titleId = useId();
  const body = useRef<HTMLDivElement>(null);
  const description = useRef<HTMLElement>(null);
  const restoredScrollForJobRef = useRef<string | undefined>(undefined);
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const jumpToDescription = () => {
    const pane = body.current;
    const section = description.current;
    if (!pane || !section) return;
    section.focus({ preventScroll: true });
    pane.scrollTop += section.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  useEffect(() => {
    const pane = body.current;
    if (!pane) return;
    if (
      typeof initialScrollTop === "number"
      && initialScrollTop > 0
      && restoredScrollForJobRef.current !== item.job.id
    ) {
      restoredScrollForJobRef.current = item.job.id;
      pane.scrollTop = initialScrollTop;
      return;
    }
    pane.scrollTop = 0;
  }, [item.job.id, initialScrollTop]);
  useEffect(() => {
    const pane = body.current;
    if (!pane || !onScrollTopChange) return;
    const onScroll = () => {
      if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current);
      const top = Math.max(0, Math.round(pane.scrollTop));
      scrollSaveTimerRef.current = setTimeout(() => {
        scrollSaveTimerRef.current = undefined;
        onScrollTopChange(top);
      }, 180);
    };
    pane.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      pane.removeEventListener("scroll", onScroll);
      if (scrollSaveTimerRef.current) {
        clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = undefined;
      }
    };
  }, [onScrollTopChange]);
  const idx = getDatasetIndex(data);
  const sources = sourcesForDetail(item, data, presentations);
  const snapshotCandidate = item.job.selectedSnapshotId ? idx.getSnapshots().get(item.job.selectedSnapshotId) : undefined;
  const snapshot = snapshotCandidate && snapshotCandidate.text === item.job.description && item.job.listingIds.includes(snapshotCandidate.listingId)
    ? snapshotCandidate : undefined;
  const readCandidate = snapshot ? idx.getObservations().get(snapshot.observationId) : undefined;
  const read = snapshot && readCandidate && readCandidate.listingId === snapshot.listingId
    && (readCandidate.result === "read" || readCandidate.result === "partial")
    && (!readCandidate.snapshotId || readCandidate.snapshotId === snapshot.id)
    ? readCandidate : undefined;
  const sourceExcluded = atlasSnapshotOutsideSources(item, data);
  const linked = sources.find(entry => entry.listingId === snapshot?.listingId);
  const primary = !item.job.selectedSnapshotId ? sources.find(entry => entry.url)
    : snapshot && linked && !sourceExcluded
      ? { ...linked, url: snapshot.sourceUrl && HttpUrlSchema.safeParse(snapshot.sourceUrl).success ? snapshot.sourceUrl : linked.url }
      : undefined;
  const blocked = evidenceLoading || Boolean(evidenceError) || sourceExcluded;
  const completeness = snapshot && read ? snapshot.completeness === "lead" || read.completeness === "lead" ? "lead"
    : snapshot.completeness === "excerpt" || read.completeness === "excerpt" ? "excerpt" : "detail" : "unknown";
  // The result-card projection keeps raw source evidence in the description field.
  // It is not the job body. Only classify it using the matching observation,
  // never by guessing from short paragraphs, line counts or technical keywords.
  const snapshotListing = snapshot ? idx.getListings().get(snapshot.listingId) : undefined;
  const snapshotSource = snapshotListing ? idx.getSources().get(snapshotListing.sourceId) : undefined;
  const cardEvidence = !sourceExcluded && completeness === "excerpt" && (
    snapshotSource?.adapterId === "reviewed-browser-cards" || snapshotSource?.adapterId === "phone-use-vision-ocr" || Boolean(read?.warnings.some(
      warning => warning.startsWith("人工核对的搜索卡片仅作为摘要入索引"),
    ))
  );
  const hasDescription = !sourceExcluded && !cardEvidence && Boolean(item.job.description.trim());
  const reading = useJdReading({
    jobId: item.job.id, snapshotId: item.job.selectedSnapshotId,
    title: item.job.title.value, description: item.job.description, active: active && !sourceExcluded, enabled: hasDescription && !blocked,
  }, agentConfig);
  const translating = reading.current?.stage === "working";
  let copyLabel = t("完整性未核实", "Completeness unknown");
  if (cardEvidence) {
    copyLabel = t("仅搜索卡片", "Search card only");
  } else if (completeness === "detail") {
    copyLabel = reading.translation ? t("正文译文", "Translated detail") : t("来源正文", "Source detail");
  } else if (completeness === "excerpt" || completeness === "lead") {
    copyLabel = reading.translation ? t("摘录译文", "Translated excerpt") : t("来源摘录", "Source excerpt");
  }
  const office = officeContext?.location;
  const { pay, candidates, ambiguous: ambiguousPay } = compensationAtOffice(item, office, data);
  const salary = originalCurrency ? pay?.originalAnnual : pay?.cnyAnnual;
  const rawPay = [...new Set([pay?.raw, ...candidates.map(candidate => candidate.raw)].filter((raw): raw is string => Boolean(raw)))];
  const originalPayOnly = !salary && rawPay.length === 1 && isCompactPay(rawPay[0]!) && !ambiguousPay && pay?.verification !== "conflicting";
  const regionNames = getRegionDisplayNames(locale);
  const origins = item.color.classification.jurisdictions.map((code: string) => {
    if (code === "unknown") return t("待核实", "Unverified");
    try { return regionNames?.of(code) ?? code; } catch { return code; }
  }).join(" / ");
  const updated = Date.parse(item.job.updatedAt);
  const updatedLabel = Number.isFinite(updated) ? getDateFormatter(locale).format(updated) : t("未披露", "Unknown");
  const status = item.job.status === "open" ? t("在招", "Open") : item.job.status === "closed" ? t("已关闭", "Closed") : t("待核验", "Unverified");
  const aiRelevance = analyzeAiJobRelevance(item.job, searchQuery, item.company.names[0]);
  const detailJob = idx.getJobs().get(item.job.id) ?? item.job;
  const foreignSignals = useMemo<ForeignDecisionSignals | undefined>(() => {
    if (hasForeignDecisionSignals(item.foreignSignals)) return item.foreignSignals;
    const extracted = extractForeignDecisionSignals({
      title: detailJob.title.value,
      description: detailJob.description || item.job.description,
    });
    return hasForeignDecisionSignals(extracted) ? extracted : undefined;
  }, [item.foreignSignals, detailJob.title.value, detailJob.description, item.job.description]);
  const foreignSignalRows = useMemo(() => {
    if (!foreignSignals) return [];
    const rows: Array<{ key: string; category: string; value: string; quote: string; kind: string; code: string }> = [];
    if (foreignSignals.employment) {
      rows.push({
        key: "employment",
        kind: "employment",
        code: foreignSignals.employment.value,
        category: t("用工性质", "Employment"),
        value: foreignSignals.employment.value === "fte" ? t("正编 FTE", "Permanent FTE") : t("外包 / 驻场", "Contractor / Outsourced"),
        quote: foreignSignals.employment.quote,
      });
    }
    if (foreignSignals.workArrangement) {
      const { value, daysInOffice, daysRemote, quote } = foreignSignals.workArrangement;
      let label: string;
      if (value === "hybrid") {
        const parts: string[] = [];
        if (daysInOffice !== undefined) parts.push(t(`每周 ${daysInOffice} 天到岗`, `${daysInOffice}d in office/wk`));
        if (daysRemote !== undefined) parts.push(t(`每周 ${daysRemote} 天远程`, `${daysRemote}d remote/wk`));
        label = parts.length ? `${t("混合办公", "Hybrid")}（${parts.join("，")}）` : t("混合办公", "Hybrid");
      } else if (value === "remote") {
        label = t("远程办公", "Remote");
      } else {
        label = t("坐班 / 现场办公", "On-site");
      }
      rows.push({
        key: "workArrangement",
        kind: "workArrangement",
        code: value,
        category: t("办公方式", "Work arrangement"),
        value: label,
        quote,
      });
    }
    if (foreignSignals.english) {
      rows.push({
        key: "english",
        kind: "english",
        code: foreignSignals.english.value,
        category: t("英语要求", "English"),
        value: foreignSignals.english.value === "working-env" ? t("英文工作环境", "English working environment") : t("英语读写", "English reading & writing"),
        quote: foreignSignals.english.quote,
      });
    }
    if (foreignSignals.teamRole) {
      rows.push({
        key: "teamRole",
        kind: "teamRole",
        code: foreignSignals.teamRole.value,
        category: t("团队定位", "Team role"),
        value: foreignSignals.teamRole.value === "rnd-center"
          ? t("研发中心", "R&D center")
          : foreignSignals.teamRole.value === "global-support"
            ? t("全球支持 / 售前", "Global support / Pre-sales")
            : t("区域销售 / 业务", "Regional sales"),
        quote: foreignSignals.teamRole.quote,
      });
    }
    return rows;
  }, [foreignSignals, t]);

  return <aside id="atlas-job-detail" className="atlas-job-detail" aria-label={t("地图岗位详情", "Map job details")} aria-describedby={titleId} data-job-id={item.job.id}>
    <header className="atlas-job-detail-header">
      {demo && <div className="atlas-job-detail-eyebrow">SYNTHETIC DEMO / 非真实招聘</div>}
      <button type="button" className="atlas-job-detail-close" aria-label={t("关闭岗位详情", "Close job details")} title={t("关闭 · Esc", "Close · Esc")} onClick={onClose}><X size={19} /></button>
      <h2 id={titleId} title={item.job.title.value} lang={reading.translation ? "zh-CN" : undefined}>{reading.translation?.title ?? item.job.title.value}</h2>
      <div className="atlas-job-detail-company">
        <span className="atlas-company-identity"><Building2 size={14} aria-hidden />{item.company.names[0]}</span>
        {(hasDescription || cardEvidence) && !blocked && <div className="atlas-reading-actions">
          <button type="button" className="atlas-read-jd" aria-controls={titleId + "-jd"}
            onClick={jumpToDescription}><ArrowDown size={13} aria-hidden />{cardEvidence ? t("查看正文状态", "Check JD availability") : t("阅读 JD", "Read JD")}</button>
          {reading.eligible && <button type="button" className="atlas-translate-jd" aria-controls={titleId + "-jd"}
            aria-pressed={Boolean(reading.translation)} onClick={reading.toggle}
            title={translating ? "停止本次翻译" : reading.translation ? "切换回招聘来源原文" : "在本机翻译岗位标题与正文，保留原文"}>
            {translating ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Languages size={15} aria-hidden />}
            {translating ? "取消翻译" : reading.translation ? "查看原文" : "翻译为中文"}
          </button>}
        </div>}
      </div>
      {reading.current?.stage === "working" && (
        <div className="atlas-translation-feedback is-working" role="status">
          <span className="atlas-translation-feedback-text">
            正在本机翻译{reading.current.total > 0 && ` · ${reading.current.done} / ${reading.current.total} 段`}
          </span>
          {reading.current.total > 0 && (
            <span className="atlas-translation-progress-track" aria-hidden="true">
              <span
                className="atlas-translation-progress-fill"
                style={{ width: `${Math.min(100, Math.round((reading.current.done / reading.current.total) * 100))}%` }}
              />
            </span>
          )}
        </div>
      )}
      {reading.current?.stage === "error" && <div className="atlas-translation-feedback" role="alert">{reading.current.message}</div>}
      <AtlasJobContext item={item} detail />
    </header>

    <div ref={body} className="atlas-job-detail-body">
      {evidenceLoading && <p className="atlas-job-detail-banner" role="status">{t("正在按需读取这条岗位的完整来源与历史…", "Loading this job’s complete sources and history…")}</p>}
      {sourceExcluded ? <p className="atlas-job-detail-banner" role="alert">{t("当前来源没有提供这份 JD 的原文。请清除平台或来源筛选，再核对正文和链接。", "The current source does not contain this JD. Clear the platform or source filter to review it.")}</p>
        : evidenceError && <p className="atlas-job-detail-banner" role="alert">{evidenceError}</p>}
      <div className="atlas-detail-layout">
        <div className="atlas-detail-aside">
          {officeContext && <AtlasJobDetailOfficeContext key={officeContext.location.id} {...officeContext} precisionLabel={locationPrecision(officeContext.location, t)} />}
          <section className="atlas-job-detail-section atlas-job-detail-opening" aria-label={t("薪资与岗位原文", "Salary and original posting")}>
            <div className="atlas-job-detail-salary" data-salary-disclosed={salary || originalPayOnly ? "true" : "false"}>{originalPayOnly ? rawPay[0] : !salary && rawPay.length ? t("来源薪资已披露 · 年薪口径待核实", "Source pay disclosed · annual comparison unverified") : annual(salary, t, locale)}</div>
            {salary && <p className="atlas-job-detail-caption">{originalCurrency ? t("原币 · 税前固定年薪", "Original currency · annual gross base pay") : t("统一口径 · 人民币税前固定年薪", "Comparable annual gross base pay in CNY")}{pay?.estimated && t(" · 含估算", " · estimated")}</p>}
            {office && pay && !pay.locationIds?.length && <p className="atlas-job-detail-caption">{t("岗位薪资未按办公地点区分。", "The posting does not break down pay by workplace.")}</p>}
            {originalPayOnly && <p className="atlas-job-detail-caption">{t("来源薪资已披露 · 年薪口径待核实", "Source pay disclosed · annual comparison unverified")}</p>}
            {!originalPayOnly && rawPay.length > 0 && <details key={item.job.id} className="atlas-job-detail-raw-pay"><summary>{t("查看来源薪资原文", "View source pay disclosure")}</summary>{rawPay.map((raw, index) => <p key={`${index}:${raw}`}>{raw}</p>)}</details>}
            {ambiguousPay && <p className="atlas-job-detail-caption">{t("多地或多种薪资披露，当前没有单一可比较金额。", "Multiple pay disclosures have no single comparable amount.")}</p>}
            {pay?.fx && <p className="atlas-job-detail-caption">{t("汇率", "Exchange rate")}：{pay.fx.provider} / {pay.fx.date}</p>}
            {!demo && primary?.url ? <AtlasOriginalPosting key={primary.url} source={primary.url} label={primary.label} title={item.job.title.value} active={active} t={t} />
              : <p className="atlas-job-detail-source-missing">{demo ? t("演示内容没有真实招聘原文。", "Synthetic demo has no real job posting.") : t("当前来源尚未提供可核对的岗位原文链接。", "No verifiable original job link is available.")}</p>}
            <div className="atlas-job-detail-sources"><AtlasListingBadges presentations={sources} link={!demo} /></div>
          </section>

          <section className="atlas-job-detail-section atlas-job-detail-facts-section" aria-label={t("岗位信息", "Job facts")}>
            <dl className="atlas-job-detail-facts">
              <div><dt>{t("控股来源", "Controller origin")}</dt><dd>{item.color.label}{origins && ` · ${origins}`}</dd></div>
              <div><dt>{t("在招状态", "Availability")}</dt><dd data-status={item.job.status}>{status}</dd></div>
              <div><dt>{t("工作方式", "Work mode")}</dt><dd>{{ "on-site": t("现场办公", "On-site"), hybrid: t("混合办公", "Hybrid"), remote: t("远程", "Remote"), unknown: t("未披露", "Not disclosed") }[item.job.workMode]}</dd></div>
              <div><dt title={t("记录更新不等于岗位发布时间", "Record update is not the publication date")}>{t("记录更新", "Record updated")}</dt><dd>{updatedLabel}</dd></div>
            </dl>
            <div className="atlas-detail-disclosures">
              {!sourceExcluded && <AtlasWorkingConditions text={[item.job.title.value, item.job.description].join("\n")} sourceUrl={demo ? undefined : primary?.url} excerpt={completeness === "excerpt" || completeness === "lead"} />}
              {hasDescription && <ProductResponsibility text={item.job.description} showIfUnknown={Boolean(career)} />}
            </div>
          </section>

          {!sourceExcluded && foreignSignalRows.length > 0 && (
            <section className="atlas-job-detail-section atlas-job-detail-foreign-signals" aria-label={t("外企信号", "Foreign-employer signals")}>
              <h3>{t("外企信号", "Foreign-employer signals")}</h3>
              <dl className="atlas-foreign-signal-list">
                {foreignSignalRows.map((row) => (
                  <div key={row.key} className="atlas-foreign-signal-row" data-signal-kind={row.kind} data-signal-value={row.code}>
                    <div className="atlas-foreign-signal-head">
                      <dt>{row.category}</dt>
                      <dd><span className={`atlas-badge-signal is-${row.kind} is-val-${row.code}`}>{row.value}</span></dd>
                    </div>
                    <blockquote className="atlas-foreign-signal-quote">{row.quote}</blockquote>
                  </div>
                ))}
              </dl>
              <p className="atlas-job-detail-caption">{t("仅提取自岗位标题与正文原文，未提及项不猜测。", "Extracted verbatim from job title and description; unmentioned items are omitted.")}</p>
            </section>
          )}

          <section className="atlas-job-detail-section atlas-job-detail-locations" aria-label={t("工作地点", "Work locations")}>
            <h3><MapPin size={15} />{t("工作地点", "Work locations")}</h3>
            {item.locations.map((location) => {
              const coordinates = usableCoordinates(location);
              const reference = !coordinates && location.kind !== "remote-region" && item.job.workMode !== "remote"
                ? item.mapReferences?.find(entry => entry.locationId === location.id) : undefined;
              const reviewBeforeLocate = !demo && onConfirmOffice && item.job.workMode !== "remote" && location.kind === "office"
                && location.streetAddress && !(coordinates && ["address", "manual"].includes(location.precision));
              const addressQuery = location.officeResolution?.formattedAddress ?? (location.streetAddress
                ? [location.streetAddress, location.city, location.region, location.countryCode].filter(Boolean).join(", ") : undefined);
              const query = coordinates && ["address", "manual"].includes(location.precision) ? `${coordinates.latitude},${coordinates.longitude}`
                : addressQuery ?? (coordinates ? `${coordinates.latitude},${coordinates.longitude}` : location.raw.trim());
              return <article className="atlas-job-detail-location" key={location.id}>
                <strong>{location.raw}</strong><small>{locationPrecision(location, t)}</small>
                {location.streetAddress && <small>{location.officeResolution ? t("本机记录的街道／门牌", "Locally recorded street / building") : t("来源披露的街道／门牌", "Publisher-disclosed street / building")}：{location.streetAddress}</small>}
                {location.streetAddress && !location.officeResolution && !["street", "address", "manual"].includes(location.precision) && <small>{t("来源街址尚未解析成街道或办公楼坐标，城市中心不是办公楼。", "The source street is not resolved to a street or building coordinate. A city center is not an office building.")}</small>}
                {location.postalCode && <small>{location.officeResolution ? t("本机记录的邮政编码", "Locally recorded postal code") : t("来源披露的邮政编码", "Publisher-disclosed postal code")}：{location.postalCode}</small>}
                {location.officeResolution && <small>{t("本机记录的地址", "Locally recorded address")}：{location.officeResolution.formattedAddress} · {{ building: t("楼宇", "Building"), entrance: t("入口", "Entrance"), site: t("园区／场地", "Site") }[location.officeResolution.coordinateMeaning]} · {t("仍待核实", "Still unverified")}{HttpUrlSchema.safeParse(location.officeResolution.evidenceUrl).success && <> · <a href={location.officeResolution.evidenceUrl} target="_blank" rel="noopener noreferrer">{t("地址核对出处", "Address evidence")}<ArrowUpRight size={12} /></a></>}</small>}
                {reference && <small>{t("城市分布参考", "City distribution reference")}：{reference.label} · {t("城市估算，非办公地址；不用于离家距离", "City estimate, not an office address; excluded from home distance")}{HttpUrlSchema.safeParse(reference.sourceRecordUrl).success && <> · <a href={reference.sourceRecordUrl} target="_blank" rel="noopener noreferrer">{t("地名数据出处", "Place data source")}<ArrowUpRight size={12} /></a></>}</small>}
                {location.userResolution && <small>{t("本机记录的行政范围", "Locally recorded administrative area")}：{[location.countryCode, location.region, location.city, location.district].filter(Boolean).join(" / ")} · {t("原文保留，非办公坐标核验", "Source retained; office coordinates unverified")}</small>}
                <div className="atlas-job-detail-location-actions">{location.kind !== "remote-region" && <button type="button" onClick={() => onLocate(location.id)}><Navigation size={12} />{reviewBeforeLocate ? t("核对地址后定位", "Review address to locate") : coordinates ? t("地图定位", "Locate on map") : reference ? t("定位城市参考", "Locate city reference") : t("查找城市位置", "Find city location")}</button>}
                  {!demo && onReverseLookupOffice && location.kind !== "remote-region" && item.job.workMode !== "remote" && location.evidence.length > 0 && <button type="button" title={t("联网查找地址候选，将使用企业名、岗位标题、地点、公开链接、岗位描述节选及本机同企业地址。", "Search online using employer, job title, location, listing URL, job description excerpt and local employer addresses.")} onClick={() => onReverseLookupOffice(location)}><Search size={12} />{t("反查办公地址", "Lookup office address")}</button>}
                  {!demo && onConfirmLocation && <button type="button" onClick={() => onConfirmLocation(location)}>{t("核对并保存地区", "Review and save area")}</button>}
                  {!demo && onConfirmOffice && location.kind === "office" && location.evidence.length > 0 && <button type="button" onClick={() => onConfirmOffice(location)}>{t("核对办公地址", "Review office address")}</button>}
                  {query && <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`} target="_blank" rel="noopener noreferrer">Google {t("地图", "Maps")}<ArrowUpRight size={12} /></a>}
                </div>
                {item.job.workMode !== "remote" && office?.id !== location.id && usableCommuteOfficeLocation(location) && (
                  <Suspense fallback={null}>
                    <AtlasLivingEnvCard
                      title={t("周边生活与环境配套", "Surrounding amenities & environment")}
                      longitude={location.coordinates.longitude}
                      latitude={location.coordinates.latitude}
                    />
                  </Suspense>
                )}
              </article>;
            })}
            {!item.locations.length && <div className="atlas-job-detail-location"><p>{t("来源尚未提供结构化工作地点。", "The source has not provided a structured work location.")}</p><button type="button" onClick={() => onLocate()}><Navigation size={12} />{t("查找岗位位置", "Find job location")}</button></div>}
            {!demo && onReadLocations && <button type="button" className="atlas-read-locations-btn" onClick={onReadLocations}><FileSearch size={13} />{t("读取原岗位办公地点", "Read office locations from original posting")}</button>}
            {children}
          </section>
        </div>

        <div className="atlas-detail-main">
          <section id={titleId + "-jd"} ref={description} tabIndex={-1} className="atlas-job-detail-section atlas-job-detail-description" aria-label={t("岗位职责与要求", "Responsibilities and requirements")}>
            <div className="atlas-job-detail-section-heading"><h3>{t("岗位职责与要求", "Responsibilities & requirements")}</h3><span>{copyLabel}</span></div>
            {hasDescription && completeness !== "detail" && <p className="atlas-job-detail-excerpt" role="note">{completeness === "excerpt" || completeness === "lead" ? t("当前正文为来源摘录，可能缺少任职要求；请打开岗位原文核对后再分析简历。", "This is a source excerpt and may omit requirements. Check the original posting before analyzing your resume.") : t("当前正文完整性尚未核实，请在岗位原文中核对职责与要求。", "Completeness has not been verified. Check responsibilities and requirements in the original posting.")}</p>}
            {cardEvidence && <p className="atlas-job-detail-excerpt" role="note">{t(
              "本地只有搜索结果卡片，未取得岗位正文。卡片里的标签、福利和薪资不是岗位职责或要求；请打开源岗位查看。",
              "Only the search result card is available locally. Tags, benefits and salary are not the duties or requirements. Open the original posting to read them.",
            )}</p>}
            {reading.translation && <p className="atlas-translation-note" role="status"><Languages size={14} aria-hidden />机器翻译 · 收藏和分析保留岗位原文</p>}
            <div className="atlas-job-detail-copy" lang={reading.translation ? "zh-CN" : undefined} aria-busy={translating}>{hasDescription ? <JobDescription text={reading.translation?.description ?? item.job.description} /> : t("当前来源未提供岗位正文。", "The source has not provided a job description.")}</div>
            {cardEvidence && <details className="atlas-job-card-evidence">
              <summary>{t("查看搜索卡片原始证据", "View raw search card evidence")}</summary>
              <div className="atlas-job-detail-copy">{item.job.description}</div>
            </details>}
          </section>
          {!sourceExcluded && !cardEvidence && aiRelevance.isPenetrated && (
            <details className="atlas-job-detail-section atlas-job-detail-ai-penetration" aria-label={t("关键词规则与原文证据", "Keyword rules and source evidence")}>
              <summary>{t("关键词规则与原文证据", "Keyword rules and source evidence")}</summary>
              <div className="atlas-ai-deep-insight-box">
                <div className="atlas-ai-insight-header">
                  <span className="atlas-ai-sparkle-pill">
                    <Sparkles size={14} className="atlas-ai-sparkle-icon" />
                    {t("关键词规则命中", "Keyword rule match")}
                  </span>
                  <span className="atlas-ai-confidence">{t("非模型分析", "Not model analysis")}</span>
                </div>
                <p className="atlas-ai-insight-reason">{t(aiRelevance.reason, "Keyword rules matched this posting. This is not a calibrated relevance score; review the original wording.")}</p>
                {aiRelevance.highlightSnippet && (
                  <div className="atlas-ai-insight-evidence">
                    <div className="atlas-ai-evidence-label">{t("命中的原文片段", "Matching source excerpt")}</div>
                    <blockquote>{aiRelevance.highlightSnippet}</blockquote>
                  </div>
                )}
                {aiRelevance.extractedTechStack.length > 0 && (
                  <div className="atlas-ai-extracted-skills">
                    <span className="skills-label">{t("命中词：", "Matched terms:")}</span>
                    <div className="skills-pill-group">
                      {aiRelevance.extractedTechStack.map((skill) => (
                        <span key={skill} className="skill-pill">{skill}</span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>

    <footer className="atlas-job-detail-footer">
      {career && <AtlasSaveReceipt forDetail={item.job.id} />}
      {career && !demo ? <AtlasSavedAction item={item} evidence={data} disabled={blocked} />
        : <button type="button" className="atlas-job-detail-save" disabled={demo || blocked} onClick={onSave}><BookmarkPlus size={15} />{t("收藏到机会与投递", "Save to opportunities")}</button>}
      <button type="button" className="atlas-job-detail-analyze" disabled={demo || !hasDescription || blocked} title={cardEvidence ? t("请先打开源岗位核对正文", "Open the original posting to verify the description") : t("将这份 JD 带到 Agent，由你确认后分析", "Review this JD in Agent before analyzing")} onClick={onAnalyze}><FileSearch size={15} />{career ? t("用 Agent 分析 JD", "Review JD with Agent") : t("用这份 JD 分析简历", "Analyze resume with this JD")}</button>
      {demo && <p>{t("演示内容仅供查看，连接真实索引后可进入求职流程。", "Demo content is read-only. Connect a real index to use career actions.")}</p>}
    </footer>
  </aside>;
}

export default AtlasJobDetail;
