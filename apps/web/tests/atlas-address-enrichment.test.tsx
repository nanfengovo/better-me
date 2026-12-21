import { mockLegacyAtlasFetch } from "./atlas-legacy-fetch";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach, mock } from "node:test";
import { Window, type HTMLButtonElement, type HTMLInputElement, type HTMLSelectElement, type HTMLTextAreaElement } from "happy-dom";
import { applyOfficeAddressConfirmation, ConfirmOfficeAddressInputSchema, type AddressEnrichmentPlan, type AddressEnrichmentPlanItem, type AtlasDataset,
  type JobLocation, type OfficeAddressCandidatesResult, type OfficeAddressProposal } from "@better-me/opportunities";
import { PlatformDetailLocationsSchema, ReviewedCardsCaptureSchema, parsePlatformJobLocations,
  type CompanyCareerDiscoveryResult, type PlatformDetailLocations } from "@better-me/source-adapters/browser-contracts";
import { openJobRepository, RepositoryError } from "../../job-service/src/repository.ts";
import { createJobApplication } from "../../job-service/src/application.ts";
import { projectSourcePage } from "../../job-service/src/projection.ts";
import { reviewedCardsPage, reviewedCardsSource } from "../../job-service/src/reviewed-cards.ts";
import type { ReverseOfficeCandidate, ReverseOfficeLookupResult } from "../src/components/atlas/reverse-office-lookup.ts";
import type { AtlasAddressEnrichmentProps } from "../src/components/atlas/AtlasAddressEnrichment.tsx";

const dom = new Window({ url: "http://synthetic-address-batch.invalid" });
const React = await import("react");
const { act, createElement: h } = React;
const globals = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
  Element: dom.Element, Node: dom.Node, React, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
} });
const { createRoot } = await import("react-dom/client");
const { AtlasAddressEnrichment } = await import("../src/components/atlas/AtlasAddressEnrichment.tsx");
const { AtlasReverseOfficePanel } = await import("../src/components/atlas/AtlasReverseOfficePanel.tsx");
const { buildReverseLookupInputForJob, buildReverseOfficeIdempotencyKeys, confirmReversedOfficeCandidate, requestReverseOfficeLookupBatch, requestReverseOfficeLookup } = await import("../src/components/atlas/reverse-office-lookup.ts");
const AT = "2026-10-19T12:00:00.000Z", DETAIL_AT = "2026-10-19T12:01:00.000Z", NOW = "2026-10-19T12:02:00.000Z";
const paths = { plan: "/api/v1/jobs/address-enrichment/plan", extract: "/api/jd/extract", candidates: "/api/v1/locations/office-address/candidates",
  company: "/api/v1/companies/discover-careers", preview: "/api/v1/jobs/detail-locations/preview", write: "/api/v1/jobs/detail-locations/import", snapshot: "/api/v1/dataset/export" };
const labels = { read: "读取所选岗位的办公地点", save: "确认保存选中来源地址", retry: "核对本次保存回执", refresh: "重新读取已保存索引", cancel: "取消本轮读取" };
const companyName = "Synthetic address-batch employer";
const address = { "@type": "Place", address: { "@type": "PostalAddress", streetAddress: "Synthetic Batch Road 10", addressLocality: "Shanghai", addressRegion: "Shanghai", postalCode: "200000", addressCountry: "CN" } };
async function seededData(): Promise<AtlasDataset> {
  const repository = openJobRepository(":memory:", { now: () => NOW });
  const pageUrl = "https://www.liepin.com/zhaopin/?key=Synthetic";
  const capture = ReviewedCardsCaptureSchema.parse({ provider: "liepin", pageUrl, capturedAt: AT, cards: Array.from({ length: 4 }, (_, index) => {
    const title = `Synthetic batch engineer ${index}`, url = `https://www.liepin.com/job/${1234567890 + index}.shtml`;
    return { platform: "猎聘", url, title, company: companyName, locationText: "Shanghai", cardText: `${title} ${companyName} Shanghai Synthetic source excerpt only.`,
      evidence: { pageUrl, cardSelector: `.synthetic-card-${index}`, fields: [{ field: "url", selector: "a[href]", text: url },
        { field: "title", selector: ".title", text: title }, { field: "company", selector: ".company", text: companyName }, { field: "locationText", selector: ".location", text: "Shanghai" }] } };
  }) });
  try {
    const projected = await projectSourcePage(await repository.readProjectionSnapshot(), reviewedCardsSource("liepin"), reviewedCardsPage(capture), "synthetic-batch-seed", { mode: "user-reviewed-browser" });
    for (const location of projected.delta.locations) location.kind = "unknown";
    await repository.importSnapshot(projected.delta, { actorScope: "synthetic-seed", idempotencyKey: "seed", expectedRevision: 0 });
    return await repository.readSnapshot();
  } finally { repository.close(); }
}
const BASE = await seededData(), JOB = BASE.jobs[0]!;
function listing(jobId = JOB.id) { const result = BASE.listings.find(value => value.canonicalJobId === jobId); assert.ok(result); return result; }
function capture(url = listing().canonicalUrl): PlatformDetailLocations {
  const parsed = parsePlatformJobLocations({ jobLocation: address }); assert.ok(parsed);
  return PlatformDetailLocationsSchema.parse({ version: 1, provider: "liepin", url, capturedAt: DETAIL_AT, ...parsed });
}
function extraction(value = capture()) {
  return { text: "Synthetic complete description for a fictional employer: software delivery, maintain systems, test reliability and write documentation.",
    method: "Synthetic JSON-LD", provenance: { kind: "link", platform: "猎聘", url: value.url, observedAt: DETAIL_AT }, detailLocations: value };
}
function location(jobId = JOB.id): JobLocation {
  const canonicalUrl = listing(jobId).canonicalUrl ?? "";
  return { ...capture(canonicalUrl).locations[0]!, id: `${jobId}-source-street`, kind: "office", precision: "city", verification: "unverified",
    evidence: [{ ...capture().locations[0]!.evidence, observationId: `${jobId}-detail-observation`, sourceUrl: canonicalUrl, observedAt: DETAIL_AT }] };
}
function item(jobId = JOB.id, overrides: Partial<AddressEnrichmentPlanItem> = {}): AddressEnrichmentPlanItem {
  const job = BASE.jobs.find(value => value.id === jobId) ?? { ...JOB, id: jobId };
  const source = listing(BASE.jobs.some(value => value.id === jobId) ? jobId : JOB.id);
  return { jobId, title: job.title.value, companyId: job.companyId, companyName, status: "platform-detail", currentOffice: [], sourceStreetTargets: [],
    pendingLocationIds: ["remote-only", "office-ready"].includes(overrides.status ?? "") ? [] : overrides.sourceStreetTargets?.map(target => target.locationId) ?? job.locationIds,
    exactPlatformTargets: [{ listingId: source.id, sourceId: source.sourceId, provider: "liepin", url: source.canonicalUrl ?? "", label: "Synthetic original listing" }],
    ownedOfficialTargets: [], companyLookup: { companyName, association: "unverified", strength: "weak" }, truncated: false, warnings: [], ...overrides };
}
function plan(items = [item()], revision = BASE.revision): AddressEnrichmentPlan {
  return { schemaVersion: 1, snapshotRevision: revision, requestedJobs: items.length, processedJobs: items.length,
    truncated: items.some(value => value.truncated), items, warnings: [] };
}
function discovery(name = companyName): CompanyCareerDiscoveryResult {
  return { status: "matched-existing", companyName: name, observedAt: DETAIL_AT, candidates: [], proposals: [], visitedUrls: [], partial: true, warnings: [],
    matchedSources: [{ sourceId: "synthetic-careers", name: "Synthetic careers", matchedBy: "company-name", enabled: true, status: "active", entryUrl: "https://careers.example.invalid/" }] };
}
let scopeNumber = 0;
function props(overrides: Partial<AtlasAddressEnrichmentProps> = {}): AtlasAddressEnrichmentProps {
  return { endpoint: "http://127.0.0.1:5178", token: `synthetic-batch-token-123456789-${++scopeNumber}`, data: BASE, jobIds: [JOB.id], onSnapshot() {}, onClose() {}, onReviewJob() {}, onReviewOffice() {}, ...overrides };
}
type Call = { path: string; init?: RequestInit; body: Record<string, unknown>; key: string | null };
const response = (value: unknown) => new Response(JSON.stringify({ ok: true, requestId: "synthetic-batch-request", value }));
const raw = (value: unknown) => new Response(JSON.stringify(value));
function installFetch(handler: (call: Call, calls: Call[]) => Response | Promise<Response>) {
  const calls: Call[] = [];
  mockLegacyAtlasFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const call = { path: new URL(String(url), dom.location.href).pathname, init, body: init?.body ? JSON.parse(String(init.body)) : {}, key: new Headers(init?.headers).get("Idempotency-Key") };
    calls.push(call); return handler(call, calls);
  });
  return calls;
}
let root: ReturnType<typeof createRoot> | undefined;
async function render(value = props(), strict = false) {
  if (!root) { dom.document.body.innerHTML = "<main></main>"; root = createRoot(dom.document.querySelector("main")! as unknown as Element); }
  await act(async () => root!.render(strict ? h(React.StrictMode, null, h(AtlasAddressEnrichment, value)) : h(AtlasAddressEnrichment, value)));
}
function button(label: string) {
  const found = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(value => value.textContent?.trim() === label);
  assert.ok(found, `Missing ${label}: ${dom.document.body.textContent}`); return found;
}
async function click(label: string) { await act(async () => button(label).click()); }
function checks() { return [...dom.document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]; }
async function check(index = 0) { const entry = checks()[index]; assert.ok(entry); await act(async () => entry.click()); }
async function change(label: string, value: string) {
  const entry = dom.document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`); assert.ok(entry);
  await act(async () => {
    const prototype = entry.tagName === "TEXTAREA" ? dom.HTMLTextAreaElement.prototype : dom.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(entry, value);
    entry.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
}
async function clean() {
  if (root) await act(async () => root!.unmount()); root = undefined;
  mock.restoreAll(); mock.timers.reset(); dom.document.body.replaceChildren(); dom.localStorage.clear(); dom.sessionStorage.clear();
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function settled(predicate: () => boolean) {
  for (let attempt = 0; attempt < 150; attempt++) { await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); }); if (predicate()) return; }
  assert.fail(`Synthetic batch action did not settle: ${dom.document.body.textContent}`);
}
afterEach(clean);
after(() => { hooks.deregister(); void dom.happyDOM.abort(); for (const [key, descriptor] of descriptors) {
  if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
} });

test("batch opening is inert, discloses provider data and scopes at most fifty unique loaded selections", async () => {
  const ids = Array.from({ length: 55 }, (_, index) => `synthetic-batch-${index}`), value = props({ jobIds: [ids[0]!, ...ids] });
  const calls = installFetch(call => { assert.equal(call.path, paths.plan); return response(plan((call.body.jobIds as string[]).map(id => item(id, { status: "remote-only", exactPlatformTargets: [] })))); });
  await render(value, true); assert.equal(calls.length, 0);
  assert.match(dom.document.body.textContent!, /当前已加载 55 岗.*选择前 50 岗/s);
  assert.match(dom.document.body.textContent!, /读取时会将来源地址发给已配置的地址服务/);
  const disclosure = dom.document.querySelector("details");
  assert.match(disclosure?.textContent ?? "", /发送来源披露的街道、城市和邮编/);
  assert.equal(checks().length, 0); await click(labels.read);
  assert.deepEqual(calls[0]!.body, { jobIds: ids.slice(0, 50), expectedRevision: BASE.revision });
  assert.equal(calls.length, 1); assert.equal(dom.document.querySelectorAll('article [data-status="skipped"]').length, 50);
  assert.equal(dom.localStorage.length, 0); assert.equal(dom.sessionStorage.length, 0);
});

test("two-job read queue is bounded, skips office-ready and remote jobs, and preserves partial results", async () => {
  const selected = BASE.jobs.map(value => value.id), waiting = deferred<Response>(); let inFlight = 0, maximum = 0, extracts = 0;
  const ready = { ...location(selected[2]), coordinates: { latitude: 31, longitude: 121, coordinateSystem: "WGS84" as const }, precision: "address" as const };
  const items = selected.map(id => item(id)); items[2] = item(selected[2], { status: "office-ready", currentOffice: [ready] });
  items[3] = item(selected[3], { status: "remote-only", exactPlatformTargets: [] });
  const calls = installFetch(async call => {
    if (call.path === paths.plan) return response(plan(items));
    if (call.path === paths.company) return response(discovery());
    assert.equal(call.path, paths.extract); inFlight++; maximum = Math.max(maximum, inFlight); extracts++;
    if (extracts === 2) { inFlight--; throw new Error("Synthetic one-source failure"); }
    const result = await waiting.promise; inFlight--; return result;
  });
  await render(props({ jobIds: selected })); await click(labels.read); await settled(() => extracts === 2);
  assert.equal(maximum, 2); await act(async () => waiting.resolve(raw(extraction(capture(listing(selected[0]).canonicalUrl)))));
  await settled(() => dom.document.querySelector('section')?.getAttribute("aria-busy") === "false");
  assert.equal(calls.filter(call => call.path === paths.extract).length, 2); assert.equal(checks().length, 1);
  assert.equal(dom.document.querySelectorAll('[data-status="skipped"]').length, 2); assert.equal(dom.document.querySelectorAll('[data-status="error"]').length, 1);
  assert.match(dom.document.body.textContent!, /无法连接岗位读取服务/);
});

test("street candidates receive only the explicit source street constraints and remain read-only until manual continuation", async () => {
  const source = location(), row = item(JOB.id, { status: "source-street", exactPlatformTargets: [], sourceStreetTargets: [{ listingId: listing().id,
    sourceId: listing().sourceId, locationId: source.id, sourceUrl: listing().canonicalUrl ?? "", sourceLocation: source }] });
  const result: OfficeAddressCandidatesResult = { revision: BASE.revision, jobId: JOB.id, locationId: source.id, sourceLocation: source, configured: true, status: "candidates", warnings: [],
    candidates: [{ id: "synthetic-candidate", providerId: "synthetic-provider", estimated: true, verification: "unverified", attribution: "Synthetic geocoder",
      evidenceUrl: "https://maps.example.invalid/candidate", proposal: { basis: "manual-user-confirmation", countryCode: "CN", formattedAddress: "Synthetic Batch Road 10, Shanghai",
        streetAddress: "Synthetic Batch Road 10", postalCode: "200000", evidenceUrl: "https://maps.example.invalid/candidate", coordinateMeaning: "building",
        coordinates: { latitude: 31.123456, longitude: 121.654321, coordinateSystem: "WGS84" } } }] };
  const continued: string[][] = [], snapshots: AtlasDataset[] = [];
  const calls = installFetch(call => call.path === paths.plan ? response(plan([row])) : response(result));
  await render(props({ onReviewOffice: (...args) => continued.push(args), onSnapshot: data => snapshots.push(data) })); await click(labels.read);
  assert.deepEqual(calls.map(call => call.path), [paths.plan, paths.candidates]);
  assert.deepEqual(calls[1]!.body, { jobId: JOB.id, locationId: source.id, expectedRevision: BASE.revision, query: source.streetAddress, locality: source.city, postalCode: source.postalCode });
  assert.match(dom.document.body.textContent!, /办公地址候选 · 尚未采用/); assert.equal(checks().length, 0); assert.equal(snapshots.length, 0);
  await click("核对具体办公点"); assert.deepEqual(continued, [[JOB.id, source.id]]); assert.equal(calls.length, 2);
});

test("company lookups deduplicate per company and expose weak entry links without borrowing office addresses", async () => {
  const ids = BASE.jobs.slice(0, 3).map(value => value.id), items = ids.map(id => item(id, { status: "company-discovery", exactPlatformTargets: [] }));
  items[0] = { ...items[0]!, status: "official-source", ownedOfficialTargets: [{ listingId: listing(ids[0]).id, sourceId: "synthetic-official", adapterId: "jsonld", url: "https://careers.example.invalid/jobs/one", label: "Synthetic official job" }] };
  const calls = installFetch(call => call.path === paths.plan ? response(plan(items)) : response(discovery()));
  await render(props({ jobIds: ids })); await click(labels.read);
  assert.equal(calls.filter(call => call.path === paths.company).length, 1);
  assert.deepEqual(calls[1]!.body, { request: { companyName, limit: 5, maxPages: 2 } });
  assert.equal(checks().length, 0); assert.equal(dom.document.querySelectorAll('.atlas-enrichment-company').length, 3);
  assert.match(dom.document.body.textContent!, /企业招聘入口 · 关联待核实/); assert.match(dom.document.body.textContent!, /此处未确认同一岗位或办公地址/);
  assert.ok(dom.document.querySelector('a[href="https://careers.example.invalid/jobs/one"]'));
  assert.equal(dom.document.querySelectorAll('[href="https://careers.example.invalid/"]').length, 3);
});

test("edited, other-job, undisclosed, remote-only and malformed source captures cannot be selected or saved", async () => {
  const remote = PlatformDetailLocationsSchema.parse({ ...capture(), locations: [], workMode: "remote", workModeEvidence: { selector: "jobLocationType", quote: '"TELECOMMUTE"' } });
  const forged = structuredClone(capture()); forged.locations[0]!.streetAddress = "Unquoted fabricated office";
  const city = parsePlatformJobLocations({ jobLocation: { address: { addressCountry: "CN", addressLocality: "Shanghai" } } }); assert.ok(city);
  const cityCapture = PlatformDetailLocationsSchema.parse({ version: 1, provider: "liepin", url: listing().canonicalUrl, capturedAt: DETAIL_AT, ...city });
  const variants = [{ ...extraction(), provenance: { ...extraction().provenance, edited: true } }, extraction(capture("https://www.liepin.com/job/9876543210.shtml")),
    extraction(remote), extraction(cityCapture), extraction(forged)];
  for (const payload of variants) {
    const calls = installFetch(call => call.path === paths.plan ? response(plan()) : call.path === paths.company ? response(discovery()) : raw(payload));
    await render(); await click(labels.read); assert.equal(checks().length, 0); assert.equal(calls.length, 3);
    assert.equal(dom.document.querySelector('.atlas-enrichment-save'), null); await clean();
  }
});

test("cancelled reads retain completed rows but ignore late captures and do not write or publish", async () => {
  const waiting = deferred<Response>(), snapshots: AtlasDataset[] = [];
  const calls = installFetch(call => call.path === paths.plan ? response(plan()) : waiting.promise);
  await render(props({ onSnapshot: data => snapshots.push(data) })); await click(labels.read); await settled(() => calls.length === 2);
  await click(labels.cancel); assert.equal(calls[1]!.init!.signal!.aborted, true);
  await act(async () => waiting.resolve(raw(extraction()))); await settled(() => dom.document.querySelector('section')?.getAttribute('aria-busy') === 'false');
  assert.equal(checks().length, 0); assert.equal(snapshots.length, 0); assert.equal(calls.length, 2);
  assert.equal(dom.document.querySelector('[data-status="cancelled"]')?.textContent, "已取消");
});

test("closing and changing connection identity isolate late reads without implicit external requests", async () => {
  for (const change of ["close", "token", "endpoint", "scope"] as const) {
    const waiting = deferred<Response>(); let closes = 0; const value = props({ onClose() { closes++; } });
    const calls = installFetch(call => call.path === paths.plan ? response(plan()) : waiting.promise);
    await render(value); await click(labels.read); await settled(() => calls.length === 2);
    if (change === "close") { await act(async () => dom.document.querySelector<HTMLButtonElement>('[aria-label="关闭批量地址核对"]')!.click()); assert.equal(closes, 1); }
    else await render({ ...value, ...(change === "token" ? { token: `${value.token}-changed` } : change === "endpoint" ? { endpoint: "http://127.0.0.1:5179" } : { jobIds: [BASE.jobs[1]!.id] }) });
    assert.equal(calls[1]!.init!.signal!.aborted, true); await act(async () => waiting.resolve(raw(extraction())));
    assert.equal(checks().length, 0); assert.equal(calls.length, 2); await clean();
  }
});

function savingFetch(options: { failWrite?: boolean; failAfterWriteGet?: boolean; initialGetRevision?: number } = {}) {
  let current = BASE, writeAttempts = 0, postWriteGets = 0;
  const calls = installFetch(call => {
    if (call.path === paths.plan) return response(plan((call.body.jobIds as string[]).map(id => item(id)), Number(call.body.expectedRevision)));
    if (call.path === paths.extract) return raw(extraction(capture(String(call.body.input))));
    if (call.path === paths.snapshot) {
      if (writeAttempts && options.failAfterWriteGet && postWriteGets++ === 0) throw new Error("Synthetic snapshot failure");
      return response(!writeAttempts && options.initialGetRevision !== undefined ? { ...current, revision: options.initialGetRevision } : current);
    }
    const jobId = String(call.body.jobId), target = listing(jobId), sourceLocation = location(jobId), revision = Number(call.body.expectedRevision);
    if (call.path === paths.preview) return response({ jobId, listingId: target.id, sourceId: target.sourceId, expectedRevision: revision,
      previewFingerprint: "c".repeat(64), newLocations: [sourceLocation], previousLocationIds: target.locationIds, warnings: ["Synthetic disclosure remains unverified and has no office coordinates."] });
    assert.equal(call.path, paths.write); writeAttempts++;
    if (options.failWrite && writeAttempts === 1) throw new Error("Synthetic unknown write response");
    const observation = { id: `${jobId}-detail-observation`, listingId: target.id, fetchedAt: DETAIL_AT, detailFetchedAt: DETAIL_AT, result: "partial" as const,
      availability: "unknown" as const, completeness: "excerpt" as const, warnings: [] };
    current = { ...current, revision: revision + 1, jobs: current.jobs.map(job => job.id === jobId ? { ...job, locationIds: [sourceLocation.id], revision: job.revision + 1 } : job),
      listings: current.listings.map(entry => entry.id === target.id ? { ...entry, locationIds: [sourceLocation.id], observationIds: [...entry.observationIds, observation.id] } : entry),
      locations: [...current.locations, sourceLocation], observations: [...current.observations, observation] };
    return response({ ok: true, revision: current.revision, jobIds: [jobId], snapshotIds: [], counts: { newJobs: 0, updatedJobs: 1, unchangedJobs: 0, newListings: 0, newObservations: 1, newSnapshots: 0 } });
  });
  return calls;
}
async function prepared(value = props()) { await render(value); await click(labels.read); }

test("explicit per-source checkboxes save sequentially via fresh snapshot, preview, stable write and confirmed snapshot", async () => {
  const calls = savingFetch(), snapshots: AtlasDataset[] = [], ids = BASE.jobs.slice(0, 2).map(value => value.id), offices: string[][] = [];
  await prepared(props({ jobIds: ids, onSnapshot: data => snapshots.push(data), onReviewOffice: (...args) => offices.push(args) }));
  assert.equal(checks().length, 2); assert.equal(snapshots.length, 0);
  await check(0); await check(1); await click(labels.save);
  assert.deepEqual(calls.slice(3).map(call => call.path), [paths.snapshot, paths.preview, paths.write, paths.snapshot, paths.snapshot, paths.preview, paths.write, paths.snapshot]);
  const writes = calls.filter(call => call.path === paths.write);
  assert.equal(writes.length, 2); assert.notEqual(writes[0]!.key, writes[1]!.key); assert.match(writes[0]!.key!, /^address-batch-/);
  assert.equal(writes[1]!.body.expectedRevision, BASE.revision + 1); assert.equal(writes[0]!.body.reviewed, true);
  assert.equal(new Headers(writes[0]!.init!.headers).get("Authorization")?.startsWith("Bearer synthetic-batch-token-"), true);
  assert.equal(writes[0]!.init!.credentials, "omit"); assert.deepEqual(snapshots.map(value => value.revision), [BASE.revision + 1, BASE.revision + 2]);
  assert.equal(checks().every(value => value.disabled && !value.checked), true); assert.equal(dom.document.querySelector('.atlas-enrichment-save'), null);
  assert.equal(snapshots.at(-1)!.locations.filter(value => value.id.endsWith("-source-street")).every(value => !value.coordinates && !value.officeResolution), true);
  const count = calls.length; await click("核对具体办公点"); await act(async () => { await import("../src/components/atlas/AtlasOfficeAddressConfirmation.tsx"); });
  assert.ok(dom.document.querySelector('[aria-label="核对并保存办公地址"]')); assert.equal(calls.length, count); assert.deepEqual(offices, []);
  await click("返回批量结果"); assert.equal(checks().length, 2); assert.equal(checks().every(value => value.disabled), true);
});

test("server version changes before saving clear confirmation and never rebase old evidence automatically", async () => {
  const calls = savingFetch({ initialGetRevision: BASE.revision + 1 }); await prepared(); await check(); await click(labels.save);
  assert.equal(calls.filter(call => call.path === paths.write || call.path === paths.preview).length, 0);
  assert.equal(checks()[0]!.checked, false); assert.equal(checks()[0]!.disabled, true);
  assert.match(dom.document.querySelector('[role="alert"]')!.textContent!, /索引版本已改变/);
});

test("prop version changes invalidate old selection; a fresh explicit read is required", async () => {
  const calls = savingFetch(), value = props(); await prepared(value); await check();
  await render({ ...value, data: { ...BASE, revision: BASE.revision + 1 } });
  assert.equal(checks()[0]!.checked, false); assert.equal(checks()[0]!.disabled, true);
  assert.equal(calls.filter(call => call.path === paths.write).length, 0);
  await click(labels.read); assert.equal(checks()[0]!.checked, false); assert.equal(checks()[0]!.disabled, false);
  assert.equal(calls.filter(call => call.path === paths.plan).at(-1)!.body.expectedRevision, BASE.revision + 1);
});

test("unknown write retries preserve the original body and idempotency key across closing and reopening the same scope", async () => {
  const calls = savingFetch({ failWrite: true }), value = props(); await prepared(value); await check(); await click(labels.save);
  assert.match(dom.document.body.textContent!, /本次保存结果待确认/);
  assert.equal(button(labels.read).disabled, true); const first = calls.find(call => call.path === paths.write)!;
  assert.equal(dom.localStorage.length, 0); assert.equal(dom.sessionStorage.length, 0);
  await act(async () => root!.unmount()); root = undefined;
  await render({ ...value, data: { ...BASE, jobs: BASE.jobs.filter(job => job.id !== JOB.id) } });
  assert.equal(calls.filter(call => call.path === paths.write).length, 1); await click(labels.retry);
  const writes = calls.filter(call => call.path === paths.write); assert.equal(writes.length, 2);
  assert.equal(writes[1]!.key, first.key); assert.deepEqual(writes[1]!.body, first.body);
  assert.equal(calls.filter(call => call.path === paths.preview).length, 1); assert.equal(dom.document.querySelector('.atlas-enrichment-save'), null);
});

test("a known write receipt followed by snapshot failure recovers with GET only", async () => {
  const calls = savingFetch({ failAfterWriteGet: true }), value = props(); await prepared(value); await check(); await click(labels.save);
  assert.match(dom.document.body.textContent!, /地点已保存，需重新读取索引确认/);
  const before = calls.length; await click(labels.refresh);
  assert.deepEqual(calls.slice(before).map(call => call.path), [paths.snapshot]); assert.equal(calls.filter(call => call.path === paths.write).length, 1);
  assert.equal(dom.document.querySelector('.atlas-enrichment-save'), null);
});

test("same-company failures remain per job and a new read has no hidden browser or storage side effects", async () => {
  const ids = BASE.jobs.slice(0, 2).map(value => value.id), calls = installFetch(call => {
    if (call.path === paths.plan) return response(plan(ids.map(id => item(id, { status: "company-discovery", exactPlatformTargets: [] }))));
    assert.equal(call.path, paths.company); throw new Error("Synthetic discovery disabled");
  });
  await prepared(props({ jobIds: ids }));
  assert.equal(calls.filter(call => call.path === paths.company).length, 1); assert.equal(dom.document.querySelectorAll('[data-status="error"]').length, 2);
  assert.equal(dom.document.querySelector('iframe'), null); assert.equal(dom.localStorage.length, 0); assert.equal(dom.sessionStorage.length, 0);
});

test("the bounded read deadline aborts the queue without accepting late address captures", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const calls = installFetch(call => {
    if (call.path === paths.plan) return response(plan());
    return new Promise<Response>((_resolve, reject) => call.init!.signal!.addEventListener("abort", () => reject(call.init!.signal!.reason), { once: true }));
  });
  await render(); await click(labels.read); assert.equal(calls.length, 2);
  await act(async () => mock.timers.tick(120_001));
  assert.equal(calls[1]!.init!.signal!.aborted, true); assert.equal(checks().length, 0);
  assert.equal(dom.document.querySelector('section')!.getAttribute("aria-busy"), "false");
  assert.match(dom.document.querySelector('[role="alert"]')!.textContent!, /已停止本轮等待/);
});

test("terminal write rejection clears the checkbox and forces an explicit new read", async () => {
  const calls = savingFetch();
  const original = globalThis.fetch;
  mockLegacyAtlasFetch(async (url: RequestInfo | URL, init?: RequestInit) => new URL(String(url), dom.location.href).pathname === paths.write
    ? new Response(JSON.stringify({ ok: false, requestId: "synthetic-terminal-rejection", error: { code: "stale-version", message: "Synthetic index version has changed" } }), { status: 409 })
    : original(url, init));
  await prepared(); await check(); await click(labels.save);
  assert.equal(dom.document.querySelector('.atlas-enrichment-save'), null); assert.equal(checks()[0]!.checked, false); assert.equal(checks()[0]!.disabled, true);
  assert.match(dom.document.querySelector('[role="alert"]')!.textContent!, /stale-version/);
  assert.equal(calls.filter(call => call.path === paths.preview).length, 1); assert.equal(button(labels.read).disabled, false);
});

test("two source listings of the same job retain separate saved checkboxes and allow the second explicit save", async () => {
  const otherJob = BASE.jobs[1]!, first = listing(), second = listing(otherJob.id), otherTarget = item(otherJob.id).exactPlatformTargets[0]!;
  let current: AtlasDataset = { ...BASE, jobs: BASE.jobs.filter(value => value.id !== otherJob.id).map(value => value.id === JOB.id ? { ...value, listingIds: [...value.listingIds, second.id] } : value),
    listings: BASE.listings.map(value => value.id === second.id ? { ...value, canonicalJobId: JOB.id } : value) };
  const initial = current;
  const row = item(JOB.id, { exactPlatformTargets: [...item().exactPlatformTargets, otherTarget] });
  const calls = installFetch(call => {
    if (call.path === paths.plan) return response(plan([row]));
    if (call.path === paths.extract) return raw(extraction(capture(String(call.body.input))));
    if (call.path === paths.snapshot) return response(current);
    const target = call.body.listingId === first.id ? first : second;
    const source = { ...location(), id: `${target.id}-batch-source`, evidence: [{ ...location().evidence[0]!, observationId: `${target.id}-batch-observation`, sourceUrl: target.canonicalUrl }] };
    if (call.path === paths.preview) return response({ jobId: JOB.id, listingId: target.id, sourceId: target.sourceId, expectedRevision: current.revision,
      previewFingerprint: "c".repeat(64), newLocations: [source], previousLocationIds: target.locationIds, warnings: ["Synthetic source evidence only; no coordinates."] });
    assert.equal(call.path, paths.write);
    current = { ...current, revision: current.revision + 1, jobs: current.jobs.map(value => value.id === JOB.id ? { ...value, locationIds: [...value.locationIds, source.id], revision: value.revision + 1 } : value),
      listings: current.listings.map(value => value.id === target.id ? { ...value, locationIds: [source.id], observationIds: [...value.observationIds, `${target.id}-batch-observation`] } : value),
      locations: [...current.locations, source] as AtlasDataset["locations"], observations: [...current.observations, { id: `${target.id}-batch-observation`, listingId: target.id, fetchedAt: DETAIL_AT,
        detailFetchedAt: DETAIL_AT, result: "partial", availability: "unknown", completeness: "excerpt", warnings: [] }] };
    return response({ ok: true, revision: current.revision, jobIds: [JOB.id], snapshotIds: [], counts: { newJobs: 0, updatedJobs: 1, unchangedJobs: 0, newListings: 0, newObservations: 1, newSnapshots: 0 } });
  });
  await prepared(props({ data: initial })); assert.equal(checks().length, 2);
  await check(0); await click(labels.save); assert.equal(checks()[0]!.disabled, true); assert.equal(checks()[1]!.disabled, false);
  await check(1); await click(labels.save); assert.equal(checks().every(value => value.disabled && !value.checked), true);
  assert.deepEqual(calls.filter(call => call.path === paths.write).map(call => call.body.listingId), [first.id, second.id]);
});

test("an external revision discards the inline office review while retaining batch results for a new plan", async () => {
  const calls = savingFetch(), snapshots: AtlasDataset[] = [], value = props({ onSnapshot: data => snapshots.push(data) });
  await prepared(value); await check(); await click(labels.save); await click("核对具体办公点");
  await act(async () => { await import("../src/components/atlas/AtlasOfficeAddressConfirmation.tsx"); });
  assert.ok(dom.document.querySelector('[aria-label="核对并保存办公地址"]'));
  await render({ ...value, data: { ...snapshots[0]!, revision: snapshots[0]!.revision + 1 } });
  assert.equal(dom.document.querySelector('[aria-label="核对并保存办公地址"]'), null); assert.equal(checks().length, 1);
  assert.equal(button(labels.read).disabled, false); assert.equal(calls.filter(call => call.path === paths.plan).length, 1);
});

test("a job with one resolved office still reads its remaining unlocated workplace", async () => {
  const ready = { ...location(), id: "synthetic-resolved-office", coordinates: { latitude: 31, longitude: 121, coordinateSystem: "WGS84" as const }, precision: "address" as const };
  const row = item(JOB.id, { currentOffice: [ready], pendingLocationIds: ["synthetic-other-workplace"] });
  const calls = installFetch(call => call.path === paths.plan ? response(plan([row])) : raw(extraction()));
  await prepared(); assert.equal(calls.filter(call => call.path === paths.extract).length, 1); assert.equal(checks().length, 1);
  assert.equal(dom.document.querySelector('[data-status="skipped"]'), null);
});

test("failed platform address reading falls back to name-only career discovery and keeps its weak association explicit", async () => {
  const parsed = parsePlatformJobLocations({ jobLocation: { address: { addressCountry: "CN", addressLocality: "Shanghai" } } }); assert.ok(parsed);
  const cityOnly = PlatformDetailLocationsSchema.parse({ version: 1, provider: "liepin", url: listing().canonicalUrl, capturedAt: DETAIL_AT, ...parsed });
  const calls = installFetch(call => call.path === paths.plan ? response(plan()) : call.path === paths.extract ? raw(extraction(cityOnly)) : response(discovery()));
  await prepared(); assert.deepEqual(calls.map(call => call.path), [paths.plan, paths.extract, paths.company]);
  assert.equal(checks().length, 0); assert.match(dom.document.body.textContent!, /企业招聘入口 · 关联待核实/);
  assert.equal(calls.some(call => [paths.write, paths.candidates].includes(call.path)), false);
});

test("owned official preview displays only the unique same-record same-URL nonremote street as a read-only clue", async () => {
  const original = listing(), url = "https://careers.example.invalid/jobs/synthetic-one", sourceId = "synthetic-owned-official";
  const target = { listingId: original.id, sourceId, adapterId: "synthetic-jsonld", url, label: "Synthetic owned official" };
  const data = { ...BASE, listings: BASE.listings.map(value => value.id === original.id ? { ...value, sourceId, canonicalUrl: url } : value) };
  const row = item(JOB.id, { status: "official-source", exactPlatformTargets: [], ownedOfficialTargets: [target] });
  const record = { entityType: "job-posting", sourceRecordId: original.sourceRecordId, url, title: JOB.title.value, companyName,
    locations: [{ raw: "Synthetic official disclosed address", countryCode: "CN", city: "Shanghai", streetAddress: "Synthetic Official Road 25", postalCode: "200000" }],
    compensations: [], workMode: "on-site", employmentType: "unknown", remoteEligibleRegions: [], availability: "unknown", completeness: "excerpt",
    evidence: [{ field: "locations[0].streetAddress", quote: "Synthetic Official Road 25", sourceUrl: url }], warnings: [] };
  const variants = [record, { ...record, sourceRecordId: "another-job" }, { ...record, url: "https://careers.example.invalid/jobs/other" }, { ...record, workMode: "remote" }];
  for (const [index, returned] of variants.entries()) {
    const calls = installFetch(call => {
      if (call.path === paths.plan) return response(plan([row]));
      if (call.path === paths.company) return response(discovery());
      assert.equal(call.path, `/api/v1/sources/${sourceId}/preview`);
      return response({ page: { records: [returned], observedAt: DETAIL_AT, coverage: { complete: false, partial: true, fetchedRecords: 1, appliedFilters: [], ignoredFilters: [] }, warnings: [] },
        localMatchedRecords: 1, localFilters: { roles: [JOB.title.value], regions: [], companyNames: [companyName] } });
    });
    await prepared(props({ data }));
    assert.deepEqual(calls[1]!.body, { scope: { roles: [JOB.title.value], regions: [], companyNames: [companyName] }, maxRecords: 50 });
    assert.equal(checks().length, 0); assert.equal(dom.document.querySelector('.atlas-enrichment-save'), null);
    if (index === 0) {
      assert.match(dom.document.body.textContent!, /官网同岗位街址线索 · 待核对.*Synthetic Official Road 25/s);
      assert.equal(calls.length, 2); assert.match(dom.document.body.textContent!, /读取时间：2026-10-19T12:01:00.000Z · 尚未保存或定位/);
    } else { assert.doesNotMatch(dom.document.body.textContent!, /Synthetic Official Road 25/); assert.equal(calls.length, 3); }
    await clean();
  }
});

test("stopping an in-flight save retains the original request and rejects its late successful receipt", async () => {
  const calls = savingFetch(), original = globalThis.fetch, waiting = deferred<Response>();
  const writes: Array<{ body: unknown; key: string | null; signal: AbortSignal | null | undefined }> = [];
  let hold = true;
  mockLegacyAtlasFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(url), dom.location.href).pathname === paths.write) {
      writes.push({ body: JSON.parse(String(init!.body)), key: new Headers(init!.headers).get("Idempotency-Key"), signal: init!.signal });
      if (hold) return waiting.promise;
    }
    return original(url, init);
  });
  const snapshots: AtlasDataset[] = []; await prepared(props({ onSnapshot: data => snapshots.push(data) })); await check(); await click(labels.save);
  assert.equal(writes.length, 1); await click("停止等待保存"); assert.equal(writes[0]!.signal!.aborted, true);
  await act(async () => waiting.resolve(response({ ok: true, revision: BASE.revision + 1, jobIds: [JOB.id], snapshotIds: [],
    counts: { newJobs: 0, updatedJobs: 1, unchangedJobs: 0, newListings: 0, newObservations: 1, newSnapshots: 0 } })));
  assert.equal(snapshots.length, 0); assert.match(dom.document.body.textContent!, /本次保存结果待确认/);
  assert.equal(calls.filter(call => call.path === paths.snapshot).length, 1);
  hold = false; await click(labels.retry); assert.equal(writes.length, 2);
  assert.equal(writes[1]!.key, writes[0]!.key); assert.deepEqual(writes[1]!.body, writes[0]!.body);
  assert.equal(calls.filter(call => call.path === paths.preview).length, 1); assert.equal(snapshots.length, 1);
});

test("a snapshot older than the committed receipt stays unpublished and can be recovered through GET only", async () => {
  const calls = savingFetch(), original = globalThis.fetch;
  let written = false, returnedOld = false;
  mockLegacyAtlasFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url), dom.location.href).pathname;
    if (path === paths.write) written = true;
    if (path === paths.snapshot && written && !returnedOld) { returnedOld = true; return response(BASE); }
    return original(url, init);
  });
  const snapshots: AtlasDataset[] = []; await prepared(props({ onSnapshot: data => snapshots.push(data) })); await check(); await click(labels.save);
  assert.equal(snapshots.length, 0); assert.match(dom.document.body.textContent!, /地点已保存，需重新读取索引确认/);
  const before = calls.length; await click(labels.refresh);
  assert.deepEqual(calls.slice(before).map(call => call.path), [paths.snapshot]); assert.equal(snapshots[0]!.revision, BASE.revision + 1);
  assert.equal(calls.filter(call => call.path === paths.write).length, 1);
});

test("Escape respects prior handling and input composition, invokes the latest close callback and removes its listener on unmount", async () => {
  const calls = installFetch(() => { throw new Error("Opening and closing must stay inert"); });
  let oldCloses = 0, latestCloses = 0;
  const value = props({ onClose() { oldCloses++; } }); await render(value, true);
  const consumed = new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true }); consumed.preventDefault();
  await act(async () => dom.dispatchEvent(consumed));
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", isComposing: true })));
  assert.equal(oldCloses, 0);
  await render({ ...value, onClose() { latestCloses++; } }, true);
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
  assert.equal(latestCloses, 1); assert.equal(oldCloses, 0); assert.equal(calls.length, 0);
  await act(async () => root!.unmount()); root = undefined;
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
  assert.equal(latestCloses, 1);
});

test("Escape exits the internal office subpanel before the batch panel and keeps completed batch rows intact", async () => {
  const calls = savingFetch(); let closes = 0;
  await prepared(props({ onClose() { closes++; } })); await check(); await click(labels.save); await click("核对具体办公点");
  await act(async () => { await import("../src/components/atlas/AtlasOfficeAddressConfirmation.tsx"); });
  assert.ok(dom.document.querySelector('[aria-label="核对并保存办公地址"]'));
  const handled = new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true }); handled.preventDefault();
  await act(async () => dom.dispatchEvent(handled)); assert.ok(dom.document.querySelector('[aria-label="核对并保存办公地址"]'));
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
  assert.equal(closes, 0); assert.equal(dom.document.querySelector('[aria-label="核对并保存办公地址"]'), null);
  assert.equal(checks().length, 1); assert.equal(checks()[0]!.disabled, true);
  await act(async () => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
  assert.equal(closes, 1); assert.equal(calls.filter(call => call.path === paths.write).length, 1);
});

test("internal office save publishes the exact fresh office and job once while source-street saves never emit office focus", async () => {
  const calls = savingFetch(), originalFetch = globalThis.fetch;
  const snapshots: AtlasDataset[] = [], officeEvents: Array<{ snapshot: AtlasDataset; location: JobLocation; jobId: string }> = [];
  let officeData: AtlasDataset | undefined, officeWrites = 0;
  const proposal: OfficeAddressProposal = { basis: "manual-user-confirmation", countryCode: "CN", formattedAddress: "Synthetic Batch Road 10, Shanghai",
    streetAddress: "Synthetic Batch Road 10", postalCode: "200000", coordinateMeaning: "building", evidenceUrl: listing().canonicalUrl ?? "",
    coordinates: { latitude: 31.123456, longitude: 121.654321, coordinateSystem: "WGS84" } };
  function proposedPoint() {
    const source = snapshots[0]!.locations.find(value => value.id === location().id)!;
    return applyOfficeAddressConfirmation(source, { id: "synthetic-batch-office-decision", kind: "confirm", actorScope: "synthetic-reviewer", at: NOW,
      jobId: JOB.id, listingId: listing().id, locationId: source.id, revision: snapshots[0]!.revision + 1,
      reason: "Synthetic explicit office confirmation", sourceLocation: source, proposal });
  }
  mockLegacyAtlasFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url), dom.location.href).pathname;
    if (path === "/api/v1/locations/office-address/preview") {
      const source = snapshots[0]!.locations.find(value => value.id === location().id)!;
      return response({ expectedRevision: snapshots[0]!.revision, previewFingerprint: "d".repeat(64), jobId: JOB.id, locationId: source.id,
        current: source, sourceLocation: source, proposed: proposedPoint(), warnings: [] });
    }
    if (path === "/api/v1/locations/office-address/confirmations") {
      officeWrites++; const point = proposedPoint(), source = snapshots[0]!;
      officeData = { ...source, revision: source.revision + 1, locations: source.locations.map(value => value.id === point.id ? point : value),
        jobs: source.jobs.map(value => value.id === JOB.id ? { ...value, revision: value.revision + 1 } : value) };
      return response({ ok: true, revision: officeData.revision, jobId: JOB.id, locationId: point.id, decisionId: point.officeResolution!.decisionId,
        activeDecisionId: point.officeResolution!.decisionId, location: point });
    }
    if (path === paths.snapshot && officeData) return response(officeData);
    return originalFetch(url, init);
  });
  await prepared(props({ onSnapshot: snapshot => snapshots.push(snapshot), onOfficeSnapshot: (snapshot, point, jobId) => officeEvents.push({ snapshot, location: point, jobId }) }));
  await check(); await click(labels.save); assert.equal(snapshots.length, 1); assert.equal(officeEvents.length, 0);
  await click("核对具体办公点"); await act(async () => { await import("../src/components/atlas/AtlasOfficeAddressConfirmation.tsx"); });
  await change("完整办公地址", proposal.formattedAddress); await change("办公地址纬度", String(proposal.coordinates.latitude));
  await change("办公地址经度", String(proposal.coordinates.longitude)); await change("办公地址依据链接", proposal.evidenceUrl);
  await change("办公地址核对说明", "Synthetic explicit office confirmation");
  await click("预览办公地址变更");
  const confirm = dom.document.querySelector<HTMLInputElement>('.atlas-office-preview input[type="checkbox"]'); assert.ok(confirm);
  await act(async () => confirm.click()); await click("确认保存办公地址");
  assert.equal(officeWrites, 1); assert.equal(snapshots.length, 2); assert.equal(officeEvents.length, 1);
  assert.equal(officeEvents[0]!.jobId, JOB.id); assert.equal(officeEvents[0]!.location.id, location().id);
  assert.deepEqual(officeEvents[0]!.location.coordinates, proposal.coordinates); assert.equal(officeEvents[0]!.location.precision, "address");
  assert.ok(officeEvents[0]!.snapshot === snapshots[1]); assert.equal(officeEvents[0]!.snapshot.revision, BASE.revision + 2);
  assert.equal(calls.filter(call => call.path === paths.write).length, 1);
});

const batchPath = "/api/network/reverse-office-lookup-batch";
const syntheticCandidate: ReverseOfficeCandidate = {
  id: "candidate-one", tier: "jd-text", tierLabel: "岗位正文", providerId: "nominatim", confidence: "high",
  score: 95, matchReasons: ["Synthetic street match"], formattedAddress: "Synthetic Batch Road 10, Shanghai",
  streetAddress: "Synthetic Batch Road 10", city: "Shanghai", countryCode: "CN", verification: "unverified",
  coordinates: { latitude: 31.123456, longitude: 121.654321, coordinateSystem: "WGS84" }, coordinateMeaning: "site",
  evidenceUrl: "https://example.invalid/job-evidence", attribution: "Synthetic provider", extractedQuote: "Synthetic on-site evidence",
};
function lookupResult(jobId: string, candidates = [syntheticCandidate]): ReverseOfficeLookupResult {
  return { jobId, locationId: BASE.jobs.find(j => j.id === jobId)?.locationIds[0], companyName, resolvedCountryCode: "CN", candidates, addressLeads: [], warnings: [], steps: [],
    status: "resolved", providersUsed: ["nominatim"], elapsedMs: 25, cached: false };
}
function reverseResponse(call: Call, candidates?: ReverseOfficeCandidate[]) {
  return raw({ ok: true, results: (call.body.items as { jobId: string; locationId: string }[]).map(input => ({ ...lookupResult(input.jobId, candidates), locationId: input.locationId })) });
}
test("continuous lookup recommends high-confidence evidence without any writes or blanket review controls", async () => {
  const value = props({ batchJobIds: [JOB.id, BASE.jobs[1]!.id] });
  const calls = installFetch(call => call.path === batchPath ? reverseResponse(call) : response(BASE));
  await render(value);
  const run = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(node => node.textContent?.includes("连续分批反查"));
  assert.ok(run); await act(async () => run.click());
  await settled(() => dom.document.querySelectorAll(".atlas-reverse-batch-card").length === 2);
  assert.deepEqual(calls.map(call => call.path), [batchPath]);
  assert.doesNotMatch(dom.document.body.textContent!, /自动标注|全选已命中地点|仅选高置信|已上图标注/);
  assert.match(dom.document.body.textContent!, /Synthetic on-site evidence/);
  assert.match(dom.document.body.textContent!, /Synthetic street match/);
  assert.deepEqual(checks().map(node => node.checked), [false, false]);
  assert.equal(button("保存已核对的办公地址").disabled, true);
  await click("只看高置信");
  assert.deepEqual(checks().map(node => node.checked), [false, false]);
  assert.equal(calls.length, 1);
});

test("an address change requires renewed review and a foreign revision invalidates previously reviewed rows", async () => {
  const other = { ...syntheticCandidate, id: "candidate-two", formattedAddress: "Other Office", confidence: "medium" as const };
  const calls = installFetch(call => reverseResponse(call, [syntheticCandidate, other]));
  const value = props();
  await render(value); await click("按岗位反查办公地址");
  await check();
  const selector = dom.document.querySelector<HTMLSelectElement>("select")!;
  await act(async () => { selector.value = other.id; selector.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(checks()[0]!.checked, false);
  await check();
  await render({ ...value, data: { ...BASE, revision: BASE.revision + 1 } });
  assert.equal(checks().length, 0);
  assert.equal(calls.length, 1);
});

test("a late batch response cannot enter a changed index even when its fetch ignores cancellation", async () => {
  const wait = deferred<Response>(), value = props();
  const calls = installFetch(() => wait.promise);
  await render(value); await click("按岗位反查办公地址");
  await settled(() => calls.length === 1);
  await render({ ...value, data: { ...BASE, revision: BASE.revision + 1 } });
  await act(async () => wait.resolve(reverseResponse(calls[0]!)));
  assert.equal(calls[0]!.init!.signal!.aborted, true);
  assert.equal(dom.document.querySelector(".atlas-reverse-batch-card"), null);
});

test("a mismatched reverse lookup response, incomplete batch or untrusted evidence cannot be adopted", async () => {
  const input = { jobId: JOB.id, companyName }, wrong = lookupResult(BASE.jobs[1]!.id);
  const bad = lookupResult(JOB.id, [{ ...syntheticCandidate, evidenceUrl: "javascript:untrusted()" }]);
  const responses = [
    { ok: true, result: wrong }, { ok: true, results: [wrong] }, { ok: true, results: [] },
    { ok: true, results: [bad] }, { ok: true, results: [lookupResult(JOB.id, [syntheticCandidate, syntheticCandidate])] },
  ];
  installFetch(() => raw(responses.shift()));
  await assert.rejects(requestReverseOfficeLookup(input), /反查结果/);
  for (let i = 0; i < 4; i++) await assert.rejects(requestReverseOfficeLookupBatch([input]), /反查结果/);
});

test("the confirmation helper rejects stale revisions, detached or shared locations and remote jobs before any preview", async () => {
  const target = JOB.locationIds[0]!;
  const snapshots = [
    { ...BASE, revision: BASE.revision + 1 },
    { ...BASE, jobs: BASE.jobs.map(job => job.id === JOB.id ? { ...job, locationIds: [] } : job) },
    { ...BASE, jobs: BASE.jobs.map(job => job.id === JOB.id ? { ...job, workMode: "remote" as const } : job) },
    { ...BASE, jobs: BASE.jobs.map(job => job.id === BASE.jobs[1]!.id ? { ...job, locationIds: [...job.locationIds, target] } : job) },
  ];
  const calls = installFetch(call => call.path === paths.snapshot ? response(snapshots.shift()) : response({}));
  for (let i = 0; i < 4; i++) {
    await assert.rejects(confirmReversedOfficeCandidate({ ...props(), jobId: JOB.id, locationId: target, candidate: syntheticCandidate,
      expectedRevision: BASE.revision }), /版本|当前岗位|远程|其他岗位/);
  }
  assert.deepEqual(calls.map(call => call.path), Array(4).fill(paths.snapshot));
});

test("single lookups require a deliberate review and clear the candidate when a retry fails", async () => {
  let lookupCount = 0;
  const calls = installFetch(call => {
    if (call.path === "/api/network/amap-key") return raw({ configured: false, source: "none" });
    if (lookupCount++) throw new Error("Synthetic offline");
    return raw({ ok: true, result: lookupResult(JOB.id) });
  });
  dom.document.body.innerHTML = "<main></main>"; root = createRoot(dom.document.querySelector("main")! as unknown as Element);
  await act(async () => root!.render(h(AtlasReverseOfficePanel, {
    ...props(), job: JOB, location: BASE.locations.find(loc => loc.id === JOB.locationIds[0])!, onConfirmed: () => assert.fail("No automatic confirmation"),
  })));
  await settled(() => !!dom.document.querySelector(".atlas-reverse-confirm-btn"));
  const confirm = dom.document.querySelector<HTMLButtonElement>(".atlas-reverse-confirm-btn")!;
  assert.equal(confirm.disabled, true);
  await check(); assert.equal(confirm.disabled, false);
  await act(async () => dom.document.querySelector<HTMLButtonElement>('[aria-label="重新反查办公地址"]')!.click());
  assert.match(dom.document.body.textContent!, /Synthetic offline/);
  assert.equal(dom.document.querySelector(".atlas-reverse-confirm-btn"), null);
  assert.equal(calls.length, 3);
});

for (const refreshed of [true, false]) test(refreshed
  ? "the batch publishes just the individually reviewed job after its exact receipt appears in the index"
  : "a stale post-save index stops the batch without publishing a location or claiming success", async () => {
  const data = structuredClone(BASE);
  const source = data.locations.find(entry => entry.id === JOB.locationIds[0])!;
  source.kind = "office"; source.countryCode = "CN";
  const { countryCode, formattedAddress, streetAddress, coordinateMeaning, evidenceUrl, coordinates } = syntheticCandidate;
  const proposal: OfficeAddressProposal = { basis: "manual-user-confirmation", countryCode, formattedAddress, streetAddress, coordinateMeaning, evidenceUrl, coordinates };
  const point = applyOfficeAddressConfirmation(source, { id: "synthetic-reverse-review", kind: "confirm", actorScope: "synthetic-reviewer", at: NOW,
    jobId: JOB.id, listingId: listing().id, locationId: source.id, revision: data.revision + 1,
    reason: "Synthetic explicit reverse confirmation", sourceLocation: source, proposal });
  const updated = { ...data, revision: data.revision + 1, locations: data.locations.map(row => row.id === source.id ? point : row) };
  const snapshots: AtlasDataset[] = [], savedJobs: string[] = [];
  let committed = false;
  const calls = installFetch(call => {
    if (call.path === batchPath) return reverseResponse(call);
    if (call.path === paths.snapshot) return response(committed && refreshed ? updated : data);
    if (call.path === "/api/v1/locations/office-address/preview") return response({
      expectedRevision: data.revision, previewFingerprint: "d".repeat(64), jobId: JOB.id, locationId: source.id,
      current: source, sourceLocation: source, proposed: point, warnings: [] });
    if (call.path === "/api/v1/locations/office-address/confirmations") {
      committed = true;
      return response({ ok: true, revision: updated.revision, jobId: JOB.id, locationId: point.id, decisionId: point.officeResolution!.decisionId,
        activeDecisionId: point.officeResolution!.decisionId, location: point });
    }
    throw new Error("Unexpected write");
  });
  await render(props({ data, jobIds: [JOB.id, BASE.jobs[1]!.id], onSnapshot: snapshot => snapshots.push(snapshot),
    onOfficeSnapshot: (_snapshot, _location, jobId) => savedJobs.push(jobId) }));
  await click("按岗位反查办公地址");
  assert.equal(button("保存此办公地址").disabled, true);
  await check();
  assert.equal(calls.length, 1);
  await click("保存已核对的办公地址");
  if (!refreshed) {
    await settled(() => !!dom.document.querySelector('[role="alert"]'));
    assert.match(dom.document.body.textContent!, /保存回执与最新岗位记录不一致/);
    assert.deepEqual(savedJobs, []); assert.deepEqual(snapshots, []);
    assert.equal(calls.filter(call => call.path.endsWith("confirmations")).length, 1);
    assert.equal(checks().length, 0);
    return;
  }
  await settled(() => savedJobs.length === 1);
  assert.deepEqual(savedJobs, [JOB.id]);
  assert.deepEqual(snapshots.map(value => value.revision), [updated.revision]);
  assert.deepEqual(checks().map(entry => entry.checked), [false]);
  assert.equal(button("保存已核对的办公地址").disabled, true);
  const writes = calls.filter(call => call.path.endsWith("confirmations"));
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.body.jobId, JOB.id);
  assert.equal(writes[0]!.body.locationId, source.id);
  assert.equal(writes[0]!.body.reviewed, true);
  assert.deepEqual(writes[0]!.body.proposal, proposal);
  assert.match(String(writes[0]!.body.reason), /逐条核对.*岗位正文.*Synthetic provider/);
});

test("multi-location jobs keep separate requests and same-employer suggestions disclose their indirect origin", async () => {
  const data = structuredClone(BASE);
  const another = { ...data.locations.find(item => item.id === JOB.locationIds[0])!, id: "synthetic-extra-site", raw: "Synthetic other area" };
  data.locations.push(another); data.jobs[0]!.locationIds.push(another.id);
  const shared: ReverseOfficeCandidate = { ...syntheticCandidate, tier: "same-company-index", tierLabel: "同公司同城已核对办公点",
    matchReasons: ["来自本机同公司同城已核对岗位"], attribution: "本机岗位索引 · 同企业同城已核对参考", providerId: "same-company-index" };
  const calls = installFetch(call => reverseResponse(call, [shared]));
  await render(props({ data })); await click("按岗位反查办公地址");
  assert.equal(calls.length, 2);
  assert.equal(dom.document.querySelectorAll(".atlas-reverse-batch-card").length, 2);
  assert.match(dom.document.body.textContent!, /来自其他岗位/);
  assert.doesNotMatch(dom.document.body.textContent!, /已核对岗位|同城已核对/);
});

test("a batch approval is discarded if the expanded job scope changes while the first page stays the same", async () => {
  const value = props({ batchJobIds: [JOB.id, BASE.jobs[1]!.id] });
  const calls = installFetch(call => reverseResponse(call));
  await render(value); await click("连续分批反查（2 岗）"); await check(1);
  assert.equal(button("保存已核对的办公地址").disabled, false);
  await render({ ...value, batchJobIds: [JOB.id, BASE.jobs[2]!.id] });
  assert.equal(checks().length, 0);
  assert.equal(calls.length, 1);
});

test("a changed revision clears a single review without authorizing another network lookup", async () => {
  const calls = installFetch(call => call.path === "/api/network/amap-key"
    ? raw({ configured: false, source: "none" }) : raw({ ok: true, result: lookupResult(JOB.id) }));
  dom.document.body.innerHTML = "<main></main>"; root = createRoot(dom.document.querySelector("main")! as unknown as Element);
  const value = { ...props(), job: JOB, location: BASE.locations.find(loc => loc.id === JOB.locationIds[0])!,
    onConfirmed: () => assert.fail("No automatic confirmation") };
  await act(async () => root!.render(h(AtlasReverseOfficePanel, value)));
  await check();
  await act(async () => root!.render(h(AtlasReverseOfficePanel, { ...value, data: { ...BASE, revision: BASE.revision + 1 } })));
  assert.equal(calls.length, 2);
  assert.equal(checks().length, 0);
  assert.match(dom.document.body.textContent!, /版本已改变|索引已更新/);
});

test("a reverse candidate cannot change country, region, city or district behind the reviewed location", async () => {
  const data = structuredClone(BASE), source = data.locations.find(item => item.id === JOB.locationIds[0])!;
  Object.assign(source, { kind: "office", countryCode: "CN", region: "上海市", city: "上海市", district: "浦东新区" });
  const candidate = { ...syntheticCandidate, city: "上海", district: "浦东新区" };
  const conflicts = [
    { ...candidate, countryCode: "US" }, { ...candidate, region: "浙江省" }, { ...candidate, city: "杭州市" },
    { ...candidate, district: "黄浦区" }, { ...candidate, city: undefined, formattedAddress: "杭州市西湖区某路10号" },
    { ...candidate, district: undefined, formattedAddress: "上海市黄浦区合成路10号" },
  ];
  const calls = installFetch(call => call.path === paths.snapshot ? response(data) : response({}));
  for (const conflict of conflicts) {
    await assert.rejects(confirmReversedOfficeCandidate({ ...props(), jobId: JOB.id, locationId: source.id, candidate: conflict,
      expectedRevision: data.revision }), /地区.*不一致|地区.*冲突/);
  }
  delete source.city; delete source.district; source.raw = "Synthetic office"; source.region = "浙江省";
  await assert.rejects(confirmReversedOfficeCandidate({ ...props(), jobId: JOB.id, locationId: source.id, candidate,
    expectedRevision: data.revision }), /地区.*不一致/);
  assert.deepEqual(calls.map(call => call.path), Array(conflicts.length + 1).fill(paths.snapshot));
});

test("aliases remain selectable, conflicting areas require district review and batch retries bypass the cache", async () => {
  const data = structuredClone(BASE), source = data.locations.find(item => item.id === JOB.locationIds[0])!;
  Object.assign(source, { kind: "unknown", countryCode: "CN", city: "上海市", district: "浦东新区" });
  const candidates = [{ ...syntheticCandidate, id: "wrong", city: "上海市", district: "黄浦区" },
    { ...syntheticCandidate, id: "matched", city: "上海", district: "浦东新区" }];
  const calls = installFetch(call => reverseResponse(call, candidates));
  await render(props({ data })); await click("按岗位反查办公地址");
  assert.match(dom.document.body.textContent!, /先核对地区/);
  assert.equal(checks().some(entry => !entry.disabled), false);
  const selector = dom.document.querySelector<HTMLSelectElement>("select")!;
  await act(async () => { selector.value = "matched"; selector.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  assert.equal(checks()[0]!.disabled, false);
  await click("按岗位反查办公地址");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.body.forceRefresh, true);
});

test("reconfirmation after another decision uses new keys while the original request remains idempotent", async () => {
  const original = { jobId: JOB.id, locationId: JOB.locationIds[0]!, countryCode: "CN", candidate: syntheticCandidate, expectedRevision: 1 };
  const first = await buildReverseOfficeIdempotencyKeys(original);
  const retry = await buildReverseOfficeIdempotencyKeys({ ...original });
  const later = await buildReverseOfficeIdempotencyKeys({ ...original, expectedRevision: 3 });
  assert.deepEqual(first, retry);
  assert.notEqual(first.locationKey, later.locationKey);
  assert.notEqual(first.officeKey, later.officeKey);
});

test("partial lookup errors stay visible in the summary and failed row even without candidates", async () => {
  const error = { ...lookupResult(JOB.id, []), status: "not-found", warnings: ["Synthetic provider unavailable"],
    steps: [{ stage: "map-poi", status: "error", detail: "Synthetic timeout" }] };
  installFetch(() => raw({ ok: true, results: [error, lookupResult(BASE.jobs[1]!.id)] }));
  await render(props({ jobIds: [JOB.id, BASE.jobs[1]!.id] }));
  await click("按岗位反查办公地址");
  assert.match(dom.document.body.textContent!, /失败 1 处/);
  const first = dom.document.querySelector(".atlas-reverse-batch-card")!;
  assert.match(first.textContent!, /Synthetic provider unavailable/);
  assert.match(first.textContent!, /Synthetic timeout/);
  assert.doesNotMatch(first.textContent!, /未匹配到/);
  assert.equal(checks().length, 1);
});

test("the selected location must identify a unique owning listing before its URL can be sent", () => {
  const data = structuredClone(BASE), job = data.jobs[0]!, loc = data.locations.find(item => item.id === job.locationIds[0])!;
  const right = data.listings.find(item => item.id === job.listingIds[0])!;
  const other: typeof right = { ...right, id: "different-listing", canonicalUrl: "https://example.invalid/unrelated", locationIds: ["different-location"], observationIds: [] };
  right.locationIds = [loc.id];
  data.listings.unshift(other); job.listingIds.unshift(other.id);
  assert.equal(buildReverseLookupInputForJob(job, data, loc)?.listingUrl, right.canonicalUrl);
  delete right.locationIds;
  right.observationIds = [loc.evidence[0]!.observationId];
  assert.equal(buildReverseLookupInputForJob(job, data, loc)?.listingUrl, right.canonicalUrl);
  delete other.locationIds;
  other.observationIds = [...right.observationIds];
  assert.equal(buildReverseLookupInputForJob(job, data, loc)?.listingUrl, undefined);
});

test("a scoped reverse lookup sends only the matching location even when a sibling also needs review", async () => {
  const data = structuredClone(BASE);
  const another = { ...data.locations.find(item => item.id === JOB.locationIds[0])!, id: "synthetic-selected-site", raw: "Synthetic selected area" };
  data.locations.push(another);
  data.jobs[0]!.locationIds.push(another.id);
  const calls = installFetch(call => reverseResponse(call));
  await render(props({ data, officeScope: [{ jobId: JOB.id, locationIds: [another.id] }] }));
  await click("按岗位反查办公地址");
  assert.deepEqual(calls.flatMap(call => (call.body.items as { locationId: string }[]).map(i => i.locationId)), [another.id]);
  assert.equal(dom.document.querySelectorAll(".atlas-reverse-batch-card").length, 1);
});

for (const batch of [false, true]) test(`${batch ? "batch" : "single"} review saves an unknown site through one office request backed by SQLite`, async () => {
  const repository = openJobRepository(":memory:", { now: () => NOW });
  try {
    const actorScope = "synthetic-reviewer";
    await repository.importSnapshot(structuredClone(BASE), { actorScope, idempotencyKey: "seed", expectedRevision: 0 });
    const data = await repository.readSnapshot(), job = data.jobs.find(entry => entry.id === JOB.id)!;
    const site = data.locations.find(entry => entry.id === job.locationIds[0])!;
    assert.equal(site.kind, "unknown");
    const snapshots: AtlasDataset[] = [];
    const calls = installFetch(async call => {
      if (call.path === paths.snapshot) return response(await repository.readSnapshot());
      if (call.path === "/api/network/amap-key") return raw({ configured: false, source: "none" });
      if (call.path === "/api/network/reverse-office-lookup") return raw({ ok: true, result: lookupResult(job.id) });
      if (call.path === batchPath) return reverseResponse(call);
      if (call.path === "/api/v1/locations/office-address/preview") return response(await repository.previewOfficeConfirmation(call.body));
      if (call.path === "/api/v1/locations/office-address/confirmations") {
        assert.ok(call.key);
        const input = ConfirmOfficeAddressInputSchema.parse(call.body);
        assert.equal(input.areaProposal?.locationKind, "office");
        assert.equal(input.locationId, site.id);
        return response(await repository.confirmOfficeAddress(input, { actorScope, idempotencyKey: call.key, expectedRevision: input.expectedRevision }));
      }
      assert.fail(`Unexpected route ${call.path}`);
    });
    const options = props({ data, jobIds: [job.id], onSnapshot: snapshot => snapshots.push(snapshot) });
    if (batch) {
      await render(options);
      await click("按岗位反查办公地址");
    } else {
      dom.document.body.innerHTML = "<main></main>";
      root = createRoot(dom.document.querySelector("main")! as unknown as Element);
      await act(async () => root!.render(h(AtlasReverseOfficePanel, {
        ...options, job, location: site, onConfirmed: snapshot => snapshots.push(snapshot),
      })));
    }
    await settled(() => checks().length > 0);
    assert.equal(button("保存此办公地址").disabled, true);
    await check();
    assert.equal((await repository.readSnapshot()).revision, data.revision);
    await click(batch ? "保存已核对的办公地址" : "保存此办公地址");
    await settled(() => snapshots.length === 1);
    assert.deepEqual(calls.filter(call => call.key).map(call => call.path), ["/api/v1/locations/office-address/confirmations"]);
    assert.equal(snapshots[0]!.revision, data.revision + 2);
    const point = snapshots[0]!.locations.find(row => row.id === site.id)!;
    assert.ok(point.userResolution && point.officeResolution);
    assert.deepEqual(point.coordinates, syntheticCandidate.coordinates);
    assert.deepEqual(point.evidence, site.evidence);
  } finally { repository.close(); }
});

test("a rolled back office request cannot replay a mutation, but a fresh review can save the unchanged site", async () => {
  const repo = openJobRepository(":memory:", { now: () => NOW });
  const actorScope = "synthetic-reviewer";
  let attempts = 0;
  const application = createJobApplication({ now: () => NOW, backgroundEnrichment: false, repository: {
    ...repo, async confirmOfficeAddress(input, options) {
      if (++attempts === 1) throw new RepositoryError("storage-error");
      return repo.confirmOfficeAddress(input, options);
    },
  } });
  try {
    await repo.importSnapshot(structuredClone(BASE), { actorScope, idempotencyKey: "seed", expectedRevision: 0 });
    const before = await repo.backup();
    const submit = (call: Call) => application.registry.execute("locations.confirm-office-address", call.body, {
      requestId: "review-site", actorScope, idempotencyKey: call.key!, signal: new AbortController().signal,
      allowedEffects: ["local-write"], budget: { requests: 0, bytes: 1_000_000, timeoutMs: 5000 },
    });
    const calls = installFetch(async call => {
      if (call.path === paths.snapshot) return response(await repo.readSnapshot());
      if (call.path.endsWith("/office-address/preview")) return response(await repo.previewOfficeConfirmation(call.body));
      assert.ok(call.path.endsWith("/office-address/confirmations"));
      return raw(await submit(call));
    });
    const params = { ...props(), jobId: JOB.id, locationId: JOB.locationIds[0]!, candidate: syntheticCandidate,
      expectedRevision: before.dataset.revision };
    await assert.rejects(confirmReversedOfficeCandidate(params), /刷新索引核对/);
    const first = calls.find(call => call.key)!;
    const replay = await submit(first);
    assert.ok(!replay.ok && replay.error.code === "internal-error");
    assert.equal(attempts, 1);
    assert.deepEqual(await repo.backup(), before);
    const saved = await confirmReversedOfficeCandidate(params);
    assert.equal(attempts, 2);
    assert.notEqual(calls.filter(call => call.key).at(-1)!.key, first.key);
    assert.equal(saved.revision, before.dataset.revision + 2);
    assert.deepEqual(saved.location.coordinates, syntheticCandidate.coordinates);
  } finally { await application.shutdown(); repo.close(); }
});
