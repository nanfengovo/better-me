import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createToolRegistry, queryJobs, type ToolResult, type TrustedToolContext } from "@better-me/opportunities";
import { assessJobWatchMatch, expandWebJobDiscovery, type JobWatchConfig, type JobWatchStatus, type OfficialJobDiscoveryCandidate, type SourceTransport, type SourceTransportResponse } from "@better-me/source-adapters";
import { createBackgroundJobWatch } from "../src/background-job-watch.ts";
import { openJobRepository, RepositoryError } from "../src/repository.ts";
import { createJobHttpServer } from "../src/http.ts";
import type { ImportReceipt } from "../src/repository-schema.ts";

const config: JobWatchConfig = { intervalMinutes: 30, criteria: { role: "软件工程师", skills: ["C#"], secondarySkills: ["Python", "React"],
  region: "中国", preferForeignEmployer: true, preferLowTravel: true } };
const base: OfficialJobDiscoveryCandidate = {
  url: "https://careers.example.org/job/software", jobId: "req1", title: "Software Engineer", company: "Example",
  description: "Requirements:\n3+ years of professional experience in C# and .NET.\nNo travel required.",
  location: "Shanghai, China", verification: "official-detail", verificationEvidence: "Employer career site", matchedSkills: ["C#"],
  travel: "not-required", travelEvidence: "No travel required.", employerNature: "foreign-disclosed",
  employerNatureEvidence: "We are a German company.", availability: "open",
};
const other = (changes: Partial<OfficialJobDiscoveryCandidate>): OfficialJobDiscoveryCandidate => ({ ...base, ...changes });
const sample = (job: OfficialJobDiscoveryCandidate) => assessJobWatchMatch(job, config.criteria);
test("requires official open postings, real primary-skill requirements and employer evidence before alerting", () => {
  assert.equal(sample(base)?.tier, "priority");
  assert.match(sample(base)!.skillEvidence[0]!.quote, /experience in C#/);
  assert.equal(sample(other({ description: "Qualifications:\nExperience with .NET framework.\nNo travel required." }))?.tier, "priority");
  const optional = other({ description: "Qualifications:\n5+ years C++ experience required.\nThe following skills are optional & would be added advantage.\nC# development experience." });
  assert.equal(sample(optional)?.tier, "related");
  assert.equal(sample(optional)?.skillEvidence.length, 0);
  assert.equal(sample(other({ description: "Responsibilities:\nMaintain C# platform.\nQualifications:\n5 years of Java experience." }))?.tier, "related");
  assert.equal(sample(other({ description: "任职要求：\n熟练掌握 C#。\n加分项：\nPython经验。", title: "软件工程师" }))?.tier, "priority");
  assert.equal(sample(other({ travel: "unknown", travelEvidence: undefined }))?.tier, "confirm");
  assert.equal(sample(other({ travel: "required", travelEvidence: "15% travel." }))?.tier, "related");
  assert.equal(sample(other({ travel: "mentioned", travelEvidence: "Could travel domestically or internationally." }))?.tier, "related");
  assert.equal(sample(other({ employerNature: "unknown", employerNatureEvidence: undefined }))?.tier, "related");
  assert.equal(sample(other({ availability: "unknown" })), undefined);
  assert.equal(sample(other({ verification: "unverified-lead" })), undefined);
});

test("a remote product description does not trigger a remote work alert", () => {
  const rules: NonNullable<JobWatchConfig["rules"]> = [
    { id: "remote", label: "远程", mode: "require", match: ["远程办公", "远程工作", "全远程", "fully remote"], exempt: ["不支持远程", "不可远程", "不接受远程"] },
  ];
  const criteria = { role: "Software Engineer", skills: [] };
  const match = (description: string) => assessJobWatchMatch(other({ description }), criteria, rules);
  assert.equal(match("负责远程办公软件的研发。")?.tier, "confirm");
  assert.equal(match("远程办公SaaS产品研发")?.tier, "confirm");
  assert.equal(match("研发和交付办公产品，远程办公")?.tier, "confirm");
  assert.equal(match("本岗位支持远程办公。")?.tier, "priority");
  assert.equal(match("研发和交付办公产品，可远程办公")?.tier, "priority");
  assert.equal(match("本岗位不可远程。")?.tier, "related");
  for (const description of ["远程办公：不支持", "是否支持远程办公：否", "远程工作：否", "目前不支持远程", "团队不接受远程"]) {
    const result = match(description);
    assert.equal(result?.tier, "related", description);
    assert.deepEqual(result.ruleEvidence, [{ ruleId: "remote", quote: description }]);
  }
});

function context(actorScope = "local-owner"): TrustedToolContext {
  return { requestId: randomUUID(), idempotencyKey: randomUUID(), actorScope, allowedEffects: ["read-index", "local-write"],
    budget: { requests: 0, bytes: 8 * 1024 * 1024, timeoutMs: 5000 }, signal: new AbortController().signal };
}
function success<T>(result: ToolResult<T>): T { assert.ok(result.ok, JSON.stringify(result)); return result.value; }

test("a conversation watch retains its rules across restart and sends only public criteria to discovery", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-intent-watch-"));
  const repo = openJobRepository(":memory:");
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  const rules: NonNullable<JobWatchConfig["rules"]> = [{ id: "onsite", label: "排除长期驻场", mode: "exclude", match: ["长期驻场"], exempt: [] }];
  const criteria = { role: "Software Engineer", skills: [], region: "上海" };
  const expected = ["需长期驻场", "无需长期驻场", "参与产品开发"];
  const noopTransport: SourceTransport = { async request() { throw new Error("Unexpected network request"); } };
  const makeWatch = () => createBackgroundJobWatch({ databasePath: join(directory, "watch.sqlite"), repository: repo, transport: noopTransport, detailTransport: noopTransport, autoStart: false,
    seed: async (input, { context }) => {
      assert.deepEqual(input, criteria);
      return { observedAt: context.observedAt, status: "complete", candidates: expected.map((description, i) =>
        other({ description, jobId: "job" + i, url: "https://careers.example.org/job/" + i })), queries: [], warnings: [] };
    },
  });
  let worker = makeWatch();
  try {
    const registry = createToolRegistry([...worker.definitions]);
    success(await registry.execute("jobs.watch-start", { ...handle, config: { criteria, rules, intervalMinutes: 30 } }, context()));
    await worker.runDue();
    await worker.stop();
    worker = makeWatch();
    const restored = createToolRegistry([...worker.definitions]);
    const result = success(await restored.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
    assert.deepEqual(result.config.rules, rules);
    assert.deepEqual([result.total, result.priority, result.confirm, result.unread], [3, 1, 1, 2]);
    const byId = new Map(result.hits?.map(hit => [hit.job.jobId, hit]));
    assert.equal(byId.get("job0")?.match.tier, "related");
    assert.equal(byId.get("job0")?.unread, false);
    assert.deepEqual(byId.get("job1")?.match.ruleEvidence, [{ ruleId: "onsite", quote: "无需长期驻场" }]);
    assert.equal(byId.get("job2")?.match.tier, "confirm");
  } finally {
    await worker.stop();
    repo.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("durable automatic rounds resume after restart and acknowledge only selected alerts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-"));
  const repo = openJobRepository(":memory:");
  const transport = { request: async () => { throw new Error("fixture: network must not be called"); } };
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  let now = Date.parse("2026-11-21T04:00:00Z");
  let seedCalls = 0, expandCalls = 0;
  let researchGate: (() => void) | undefined;
  const make = () => createBackgroundJobWatch({
    databasePath: join(directory, "watch.sqlite"), repository: repo, transport, detailTransport: transport,
    now: () => now, autoStart: false, expansionIntervalMs: 1000,
    seed: async (_input, { context }) => {
      seedCalls++;
      return { observedAt: context.observedAt, status: "partial", candidates: [base,
        other({ jobId: "optional", url: "https://careers.example.org/job/optional", description: "Requirements:\nC++ required.\nOptional skills:\nC#." })], queries: [], warnings: [] };
    },
    expand: async (_input, cursor, { context }) => {
      expandCalls++;
      assert.equal(cursor.round, expandCalls > 2 ? expandCalls - 2 : expandCalls - 1, "cursor survives stop, reopen, and a cancelled expansion");
      cursor.round++;
      cursor.visited.add("https://new.example.org/careers/" + expandCalls);
      if (researchGate) await new Promise<void>(resolve => { const prior = researchGate; researchGate = () => { prior?.(); resolve(); }; });
      context.throwIfCancelled();
      cursor.closedUrls = expandCalls === 3 ? [base.url] : [];
      return { observedAt: context.observedAt, status: "partial", candidates: [base,
        other({ jobId: "req-2", url: "https://second.example.org/jobs/backend", company: "Second", title: "Backend Engineer",
          travel: "unknown", travelEvidence: undefined })], queries: [], warnings: [] };
    },
  });
  let worker = make();
  let registry = createToolRegistry([...worker.definitions]);
  const read = async () => success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
  try {
    success(await registry.execute("jobs.watch-start", { ...handle, config }, context()));
    assert.equal((await read()).phase, "scheduled");
    await worker.runDue();
    const first = await read();
    assert.equal(first.unread, 1);
    assert.equal(first.priority, 1);
    assert.equal(first.total, 2);
    assert.ok(first.latestAlertAt);
    assert.equal(first.hits?.[0]?.job.candidateId, undefined);
    const wrongHandle = await registry.execute("jobs.watch-status", { ...handle, watchKey: randomUUID() }, context());
    assert.ok(!wrongHandle.ok && wrongHandle.error.code === "not-authorized");
    const wrongActor = await registry.execute("jobs.watch-status", handle, context("other-owner"));
    assert.ok(!wrongActor.ok && wrongActor.error.code === "not-authorized");
    success(await registry.execute("jobs.watch-ack", { ...handle, hitIds: [first.hits![0]!.id] }, context()));
    assert.equal((await read()).unread, 0);
    await worker.stop();
    worker = make(); registry = createToolRegistry([...worker.definitions]);
    assert.equal((await read()).rounds, 1);
    now += 2000;
    await worker.runDue();
    const second = await read();
    assert.equal(seedCalls, 1);
    assert.equal(expandCalls, 1);
    assert.equal(second.rounds, 2);
    assert.equal(second.pages, 1);
    assert.equal(second.total, 3);
    assert.equal(second.unread, 1, "rediscovery does not alert on the already read job");
    assert.equal(second.confirm, 1);
    const matches = success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0, view: "matches" }, context()));
    const related = success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0, view: "related" }, context()));
    assert.equal(matches.hits?.length, 2);
    assert.equal(related.hits?.length, 1);
    assert.equal(second.hits?.[0]?.job.company, "Second");
    success(await registry.execute("jobs.watch-ack", { ...handle, hitIds: [second.hits![0]!.id] }, context()));
    assert.equal((await read()).unread, 0);
    // Pause must cancel an in-flight read and prevent stale results from committing.
    researchGate = () => {};
    now += 2000;
    const running = worker.runDue();
    for (let attempt = 0; attempt < 20 && (expandCalls as number) !== 2; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(expandCalls, 2);
    success(await registry.execute("jobs.watch-enable", { ...handle, enabled: false }, context()));
    researchGate!();
    await running;
    const paused = await read();
    assert.equal(paused.phase, "paused");
    assert.equal(paused.rounds, 2);
    assert.equal(paused.nextRunAt, undefined);
    now += 60_000;
    await worker.runDue();
    assert.equal(expandCalls, 2);
    researchGate = undefined;
    success(await registry.execute("jobs.watch-enable", { ...handle, enabled: true }, context()));
    await worker.runDue();
    assert.equal((await read()).rounds, 3);
    assert.equal((await read()).priority, 0, "explicitly closed postings leave the review list");
    now += 2000;
    await worker.runDue();
    assert.equal((await read()).priority, 1);
    assert.equal((await read()).unread, 0, "a rediscovered, already alerted posting does not notify again");
    assert.deepEqual((await repo.readSnapshot()).jobs, []);
    assert.deepEqual((await repo.readSnapshot()).sources, []);
  } finally {
    await worker.stop(); repo.close(); rmSync(directory, { force: true, recursive: true });
  }
});

test("source-scoped identities migrate legacy hits and join same-source URL aliases without overwriting other publishers", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-legacy-"));
  const databasePath = join(directory, "legacy.sqlite");
  const repo = openJobRepository(":memory:");
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  const watchConfig: JobWatchConfig = { ...config, criteria: { role: "Software Engineer", skills: ["C#"], preferLowTravel: true } };
  const first = other({ url: "https://jobs.lever.co/first-company/posting-a", description: "Qualifications:\nC# required.\nFrequent travel is required, with occasional training.", travel: "low-frequency", travelEvidence: "occasional training" });
  const oldId = "b".repeat(64);
  const firstAt = Date.parse("2026-11-25T04:00:00Z");
  const legacy = new DatabaseSync(databasePath);
  try {
    legacy.exec(`CREATE TABLE job_watch (id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, actor_scope TEXT NOT NULL, config TEXT NOT NULL,
      phase TEXT NOT NULL, enabled INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0, next_at INTEGER, last_at INTEGER,
      rounds INTEGER NOT NULL DEFAULT 0, pages INTEGER NOT NULL DEFAULT 0, pending_pages INTEGER NOT NULL DEFAULT 0,
      cursor TEXT, warnings TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE job_watch_hit (watch_id TEXT NOT NULL REFERENCES job_watch(id) ON DELETE CASCADE,
      id TEXT NOT NULL, url TEXT NOT NULL, company TEXT NOT NULL, job TEXT NOT NULL, match TEXT NOT NULL, tier TEXT NOT NULL,
      first_at INTEGER NOT NULL,last_at INTEGER NOT NULL, unread INTEGER NOT NULL, alerted INTEGER NOT NULL,
      PRIMARY KEY(watch_id,id), UNIQUE(watch_id,url));`);
    legacy.prepare("INSERT INTO job_watch(id,key_hash,actor_scope,config,phase,enabled,next_at) VALUES(?,?,? ,?,'scheduled',1,?)")
      .run(handle.watchId, createHash("sha256").update(handle.watchKey).digest("hex"), "local-owner", JSON.stringify(watchConfig), firstAt + 1_000);
    legacy.prepare("INSERT INTO job_watch_hit VALUES(?,?,?,?,?,?,'priority',?,?,1,1)")
      .run(handle.watchId, oldId, first.url, "example", JSON.stringify(first),
        JSON.stringify({ tier: "priority", skillEvidence: [], foreignConfirmed: true, secondaryMatches: [] }), firstAt, firstAt);
  } finally { legacy.close(); }
  const firstAlias = { ...first, url: "https://jobs.lever.co/first-company/posting-a-localized" };
  const second = other({ url: "https://jobs.lever.co/second-company/posting-b", title: "Senior Software Engineer" });
  const transport = { request: async () => { throw new Error("Unexpected public network request"); } };
  let close = false, now = firstAt + 1_000;
  const worker = createBackgroundJobWatch({ databasePath, repository: repo, transport, detailTransport: transport, now: () => now,
    autoStart: false, expansionIntervalMs: 1000, seed: async (_input, { context }) => ({
      observedAt: context.observedAt, status: "partial", queries: [], warnings: [], candidates: [firstAlias, second],
    }),
    expand: async (_input, _state, { context }) => ({
      observedAt: context.observedAt, status: "complete", queries: [], warnings: [], candidates: [],
      ...(close ? { closures: [{ url: first.url, evidenceUrl: first.url, reason: "page-disclosure" as const, observedAt: context.observedAt }] } : {}),
    }),
  });
  const registry = createToolRegistry([...worker.definitions]);
  const read = async () => success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
  try {
    const migrated = await read();
    assert.equal(migrated.hits?.[0]?.id, oldId);
    assert.equal(migrated.hits?.[0]?.job.travel, "required");
    assert.equal(migrated.hits?.[0]?.unread, false);
    assert.equal(migrated.priority, 0);
    await worker.runDue();
    const results = await read();
    assert.equal(results.total, 2);
    assert.equal(results.hits?.find(hit => hit.job.url === firstAlias.url)?.id, oldId);
    assert.equal(results.hits?.find(hit => hit.job.url === firstAlias.url)?.firstSeenAt, new Date(firstAt).toISOString());
    close = true;
    now += 1000;
    await worker.runDue();
    assert.deepEqual((await read()).hits?.map(hit => hit.job.url), [second.url]);
  } finally {
    await worker.stop(); repo.close(); rmSync(directory, { force: true, recursive: true });
  }
});

test("Workday temporary failures remain open across restart until a matching closed detail reaches the SQLite inbox", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-workday-"));
  const repo = openJobRepository(":memory:");
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  const url = "https://example.wd3.myworkdayjobs.com/External/job/Shanghai/Software-Engineer_REQ1";
  const apiUrl = "https://example.wd3.myworkdayjobs.com/wday/cxs/example/External/job/Shanghai/Software-Engineer_REQ1";
  const displayUrl = url.replace("/External/", "/en-US/External/") + "?source=referral";
  const job = other({ url: displayUrl, detailEvidenceUrl: apiUrl, jobId: "REQ1" });
  let now = Date.parse("2026-11-25T03:00:00Z");
  let reads = 0;
  const transport: SourceTransport = { async request({ url: requestUrl }): Promise<SourceTransportResponse> {
    assert.equal(requestUrl, apiUrl, "only the verified Workday detail is read");
    reads++;
    if (reads === 1) return { url: requestUrl, status: 503, headers: { "retry-after": "30" }, text: "" };
    return { url: requestUrl, status: 200, headers: { "content-type": "application/json" }, text: JSON.stringify({
      jobPostingInfo: { title: job.title, jobReqId: job.jobId, jobPostingSiteId: "External", externalUrl: url,
        jobDescription: job.description, location: "Shanghai", canApply: false, posted: true },
      hiringOrganization: { name: job.company },
    }) };
  } };
  const make = () => createBackgroundJobWatch({
    databasePath: join(directory, "watch.sqlite"), repository: repo, transport, detailTransport: transport,
    now: () => now, autoStart: false, expansionIntervalMs: 1000,
    searchProvider: { async search() { return { results: [], partial: false }; } },
    seed: async (_input, { context }) => ({ observedAt: context.observedAt, status: "partial", queries: [], warnings: [], candidates: [job] }),
  });
  let worker = make();
  let registry = createToolRegistry([...worker.definitions]);
  const read = async () => success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
  try {
    const { region: _region, ...criteria } = config.criteria;
    success(await registry.execute("jobs.watch-start", { ...handle, config: { ...config, criteria } }, context()));
    await worker.runDue();
    const initial = await read();
    assert.equal(initial.priority, 1);
    const hit = initial.hits![0]!;
    const saved = success(await registry.execute<{ jobId: string; snapshotId: string }>("jobs.watch-import",
      { ...handle, hitId: hit.id, lastObservedAt: hit.lastObservedAt }, context()));
    assert.equal((await repo.readSnapshot()).jobs[0]?.status, "open");
    now += 1000;
    await worker.runDue();
    const waiting = await read();
    assert.equal(waiting.priority, 1);
    assert.equal((await repo.readSnapshot()).jobs[0]?.status, "open");
    assert.equal(waiting.crawl?.retrying, 1);
    assert.equal(waiting.crawl?.nextRetryAt, now + 30_000);
    await worker.stop();
    worker = make(); registry = createToolRegistry([...worker.definitions]);
    now += 1000;
    await worker.runDue();
    assert.equal(reads, 1, "restart does not bypass Retry-After");
    assert.equal((await read()).priority, 1);
    now += 29_000;
    await worker.runDue();
    assert.equal(reads, 2);
    const closed = await read();
    assert.equal(closed.priority, 0);
    assert.equal(closed.unread, 0);
    assert.equal(closed.crawl?.closed, 1);
    const indexed = await repo.readSnapshot();
    const indexedJob = indexed.jobs.find(item => item.id === saved.jobId);
    assert.equal(indexedJob?.status, "closed");
    assert.equal(indexedJob?.selectedSnapshotId, saved.snapshotId);
    assert.equal(indexed.snapshots.length, 1);
    assert.equal(indexed.observations.filter(item => item.availability === "closed").length, 1);
    assert.equal(indexed.observations.find(item => item.availability === "closed")?.rawText, apiUrl);
    assert.equal((await queryJobs(indexed, {})).totalJobs, 0);
    assert.equal((await queryJobs(indexed, { statuses: ["closed"] })).items[0]?.job.id, saved.jobId);
  } finally { await worker.stop(); repo.close(); rmSync(directory, { force: true, recursive: true }); }
});

test("single-hit import is actor and version bound and replays its exact saved JD after reopening", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-save-"));
  const repo = openJobRepository(":memory:");
  const transport = { request: async () => { throw new Error("Fixture: no external request"); } };
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  const now = Date.parse("2026-11-25T03:00:00Z");
  const make = () => createBackgroundJobWatch({ databasePath: join(directory, "watch.sqlite"), repository: repo, transport, detailTransport: transport,
    now: () => now, autoStart: false, seed: async (_input, { context }) => ({ observedAt: context.observedAt, status: "partial", queries: [], warnings: [],
      candidates: [base, other({ url: "https://other.example.org/job/2", jobId: "2" })] }) });
  let worker = make();
  let registry = createToolRegistry([...worker.definitions]);
  const token = "synthetic-watch-import-service-token";
  const http = createJobHttpServer({ port: 0, token, allowedOrigins: [], registry });
  const writeContext = { ...context(), idempotencyKey: "explicit-single-inbox-save" };
  type Saved = { receipt: ImportReceipt; jobId: string; snapshotId: string; description: string; title: string; url: string };
  try {
    success(await registry.execute("jobs.watch-start", { ...handle, config }, context()));
    await worker.runDue();
    const status = success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
    const hit = status.hits!.find(item => item.job.url === base.url)!;
    const request = { ...handle, hitId: hit.id, lastObservedAt: hit.lastObservedAt };
    const foreign = await registry.execute("jobs.watch-import", request, context("other-owner"));
    assert.ok(!foreign.ok && foreign.error.code === "not-authorized");
    const stale = await registry.execute("jobs.watch-import", { ...request, lastObservedAt: new Date(now - 1).toISOString() }, context());
    assert.ok(!stale.ok && stale.error.code === "stale-version");
    const injected = await registry.execute("jobs.watch-import", { ...request, description: "Injected" }, context());
    assert.ok(!injected.ok && injected.error.code === "invalid-input");
    const address = await http.listen();
    const post = (serviceToken: string) => fetch(address.url + "/api/v1/jobs/watch/import", { method: "POST", headers: {
      authorization: "Bearer " + serviceToken, "content-type": "application/json", "idempotency-key": writeContext.idempotencyKey,
    }, body: JSON.stringify(request) });
    assert.equal((await post("unauthorized")).status, 401);
    const response = await post(token);
    assert.equal(response.status, 200);
    const saved = success(await response.json() as ToolResult<Saved>);
    assert.equal(saved.description, base.description);
    assert.equal(saved.jobId, saved.receipt.jobIds[0]);
    assert.equal(saved.snapshotId, saved.receipt.snapshotIds[0]);
    assert.equal((await repo.readSnapshot()).jobs.length, 1);
    assert.ok((await repo.readSnapshot()).sources.every(source => !source.enabled));
    await worker.stop();
    worker = make(); registry = createToolRegistry([...worker.definitions]);
    success(await registry.execute("jobs.watch-start", { ...handle, config: { ...config, criteria: { ...config.criteria, skills: ["Java"] } } }, context()));
    assert.deepEqual(success(await registry.execute<Saved>("jobs.watch-import", request, writeContext)), saved);
    assert.equal((await repo.readSnapshot()).observations.length, 1);
  } finally { await http.close(); await worker.stop(); repo.close(); rmSync(directory, { force: true, recursive: true }); }
});

test("SQLite commits a discovery checkpoint before an interrupted batch finishes and restores its frontier", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-checkpoint-"));
  const repo = openJobRepository(":memory:");
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  let now = Date.parse("2026-11-25T03:00:00Z");
  const first = other({ jobId: "one", url: "https://first.example.org/job/one" });
  const second = other({ jobId: "two", url: "https://second.example.org/job/two" });
  const seen = Promise.withResolvers<void>();
  const transport = { request: async () => { throw new Error("Fixture: no external request"); } };
  let expandCalls = 0;
  const make = () => createBackgroundJobWatch({ databasePath: join(directory, "watch.sqlite"), repository: repo, transport, detailTransport: transport,
    now: () => now, autoStart: false, expansionIntervalMs: 1000, seed: async (_input, { context }) => ({
      observedAt: context.observedAt, status: "partial", queries: [], warnings: [], candidates: [],
    }),
    expand: async (_input, state, execution) => {
      const { context } = execution;
      expandCalls++;
      const result = (job: OfficialJobDiscoveryCandidate) => ({ observedAt: context.observedAt, status: "partial" as const, queries: [], warnings: [],
        candidates: [job], crawl: { status: "partial" as const, attempted: 1, completed: 1, closed: 0, failed: 0, blocked: 0, retrying: 0 } });
      if (expandCalls === 1) {
        state.visited.add(first.url);
        state.queued = [{ url: second.url, label: second.title, depth: 0, priority: 10 }];
        await execution.onWebDiscoveryCheckpoint?.(state, result(first));
        seen.resolve();
        await new Promise<void>(resolve => context.signal.addEventListener("abort", () => resolve(), { once: true }));
        context.throwIfCancelled();
      }
      assert.equal(state.visited.has(first.url), true);
      assert.equal(state.queued[0]?.url, second.url);
      state.queued = [];
      return result(second);
    },
  });
  let worker = make(), registry = createToolRegistry([...worker.definitions]);
  const read = async () => success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
  try {
    success(await registry.execute("jobs.watch-start", { ...handle, config }, context()));
    await worker.runDue();
    now += 1000;
    const running = worker.runDue();
    await seen.promise;
    assert.equal((await read()).phase, "searching");
    assert.equal((await read()).pages, 1);
    await worker.stop();
    await running;
    worker = make();
    registry = createToolRegistry([...worker.definitions]);
    await worker.runDue();
    const resumed = await read();
    assert.deepEqual(new Set(resumed.hits?.map(hit => hit.job.url)), new Set([first.url, second.url]));
    assert.equal(resumed.rounds, 2);
    assert.equal(resumed.pages, 2);
  } finally { await worker.stop(); repo.close(); rmSync(directory, { force: true, recursive: true }); }
});

test("verification blocks persist until an explicit resume on the same watch", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-blocked-"));
  const repo = openJobRepository(":memory:");
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  let now = Date.parse("2026-11-25T03:00:00Z"), expandCalls = 0;
  const transport = { request: async () => { throw new Error("No public network requests in this fixture"); } };
  const make = () => createBackgroundJobWatch({ databasePath: join(directory, "watch.sqlite"), repository: repo, transport, detailTransport: transport,
    now: () => now, autoStart: false, expansionIntervalMs: 1000, seed: async (_input, { context }) => ({
      observedAt: context.observedAt, status: "partial", queries: [], warnings: [], candidates: [base],
    }),
    expand: async (_input, state, { context }) => {
      expandCalls++;
      if (expandCalls === 1) {
        state.queued = [];
        state.searchFailure = { request: { query: "test", page: 1 }, attempts: 1, errorCode: "needs-auth", outcome: "blocked", lastAttemptAt: now };
        return { observedAt: context.observedAt, status: "provider-unavailable", queries: [], warnings: [], candidates: [],
          crawl: { status: "blocked", attempted: 0, completed: 0, closed: 0, failed: 0, blocked: 1, retrying: 0 } };
      }
      assert.equal(state.searchRequest?.query, "test");
      assert.equal(state.searchFailure, undefined);
      return { observedAt: context.observedAt, status: "complete", queries: [], warnings: [], candidates: [] };
    },
  });
  let worker = make(), registry = createToolRegistry([...worker.definitions]);
  const read = async () => success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
  try {
    success(await registry.execute("jobs.watch-start", { ...handle, config }, context()));
    await worker.runDue();
    now += 1000;
    await worker.runDue();
    assert.equal((await read()).phase, "blocked");
    assert.equal((await read()).nextRunAt, undefined);
    assert.equal((await read()).priority, 1);
    await worker.stop();
    worker = make();
    registry = createToolRegistry([...worker.definitions]);
    now += 3_600_000;
    await worker.runDue();
    assert.equal(expandCalls, 1);
    success(await registry.execute("jobs.watch-enable", { ...handle, enabled: true }, context()));
    await worker.runDue();
    assert.equal(expandCalls, 2);
    assert.equal((await read()).phase, "scheduled");
  } finally { await worker.stop(); repo.close(); rmSync(directory, { force: true, recursive: true }); }
});

test("persistent cyclic review rotates beyond twelve dead links and isolated HTTP misses require three spaced checks", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-rotate-"));
  const repo = openJobRepository(":memory:");
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  let now = Date.parse("2026-11-25T03:00:00Z"), seeds = 0;
  const links = Array.from({ length: 14 }, (_item, index) => other({
    url: `https://employer-${index}.example.org/jobs/${index}`, jobId: "id-" + index, company: "Company " + index,
    sourceId: "fixture-source-" + index,
  }));
  const reads = new Map<string, number[]>();
  const transport: SourceTransport = { async request({ url }) {
    assert.ok(links.some(item => item.url === url), url);
    reads.set(url, [...(reads.get(url) ?? []), now]);
    return { url, status: (reads.get(url)?.length ?? 0) % 2 ? 404 : 410, headers: {}, text: "" };
  } };
  const worker = createBackgroundJobWatch({
    databasePath: join(directory, "watch.sqlite"), repository: repo, transport, detailTransport: transport,
    now: () => now, autoStart: false, expansionIntervalMs: 1000,
    searchProvider: { async search() { return { results: [], partial: false }; } },
    seed: async (_input, { context }) => ({
      observedAt: context.observedAt, status: "partial", queries: [], warnings: [], candidates: ++seeds === 1 ? links : [],
    }),
    expand: async (input, cursor, execution) => {
      const result = await expandWebJobDiscovery(input, cursor, {
        ...execution,
        allowedDiscoveryHosts: links.map((item) => new URL(item.url).hostname),
      });
      cursor.round = 100;
      return result;
    },
  });
  const registry = createToolRegistry([...worker.definitions]);
  const read = async () => success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
  const { region: _region, ...criteria } = config.criteria;
  try {
    success(await registry.execute("jobs.watch-start", { ...handle, config: { ...config, intervalMinutes: 15, criteria } }, context()));
    await worker.runDue();
    assert.equal((await read()).total, 14);
    for (let i = 0; i < 8; i++) { now += 15 * 60_000; await worker.runDue(); }
    assert.equal(reads.size, 14, "the two later postings also receive checks");
    assert.ok([...reads.values()].every(at => at.every((time, index) => index === 0 || time > at[index - 1]!)));
    for (let i = 0; i < 14; i++) { now += 15 * 60_000; await worker.runDue(); }
    assert.equal((await read()).total, 0);
    assert.ok([...reads.values()].every(at => at.length === 3));
    assert.equal((await repo.readSnapshot()).jobs.length, 0, "closure is never a job import");
  } finally { await worker.stop(); repo.close(); rmSync(directory, { force: true, recursive: true }); }
});


test("a failed main-index availability write survives restart and a verified reopening supersedes it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "betterme-job-watch-closure-outbox-"));
  const repository = openJobRepository(":memory:");
  const handle = { watchId: randomUUID(), watchKey: randomUUID() };
  let now = Date.parse("2026-11-25T03:00:00Z"), sendClosure = true, reopen = false, failWrite = true;
  const transport = { request: async () => { throw new Error("Fixture must not use network"); } };
  const durableProxy = { ...repository, async importSnapshot(payload: unknown, options: Parameters<typeof repository.importSnapshot>[1]) {
    if (failWrite && options.idempotencyKey.startsWith("official-closure:")) {
      failWrite = false;
      throw new RepositoryError("storage-error");
    }
    return repository.importSnapshot(payload, options);
  } };
  const make = () => createBackgroundJobWatch({
    databasePath: join(directory, "watch.sqlite"), repository: durableProxy, transport, detailTransport: transport, now: () => now,
    autoStart: false, expansionIntervalMs: 1000,
    seed: async (_input, { context }) => ({ observedAt: context.observedAt, status: "partial", queries: [], warnings: [], candidates: [base] }),
    expand: async (_input, _cursor, { context }) => {
      const observedAt = context.observedAt;
      const closures = sendClosure ? [{ url: base.url, evidenceUrl: base.url, observedAt, reason: "page-disclosure" as const }] : [];
      sendClosure = false;
      return { observedAt, status: "partial", queries: [], warnings: [], candidates: reopen ? [base] : [], closures };
    },
  });
  let worker = make();
  let registry = createToolRegistry([...worker.definitions]);
  try {
    success(await registry.execute("jobs.watch-start", { ...handle, config }, context()));
    await worker.runDue();
    const status = success(await registry.execute<JobWatchStatus>("jobs.watch-status", { ...handle, offset: 0 }, context()));
    const hit = status.hits![0]!;
    const saved = success(await registry.execute<{ jobId: string; snapshotId: string }>("jobs.watch-import",
      { ...handle, hitId: hit.id, lastObservedAt: hit.lastObservedAt }, context()));
    now += 1000;
    await worker.runDue();
    assert.equal(failWrite, false);
    assert.equal((await repository.readSnapshot()).jobs[0]?.status, "open");
    await worker.stop();
    worker = make();
    registry = createToolRegistry([...worker.definitions]);
    now += 16_000;
    await worker.runDue();
    assert.equal((await repository.readSnapshot()).jobs[0]?.status, "closed");
    reopen = true;
    now += 1000;
    await worker.runDue();
    const current = await repository.readSnapshot();
    assert.equal(current.jobs[0]?.status, "open");
    assert.equal(current.jobs[0]?.id, saved.jobId);
    assert.equal(current.jobs[0]?.selectedSnapshotId, saved.snapshotId);
    assert.equal(current.snapshots.length, 1);
    assert.equal(current.observations.filter(observation => observation.availability === "closed").length, 1);
    assert.equal(current.observations.filter(observation => observation.availability === "open").length, 2);
  } finally { await worker.stop(); repository.close(); rmSync(directory, { force: true, recursive: true }); }
});
