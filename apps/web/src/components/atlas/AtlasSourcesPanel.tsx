import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Database, Loader2, RefreshCw, Search, X } from "lucide-react";
import type { AtlasDataset, SourceDefinition } from "@better-me/opportunities";
import type { SourceCandidate, SourceCandidateInspection, SourceDiscoveryPage, SourceRegistrationProposal } from "@better-me/source-adapters/browser-contracts";
import { JsonFieldMappingSchema } from "@better-me/source-adapters/browser-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { readRuntimeConnection } from "../../lib/runtime-connection";
import { AtlasSourceServiceError, createAtlasSourceClient, parseAtlasSourceJson, type AtlasRegisterSource, type AtlasSourceList, type AtlasSourcePreview, type AtlasSourceSync } from "./service-client";
import { localizeAtlasSourceErrorCode } from "./harvest-issue-presentation";
import "./sources-panel.css";
import { CompanyCareersPanel } from "./CompanyCareersPanel";
import { SourceCatalogPanel } from "./SourceCatalogPanel";
import { CHINA_MNC_DEFAULT_REGIONS, CHINA_MNC_PACK_TAG, sourceCatalogIdentity } from "./source-catalog";

export type AtlasSourcesPanelProps = {
  initialCompany?: string;
  endpoint: string;
  token: string;
  onSnapshot: (data: AtlasDataset) => void;
  onClose: () => void;
  onOpenManualImport?: () => void;
};
type PendingWrite = { identity: string; key: string; registration?: AtlasRegisterSource };
const terms = (value: string) => [...new Set(value.split(/[,，;；\n]/).map((term) => term.trim()).filter(Boolean))];
const errorText = (error: unknown, locale: "zh" | "en" = "zh") => error instanceof AtlasSourceServiceError && (error.code === "source-changed" || error.code === "dns-error")
  ? localizeAtlasSourceErrorCode(error.code, locale).text
  : error instanceof Error ? error.message : "来源操作失败。请检查岗位索引连接。";
const runnable = (source: SourceDefinition) => source.enabled && source.status === "active" && source.runtime.includes("local-service");
const withHostedSources = (catalog: AtlasSourceList, hostedSourceIds: readonly string[] | undefined): AtlasSourceList =>
  hostedSourceIds ? { ...catalog, sources: catalog.sources.filter(source => hostedSourceIds.includes(source.sourceId)) } : catalog;

export function AtlasSourcesPanel({ endpoint, token, initialCompany, onSnapshot, onClose, onOpenManualImport }: AtlasSourcesPanelProps) {
  const { t, locale } = useUiPreferences();
  const runtime = readRuntimeConnection();
  const hosted = runtime?.mode === "docker";
  const hostedSourceIds = runtime?.mode === "docker" ? runtime.hostedSourceIds : undefined;
  const client = useMemo(() => createAtlasSourceClient(endpoint, token), [endpoint, token]);
  const [catalog, setCatalog] = useState<AtlasSourceList>({ sources: [], adapters: [] });
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [sourceId, setSourceId] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [roles, setRoles] = useState("");
  const [regions, setRegions] = useState("");
  const [companies, setCompanies] = useState("");
  const [maxRecords, setMaxRecords] = useState("100");
  const [maxPages, setMaxPages] = useState("1");
  const [preview, setPreview] = useState<{ sourceId: string; value: AtlasSourcePreview }>();
  const [sync, setSync] = useState<AtlasSourceSync>();
  const [jsonText, setJsonText] = useState("");
  const [jsonFeedback, setJsonFeedback] = useState<{ message: string; kind: "invalid" | "error" | "saved" }>();
  const jsonInputId = useId();
  const jsonFeedbackId = useId();
  const jsonFeedbackRef = useRef<HTMLParagraphElement>(null);
  const [configs, setConfigs] = useState<AtlasRegisterSource[]>([]);
  const [configIndex, setConfigIndex] = useState(0);
  const [reviewed, setReviewed] = useState(false);
  const [discoverySourceId, setDiscoverySourceId] = useState("");
  const [query, setQuery] = useState("");
  const [discoveryLimit, setDiscoveryLimit] = useState("10");
  const [discovery, setDiscovery] = useState<{ sourceId: string; query: string; limit: number; page: SourceDiscoveryPage }>();
  const [sampleUrl, setSampleUrl] = useState("");
  const [inspection, setInspection] = useState<{ candidate: SourceCandidate; value: SourceCandidateInspection }>();
  const [proposal, setProposal] = useState<SourceRegistrationProposal>();
  const active = useRef<AbortController | null>(null);
  const pending = useRef(new Map<string, PendingWrite>());
  const source = catalog.sources.find((entry) => entry.sourceId === sourceId);
  const canEnumerate = source && runnable(source) && source.capabilities.includes("list-jobs") && Boolean(source.entryUrl)
    && (!["mapped-json", "github-json"].includes(source.adapterId) || JsonFieldMappingSchema.strip().safeParse(source.options ?? {}).success)
    && catalog.adapters.some((adapter) => adapter.adapterId === source.adapterId && adapter.version === source.adapterVersion && adapter.capabilities.includes("list-jobs"));
  const config = configs[configIndex];
  const discoverySources = catalog.sources.filter((entry) => entry.capabilities.includes("discover-sources") && runnable(entry));
  const usable = token.trim().length > 0;

  useEffect(() => {
    if (jsonFeedback && jsonFeedback.kind !== "saved") jsonFeedbackRef.current?.focus();
  }, [jsonFeedback]);

  async function operation(label: string, action: (signal: AbortSignal) => Promise<void>, onFailure: (message: string) => void = setError) {
    if (active.current) return;
    const controller = new AbortController(); active.current = controller;
    setBusy(label); setError(""); setNotice("");
    try { await action(controller.signal); }
    catch (failure) {
      if (active.current !== controller) return;
      if (controller.signal.aborted) setNotice(t("操作已取消。已提交的部分结果可能仍保留，请重新读取公开快照核对。", "Cancelled. Already committed results may remain; reload the public snapshot to check."));
      else onFailure(errorText(failure, locale));
    } finally { if (active.current === controller) { active.current = null; setBusy(""); } }
  }
  const loadCatalog = async (signal: AbortSignal) => {
    const next = withHostedSources(await client.list({ signal }), hostedSourceIds); signal.throwIfAborted();
    setCatalog(next); setCatalogLoaded(true);
    setSourceId((previous) => next.sources.some((entry) => entry.sourceId === previous) ? previous : next.sources.find((entry) => entry.capabilities.includes("list-jobs"))?.sourceId ?? "");
    setDiscoverySourceId((previous) => next.sources.some((entry) => entry.sourceId === previous && runnable(entry) && entry.capabilities.includes("discover-sources")) ? previous
      : next.sources.find((entry) => runnable(entry) && entry.capabilities.includes("discover-sources"))?.sourceId ?? "");
  };
  useEffect(() => {
    const controller = new AbortController(); active.current?.abort(); active.current = controller; pending.current.clear();
    setCatalog({ sources: [], adapters: [] }); setCatalogLoaded(false); setSourceId(""); setDiscoverySourceId(""); setPreview(undefined); setSync(undefined);
    setDiscovery(undefined); setInspection(undefined); setProposal(undefined); setError(""); setNotice(""); setJsonFeedback(undefined);
    if (!token.trim()) { active.current = null; setBusy(""); return () => controller.abort(); }
    setBusy("读取来源");
    void client.list({ signal: controller.signal }).then((catalog) => {
      controller.signal.throwIfAborted();
      const next = withHostedSources(catalog, hostedSourceIds); setCatalog(next); setCatalogLoaded(true);
      setSourceId(next.sources.find((entry) => entry.capabilities.includes("list-jobs"))?.sourceId ?? "");
      setDiscoverySourceId(next.sources.find((entry) => runnable(entry) && entry.capabilities.includes("discover-sources"))?.sourceId ?? "");
    }).catch((failure: unknown) => { if (!controller.signal.aborted) setError(errorText(failure)); })
      .finally(() => { if (active.current === controller) { active.current = null; setBusy(""); } });
    return () => { controller.abort(); active.current?.abort(); active.current = null; };
  }, [client, token, hostedSourceIds]);

  function scopeInput() {
    const records = Number(maxRecords); const pages = Number(maxPages);
    if (!Number.isInteger(records) || records < 1 || records > 100_000 || !Number.isInteger(pages) || pages < 1 || pages > 1000) {
      throw new AtlasSourceServiceError("invalid-input", t("记录上限为 1–100000，页数为 1–1000 的整数。", "Use integer record limits from 1–100000 and page limits from 1–1000."));
    }
    return { scope: { roles: terms(roles), regions: terms(regions), companyNames: terms(companies) }, maxRecords: records, maxPages: pages };
  }
  async function registerConfig(signal: AbortSignal) {
    if (!config) return;
    const identity = JSON.stringify(["register", config]);
    if (!pending.current.has(identity)) {
      const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted();
      pending.current.set(identity, { identity, key: crypto.randomUUID(), registration: { ...config, expectedRevision: config.expectedRevision ?? snapshot.revision } });
    }
    const write = pending.current.get(identity)!;
    let receipt;
    try { receipt = await client.register(write.registration!, { signal, idempotencyKey: write.key }); }
    catch (failure) {
      // A definite version rejection wrote nothing; a transport timeout remains ambiguous.
      if (failure instanceof AtlasSourceServiceError && failure.code === "stale-version") { pending.current.delete(identity); setReviewed(false); }
      throw failure;
    }
    signal.throwIfAborted(); pending.current.delete(identity);
    setReviewed(false);
    setJsonFeedback({ kind: "saved", message: t(`来源已保存，索引版本 ${receipt.revision}。`, `Source saved at index revision ${receipt.revision}.`) });
    try {
      await loadCatalog(signal);
      const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted(); onSnapshot(snapshot);
    } catch {
      if (!signal.aborted) setJsonFeedback({ kind: "saved", message: t("来源已保存，索引尚未刷新。请重新读取来源。", "The source was saved, but the index did not refresh. Reload the sources.") });
    }
  }
  async function installCatalogSources(sources: SourceDefinition[], signal: AbortSignal) {
    let added = 0;
    for (const preset of sources) {
      signal.throwIfAborted();
      const source: SourceDefinition = { ...preset, enabled: true, status: "active" };
      const identity = JSON.stringify(["catalog-register", source]);
      if (!pending.current.has(identity)) {
        const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted();
        if (snapshot.sources.some((entry) => entry.sourceId === source.sourceId || sourceCatalogIdentity(entry) === sourceCatalogIdentity(source))) continue;
        pending.current.set(identity, { identity, key: crypto.randomUUID(), registration: { source, expectedRevision: snapshot.revision } });
      }
      const write = pending.current.get(identity)!;
      try { await client.register(write.registration!, { signal, idempotencyKey: write.key }); }
      catch (failure) {
        if (failure instanceof AtlasSourceServiceError && failure.code === "stale-version") pending.current.delete(identity);
        // Unknown receipts keep the exact configuration, revision and key for an explicit retry.
        throw failure;
      }
      signal.throwIfAborted(); pending.current.delete(identity); added++;
      await loadCatalog(signal);
      const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted(); onSnapshot(snapshot);
      setNotice(`已添加 ${added}/${sources.length} 个来源；尚未采集岗位。`);
    }
    setNotice(`已添加 ${added} 个来源，已有配置未覆盖。关闭来源工具后，主搜索可同时查询已启用来源。`);
  }
  async function toggleSourceEnabled(target: SourceDefinition, signal: AbortSignal) {
    const nextEnabled = !target.enabled;
    const updated: SourceDefinition = { ...target, enabled: nextEnabled, status: nextEnabled ? "active" : "disabled" };
    const identity = JSON.stringify(["toggle", updated]);
    if (!pending.current.has(identity)) {
      const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted();
      pending.current.set(identity, { identity, key: crypto.randomUUID(), registration: { source: updated, expectedRevision: snapshot.revision } });
    }
    const write = pending.current.get(identity)!;
    try { await client.register(write.registration!, { signal, idempotencyKey: write.key }); }
    catch (failure) {
      if (failure instanceof AtlasSourceServiceError && failure.code === "stale-version") pending.current.delete(identity);
      throw failure;
    }
    signal.throwIfAborted(); pending.current.delete(identity);
    await loadCatalog(signal);
    const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted(); onSnapshot(snapshot);
    setNotice(nextEnabled ? t(`已启用 ${target.name}。`, `Enabled ${target.name}.`) : t(`已停用 ${target.name}。`, `Disabled ${target.name}.`));
  }
  function editJson(value: string) { setJsonText(value); setJsonFeedback(undefined); setConfigs([]); setConfigIndex(0); setReviewed(false); }
  function checkJson() {
    setJsonFeedback(undefined); setConfigs([]); setConfigIndex(0); setReviewed(false);
    try { setConfigs(parseAtlasSourceJson(jsonText)); }
    catch (failure) { setJsonFeedback({ kind: "invalid", message: errorText(failure) }); }
  }
  function discover(cursor?: string) {
    void operation(t("发现来源", "Discover sources"), async (signal) => {
      const requestedQuery = cursor && discovery ? discovery.query : query.trim();
      const requestedSource = cursor && discovery ? discovery.sourceId : discoverySourceId;
      const limit = cursor && discovery ? discovery.limit : Number(discoveryLimit);
      const page = await client.discover(requestedSource, { provider: "github-repositories", query: requestedQuery, limit, ...(cursor ? { cursor } : {}) }, { signal });
      signal.throwIfAborted(); setDiscovery({ sourceId: requestedSource, query: requestedQuery, limit, page }); setInspection(undefined); setProposal(undefined);
    });
  }

  return <section className="atlas-sources-panel" aria-label={t("岗位来源工具", "Job source tools")} aria-busy={Boolean(busy)}>
    <header><div><span className="atlas-eyebrow">SOURCE TOOLS</span><h2><Database size={19} />{t("岗位来源工具", "Job source tools")}</h2></div>
      <button type="button" onClick={() => { active.current?.abort(); onClose(); }} aria-label={t("关闭来源工具", "Close source tools")}><X size={17} /></button></header>
    {hosted && <p>{t("来源由部署方配置。可预览或刷新已启用的企业公开来源。", "Sources are configured by the deployment owner. Enabled public employer sources can be previewed or refreshed.")}</p>}
    {!hosted && <p>{t("连接本机服务，管理来源、有限预览与手动刷新。岗位、招聘活动和公司线索分别保存；原始来源与覆盖范围会保留。", "Manage real sources, bounded previews and manual refreshes through your local service. Jobs, campaigns and company leads retain their separate identity and provenance.")}</p>}
    {!usable && <p role="status" className="atlas-sources-callout">{hosted
      ? t("尚未连接托管岗位索引。请重试连接后读取来源。", "The hosted job index is not connected. Reconnect before reading sources.")
      : t("请先在“本机服务”中填写地址和访问令牌，再使用来源工具。", "Enter the local service address and access token in Connection first.")}</p>}
    {!hosted && <CompanyCareersPanel initialCompany={initialCompany} endpoint={endpoint} token={token} sources={catalog.sources} onProposal={editJson} onSelectSource={(id, companyName) => { setSourceId(id); const configuredName = catalog.sources.find((entry) => entry.sourceId === id)?.options?.companyName; setCompanies(typeof configuredName === "string" ? configuredName : companyName); setPreview(undefined); setSync(undefined); setNotice("已选择企业招聘来源。可继续填写岗位关键词与地区，预览后手动获取真实岗位。"); }} />}
    {busy && <div role="status" className="atlas-sources-actions"><Loader2 size={15} className="animate-spin" /><span>{busy}</span><button type="button" onClick={() => active.current?.abort()}>{t("取消操作", "Cancel operation")}</button></div>}
    {error && <p role="alert" className="atlas-sources-error">{error}</p>}
    {notice && <p role="status" className="atlas-sources-callout">{notice}</p>}
    {!hosted && <SourceCatalogPanel
      installed={catalog.sources}
      busy={Boolean(busy)}
      connected={usable}
      onInstall={(sources, meta) => {
        if (meta?.packTag === CHINA_MNC_PACK_TAG && !regions.trim()) setRegions(CHINA_MNC_DEFAULT_REGIONS.join(", "));
        void operation(t("添加来源", "Add sources"), (signal) => installCatalogSources(sources, signal));
      }}
    />}
    <div className="atlas-sources-actions">
      <button type="button" disabled={!usable || Boolean(busy)} onClick={() => void operation(t("读取来源", "Read sources"), loadCatalog)}><RefreshCw size={14} />{t("重新读取来源", "Reload sources")}</button>
      <button type="button" disabled={!usable || Boolean(busy)} onClick={() => void operation(t("读取公开快照", "Read public snapshot"), async (signal) => {
        const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted(); onSnapshot(snapshot); setNotice(t(`地图已读取 ${snapshot.jobs.length} 个规范岗位。`, `Map loaded ${snapshot.jobs.length} canonical jobs.`));
      })}>{t("更新地图快照", "Update map snapshot")}</button>
    </div>

    {hosted && catalogLoaded && !busy && !error && !catalog.sources.length && <div className="atlas-sources-callout">
      <p role="status">{t("暂无已启用的企业公开来源。可联系部署方启用，或手动导入岗位。", "No public employer sources are enabled. Ask the deployment owner to enable one, or import a job manually.")}</p>
      {onOpenManualImport && <button type="button" onClick={onOpenManualImport}>{t("粘贴岗位正文", "Paste job description")}</button>}
    </div>}
    {(!hosted || catalog.sources.length > 0) && <details open><summary>{t("已保存来源与关注范围", "Saved sources and interests")} <span>{catalog.sources.length}</span></summary>
      <p className="atlas-sources-muted">{t("每个来源有自己的能力和抓取上限。关注条件只在已读取的记录内过滤，远程支持范围按实际返回显示。这里不代表 51、Boss、猎聘或 LinkedIn 全站搜索。", "Each source has its own capabilities and limits. Interests filter the fetched records; actual remote filter coverage is reported separately. These tools do not provide a whole-platform search of 51job, Boss, Liepin or LinkedIn.")}</p>
      <div className="atlas-sources-grid"><label>{t("岗位来源", "Job source")}<select value={sourceId} disabled={Boolean(busy)} onChange={(event) => { setSourceId(event.target.value); setPreview(undefined); setSync(undefined); }}>
        <option value="">{t("选择来源", "Select source")}</option>{catalog.sources.map((entry) => <option key={entry.sourceId} value={entry.sourceId}>{entry.name} · {entry.enabled && entry.status === "active" ? t("已启用", "enabled") : entry.status}</option>)}</select></label>
        <label>{t("记录上限", "Record limit")}<input type="number" min="1" max="100000" value={maxRecords} disabled={Boolean(busy)} onChange={(event) => setMaxRecords(event.target.value)} /></label>
        <label>{t("刷新页数上限", "Refresh page limit")}<input type="number" min="1" max="1000" value={maxPages} disabled={Boolean(busy)} onChange={(event) => setMaxPages(event.target.value)} /></label>
        <label>{t("岗位关键词 · 逗号分隔", "Role terms · comma separated")}<input value={roles} disabled={Boolean(busy)} onChange={(event) => setRoles(event.target.value)} placeholder="TypeScript, 自动化" /></label>
        <label>{t("地区 · 逗号分隔", "Regions · comma separated")}<input value={regions} disabled={Boolean(busy)} onChange={(event) => setRegions(event.target.value)} placeholder="上海, Singapore" /></label>
        <label>{t("公司 · 逗号分隔", "Companies · comma separated")}<input value={companies} disabled={Boolean(busy)} onChange={(event) => setCompanies(event.target.value)} /></label>
      </div>
      {source && <div className="atlas-sources-source-info"><strong>{source.attribution.label}</strong><span>{source.sourceId} · {source.adapterId}@{source.adapterVersion} · {source.entityType}</span>
        {source.entryUrl && <a href={source.entryUrl} target="_blank" rel="noreferrer">{source.entryUrl}</a>}
        <span>{t("许可", "License")}: {source.attribution.license ?? t("待核实", "unknown")} · {t("使用范围", "Usage")}: {source.attribution.usage}</span>
        <span>{t("来源策略上限", "Source policy limits")}: {source.refreshPolicy.maxRecords} {t("条", "records")} / {source.refreshPolicy.maxPages} {t("页", "pages")} · {source.refreshPolicy.mode}</span>
        {source.attribution.notes && <p>{source.attribution.notes}</p>}
        {!runnable(source) && <p>{hosted ? t("该来源未启用，需联系部署方。", "This source is disabled. Contact the deployment owner.") : t("该来源未启用。可先在下方载入配置，核对后显式保存状态；不会自动启用。", "This source is not active. Load its configuration below, review it and explicitly save its state.")}</p>}
        {runnable(source) && !canEnumerate && <p>{hosted ? t("该来源目前不支持预览或刷新岗位。", "This source does not currently support job previews or refreshes.") : t("当前配置未提供可列举岗位的端点或字段映射，可使用其已配置的来源发现能力。", "This configuration has no usable job-listing endpoint or mapping. Its configured source-discovery tools remain available.")}</p>}
        {!hosted && <button type="button" disabled={Boolean(busy)} onClick={() => editJson(JSON.stringify(source, null, 2))}>{t("载入配置供编辑", "Load configuration for editing")}</button>}
      </div>}
      {!hosted && !catalog.sources.length && !busy && <p>{t("本机索引中暂无来源。可在下方导入 config/sources 中的完整 JSON，或自行配置已安装适配器。", "No sources are registered. Import complete JSON from config/sources below, or configure an installed adapter.")}</p>}
      {!hosted && catalog.sources.length > 0 && <ul className="atlas-sources-toggle-list" aria-label={t("已安装来源开关", "Installed source switches")}>
        {catalog.sources.map((entry) => <li key={entry.sourceId}>
          <span>{entry.name}</span>
          <button
            type="button"
            role="switch"
            aria-checked={entry.enabled}
            aria-label={t(`${entry.enabled ? "停用" : "启用"} ${entry.name}`, `${entry.enabled ? "Disable" : "Enable"} ${entry.name}`)}
            disabled={!usable || Boolean(busy)}
            onClick={() => void operation(t(entry.enabled ? "停用来源" : "启用来源", entry.enabled ? "Disable source" : "Enable source"), (signal) => toggleSourceEnabled(entry, signal))}
          >{entry.enabled ? t("已启用", "Enabled") : t("已停用", "Disabled")}</button>
        </li>)}
      </ul>}
      <div className="atlas-sources-actions"><button type="button" disabled={!usable || !canEnumerate || Boolean(busy)} onClick={() => void operation(t("预览一页", "Preview one page"), async (signal) => {
        const { maxPages: _pages, ...options } = scopeInput(); void _pages;
        const value = await client.preview(sourceId, options, { signal }); signal.throwIfAborted(); setPreview({ sourceId, value }); setSync(undefined);
      })}>{t("预览一页 · 不写入", "Preview one page · no write")}</button>
        <button type="button" disabled={!usable || !canEnumerate || Boolean(busy)} onClick={() => void operation(t("手动刷新", "Manual refresh"), async (signal) => {
          const options = scopeInput(); const identity = JSON.stringify(["sync", sourceId, options]);
          if (!pending.current.has(identity)) pending.current.set(identity, { identity, key: crypto.randomUUID() });
          const value = await client.sync(sourceId, options, { signal, idempotencyKey: pending.current.get(identity)!.key }); signal.throwIfAborted(); pending.current.delete(identity); setSync(value); setPreview(undefined);
          const snapshot = await client.browseSnapshot({ signal }); signal.throwIfAborted(); onSnapshot(snapshot);
        })}>{t("手动刷新并更新地图", "Refresh and update map")}</button></div>
      {preview && <div className="atlas-sources-result"><strong>{t("预览结果", "Preview result")} · {preview.sourceId}</strong>
        <p>{t("上游读取", "Upstream fetched")}: {preview.value.page.coverage.fetchedRecords} · {t("返回", "Returned")}: {preview.value.page.records.length} · {t("本地条件匹配", "Local matches")}: {preview.value.localMatchedRecords}</p>
        <p>{t("上游已应用条件", "Remote filters applied")}: {preview.value.page.coverage.appliedFilters.join(", ") || "—"} · {t("上游未应用条件", "Remote filters not applied")}: {preview.value.page.coverage.ignoredFilters.join(", ") || "—"}</p>
        <p>{preview.value.page.coverage.complete ? t("来源报告已完整列举", "Source reports complete enumeration") : t("本次仅覆盖部分记录", "Partial enumeration")} · {preview.value.page.stopReason ?? (preview.value.page.nextCursor ? t("仍有后续页", "More pages available") : "—")}</p>
        <ul>{preview.value.page.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        <ol>{preview.value.page.records.slice(0, 20).map((record, index) => <li key={index}><strong>{record.title}</strong> · {record.companyName ?? t("企业待核实", "Company unknown")} · {record.entityType}
          {record.url && <a href={record.url} target="_blank" rel="noreferrer">{record.url}</a>}</li>)}</ol>
        {preview.value.page.records.length > 20 && <p>{t("面板仅展示前 20 条，匹配数来自完整的这一页。", "Only the first 20 records are shown; match counts cover the entire fetched page.")}</p>}
      </div>}
      {sync && <div className="atlas-sources-result"><strong>{t("刷新回执", "Refresh receipt")}: {sync.run.status}</strong><p>{sync.run.runId} · {sync.run.sourceId}</p>
        <p>{t("记录", "Records")}: {sync.run.summary?.records ?? "—"} · {t("页数", "Pages")}: {sync.run.summary?.pages ?? "—"} · {t("线索", "Leads")}: {sync.run.summary?.leads ?? "—"} · {t("新增岗位", "Jobs added")}: {sync.run.summary?.added ?? "—"}</p>
        {sync.sourceError && <p role="alert">{localizeAtlasSourceErrorCode(sync.sourceError.code, locale).text}{sync.sourceError.retryAfterSeconds !== undefined ? t(` · 建议 ${sync.sourceError.retryAfterSeconds} 秒后重试`, ` · Retry after ${sync.sourceError.retryAfterSeconds}s`) : ""}</p>}
        <ul>{sync.warnings.filter(warning => warning !== sync.sourceError?.code).map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
    </details>}

    {!hosted && <><details><summary>{t("来源 JSON 配置", "Source JSON configuration")}</summary>
      <p className="atlas-sources-muted">{t("支持单个来源、{source, expectedRevision} 或来源数组。数组须逐项选择保存。JSON 只声明配置，不能安装适配器代码或保存真实密钥；仅支持本机已安装的适配器。", "Accepts one source, {source, expectedRevision}, or an array. Select and save array members individually. JSON contains configuration only; it cannot install adapter code or store actual credentials.")}</p>
      <p className="atlas-sources-muted">{t("已安装适配器", "Installed adapters")}: {catalog.adapters.map((adapter) => `${adapter.adapterId}@${adapter.version} (${adapter.remoteFilters.join(", ") || t("无远程条件", "no remote filters")})`).join(" · ") || "—"}</p>
      <label htmlFor={jsonInputId}>{t("完整来源 JSON", "Complete source JSON")}</label>
      <textarea id={jsonInputId} rows={10} spellCheck={false} value={jsonText} disabled={Boolean(busy)}
        aria-invalid={jsonFeedback?.kind === "invalid" || undefined} aria-describedby={jsonFeedback ? jsonFeedbackId : undefined}
        onChange={(event) => editJson(event.target.value)} />
      {jsonFeedback && <p id={jsonFeedbackId} ref={jsonFeedbackRef} tabIndex={-1}
        role={jsonFeedback.kind === "saved" ? "status" : "alert"}
        className={jsonFeedback.kind === "saved" ? "atlas-sources-callout" : "atlas-sources-error"}>{jsonFeedback.message}</p>}
      <div className="atlas-sources-actions"><button type="button" disabled={!jsonText.trim() || Boolean(busy)} onClick={checkJson}>{t("检查 JSON", "Check JSON")}</button>
        {configs.length > 1 && <label>{t("本次保存项", "Source to save")}<select value={configIndex} disabled={Boolean(busy)} onChange={(event) => { setConfigIndex(Number(event.target.value)); setReviewed(false); }}>
          {configs.map((entry, index) => <option key={index} value={index}>{entry.source.name} · {entry.source.sourceId}</option>)}</select></label>}</div>
      {config && <div className="atlas-sources-result"><strong>{config.source.name}</strong><p>{config.source.sourceId} · {config.source.adapterId}@{config.source.adapterVersion} · {config.source.enabled ? t("将启用", "will be enabled") : t("保持禁用", "will stay disabled")} · {config.source.status}</p>
        <p>{config.source.entryUrl ?? "—"}</p><label className="atlas-sources-check"><input type="checkbox" checked={reviewed} disabled={Boolean(busy)} onChange={(event) => setReviewed(event.target.checked)} />{t("我已核对端点、来源使用范围和启用状态，并确认保存这一项。", "I reviewed the endpoint, usage conditions and enabled state, and confirm saving this source.")}</label>
        <button type="button" disabled={!usable || !reviewed || Boolean(busy)} onClick={() => {
          setJsonFeedback(undefined);
          void operation(t("保存来源", "Save source"), registerConfig, message => setJsonFeedback({ kind: "error", message }));
        }}>{t("保存所选来源", "Save selected source")}</button>
      </div>}
    </details>

    <details><summary>{t("发现更多 GitHub 来源", "Discover more GitHub sources")}</summary>
      <p className="atlas-sources-muted">{t("使用你配置的发现端点策略调用真实 GitHub 仓库搜索。结果只是待核实来源；仓库许可不代表链接的企业岗位正文许可。候选不会自动注册或启用。", "Search actual GitHub repositories through a configured discovery policy. Results remain unverified source candidates. A repository license does not license linked employers’ job content. Candidates are not registered or enabled automatically.")}</p>
      <div className="atlas-sources-grid"><label>{t("已启用的发现策略", "Active discovery policy")}<select value={discoverySourceId} disabled={Boolean(busy)} onChange={(event) => setDiscoverySourceId(event.target.value)}><option value="">{t("选择发现来源", "Select discovery source")}</option>
        {discoverySources.map((entry) => <option key={entry.sourceId} value={entry.sourceId}>{entry.name}</option>)}</select></label>
        <label>{t("查询关键词", "Search query")}<input value={query} disabled={Boolean(busy)} onChange={(event) => setQuery(event.target.value)} placeholder="jobs internship location" /></label>
        <label>{t("每页候选 · 1–20", "Candidates per page · 1–20")}<input type="number" min="1" max="20" value={discoveryLimit} disabled={Boolean(busy)} onChange={(event) => setDiscoveryLimit(event.target.value)} /></label></div>
      {!discoverySources.length && <p>{t("尚无已启用的 discover-sources 来源。请先按服务文档配置精确 GitHub API / raw 文件端点策略并显式注册。", "No active discover-sources policy is configured. Follow the local service documentation to configure exact GitHub API and raw-file endpoint policies, then register it explicitly.")}</p>}
      <button type="button" disabled={!usable || !discoverySourceId || !query.trim() || Boolean(busy)} onClick={() => discover()}><Search size={14} />{t("搜索来源候选", "Search source candidates")}</button>
      {discovery && <div className="atlas-sources-result"><strong>{discovery.query}</strong><p>{discovery.page.observedAt} · {t("总匹配", "Total matches")}: {discovery.page.totalAvailable ?? "—"} · {discovery.page.partial ? t("部分结果", "Partial results") : t("当前页", "Current page")}</p>
        <ul>{discovery.page.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        <label>{t("抽样文件 URL · 可选，每次最多一项", "Sample file URL · optional, one per inspection")}<input type="url" value={sampleUrl} disabled={Boolean(busy)} onChange={(event) => setSampleUrl(event.target.value)} placeholder="https://raw.githubusercontent.com/owner/repository/branch/jobs.json" /></label>
        <ol className="atlas-source-candidates">{discovery.page.candidates.map((candidate) => <li key={candidate.candidateId}><strong>{candidate.repository?.fullName ?? candidate.homeUrl}</strong><span className="atlas-sources-badge">{t("待审核候选", "Candidate · needs review")}</span>
          <a href={candidate.homeUrl} target="_blank" rel="noreferrer">{candidate.homeUrl}</a><p>{candidate.repository?.description}</p><span>{t("仓库许可", "Repository license")}: {candidate.repository?.licenseSpdx ?? t("未知 · 待核实", "Unknown · verify")}</span>
          <ul>{candidate.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          <button type="button" disabled={Boolean(busy)} onClick={() => void operation(t("有限检查候选", "Inspect candidate"), async (signal) => {
            const value = await client.inspect(discovery.sourceId, { candidate, maxRecords: 30, ...(sampleUrl.trim() ? { sampleUrls: [sampleUrl.trim()] } : {}) }, { signal });
            signal.throwIfAborted(); setInspection({ candidate, value }); setProposal(undefined);
          })}>{t("有限检查 · 最多 3 文件 / 每份 30 条", "Inspect · up to 3 files / 30 records each")}</button></li>)}</ol>
        {discovery.page.nextCursor && <button type="button" disabled={Boolean(busy)} onClick={() => discover(discovery.page.nextCursor)}>{t("下一页候选", "Next candidate page")}</button>}
      </div>}
      {inspection && <div className="atlas-sources-result"><strong>{t("候选结构检查", "Candidate inspection")}: {inspection.candidate.repository?.fullName ?? inspection.candidate.homeUrl}</strong>
        <ul>{inspection.value.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        {inspection.value.samples.map((sample, index) => <article key={index}><a href={sample.url} target="_blank" rel="noreferrer">{sample.url}</a><p>{sample.format} · {sample.sampledRecords} {t("条抽样", "sample records")} · {sample.truncated ? t("已截断", "truncated") : t("本次样本", "sample")}</p>
          <p>{t("已识别字段", "Detected fields")}: {sample.fields.map((field) => field.path).join(", ") || "—"}</p><ul>{sample.warnings.map((warning, item) => <li key={item}>{warning}</li>)}</ul>
          <button type="button" disabled={Boolean(busy)} onClick={() => void operation(t("生成禁用提案", "Propose disabled source"), async (signal) => {
            const next = await client.propose({ candidate: inspection.candidate, sample, name: inspection.candidate.repository?.fullName ?? "Reviewed source candidate", maxRecords: 100 }, { signal });
            if (next.source.enabled || next.source.status !== "needs-review" || next.candidateId !== inspection.candidate.candidateId) throw new AtlasSourceServiceError("invalid-response", t("服务返回的提案未保持禁用待审核状态。", "The service proposal is not disabled and awaiting review."));
            signal.throwIfAborted(); setProposal(next); editJson(JSON.stringify(next.source, null, 2));
          })}>{t("生成禁用提案 · 不注册", "Propose disabled source · no registration")}</button>
        </article>)}
      </div>}
      {proposal && <div className="atlas-sources-result"><strong>{t("禁用提案已放入 JSON 编辑框", "Disabled proposal placed in JSON editor")}</strong><ul>{proposal.reviewRequired.map((item, index) => <li key={index}>{item}</li>)}</ul>
        <p>{t("展开“来源 JSON 配置”检查并显式保存。当前没有注册，也没有启用。", "Open Source JSON configuration to check and explicitly save it. Nothing has been registered or enabled.")}</p></div>}
    </details></>}
  </section>;
}
