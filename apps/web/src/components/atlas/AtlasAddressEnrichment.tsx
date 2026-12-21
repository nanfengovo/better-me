/** @jsxRuntime automatic */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, FileSearch, Loader2, MapPin, Search, X } from "lucide-react";
import type { AddressEnrichmentPlan, AddressEnrichmentPlanItem, AtlasDataset, JobLocation, OfficeAddressCandidatesResult } from "@better-me/opportunities";
import { PlatformDetailLocationsSchema, reviewedCardIdentity, type ImportDetailLocationsInput, type PlatformDetailLocations,
  type CompanyCareerDiscoveryResult, type SourceFieldEvidence, type SourceRecordLocation } from "@better-me/source-adapters/browser-contracts";
import { extractJdLink } from "../../lib/jd-import";
import {
  buildReverseLookupInputWithEvidence,
  confirmReversedOfficeCandidate,
  requestReverseOfficeLookupBatch,
  reverseOfficeAreaConflict,
  type ReverseOfficeCandidate,
  type ReverseOfficeLookupResult,
} from "./reverse-office-lookup";
import { AtlasSourceServiceError, createAtlasSourceClient } from "./service-client";
import { safeUrlHostname } from "./safe-url";
import { needsOfficeLookup, type OfficeScope } from "./office-scope";
import "./AtlasAddressEnrichment.css";
import "./AtlasReverseOfficePanel.css";

const OfficeConfirmation = lazy(() => import("./AtlasOfficeAddressConfirmation").then(module => ({ default: module.AtlasOfficeAddressConfirmation })));

export type AtlasAddressEnrichmentProps = {
  endpoint: string; token: string; data: AtlasDataset; jobIds: string[];
  /** Optional expanded queue of unlocated job IDs (up to 200) for continuous chunked reverse lookup. */
  batchJobIds?: string[];
  officeScope?: OfficeScope;
  onSnapshot(snapshot: AtlasDataset): void; onClose(): void;
  onOfficeSnapshot?(snapshot: AtlasDataset, location: JobLocation, jobId: string): void;
  onReviewJob(jobId: string): void; onReviewOffice(jobId: string, locationId: string): void;
};
type Capture = { jobId: string; listingId: string; value: PlatformDetailLocations };
type OfficialEvidence = { listingId: string; url: string; observedAt: string; locations: SourceRecordLocation[]; evidence: SourceFieldEvidence[] };
type Row = { item: AddressEnrichmentPlanItem; status: "waiting" | "reading" | "done" | "skipped" | "error" | "cancelled";
  messages: string[]; captures: Capture[]; addresses: OfficeAddressCandidatesResult[]; company?: CompanyCareerDiscoveryResult;
  official?: OfficialEvidence[]; savedCaptureKeys?: string[]; savedLocationIds?: string[] };
type Checkpoint = { rows: Row[]; capture: Capture; request: { input: ImportDetailLocationsInput; key: string };
  locationIds: string[]; receipt?: { revision: number } };
// Uncertain writes remain recoverable for the exact connection and result scope in this page.
// Credentials, source addresses and command bodies are never written to browser storage.
const recovery = new Map<string, Checkpoint>();
const TERMINAL = new Set(["stale-version", "invalid-input", "source-changed", "idempotency-conflict", "not-authorized", "not-found"]);
const keyFor = (value: Capture) => `${value.jobId}:${value.listingId}`;
const rowStatus = { waiting: "等待", reading: "正在读取", done: "已读取", skipped: "已跳过", error: "部分失败", cancelled: "已取消" };

export function AtlasAddressEnrichment(props: AtlasAddressEnrichmentProps) {
  const jobIds = [...new Set(props.jobIds)].slice(0, 50);
  const batchJobIds = [...new Set([...jobIds, ...(props.batchJobIds ?? props.jobIds)])].slice(0, 200);
  const scope = JSON.stringify([props.endpoint, props.token, [...jobIds].sort(), props.officeScope]);
  return <EnrichmentSession key={JSON.stringify([scope, [...batchJobIds].sort()])} {...props} jobIds={jobIds} batchJobIds={batchJobIds} scope={scope} loadedJobs={new Set(props.jobIds).size} />;
}

function EnrichmentSession({ endpoint, token, data, jobIds, batchJobIds, officeScope, scope, loadedJobs, onSnapshot, onClose, onOfficeSnapshot, onReviewJob, onReviewOffice }: AtlasAddressEnrichmentProps & { batchJobIds: string[]; scope: string; loadedJobs: number }) {
  const client = useMemo(() => createAtlasSourceClient(endpoint, token), [endpoint, token]);
  const selectedLocations = useMemo(() => officeScope &&
    new Map(officeScope.map(row => [row.jobId, new Set(row.locationIds)])), [officeScope]);
  const [restored] = useState(() => recovery.get(scope));
  const [rows, setRows] = useState<Row[]>(restored?.rows ?? []);
  const [plan, setPlan] = useState<AddressEnrichmentPlan>();
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState<Checkpoint | undefined>(restored);
  const [busy, setBusy] = useState<"read" | "write" | undefined>();
  const [officeReview, setOfficeReview] = useState<{ jobId: string; locationId: string; snapshot: AtlasDataset }>();
  const [stale, setStale] = useState(false), [error, setError] = useState("");
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseSaving, setReverseSaving] = useState(false);
  const [reverseResults, setReverseResults] = useState<Array<{
    rowKey: string;
    jobId: string;
    title: string;
    companyName: string;
    locationId: string;
    locationRaw: string;
    location: JobLocation;
    result: ReverseOfficeLookupResult;
    chosenCandidateId: string;
    confirmed?: boolean;
  }>>([]);
  const [reverseSelected, setReverseSelected] = useState<string[]>([]);
  const [onlyHigh, setOnlyHigh] = useState(false);
  const [reverseMessage, setReverseMessage] = useState("");
  const [reverseAmapNotice, setReverseAmapNotice] = useState("");
  const [reverseProgress, setReverseProgress] = useState<{ scanned: number; total: number; resolved: number } | null>(null);
  const hasQueried = useRef(false);
  const reverseRevision = useRef<number | undefined>(undefined);
  const reverseAbortRef = useRef<AbortController | null>(null);
  const rowsRef = useRef(rows); rowsRef.current = rows;
  const active = useRef<{ controller: AbortController; kind: "read" | "write" } | undefined>(undefined);
  const closed = useRef(false), knownRevision = useRef(data.revision);
  const latest = useRef({ revision: data.revision, onSnapshot, onClose, onOfficeSnapshot });
  latest.current.onSnapshot = onSnapshot; latest.current.onClose = onClose; latest.current.onOfficeSnapshot = onOfficeSnapshot;
  const officeRef = useRef(officeReview); officeRef.current = officeReview;
  const snapshotRef = useRef(data);
  function resetReverse() {
    reverseAbortRef.current?.abort();
    reverseAbortRef.current = null;
    reverseRevision.current = undefined;
    setReverseSelected([]);
    setReverseResults([]);
    setReverseMessage("");
    setReverseAmapNotice("");
    setReverseProgress(null);
    setOnlyHigh(false);
    setReverseBusy(false);
    setReverseSaving(false);
  }
  function close() {
    closed.current = true;
    active.current?.controller.abort();
    reverseAbortRef.current?.abort();
    latest.current.onClose();
  }
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      active.current?.controller.abort();
      active.current = undefined;
      reverseAbortRef.current?.abort();
      reverseAbortRef.current = null;
    };
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || closed.current) return;
      event.preventDefault();
      if (officeRef.current) { officeRef.current = undefined; setOfficeReview(undefined); return; }
      close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  useEffect(() => {
    latest.current.revision = data.revision;
    if (reverseRevision.current !== undefined && data.revision !== reverseRevision.current) {
      resetReverse();
      setReverseMessage("岗位索引已更新，已清除旧版候选及核对选择，请重新反查。");
    }
    if (data.revision >= snapshotRef.current.revision || data.revision !== knownRevision.current) snapshotRef.current = data;
    if (data.revision === knownRevision.current) return;
    active.current?.controller.abort(); setStale(true); setSelected([]);
    setOfficeReview(undefined);
    setError("索引版本已改变，已停止旧版读取。请重新读取本批岗位；待确认写入仍可核对原回执。");
  }, [data]);
  const alive = (signal: AbortSignal) => { signal.throwIfAborted(); if (closed.current || active.current?.controller.signal !== signal) throw new Error("本批岗位核对已关闭。"); };
  function update(jobId: string, change: (row: Row) => Row) {
    const next = rowsRef.current.map(row => row.item.jobId === jobId ? change(row) : row);
    rowsRef.current = next; setRows(next);
  }
  async function run(kind: "read" | "write", work: (signal: AbortSignal) => Promise<void>) {
    if (active.current || reverseAbortRef.current || closed.current) return;
    resetReverse();
    const controller = new AbortController(); active.current = { controller, kind }; setBusy(kind); setError("");
    const timer = setTimeout(() => controller.abort(), kind === "read" ? 120_000 : 90_000);
    try { await work(controller.signal); }
    catch (problem) { if (!closed.current) setError(controller.signal.aborted ? "已停止本轮等待，已完成的结果保留；已提交的保存请使用原请求核对回执。" : problem instanceof Error ? problem.message : "本轮读取未完成。"); }
    finally {
      clearTimeout(timer);
      if (active.current?.controller === controller) active.current = undefined;
      if (!closed.current) {
        setBusy(undefined);
        const next = rowsRef.current.map(row => ["reading", "waiting"].includes(row.status) ? { ...row, status: "cancelled" as const } : row);
        rowsRef.current = next; setRows(next);
      }
    }
  }
  function read() { return run("read", async signal => {
    if (pending || !jobIds.length) return;
    const revision = latest.current.revision; knownRevision.current = revision; setStale(false); setSelected([]);
    const nextPlan = await client.planAddressEnrichment({ jobIds, expectedRevision: revision }, { signal }); alive(signal);
    if (nextPlan.snapshotRevision !== latest.current.revision) throw new Error("计划版本已过期，请重新读取。");
    if (selectedLocations) for (const item of nextPlan.items) {
      const allowed = selectedLocations.get(item.jobId);
      const ownsSelection = (target: { listingId: string }) => {
        const listing = snapshotRef.current.listings.find(l => l.id === target.listingId && l.canonicalJobId === item.jobId);
        // Detail imports operate on a whole posting. Never import an unselected sibling place.
        const ids = listing?.locationIds ?? snapshotRef.current.jobs.find(j => j.id === item.jobId)?.locationIds;
        return !!listing && !!ids?.length && ids.every(id => allowed?.has(id));
      };
      item.sourceStreetTargets = item.sourceStreetTargets.filter(t => allowed?.has(t.locationId));
      item.currentOffice = item.currentOffice.filter(t => allowed?.has(t.id));
      item.pendingLocationIds = item.pendingLocationIds.filter(id => allowed?.has(id));
      item.exactPlatformTargets = item.exactPlatformTargets.filter(ownsSelection);
      item.ownedOfficialTargets = item.ownedOfficialTargets.filter(ownsSelection);
      if (!item.pendingLocationIds.length && item.status !== "remote-only") item.status = "office-ready";
    }
    setPlan(nextPlan);
    const nextRows: Row[] = nextPlan.items.map(item => ({ item, status: "waiting", messages: [], captures: [], addresses: [] }));
    rowsRef.current = nextRows; setRows(nextRows);
    const companies = new Map<string, Promise<CompanyCareerDiscoveryResult>>();
    let cursor = 0;
    async function readRow(item: AddressEnrichmentPlanItem) {
      alive(signal); update(item.jobId, row => ({ ...row, status: "reading" }));
      if (item.status === "office-ready" || item.status === "remote-only") {
        update(item.jobId, row => ({ ...row, status: "skipped", messages: [item.status === "remote-only" ? "远程资格不作为办公地点。" : "已有有效办公位置，本轮不重复外读。"] })); return;
      }
      const captures: Capture[] = [], addresses: OfficeAddressCandidatesResult[] = [], official: OfficialEvidence[] = [], messages: string[] = [];
      let company: CompanyCareerDiscoveryResult | undefined, failures = 0;
      for (const target of item.sourceStreetTargets.slice(0, 2)) {
        alive(signal);
        try {
          const source = target.sourceLocation;
          const result = await client.officeAddressCandidates({ jobId: item.jobId, locationId: target.locationId, expectedRevision: revision,
            query: source.streetAddress!, ...(source.city ? { locality: source.city } : {}), ...(source.postalCode ? { postalCode: source.postalCode } : {}) }, { signal });
          alive(signal); addresses.push(result);
          messages.push(result.candidates.length ? `找到 ${result.candidates.length} 个地址候选，需本人核对。` : result.configured ? "地址来源未找到匹配，保留原精度。" : "地址查询服务未配置，可继续人工核对。");
        } catch (problem) { alive(signal); failures++; messages.push(problem instanceof Error ? problem.message : "街址候选读取失败。"); }
      }
      for (const target of item.exactPlatformTargets.slice(0, 2)) {
        alive(signal);
        try {
          const result = await extractJdLink(target.url, signal); alive(signal);
          const parsed = PlatformDetailLocationsSchema.safeParse(result.detailLocations);
          const expected = reviewedCardIdentity(target.url, target.provider), actual = parsed.success && reviewedCardIdentity(parsed.data.url, target.provider);
          if (result.provenance.edited || !parsed.success || parsed.data.workMode === "remote" || parsed.data.provider !== target.provider
            || !expected || !actual || expected.id !== actual.id || !parsed.data.locations.some(location => location.streetAddress)) {
            messages.push(`${target.label} 未披露可用的同岗位街道地址，可逐岗打开原文核对。`); continue;
          }
          captures.push({ jobId: item.jobId, listingId: target.listingId, value: parsed.data });
          messages.push(`${target.label} 已读取地址证据，等待本人选择保存；尚未生成坐标。`);
        } catch (problem) { alive(signal); failures++; messages.push(problem instanceof Error ? problem.message : "原岗位详情读取失败。"); }
      }
      if (!item.sourceStreetTargets.length && !captures.length) for (const target of item.ownedOfficialTargets.slice(0, 2)) {
        alive(signal);
        const listing = snapshotRef.current.listings.find(entry => entry.id === target.listingId && entry.canonicalJobId === item.jobId
          && entry.sourceId === target.sourceId && entry.canonicalUrl === target.url);
        if (!listing?.sourceRecordId) { messages.push("官网来源缺少同岗位原始编号，未将同名岗位地址合入。"); continue; }
        try {
          const result = await client.preview(target.sourceId, { scope: { roles: item.title.length <= 300 ? [item.title] : [],
            regions: [], companyNames: item.companyName.length <= 300 ? [item.companyName] : [] }, maxRecords: 50 }, { signal }); alive(signal);
          const matches = result.page.records.filter(record => record.entityType === "job-posting" && record.sourceRecordId === listing.sourceRecordId);
          if (matches.length !== 1 || matches[0]!.workMode === "remote" || matches[0]!.url !== listing.canonicalUrl) {
            messages.push("本次官网读取未返回唯一同编号、同链接的非远程岗位，保留原精度。"); continue;
          }
          const record = matches[0]!, locations = record.locations.filter(location => location.streetAddress);
          if (locations.length) {
            official.push({ listingId: listing.id, url: record.url!, observedAt: result.page.observedAt, locations, evidence: record.evidence });
            messages.push("官网返回同岗位街址线索，需打开原文核对；未保存或生成办公坐标。");
          } else messages.push("官网同岗位尚未披露街道地址，保留原精度。");
          messages.push(...result.page.warnings.slice(0, 3));
        } catch (problem) { alive(signal); failures++; messages.push(problem instanceof Error ? problem.message : "原官网岗位读取失败。"); }
      }
      if (!item.sourceStreetTargets.length && !captures.length && !official.length) {
        alive(signal);
        const companyKey = item.companyName.normalize("NFKC").trim().toLocaleLowerCase();
        let request = companies.get(companyKey);
        if (!request && item.companyName.length <= 240) { request = client.discoverCompany(undefined, { companyName: item.companyName, limit: 5, maxPages: 2 }, { signal }); companies.set(companyKey, request); }
        try {
          if (request) { company = await request; alive(signal); messages.push("企业招聘入口仅作为待核实线索，不能作为当前岗位办公地址。"); }
          else messages.push("企业名称超过入口工具的查询长度，请逐岗核对原文。");
        }
        catch (problem) { alive(signal); failures++; messages.push(problem instanceof Error ? problem.message : "企业招聘入口查询失败。"); }
      }
      if (item.sourceStreetTargets.length > 2 || item.exactPlatformTargets.length > 2) messages.push("本轮每岗最多读取 2 个街址和 2 个平台详情，其余可逐岗核对。");
      if (item.ownedOfficialTargets.length > 2) messages.push("本轮每岗最多读取 2 个官网来源，其余可逐岗核对。");
      update(item.jobId, row => ({ ...row, status: failures ? "error" : "done", captures, addresses, official, company, messages }));
    }
    await Promise.all(Array.from({ length: Math.min(2, nextRows.length) }, async () => {
      while (cursor < nextRows.length) { alive(signal); const item = nextRows[cursor++]!.item; await readRow(item); }
    }));
  }); }
  async function publish(snapshot: AtlasDataset, minimum: number, signal: AbortSignal) {
    alive(signal);
    if (snapshot.revision < Math.max(latest.current.revision, minimum)) throw new Error("尚未读到已保存或当前索引版本，请重新核对回执。");
    knownRevision.current = snapshot.revision; latest.current.revision = snapshot.revision; snapshotRef.current = snapshot; latest.current.onSnapshot(snapshot);
  }
  async function executeCheckpoint(checkpoint: Checkpoint, signal: AbortSignal) {
    let current = checkpoint;
    if (!current.receipt) {
      let receipt;
      try { receipt = await client.importDetailLocations(current.request.input, { signal, idempotencyKey: current.request.key }); }
      catch (problem) {
        if (problem instanceof AtlasSourceServiceError && TERMINAL.has(problem.code)) {
          recovery.delete(scope);
          if (!closed.current) { setPending(undefined); setSelected([]); setStale(true); }
        }
        throw problem;
      }
      current = { ...current, receipt: { revision: receipt.revision } };
      recovery.set(scope, current); if (!closed.current) setPending(current);
    }
    alive(signal);
    const snapshot = await client.browseSnapshot({ signal }); await publish(snapshot, current.receipt!.revision, signal); alive(signal);
    const listing = snapshot.listings.find(entry => entry.id === current.capture.listingId && entry.canonicalJobId === current.capture.jobId);
    const ids = (listing?.locationIds ?? []).filter(id => current.locationIds.includes(id));
    update(current.capture.jobId, row => ({ ...row,
      savedCaptureKeys: [...new Set([...(row.savedCaptureKeys ?? []), keyFor(current.capture)])],
      savedLocationIds: [...new Set([...(row.savedLocationIds ?? []), ...ids])],
      messages: [...row.messages, `来源地点已保存，索引版本 ${current.receipt!.revision}。办公位置以当前核对记录为准。`] }));
    recovery.delete(scope); setPending(undefined); setSelected(prior => prior.filter(key => key !== keyFor(current.capture)));
  }
  function save() { return run("write", async signal => {
    if (pending) { await executeCheckpoint(pending, signal); return; }
    if (stale) return;
    const captures = rowsRef.current.flatMap(row => row.captures.filter(capture => !row.savedCaptureKeys?.includes(keyFor(capture)))).filter(capture => selected.includes(keyFor(capture)));
    for (const capture of captures) {
      alive(signal);
      const snapshot = await client.browseSnapshot({ signal }); alive(signal);
      if (snapshot.revision !== knownRevision.current) {
        setStale(true); setSelected([]);
        throw new Error("索引版本已改变，原地址选择已清除；请重新读取本批岗位。");
      }
      const preview = await client.previewDetailLocations({ jobId: capture.jobId, listingId: capture.listingId, capture: capture.value, expectedRevision: snapshot.revision }, { signal }); alive(signal);
      const checkpoint: Checkpoint = { rows: rowsRef.current, capture, locationIds: preview.newLocations.map(location => location.id), request: { input: { jobId: capture.jobId, listingId: capture.listingId, capture: capture.value,
        expectedRevision: preview.expectedRevision, previewFingerprint: preview.previewFingerprint, reviewed: true }, key: `address-batch-${crypto.randomUUID()}` } };
      recovery.set(scope, checkpoint); setPending(checkpoint);
      await executeCheckpoint(checkpoint, signal);
    }
  }); }
  async function runReverseLookupBatch(useExpandedScope = false) {
    if (reverseAbortRef.current || active.current || closed.current || pending || !jobIds.length) return;
    resetReverse();
    const controller = new AbortController();
    reverseAbortRef.current = controller;
    reverseRevision.current = snapshotRef.current.revision;
    setReverseBusy(true);
    setSelected([]);
    setError("");
    const scopeIds = useExpandedScope ? batchJobIds : jobIds;
    const forceRefresh = hasQueried.current;
    hasQueried.current = true;
    const CHUNK_SIZE = 20;
    try {
      const snapshot = snapshotRef.current;
      const targets: Array<{
        rowKey: string;
        jobId: string;
        title: string;
        companyName: string;
        locationId: string;
        locationRaw: string;
        job: AtlasDataset["jobs"][number];
        location: JobLocation;
      }> = [];
      const locationsById = new Map(snapshot.locations.map((loc) => [loc.id, loc]));
      const jobsById = new Map(snapshot.jobs.map((job) => [job.id, job]));
      const companiesById = new Map(snapshot.companies.map((company) => [company.id, company]));
      for (const jobId of scopeIds) {
        if (targets.length >= 200) break;
        const job = jobsById.get(jobId);
        if (!job || job.workMode === "remote") continue;
        const companyName = companiesById.get(job.companyId)?.names[0]?.trim() ?? "";
        if (!companyName) continue;
        const locations = job.locationIds
          .filter(id => !selectedLocations || selectedLocations.get(job.id)?.has(id))
          .map((id) => locationsById.get(id))
          .filter((loc): loc is JobLocation => Boolean(loc && loc.kind !== "remote-region"));
        const unlocatedList = locations.filter(needsOfficeLookup);
        for (const unlocated of unlocatedList) {
          if (targets.length >= 200) break;
          targets.push({
            rowKey: JSON.stringify([job.id, unlocated.id]),
            jobId: job.id,
            title: job.title.value,
            companyName,
            locationId: unlocated.id,
            locationRaw: unlocated.raw,
            job,
            location: unlocated,
          });
        }
      }
      if (!targets.length) {
        setReverseResults([]);
        setReverseMessage("当前范围内没有待反查办公地址的现场岗位（已定位或远程岗位已自动跳过）。");
        return;
      }

      const accumulated: typeof reverseResults = [];
      let totalResolved = 0;
      let totalLeadOnly = 0;
      let failed = 0;
      let sawAmapInvalid = false;
      setReverseProgress({ scanned: 0, total: targets.length, resolved: 0 });

      // Keep one location per job per chunk, including when a batch is retried.
      for (let end = 0; end < targets.length;) {
        controller.signal.throwIfAborted();
        const start = end;
        const ids = new Set<string>();
        while (end < targets.length && ids.size < CHUNK_SIZE && !ids.has(targets[end]!.jobId)) {
          ids.add(targets[end++]!.jobId);
        }
        const slice = targets.slice(start, end);
        const prepared: Array<{
          target: (typeof targets)[number];
          payload: NonNullable<Awaited<ReturnType<typeof buildReverseLookupInputWithEvidence>>>;
        }> = [];
        for (const target of slice) {
          controller.signal.throwIfAborted();
          const payload = await buildReverseLookupInputWithEvidence(target.job, snapshot, target.location, {
            signal: controller.signal,
          });
          controller.signal.throwIfAborted();
          if (payload) prepared.push({ target, payload });
        }
        if (!prepared.length) {
          setReverseProgress({
            scanned: end,
            total: targets.length,
            resolved: totalResolved,
          });
          continue;
        }

        const batch = await requestReverseOfficeLookupBatch(
          prepared.map((entry) => entry.payload),
          { forceRefresh, signal: controller.signal },
        );
        controller.signal.throwIfAborted();
        if (closed.current || reverseAbortRef.current !== controller) return;
        if (batch.amapInvalid && !sawAmapInvalid) {
          sawAmapInvalid = true;
          setReverseAmapNotice("本地高德 API Key 校验失败（10001），已尝试其他可用地图来源；如需更高国内命中率，可在单岗反查面板更新有效高德 Web 服务 Key。");
        }

        for (let index = 0; index < prepared.length; index++) {
          const entry = prepared[index]!.target;
          const result = batch.results[index]!;
          const topCandidate = result.candidates[0];

          if (result.steps.some(step => step.status === "error")) failed++;
          if (result.candidates.length > 0) totalResolved++;
          else if (result.addressLeads.length > 0) totalLeadOnly++;

          accumulated.push({
            rowKey: entry.rowKey,
            jobId: entry.jobId,
            title: entry.title,
            companyName: entry.companyName,
            locationId: entry.locationId,
            locationRaw: entry.locationRaw,
            location: entry.location,
            result,
            chosenCandidateId: topCandidate?.id ?? "",
          });
        }

        if (closed.current || reverseAbortRef.current !== controller) return;
        setReverseResults([...accumulated]);
        setReverseProgress({
          scanned: end,
          total: targets.length,
          resolved: totalResolved,
        });
      }

      setReverseMessage(
        `${failed ? `反查结束，查询失败 ${failed} 处` : "反查完成"}，共查询 ${accumulated.length} 处，${totalResolved} 处有候选${totalLeadOnly ? `，${totalLeadOnly} 处仅有街址线索` : ""}。候选均未保存，请逐条核对。`,
      );
    } catch (problem) {
      if (closed.current || reverseAbortRef.current !== controller) return;
      if (controller.signal.aborted) setReverseMessage("已停止反查，已返回的候选可继续核对。");
      else setError(problem instanceof Error ? problem.message : "批量反查办公地址失败。");
    } finally {
      if (reverseAbortRef.current === controller) {
        reverseAbortRef.current = null;
        if (!closed.current) setReverseBusy(false);
      }
    }
  }

  const reverseLocked = reverseSaving || reverseBusy || !!busy || !!pending;
  const visibleResults = onlyHigh ? reverseResults.filter(entry => entry.result.candidates.some(
    candidate => candidate.id === entry.chosenCandidateId && candidate.confidence === "high",
  )) : reverseResults;

  async function confirmSelectedReverseOffices(singleRowKey?: string) {
    if (reverseLocked || closed.current || reverseAbortRef.current || active.current
      || reverseRevision.current !== snapshotRef.current.revision) return;
    const rowsToSave = visibleResults.filter(
      (entry) => !entry.confirmed && (!singleRowKey || singleRowKey === entry.rowKey)
        && reverseSelected.includes(entry.rowKey) && entry.chosenCandidateId,
    );
    if (!rowsToSave.length) return;
    setReverseMessage("");
    const controller = new AbortController();
    reverseAbortRef.current = controller;
    setReverseSaving(true);
    setError("");
    let savedCount = 0;
    let lastConfirmed: { snapshot: AtlasDataset; location: JobLocation; jobId: string } | undefined;
    try {
      for (const entry of rowsToSave) {
        controller.signal.throwIfAborted();
        const candidate: ReverseOfficeCandidate | undefined = entry.result.candidates.find(
          (cand) => cand.id === entry.chosenCandidateId,
        );
        if (!candidate) continue;
        const confirmed = await confirmReversedOfficeCandidate({
          endpoint,
          token,
          jobId: entry.jobId,
          locationId: entry.locationId,
          candidate,
          expectedRevision: snapshotRef.current.revision,
          signal: controller.signal,
        });
        if (closed.current || reverseAbortRef.current !== controller) return;
        controller.signal.throwIfAborted();
        setStale(true);
        setSelected([]);
        reverseRevision.current = confirmed.snapshot.revision;
        knownRevision.current = confirmed.snapshot.revision;
        latest.current.revision = confirmed.snapshot.revision;
        snapshotRef.current = confirmed.snapshot;
        latest.current.onSnapshot(confirmed.snapshot);
        lastConfirmed = { snapshot: confirmed.snapshot, location: confirmed.location, jobId: entry.jobId };
        savedCount++;
        setReverseResults((prev) =>
          prev.map((row) => (row.rowKey === entry.rowKey ? { ...row, confirmed: true } : row)),
        );
        setReverseSelected((prev) => prev.filter((key) => key !== entry.rowKey));
      }
    } catch (problem) {
      if (!closed.current && !controller.signal.aborted && reverseAbortRef.current === controller) {
        setReverseSelected([]);
        setReverseResults(prev => prev.filter(row => row.confirmed));
        setError(`${problem instanceof Error ? problem.message : "保存未完成。"} 已停止后续写入，请刷新核实地区与地址的保存状态，再重新反查。`);
      }
    } finally {
      if (reverseAbortRef.current === controller) {
        reverseAbortRef.current = null;
        if (!closed.current) {
          setReverseSaving(false);
          if (lastConfirmed) {
            setReverseMessage(`本次已保存 ${savedCount} 处办公地址，索引版本 ${lastConfirmed.snapshot.revision}。仍待来源核实。`);
            latest.current.onOfficeSnapshot?.(lastConfirmed.snapshot, lastConfirmed.location, lastConfirmed.jobId);
          }
        }
      }
    }
  }

  function reviewOffice(jobId: string, locationId: string) {
    if (reverseLocked || stale) return;
    resetReverse();
    const snapshot = snapshotRef.current;
    if (snapshot.jobs.some(job => job.id === jobId && job.locationIds.includes(locationId)) && snapshot.locations.some(location => location.id === locationId)) {
      setOfficeReview({ jobId, locationId, snapshot });
    } else onReviewOffice(jobId, locationId);
  }
  const officeLocation = officeReview?.snapshot.locations.find(location => location.id === officeReview.locationId);
  if (officeReview && officeLocation) return <section className="atlas-address-enrichment atlas-enrichment-office" aria-label="批量核对岗位办公地点">
    <button type="button" onClick={() => setOfficeReview(undefined)}>返回批量结果</button>
    <Suspense fallback={<p role="status"><Loader2 size={14} className="animate-spin" />正在打开办公地址核对</p>}><OfficeConfirmation
      endpoint={endpoint} token={token} jobId={officeReview.jobId} location={officeLocation} revision={officeReview.snapshot.revision}
      onClose={() => setOfficeReview(undefined)} onSnapshot={snapshot => {
        if (closed.current || snapshot.revision < Math.max(latest.current.revision, officeReview.snapshot.revision)) return;
        const location = snapshot.locations.find(value => value.id === officeReview.locationId);
        const original = officeReview.snapshot.locations.find(value => value.id === officeReview.locationId);
        const savedOffice = snapshot.revision > officeReview.snapshot.revision && location?.kind === "office" && !!location.coordinates
          && ["address", "manual"].includes(location.precision) && location.evidence.length > 0
          && location.officeResolution?.method === "manual-user-confirmation" && location.officeResolution.originalLocationId === location.id
          && location.officeResolution.decisionId !== original?.officeResolution?.decisionId
          && snapshot.jobs.some(job => job.id === officeReview.jobId && job.locationIds.includes(location.id));
        knownRevision.current = snapshot.revision; latest.current.revision = snapshot.revision; snapshotRef.current = snapshot;
        setStale(true); setSelected([]); setOfficeReview(prior => prior ? { ...prior, snapshot } : undefined);
        latest.current.onSnapshot(snapshot);
        if (savedOffice && !closed.current) latest.current.onOfficeSnapshot?.(snapshot, location, officeReview.jobId);
      }} /></Suspense>
  </section>;
  const completed = rows.filter(row => !["waiting", "reading"].includes(row.status)).length;
  return <section className="atlas-address-enrichment" aria-label="批量核对岗位办公地点" aria-busy={!!busy || reverseBusy || reverseSaving}>
    <header><div><span>OFFICE ADDRESS REVIEW</span><h2>补全岗位办公地点</h2></div><button type="button" aria-label="关闭批量地址核对" onClick={close}><X size={17} /></button></header>
    <p>当前已加载 {loadedJobs} 岗，常规读取与反查选择前 {jobIds.length} 岗，单批最多 50 岗。{batchJobIds.length > jobIds.length && <>连续分批将扩大至 {batchJobIds.length} 岗。</>}反查每批最多 20 处，共查前 200 处符合条件的地点。</p>
    <p>读取时会将来源地址发给已配置的地址服务。反查会联网搜索公开岗位、企业和地图。候选须逐条核对，不会自动保存。</p>
    <details><summary>查看查询范围与发送字段</summary>
      <p>读取时发送来源披露的街道、城市和邮编，并读取同岗位公开详情。缺少街址时会按标题和企业名称查找官网及招聘入口。每次最多并行读取两个岗位。</p>
      <p>反查将岗位和企业标识、标题、企业名、原地点、公开链接、岗位描述节选及本机同企业办公地址发给本机服务。服务可读取岗位页，并用企业、地区和地址等信息查询公开搜索及地图服务。</p>
    </details>
    <div className="atlas-enrichment-actions">
      <button type="button" disabled={reverseLocked || !jobIds.length} onClick={() => void read()}><FileSearch size={15} />读取所选岗位的办公地点</button>
      <button type="button" disabled={reverseLocked || !jobIds.length} onClick={() => void runReverseLookupBatch()}>{reverseBusy ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}按岗位反查办公地址</button>
      {batchJobIds.length > jobIds.length && <button type="button" disabled={reverseLocked} onClick={() => void runReverseLookupBatch(true)}><Search size={15} />连续分批反查（{batchJobIds.length} 岗）</button>}
      {busy && <button type="button" onClick={() => active.current?.controller.abort()}>{busy === "read" ? "取消本轮读取" : "停止等待保存"}</button>}
      {reverseBusy && <button type="button" onClick={() => reverseAbortRef.current?.abort()}>取消反查</button>}
    </div>
    {reverseProgress && (
      <div className="atlas-reverse-progress" role="status">
        <progress aria-label="分批反查办公地址进度" value={reverseProgress.scanned} max={Math.max(1, reverseProgress.total)} />
        <small>已扫描 {reverseProgress.scanned} / {reverseProgress.total} 处 · 有候选 {reverseProgress.resolved} 处</small>
      </div>
    )}
    {reverseAmapNotice && <p className="atlas-enrichment-warning" role="status">{reverseAmapNotice}</p>}
    {reverseMessage && <p role="status">{reverseMessage}</p>}
    {reverseResults.length > 0 && (
      <div className="atlas-reverse-batch-section" aria-label="批量办公地址反查结果">
        <div className="atlas-reverse-batch-summary">
          <span>已逐条核对 {reverseSelected.length} 处</span>
          <div>
            <button type="button" disabled={reverseLocked} aria-pressed={onlyHigh} onClick={() => {
              setOnlyHigh(!onlyHigh);
              setReverseSelected([]);
            }}>{onlyHigh ? "查看全部候选" : "只看高置信"}</button>
            {!!reverseSelected.length && <button type="button" disabled={reverseLocked} onClick={() => setReverseSelected([])}>清空勾选</button>}
            <button type="button" className="atlas-reverse-confirm-btn" disabled={reverseLocked || reverseSelected.length === 0}
              onClick={() => void confirmSelectedReverseOffices()}>
              {reverseSaving ? <Loader2 size={13} className="animate-spin" /> : <MapPin size={13} />}
              保存已核对的办公地址
            </button>
          </div>
        </div>
        <small>高置信仅表示匹配程度。请核对岗位原文及候选出处，地点类型未明确时，保存会先确认现场办公和地区。已有地区需单独核对。</small>
        {!visibleResults.length && <p>当前没有高置信候选。</p>}
        {visibleResults.map((entry) => {
          const activeCandidate = entry.result.candidates.find((c) => c.id === entry.chosenCandidateId) ?? entry.result.candidates[0];
          const areaConflict = activeCandidate && reverseOfficeAreaConflict(entry.location, activeCandidate);
          const errors = entry.result.steps.filter(step => step.status === "error").map(step => step.detail);
          return (
            <article key={entry.rowKey} className="atlas-reverse-batch-card">
              <div className="atlas-reverse-batch-card-head">
                <div>
                  <strong>{entry.title}</strong>
                  <small>{entry.companyName} · 原文：{entry.locationRaw}</small>
                  <details>
                    <summary>核对原岗位地点依据</summary>
                    {entry.location.evidence[0]?.quote && <blockquote className="atlas-reverse-quote">{entry.location.evidence[0]?.quote}</blockquote>}
                    <a href={entry.location.evidence[0]?.sourceUrl} target="_blank" rel="noopener noreferrer">查看地点来源<ArrowUpRight size={11} /></a>
                  </details>
                </div>
                {entry.confirmed && <span className="atlas-reverse-badge is-high">已保存 · 待核实</span>}
              </div>
              {activeCandidate ? (
                <>
                  {entry.result.candidates.length > 1 && (
                    <select
                      className="atlas-reverse-batch-select"
                      aria-label={`选择 ${entry.title}（${entry.locationRaw}）的办公地址候选`}
                      disabled={entry.confirmed || reverseLocked}
                      value={activeCandidate.id}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        setReverseSelected(prev => prev.filter(key => key !== entry.rowKey));
                        setReverseResults((prev) =>
                          prev.map((row) => (row.rowKey === entry.rowKey ? { ...row, chosenCandidateId: nextId } : row)),
                        );
                      }}
                    >
                      {entry.result.candidates.map((cand) => (
                        <option key={cand.id} value={cand.id}>
                          [{cand.tierLabel}] {cand.formattedAddress}
                        </option>
                      ))}
                    </select>
                  )}
                  <div className="atlas-reverse-candidate-badges">
                    <span className={`atlas-reverse-badge is-${activeCandidate.confidence}`}>
                      {activeCandidate.confidence === "high" ? "高置信" : activeCandidate.confidence === "medium" ? "中置信" : "参考线索"}
                    </span>
                    <span className="atlas-reverse-badge is-tier">{activeCandidate.tierLabel}</span>
                    <span className="atlas-reverse-badge is-meaning">{{ building: "楼宇坐标", entrance: "入口坐标", site: "园区／场地" }[activeCandidate.coordinateMeaning]}</span>
                  </div>
                  <span>{activeCandidate.formattedAddress}</span>
                  <div className="atlas-reverse-candidate-sub">
                    <span>WGS84 {activeCandidate.coordinates.latitude.toFixed(5)}, {activeCandidate.coordinates.longitude.toFixed(5)}</span>
                    <span>{[activeCandidate.countryCode, activeCandidate.region, activeCandidate.city, activeCandidate.district, activeCandidate.streetAddress, activeCandidate.postalCode].filter(Boolean).join(" · ")}</span>
                    <span>{[activeCandidate.attribution, ...activeCandidate.matchReasons].join(" · ")}</span>
                    <a href={activeCandidate.evidenceUrl} target="_blank" rel="noopener noreferrer">出处<ArrowUpRight size={11} /></a>
                  </div>
                  {activeCandidate.extractedQuote && <blockquote className="atlas-reverse-quote">{activeCandidate.extractedQuote}</blockquote>}
                  {areaConflict && <small className="atlas-reverse-warning">{areaConflict}</small>}
                  {!entry.confirmed && (
                    <div className="atlas-reverse-candidate-actions">
                      <label>
                        <input
                          type="checkbox"
                          disabled={reverseLocked || !!areaConflict}
                          checked={reverseSelected.includes(entry.rowKey)}
                          onChange={(event) =>
                            setReverseSelected((prev) =>
                              event.target.checked ? [...prev, entry.rowKey] : prev.filter((key) => key !== entry.rowKey),
                            )
                          }
                        />
                        我已核对该岗位在此办公
                      </label>
                      <button
                        type="button"
                        className="atlas-reverse-confirm-btn"
                        disabled={reverseLocked || !!areaConflict || !reverseSelected.includes(entry.rowKey)}
                        onClick={() => void confirmSelectedReverseOffices(entry.rowKey)}
                      >
                        <MapPin size={12} />保存此办公地址
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <small>
                  {entry.result.addressLeads[0]
                    ? `找到街址线索：${entry.result.addressLeads[0].streetAddress}（暂未匹配精确坐标）`
                    : errors.length ? "本次反查失败，请稍后重试。"
                    : entry.result.status === "remote-only" ? "远程资格范围，无固定办公地点。" : "暂无可核对的办公地址候选。"}
                </small>
              )}
              {[...new Set([...entry.result.warnings, ...errors])].map(warning => (
                <small key={warning} className="atlas-reverse-warning">{warning}</small>
              ))}
            </article>
          );
        })}
      </div>
    )}
    {!!rows.length && <progress aria-label="办公地点读取进度" value={completed} max={rows.length} />}
    {!!rows.length && <p role="status">已处理 {completed} / {rows.length} 岗{busy === "read" && <Loader2 size={14} className="animate-spin" />}{stale && " · 原计划已过期"}</p>}
    {plan?.warnings.map(warning => <p className="atlas-enrichment-warning" key={warning}>{warning}</p>)}
    <div className="atlas-enrichment-rows">{rows.map(row => <article key={row.item.jobId} data-job-id={row.item.jobId}>
      <div className="atlas-enrichment-row-heading"><strong>{row.item.title}</strong><span data-status={row.status}>{row.status === "reading" && <Loader2 size={12} className="animate-spin" />}{rowStatus[row.status]}</span></div><small>{row.item.companyName}</small>
      {row.messages.map((message, index) => <p key={index}>{message}</p>)}
      {row.item.warnings.map(warning => <p key={warning} className="atlas-enrichment-warning">{warning}</p>)}
      {row.captures.map(capture => <label className="atlas-enrichment-capture" key={capture.listingId}><input type="checkbox" disabled={reverseLocked || stale || !!row.savedCaptureKeys?.includes(keyFor(capture))} checked={selected.includes(keyFor(capture))} onChange={event => setSelected(prior => event.target.checked ? [...prior, keyFor(capture)] : prior.filter(key => key !== keyFor(capture)))} /><span>{row.savedCaptureKeys?.includes(keyFor(capture)) ? "来源地点已保存" : "我已核对该岗位及地址出处，选择保存来源地点"}<small>{capture.value.locations.map(location => location.streetAddress ?? location.raw).join(" / ")}</small><a href={capture.value.url} target="_blank" rel="noopener noreferrer">核对原岗位</a><details><summary>地址原文证据</summary>{capture.value.locations.map((location, index) => <pre key={index}>{location.evidence.quote}</pre>)}</details></span></label>)}
      {row.addresses.map(result => <div key={result.locationId} className="atlas-enrichment-candidates"><strong>办公地址候选 · 尚未采用</strong>{result.candidates.map(candidate => <p key={candidate.id}>{candidate.proposal.formattedAddress}<small>{candidate.attribution} · 待核实</small><a href={candidate.evidenceUrl} target="_blank" rel="noopener noreferrer">核对候选出处</a></p>)}{result.warnings.map(warning => <p key={warning}>{warning}</p>)}<button type="button" disabled={reverseLocked || stale} onClick={() => reviewOffice(row.item.jobId, result.locationId)}><MapPin size={13} />核对具体办公点</button></div>)}
      {(row.savedLocationIds ?? row.item.currentOffice.map(location => location.id)).map(id => <button key={id} type="button" disabled={reverseLocked || stale} onClick={() => reviewOffice(row.item.jobId, id)}><MapPin size={13} />核对具体办公点</button>)}
      {row.official?.map(result => <div key={result.listingId} className="atlas-enrichment-company"><strong>官网同岗位街址线索 · 待核对</strong>
        {result.locations.map((location, index) => <p key={index}>{location.streetAddress}<small>{[location.countryCode, location.region, location.city, location.postalCode].filter(Boolean).join(" · ")}</small></p>)}
        <small>读取时间：{result.observedAt} · 尚未保存或定位</small><a href={result.url} target="_blank" rel="noopener noreferrer">核对官网同岗位原文</a>
        {!!result.evidence.length && <details><summary>官网字段出处</summary>{result.evidence.map((evidence, index) => <p key={index}>{evidence.field} · {evidence.selector}<small>{evidence.quote}</small><a href={evidence.sourceUrl} target="_blank" rel="noopener noreferrer">查看出处</a></p>)}</details>}
      </div>)}
      {row.company && <div className="atlas-enrichment-company"><strong>企业招聘入口 · 关联待核实</strong>{[...new Set([...row.company.matchedSources.flatMap(source => source.entryUrl ? [source.entryUrl] : []), ...row.company.candidates.map(candidate => candidate.candidate.homeUrl)])].map(url => <a key={url} href={url} target="_blank" rel="noopener noreferrer">{safeUrlHostname(url, url)} · 招聘入口线索</a>)}{row.company.warnings.map(warning => <p key={warning}>{warning}</p>)}<p>此处未确认同一岗位或办公地址。</p></div>}
      {row.item.ownedOfficialTargets.map(target => <a key={target.listingId} href={target.url} target="_blank" rel="noopener noreferrer">{target.label} · 原官网岗位</a>)}
      <button type="button" disabled={!!busy || reverseBusy || reverseSaving} onClick={() => onReviewJob(row.item.jobId)}>打开原岗位继续核对</button>
    </article>)}</div>
    {(selected.length > 0 || pending) && <div className="atlas-enrichment-save"><p>{pending ? pending.receipt ? "地点已保存，需重新读取索引确认。" : "本次保存结果待确认；关闭后重新打开相同范围，可用原请求核对回执。页面刷新前请完成核对。" : `已选择 ${selected.length} 份同岗位地址证据。仅保存来源地址，不采用候选坐标或官网线索。`}</p><button type="button" disabled={!!busy || reverseBusy || reverseSaving} onClick={() => void save()}><Check size={14} />{pending ? pending.receipt ? "重新读取已保存索引" : "核对本次保存回执" : "确认保存选中来源地址"}</button></div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
