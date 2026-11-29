/** @jsxRuntime automatic */
import { useMemo, useState } from "react";
import type { SourceDefinition } from "@better-me/opportunities";
import { useUiPreferences } from "../../lib/ui-preferences";
import { CHINA_MNC_PACK_TAG, availableCatalogEntries, availablePackEntries, isChinaMncPackEntry, sourceCatalog, type SourceCatalogEntry } from "./source-catalog";
import "./source-catalog.css";

export function SourceCatalogPanel({ installed, busy, connected, onInstall, entries = sourceCatalog }: {
  installed: readonly SourceDefinition[];
  busy: boolean;
  connected: boolean;
  onInstall: (sources: SourceDefinition[], meta?: { packTag?: string }) => void;
  entries?: readonly SourceCatalogEntry[];
}) {
  const { t } = useUiPreferences();
  const [filter, setFilter] = useState("");
  const [packOnly, setPackOnly] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const available = useMemo(() => availableCatalogEntries(entries, installed), [entries, installed]);
  const packAll = useMemo(() => entries.filter(isChinaMncPackEntry), [entries]);
  const packAvailable = useMemo(() => availablePackEntries(entries, installed), [entries, installed]);
  const shown = useMemo(
    () => availableCatalogEntries(entries, installed, filter).filter((entry) => !packOnly || isChinaMncPackEntry(entry)),
    [entries, installed, filter, packOnly],
  );
  const chosen = available.filter((entry) => selected.includes(entry.source.sourceId));
  return <section className="atlas-catalog" aria-label={t("扩展可搜索来源", "Expand searchable sources")}>
    <header><h3>{t("扩展可搜索来源", "Expand searchable sources")}</h3><span>{t(`可添加 ${available.length} 个`, `${available.length} available`)}</span></header>
    <p>{t("选择已核对公开端点的企业官网或多公司来源，加入后可在主搜索中一起查询。每个来源独立保留标签、原文和覆盖限制；不代表全网。", "Add reviewed public company boards or multi-company feeds to the main search. Each keeps its attribution, original links and coverage limits; this is not whole-web coverage.")}</p>
    <p>{t("技术标签表示来源文本中观察到过这些关键词；公司介绍中的提及不等于岗位要求匹配，具体要求仍需核对。", "Technical tags mark keywords observed in source text. A mention in company copy does not establish a role requirement; review the actual job requirements.")}</p>
    {packAll.length > 0 && <div className="atlas-catalog-pack" aria-label={t("在华外企精选", "China MNC Pack")}>
      <div className="atlas-catalog-pack-tabs">
        <button type="button" aria-pressed={!packOnly} onClick={() => setPackOnly(false)}>{t("全部来源", "All sources")}</button>
        <button type="button" aria-pressed={packOnly} onClick={() => setPackOnly(true)}>{t(`在华外企精选 (${packAvailable.length}/${packAll.length})`, `China MNC Pack (${packAvailable.length}/${packAll.length})`)}</button>
      </div>
      <div className="atlas-catalog-pack-actions">
        <span>{t("范围：上海 / 北京 / 深圳 / 苏州 / 杭州 / 成都 / Remote-APAC", "Scope: Shanghai / Beijing / Shenzhen / Suzhou / Hangzhou / Chengdu / Remote-APAC")}</span>
        <button type="button" disabled={!connected || busy || !packAvailable.length} onClick={() => onInstall(packAvailable.map((entry) => structuredClone(entry.source)), { packTag: CHINA_MNC_PACK_TAG })}>{t("安装整包", "Install pack")}</button>
      </div>
    </div>}
    <label>{t("筛选来源目录", "Filter source catalog")}<input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={t("例如 C#、.NET、远程、官网…", "For example C#, .NET, remote, official…")} /></label>
    <div className="atlas-catalog-list">{shown.map((entry) => <article key={entry.source.sourceId}>
      <label className="atlas-catalog-select"><input type="checkbox" checked={selected.includes(entry.source.sourceId)} disabled={busy} onChange={(event) => setSelected((current) => event.target.checked ? [...new Set([...current, entry.source.sourceId])] : current.filter((id) => id !== entry.source.sourceId))} /><strong>{entry.source.attribution.label}</strong></label>
      <div className="atlas-catalog-tags">{entry.tags.map((tag) => <span key={tag}>{tag}</span>)}</div><p>{entry.coverage}</p>
      <p className="atlas-catalog-limits">{t("每次上限", "Per-run limit")} {entry.source.refreshPolicy.maxRecords} {t("条", "records")} / {entry.source.refreshPolicy.maxPages} {t("页", "pages")} · {t("端点核对", "Endpoint checked")} {entry.checkedAt.slice(0, 10)} · {t("最短刷新间隔", "Minimum refresh interval")} {entry.source.refreshPolicy.minIntervalSeconds} {t("秒", "seconds")}</p>
      <a href={entry.evidenceUrls[0]} target="_blank" rel="noopener noreferrer">{t("查看来源说明", "Source evidence")}</a>
    </article>)}</div>
    {!shown.length && <p>{available.length ? t("没有符合该目录关键词的来源。", "No catalog sources match this filter.") : t("目录来源均已配置。可继续通过企业官网发现或自定义 JSON 扩展。", "All catalog sources are configured. Discover company career pages or import custom JSON to extend further.")}</p>}
    <div className="atlas-catalog-actions"><button type="button" disabled={!connected || busy || !chosen.length} onClick={() => onInstall(chosen.map((entry) => structuredClone(entry.source)))}>{t(`添加并启用所选 ${chosen.length} 个来源`, `Add and enable ${chosen.length} selected sources`)}</button><span>{t("仅保存来源配置；获取岗位由主搜索明确发起。", "Saves source settings only. Fetch jobs explicitly from the main search.")}</span></div>
  </section>;
}
