import assert from 'node:assert/strict';
import test from 'node:test';
import type { SourceDefinition } from '@better-me/opportunities';
import type { SourceAdapter, SourceAdapterRequest, SourceAdapterContext } from '../src/contracts.js';
import { greenhouseAdapter } from '../src/adapters/greenhouse.js';
import { leverAdapter } from '../src/adapters/lever.js';
import { ashbyAdapter } from '../src/adapters/ashby.js';
import { githubJsonAdapter, JsonFieldMappingSchema, mappedJsonAdapter, readJsonField } from '../src/adapters/mapped-json.js';
import { plainText, timeValue } from '../src/adapters/common.js';
import { SourceTransportError } from '../src/transport.js';

const NOW = '2026-10-18T00:00:00.000Z';
const context: SourceAdapterContext = {
  observedAt: NOW, requestId: 'synthetic-request', actorScope: 'synthetic-user', signal: new AbortController().signal,
  budget: { requests: 10, bytes: 100000, timeoutMs: 5000 },
  consumeRequests: () => undefined, consumeBytes: () => undefined, throwIfCancelled: () => undefined,
};
function source(adapter: SourceAdapter, options: SourceDefinition['options'] = {}): SourceDefinition {
  return {
    sourceId: 'synthetic-source', name: 'Synthetic source', adapterId: adapter.adapterId, adapterVersion: '1',
    capabilities: ['list-jobs'], runtime: ['local-service'], entityType: 'job-posting', enabled: true, status: 'active', remoteFilters: [],
    entryUrl: 'https://feeds.example.com/jobs.json', options: { boardToken: 'synthetic-board', companyName: 'Synthetic employer', ...options },
    endpointPolicy: { allowedHosts: ['feeds.example.com'], allowedPathPrefixes: ['/'], requireHttps: true, allowRedirects: false, maxRedirects: 0 },
    attribution: { label: 'Synthetic source', usage: 'metadata', requiresAttribution: true },
    refreshPolicy: { mode: 'manual', minIntervalSeconds: 60, maxRecords: 100, maxPages: 2, requestsPerMinute: 30 },
  };
}
function request(adapter: SourceAdapter, data: unknown, options: SourceDefinition['options'] = {}): SourceAdapterRequest {
  return {
    source: source(adapter, options), scope: { roles: ['TypeScript'], regions: ['Shanghai'], companyNames: [] }, context,
    transport: { request: async ({ url }) => ({ url, status: 200, headers: {}, text: JSON.stringify(data) }) },
  };
}

test('Greenhouse keeps field provenance and source dates, strips active HTML and never verifies status from HTTP 200', async () => {
  const result = await greenhouseAdapter.list(request(greenhouseAdapter, {
    jobs: [{ id: 123, title: '<b>Synthetic engineer</b>', absolute_url: 'https://careers.example.com/jobs/123', company_name: 'Synthetic employer',
      content: '<p>Build TypeScript.</p><script>sendSecrets()</script>', location: { name: 'Shanghai, China' }, first_published: '2026-10-01', updated_at: '2026-10-17T12:00:00Z' }], meta: { total: 1 },
  }));
  assert.equal(result.records.length, 1);
  const record = result.records[0]!;
  assert.equal(record.title, 'Synthetic engineer'); assert.equal(record.description, 'Build TypeScript.');
  assert.equal(record.availability, 'unknown'); assert.equal(record.availabilityBasis, undefined);
  assert.equal(record.sourcePublishedRaw, '2026-10-01'); assert.equal(record.sourcePublishedAt, undefined);
  assert.equal(record.sourceUpdatedAt, '2026-10-17T12:00:00.000Z');
  assert.equal(record.locations[0]!.countryCode, "CN");
  assert.equal(record.locations[0]!.city, "上海");
  assert.equal(record.evidence.some((entry) => entry.selector === 'jobs[0].location.name'), true);
  assert.deepEqual(result.coverage.appliedFilters, []); assert.deepEqual(result.coverage.ignoredFilters, ['roles', 'regions']);
  assert.equal(result.coverage.complete, true);
});

test('invalid source rows produce partial coverage and truncation is not complete enumeration', async () => {
  const input = request(greenhouseAdapter, { jobs: [
    { id: 1, title: 'Valid synthetic role' }, { id: 2, title: '' }, { id: 3, title: 'Beyond budget' },
  ] });
  input.source.refreshPolicy.maxRecords = 2;
  const result = await greenhouseAdapter.list(input);
  assert.equal(result.records.length, 2);
  assert.deepEqual(result.records.map((record) => record.sourceRecordId), ['1', '3']);
  assert.ok(result.warnings.some((warning) => warning.includes('1 downloaded source records failed validation')));
  assert.equal(result.coverage.complete, false); assert.equal(result.coverage.partial, true); assert.equal(result.stopReason, 'record-limit');
  assert.equal(result.coverage.totalAvailable, 3); assert.equal(result.coverage.fetchedRecords, 3);
});

test('Lever pagination and salary keep original currency/interval but do not invent tax/base evidence or ownership', async () => {
  const input = request(leverAdapter, [{
    id: 'synthetic-lever-id', text: 'Synthetic developer', hostedUrl: 'https://jobs.lever.co/synthetic/1', applyUrl: 'https://jobs.lever.co/synthetic/1/apply',
    descriptionPlain: 'Synthetic description', categories: { location: 'US / Canada', allLocations: ['US / Canada'] }, workplaceType: 'remote', country: 'US',
    salaryRange: { min: 85000, max: 175000, currency: 'USD', interval: 'per-year-salary' }, createdAt: 1_700_000_000_000,
  }]);
  input.source.refreshPolicy.maxRecords = 1;
  const result = await leverAdapter.list(input);
  assert.equal(result.nextCursor, '1'); assert.equal(result.coverage.complete, false); assert.equal(result.coverage.partial, false);
  const job = result.records[0]!;
  assert.equal(job.compensations[0]!.currency, 'USD'); assert.equal(job.compensations[0]!.period, 'year');
  assert.equal(job.compensations[0]!.tax, 'unknown'); assert.equal(job.compensations[0]!.kind, 'unknown');
  assert.deepEqual(job.locations, []); assert.deepEqual(job.remoteEligibleRegions, ['US / Canada']);
  assert.equal(job.availability, 'unknown'); assert.equal(job.sourcePublishedAt, '2023-11-14T22:13:20.000Z');
});

test('Ashby regional remote labels remain eligibility areas without invented office coordinates', async () => {
  const result = await ashbyAdapter.list(request(ashbyAdapter, { jobs: [{
    id: 'synthetic-ashby-id', title: 'Synthetic remote role', jobUrl: 'https://jobs.ashbyhq.com/synthetic/1', applyUrl: 'https://jobs.ashbyhq.com/synthetic/1/application',
    location: 'Europe', secondaryLocations: [{ location: 'European Union' }], isRemote: true, workplaceType: 'Remote', descriptionPlain: 'Synthetic responsibilities',
    publishedAt: '2026-10-12T09:00:00Z', compensation: { compensationTierSummary: 'USD 100000–150000 + equity' },
  }] }));
  const job = result.records[0]!;
  assert.deepEqual(job.locations, []); assert.deepEqual(job.remoteEligibleRegions, ['Europe', 'European Union']);
  assert.equal(job.compensations[0]!.kind, 'unknown'); assert.equal(job.compensations[0]!.min, undefined);
  assert.equal(job.availability, 'unknown'); assert.equal(job.sourcePublishedAt, '2026-10-12T09:00:00.000Z');
});

test('finite JSON mapping handles unrelated feed shape and does not upgrade campaigns/links to verified jobs', async () => {
  const input = request(mappedJsonAdapter, { payload: { rows: [{
    identity: 'synthetic-json-id', role: { caption: ['Synthetic campaign', 'Second original direction'], link: 'https://careers.example.com/campaign', employer: 'Synthetic company' },
    places: ['Shanghai', 'Beijing'], wage: '面议', updated: '2026-10-17', html: '<p>Source content</p>',
  }] } }, {
    recordsPath: 'payload.rows', idPath: 'identity', titlePath: 'role.caption', urlPath: 'role.link', companyPath: 'role.employer',
    locationsPath: 'places', salaryTextPath: 'wage', updatedPath: 'updated', descriptionPath: 'html',
  });
  const result = await mappedJsonAdapter.list(input);
  const job = result.records[0]!;
  assert.equal(job.entityType, 'discovery-lead'); assert.equal(job.completeness, 'lead');
  assert.equal(job.title, 'Synthetic campaign / Second original direction');
  assert.equal(job.companyName, 'Synthetic company'); assert.equal(job.description, 'Source content');
  assert.deepEqual(job.locations.map((entry) => entry.raw), ['Shanghai', 'Beijing']);
  assert.equal(job.compensations[0]!.raw, '面议'); assert.equal(job.sourceUpdatedAt, undefined);
  assert.equal(job.availability, 'unknown');
});

test('GitHub configured JSON is forcibly discovery-only, even if a config asks to call it verified posting data', async () => {
  const input = request(githubJsonAdapter, [{ id: 'lead-1', title: 'Synthetic listing', url: 'https://careers.example.com/lead' }], { idPath: 'id', titlePath: 'title', urlPath: 'url', discoveryOnly: false });
  input.source.entryUrl = 'https://raw.githubusercontent.com/example/jobs/main/listings.json';
  const result = await githubJsonAdapter.list(input);
  assert.equal(result.records[0]!.entityType, 'discovery-lead'); assert.equal(result.records[0]!.completeness, 'lead');
});

test('JSON mapping never evaluates paths or traverses prototype/accessor properties', () => {
  for (const titlePath of ['__proto__.x', 'constructor.name', 'x[0]', 'x.*', 'x();process.exit()']) {
    assert.equal(JsonFieldMappingSchema.safeParse({ titlePath }).success, false);
  }
  const object = Object.create({ inherited: 'secret' }) as Record<string, unknown>;
  let accessed = false;
  Object.defineProperty(object, 'getter', { get: () => { accessed = true; return 'secret'; } });
  assert.equal(readJsonField(object, 'inherited'), undefined); assert.equal(readJsonField(object, 'getter'), undefined); assert.equal(accessed, false);
  assert.equal(readJsonField({ data: [{ title: 'Synthetic' }] }, 'data.0.title'), 'Synthetic');
  assert.equal(readJsonField({ 岗位: [{ 名称: '合成岗位' }] }, '岗位.0.名称'), '合成岗位');
});

test('schema drift, invalid board slugs and invented cursors fail explicitly instead of claiming empty success', async () => {
  await assert.rejects(greenhouseAdapter.list(request(greenhouseAdapter, { somethingElse: [] })));
  const bad = request(ashbyAdapter, { jobs: [] }, { boardToken: '../other-company' });
  await assert.rejects(ashbyAdapter.list(bad));
  const invalidCursor = request(leverAdapter, []); invalidCursor.cursor = 'javascript:alert(1)';
  await assert.rejects(leverAdapter.list(invalidCursor));
});

test('encoded HTML is decoded before extraction and impossible dates remain raw instead of rolling into a new day', () => {
  assert.equal(plainText('&amp;lt;p&amp;gt;Synthetic text&amp;lt;/p&amp;gt;&lt;script&gt;sendSecret()&lt;/script&gt;'), 'Synthetic text');
  assert.equal(plainText('<p>Build List&lt;string&gt; and Task&amp;lt;Result&amp;gt;.</p>'), 'Build List<string> and Task<Result>.');
  assert.equal(plainText('<p>Type List<string>, Dictionary<string, List<Result>> and <strong>formatting</strong></p>'),
    'Type List<string>, Dictionary<string, List<Result>> and formatting');
  assert.deepEqual(timeValue('2026-02-30T12:00:00Z'), { raw: '2026-02-30T12:00:00Z' });
  assert.deepEqual(timeValue('2026-10-17'), { raw: '2026-10-17' });
});

test("Lever EU requests its configured endpoint and applies the top-level country only to the primary place", async () => {
  const input = request(leverAdapter, [{ id: "lever-eu", text: "Software Engineer",
    hostedUrl: "https://jobs.eu.lever.co/synthetic/1", country: "FR",
    categories: { location: "Paris", allLocations: ["Paris", "Berlin, Germany", "Unknown satellite"] },
  }]);
  input.source.entryUrl = "https://api.eu.lever.co/v0/postings/synthetic?mode=json";
  const original = input.transport.request;
  input.transport = { request: async request => {
    assert.equal(new URL(request.url).hostname, "api.eu.lever.co");
    return original(request);
  } };
  const result = await leverAdapter.list(input);
  assert.deepEqual(result.records[0]?.locations.map(place => [place.raw, place.countryCode]), [
    ["Paris", "FR"], ["Berlin, Germany", "DE"], ["Unknown satellite", undefined],
  ]);
});

test("Greenhouse splits fully recognized city lists without inventing locations from arbitrary labels", async () => {
  const result = await greenhouseAdapter.list(request(greenhouseAdapter, { jobs: [
    { id: 201, title: "Engineering", location: { name: "上海·苏州" } },
    { id: 202, title: "Design", location: { name: "Office · Innovation hub" } },
  ] }));
  assert.deepEqual(result.records[0]?.locations.map(place => [place.city, place.countryCode]), [["上海", "CN"], ["苏州", "CN"]]);
  assert.deepEqual(result.records[1]?.locations, [{ raw: "Office · Innovation hub" }]);
});


test("Greenhouse salary evidence is retained from explicit published text or structured pay ranges", async () => {
  const response = await greenhouseAdapter.list(request(greenhouseAdapter, { jobs: [
    { id: 1, title: "Published role", content: "&lt;p&gt;Annual Salary Range&lt;/p&gt;&lt;p&gt;USD 50,000–75,000&lt;/p&gt;" },
    { id: 2, title: "Published role", content: "<p>Manage an annual budget of $5,000,000.</p>" },
    { id: 3, title: "Published role", pay_input_ranges: [{ min_cents: 5000000, max_cents: 7500000, currency_type: "USD", title: "NYC Salary Range" }] },
  ] }));
  const [text, noPay, range] = response.records;
  assert.deepEqual(text?.compensations, [{ raw: "Annual Salary Range · USD 50,000–75,000", period: "year", tax: "unknown", kind: "unknown" }]);
  assert.match(text!.evidence.find(item => item.field === "compensations")!.quote!, /USD 50,000/);
  assert.deepEqual(noPay?.compensations, []);
  assert.equal(range?.compensations[0]?.min, 50_000);
  assert.equal(range?.compensations[0]?.max, 75_000);
  assert.equal(range?.compensations[0]?.currency, "USD");
  assert.equal(range?.compensations[0]?.period, "unknown");
  assert.ok(response.records.every(job => job.availability === "unknown"));
});

test("mappedJsonAdapter supports verified same-origin nextPageUrlPath pagination and explicit remoteFlagPath", async () => {
  const pages: Record<string, unknown> = {
    "https://feeds.example.com/jobs.json": {
      data: [{ slug: "job-1", title: "Backend Intern", url: "https://careers.example.com/1", company_name: "Acme", location: "Berlin", remote: true }],
      links: { next: "https://feeds.example.com/jobs.json?page=2" },
    },
    "https://feeds.example.com/jobs.json?page=2": {
      data: [{ slug: "job-2", title: "2026届后端工程师", url: "https://careers.example.com/2", company_name: "Acme", location: "Munich", remote: false }],
      links: { next: null },
    },
  };
  const baseInput = request(mappedJsonAdapter, {}, {
    recordsPath: "data", idPath: "slug", titlePath: "title", urlPath: "url", companyPath: "company_name",
    locationsPath: "location", nextPageUrlPath: "links.next", remoteFlagPath: "remote", enumerationComplete: false, discoveryOnly: false,
  });
  baseInput.transport = { request: async ({ url }) => ({ url, status: 200, headers: {}, text: JSON.stringify(pages[url]) }) };
  const first = await mappedJsonAdapter.list(baseInput);
  assert.ok(first.nextCursor);
  assert.equal(first.records[0]?.workMode, "remote");
  assert.equal(first.records[0]?.employmentType, "internship");
  const second = await mappedJsonAdapter.list({ ...baseInput, cursor: first.nextCursor });
  assert.equal(second.nextCursor, undefined);
  assert.equal(second.records[0]?.sourceRecordId, "job-2");
  assert.equal(second.records[0]?.workMode, "unknown");
  assert.equal(second.records[0]?.employmentType, "campus");
});

test("Greenhouse falls back to compact board index plus targeted detail reads when full-content stream times out", async () => {
  const seenUrls: string[] = [];
  const input = request(greenhouseAdapter, {});
  input.scope = { roles: ["Machine Learning"], regions: ["Shanghai", "China"], companyNames: [] };
  input.context = {
    ...context,
    budget: { requests: 12, bytes: 2_000_000, timeoutMs: 60_000 },
  };
  input.transport = {
    request: async ({ url }) => {
      seenUrls.push(url);
      if (url.endsWith("?content=true")) {
        throw new SourceTransportError("timeout");
      }
      if (url.endsWith("/v1/boards/synthetic-board/jobs")) {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            meta: { total: 2 },
            jobs: [
              {
                id: 1001,
                title: "Account Executive",
                absolute_url: "https://careers.example.com/jobs/1001",
                location: { name: "Barcelona, Spain" },
                metadata: [{ name: "Workplace Type", value: "On-site" }],
              },
              {
                id: 7716341,
                title: "Machine Learning Engineer",
                absolute_url: "https://careers.example.com/jobs/7716341",
                location: { name: "Shanghai, China" },
                metadata: [{ name: "Workplace Type", value: "Hybrid" }],
              },
            ],
          }),
        };
      }
      if (url.endsWith("/v1/boards/synthetic-board/jobs/7716341")) {
        return {
          url,
          status: 200,
          headers: {},
          text: JSON.stringify({
            id: 7716341,
            title: "Machine Learning Engineer",
            absolute_url: "https://careers.example.com/jobs/7716341",
            location: { name: "Shanghai, China" },
            metadata: [{ name: "Workplace Type", value: "Hybrid" }],
            content: "<p>Build distributed Machine Learning systems in Shanghai.</p>",
          }),
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  };

  const result = await greenhouseAdapter.list(input);
  assert.deepEqual(seenUrls, [
    "https://boards-api.greenhouse.io/v1/boards/synthetic-board/jobs?content=true",
    "https://boards-api.greenhouse.io/v1/boards/synthetic-board/jobs",
    "https://boards-api.greenhouse.io/v1/boards/synthetic-board/jobs/7716341",
  ]);
  assert.equal(result.records.length, 2);
  assert.equal(result.records[0]?.completeness, "excerpt");
  assert.equal(result.records[0]?.workMode, "on-site");
  assert.equal(result.records[1]?.completeness, "detail");
  assert.equal(result.records[1]?.workMode, "hybrid");
  assert.match(result.records[1]?.description ?? "", /Machine Learning systems/);
  assert.equal(result.coverage.partial, true);
  assert.ok(result.warnings.some((w) => w.includes("fell back to compact board index")));
});

function compactGreenhouse({
  count = 46, requests = 80, rpm = 10, limit = 100, timeoutMs = 120_000,
  onDetail,
}: {
  count?: number; requests?: number; rpm?: number; limit?: number; timeoutMs?: number;
  onDetail?: (id: number, signal: AbortSignal) => void | Promise<void>;
} = {}) {
  const rows = Array.from({ length: count }, (_, index) => ({
    id: 1001 + index, title: `Posting ${index}`, absolute_url: `https://careers.example.com/jobs/${1001 + index}`,
    location: { name: 'Shanghai, China' },
  }));
  const sent: Array<{ url: string; timeoutMs: number }> = [];
  const abort = new AbortController();
  const input = request(greenhouseAdapter, {});
  input.source = { ...input.source, refreshPolicy: { ...input.source.refreshPolicy, maxRecords: limit, requestsPerMinute: rpm } };
  input.scope = { roles: [], regions: [], companyNames: [] };
  input.context = { ...context, signal: abort.signal, budget: { requests, bytes: 2_000_000, timeoutMs },
    throwIfCancelled: () => { if (abort.signal.aborted) throw new SourceTransportError('cancelled'); },
  };
  input.transport = { request: async ({ url, context }) => {
    context.throwIfCancelled();
    context.consumeRequests();
    sent.push({ url, timeoutMs: context.budget.timeoutMs });
    if (url.endsWith('?content=true')) throw new SourceTransportError('timeout');
    if (url.endsWith('/jobs')) return { url, status: 200, headers: {}, text: JSON.stringify({ jobs: rows }) };
    const id = Number(new URL(url).pathname.split('/').at(-1));
    await onDetail?.(id, context.signal);
    return { url, status: 200, headers: {}, text: JSON.stringify({ ...rows.find(row => row.id === id), content: `<p>Published requirements for role ${id}.</p>` }) };
  } };
  return { rows, sent, abort, input };
}

test('Greenhouse compact completion advances to unvisited IDs until same 46 postings have real JD evidence', async () => {
  const { input, rows, sent } = compactGreenhouse();
  const collected = new Map<string, string>();
  let cursor: string | undefined;
  let passes = 0;
  do {
    sent.length = 0;
    const result = await greenhouseAdapter.list({ ...input, ...(cursor ? { cursor } : {}) });
    assert.equal(result.records.length, 46);
    assert.equal(result.coverage.fetchedRecords, 46);
    assert.deepEqual(result.records.map(record => record.sourceRecordId), rows.map(row => String(row.id)));
    const full = result.records.filter(record => record.completeness === 'detail');
    assert.equal(full.length, Math.min(passes === 0 ? 8 : 9, 46 - collected.size));
    for (const record of full) {
      assert.equal(collected.has(record.sourceRecordId!), false, 'a continuation must not spend its budget on already processed IDs');
      assert.match(record.description!, /Published requirements/);
      collected.set(record.sourceRecordId!, record.description!);
    }
    assert.ok(sent.length <= 10);
    assert.equal(sent.some(({ url }) => url.endsWith('?content=true')), passes === 0);
    assert.equal(result.coverage.partial, collected.size !== 46);
    assert.match(result.warnings.join(' '), new RegExp(`正文已读取 ${collected.size}/46`));
    cursor = result.resumeCursor;
  } while (++passes < 10 && cursor);
  assert.equal(collected.size, 46);
  assert.equal(passes, 6);
});

test('Greenhouse compact resumes only on the same board, selection limit and scope', async () => {
  const { input, rows, sent } = compactGreenhouse({ count: 12, requests: 4, limit: 5 });
  const first = await greenhouseAdapter.list(input);
  assert.equal(first.records.length, 5);
  assert.equal(first.records.filter(record => record.description).length, 2);
  assert.equal(first.coverage.partial, true);
  assert.equal(first.stopReason, 'record-limit');
  assert.ok(first.resumeCursor);
  sent.length = 0;
  const differentScope = { ...input.scope, roles: ['Engineer'] };
  await assert.rejects(async () => greenhouseAdapter.list({ ...input, cursor: first.resumeCursor, scope: differentScope }), { code: 'source-changed' });
  assert.equal(sent.filter(x => !x.url.endsWith('/jobs')).length, 0);
  await assert.rejects(async () => greenhouseAdapter.list({ ...input, cursor: first.resumeCursor, source: { ...input.source, options: { ...input.source.options, boardToken: 'another-board' } } }), { code: 'source-changed' });
  await assert.rejects(async () => greenhouseAdapter.list({ ...input, cursor: first.resumeCursor, source: { ...input.source, refreshPolicy: { ...input.source.refreshPolicy, maxRecords: 6 } } }), { code: 'source-changed' });
  rows[0]!.title = 'Changed scope evidence';
  await assert.rejects(async () => greenhouseAdapter.list({ ...input, cursor: first.resumeCursor }), { code: 'source-changed' });
});

test('Greenhouse compact preserves the index and cursor on 429, and hard cancellation never queues another read', async () => {
  let rateLimited = true;
  const { input, sent } = compactGreenhouse({ count: 9, onDetail: (id) => {
    if (id === 1003 && rateLimited) throw new SourceTransportError('rate-limited', 429, 27);
  } });
  const first = await greenhouseAdapter.list(input);
  assert.equal(first.records.filter(row => row.description).length, 2);
  assert.equal(first.records.length, 9);
  assert.equal(first.stopReason, 'rate-limit');
  assert.ok(first.resumeCursor);
  assert.match(first.warnings.join(' '), /27 秒后/);
  assert.equal(sent.filter(({ url }) => /\/jobs\/\d+$/.test(url)).length, 3);
  sent.length = 0;
  const second = await greenhouseAdapter.list({ ...input, cursor: first.resumeCursor });
  assert.equal(first.resumeCursor, second.resumeCursor, '429 cannot advance over an unprocessed posting');
  assert.equal(sent.length, 2, 'one compact index read and the first 429 stop');
  rateLimited = false;
  const resumed = await greenhouseAdapter.list({ ...input, cursor: second.resumeCursor });
  assert.equal(resumed.records.filter(row => row.description).length, 7);
  assert.equal(resumed.resumeCursor, undefined);

  const fixture = compactGreenhouse({ count: 12, onDetail: () => fixture.abort.abort() });
  await assert.rejects(greenhouseAdapter.list(fixture.input), { code: 'cancelled' });
  assert.equal(fixture.sent.length, 3);
});

test('Greenhouse compact does not skip a detail when the local rate window expired before dispatch', async () => {
  const { input } = compactGreenhouse({ count: 10, requests: 4 });
  const initial = await greenhouseAdapter.list(input);
  assert.ok(initial.resumeCursor);
  const outbound = input.transport;
  let waitExpired = true;
  const delayed = { ...input, transport: { request: async (out: Parameters<typeof outbound.request>[0]) => {
    if (waitExpired && out.url.endsWith('/jobs/1003')) throw new SourceTransportError('timeout');
    return outbound.request(out);
  } } };
  const first = await greenhouseAdapter.list({ ...delayed, cursor: initial.resumeCursor });
  const second = await greenhouseAdapter.list({ ...delayed, cursor: first.resumeCursor });
  assert.equal(first.resumeCursor, initial.resumeCursor, 'without dispatch, the timeout cannot count as an attempt');
  assert.equal(second.resumeCursor, initial.resumeCursor);
  waitExpired = false;
  const resumed = await greenhouseAdapter.list({ ...delayed, cursor: second.resumeCursor });
  assert.deepEqual(resumed.records.filter(job => job.description).map(job => job.sourceRecordId), ['1003','1004','1005']);
});

test('Greenhouse bulk HTTP 200 with whitespace and absent descriptions does not report a complete JD read', async () => {
  const detail = { id: 1001, title: 'Synthetic developer', content: '<p>Meaningful requirements.</p>', location: { name: 'Shanghai, China' } };
  const missing = [
    { id: 1002, title: 'Whitespace JD', content: '<p> &nbsp; </p>', location: { name: 'Madrid, Spain' } },
    { id: 1003, title: 'Missing JD', location: { name: 'Madrid, Spain' } },
  ];
  const input = request(greenhouseAdapter, { jobs: [detail, ...missing], meta: { total: 3 } });
  const watched: string[] = [];
  const transport = input.transport;
  input.transport = { request: out => { watched.push(out.url); return transport.request(out); } };
  input.scope = { roles: [], regions: [], companyNames: [] };
  const result = await greenhouseAdapter.list(input);
  assert.equal(result.coverage.fetchedRecords, 3);
  assert.equal(result.records.length, 3);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.coverage.partial, true);
  assert.deepEqual(result.coverage.detailProgress, { read: 1, remaining: 0, unavailable: 2 });
  assert.deepEqual(result.records.map(record => record.completeness), ['detail', 'excerpt', 'excerpt']);
  assert.equal(result.resumeCursor, undefined, "the receipt must not claim an unscheduled continuation");
  assert.equal(watched.length, 1, "report missing source evidence without silently taking more network routes");
  assert.match(result.warnings.join(' '), /缺少可读正文/);

  const outOfScope = await greenhouseAdapter.list({ ...input, scope: { roles: [], regions: ['Shanghai'], companyNames: [] } });
  assert.equal(outOfScope.coverage.complete, true);
  assert.equal(outOfScope.coverage.detailProgress, undefined);
  const good = await greenhouseAdapter.list(request(greenhouseAdapter, { jobs: [detail] }));
  assert.equal(good.coverage.complete, true);
  assert.equal(good.coverage.detailProgress, undefined);
  const empty = await greenhouseAdapter.list(request(greenhouseAdapter, { jobs: [], meta: { total: 0 } }));
  assert.equal(empty.coverage.complete, true);
  assert.equal(empty.coverage.detailProgress, undefined);
});
