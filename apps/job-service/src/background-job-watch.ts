import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { closeSync, openSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { defineTool, EntityIdSchema, HttpUrlSchema, normalizeSourceUrl, TimestampSchema, ToolError, type ToolHandlerContext } from "@better-me/opportunities";
import {
  assessJobWatchMatch, createCareerWebSearchProvider, createWebJobDiscoveryState,
  describeJobPreferences, expandWebJobDiscovery, JobWatchAckSchema, JobWatchConfigSchema, JobWatchEnableSchema, JobWatchHandleSchema, JobWatchReadSchema,
  JobWatchMatchSchema, JobWatchReceiptSchema, JobWatchStartSchema, JobWatchStatusSchema, OfficialJobDiscoveryCandidateSchema,
  resumeBlockedWebDiscovery, webDiscoveryReadyAt,
  type CareerWebSearchProvider, type JobWatchConfig, type JobWatchHandle, type JobWatchHit, type JobWatchMatch,
  type JobWatchStatus, type OfficialJobClosureEvidence, type OfficialJobDiscoveryCandidate, type OfficialJobDiscoveryResult, type OfficialJobDiscoveryExecution,
  type SourceTransport, type WebJobDiscoveryState,
} from "@better-me/source-adapters";
import { discoverAcrossSources, saveOfficialJobEvidence } from "./official-job-discovery.js";
import type { JobRepository } from "./repository.js";
import { officialSourceKey, workdayRequisitionKey } from "./official-job-identity.js";
import { applyOfficialJobAvailability, type OfficialAvailabilityEvidence } from "./official-job-closure.js";
import { DEFAULT_OWNER_ID, ImportReceiptSchema, resolveOwnerId } from "./repository-schema.js";

const nativePrepare = DatabaseSync.prototype.prepare;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const date = (ms: number) => new Date(ms).toISOString();
const pageSize = 30;
const expansionInterval = 2 * 60_000;
const missingThreshold = 3;
const WatchImportInputSchema = JobWatchHandleSchema.extend({ hitId: z.string().regex(/^[a-f0-9]{64}$/), lastObservedAt: TimestampSchema }).strict();
const WatchImportResultSchema = z.object({
  receipt: ImportReceiptSchema, jobId: EntityIdSchema, snapshotId: EntityIdSchema,
  title: z.string().min(1).max(1000), description: z.string().min(1).max(60_000), url: HttpUrlSchema,
}).strict();

type StoredWatch = {
  id: string; key_hash: string; actor_scope: string; owner_id: string; config: string; phase: JobWatchStatus["phase"];
  enabled: number; generation: number; next_at: number | null; last_at: number | null;
  rounds: number; pages: number; pending_pages: number; cursor: string | null; warnings: string; crawl: string | null;
};
type StoredHit = { id: string; url: string; source_key: string | null; closed_at: number | null; last_checked_at: number | null; missing_streak: number; job: string; match: string; first_at: number; last_at: number; unread: number; alerted: number; alert_at: number | null; tier: JobWatchMatch["tier"] };

type Cursor = Omit<WebJobDiscoveryState, "visited" | "knownCompanies" | "knownJobs" | "structuredJobs" | "listings" | "searched" | "backgroundChecked"> & {
  visited: string[]; knownCompanies: string[]; knownJobs: [string, OfficialJobDiscoveryCandidate][];
  structuredJobs: string[]; listings: [string, { url: string; links: string[]; kind: "html-list" | "sitemap-urlset" }][];
  searched: string[]; backgroundChecked: string[];
};
function encodeCursor(state: WebJobDiscoveryState) {
  const cursor: Cursor = { ...state, visited: [...state.visited], knownCompanies: [...state.knownCompanies],
    knownJobs: [...state.knownJobs], structuredJobs: [...state.structuredJobs], listings: [...state.listings],
    searched: [...state.searched], backgroundChecked: [...state.backgroundChecked] };
  return JSON.stringify(cursor);
}
function decodeCursor(raw: string): WebJobDiscoveryState {
  const cursor: Cursor = JSON.parse(raw);
  return { ...cursor, visited: new Set(cursor.visited), knownCompanies: new Set(cursor.knownCompanies),
    knownJobs: new Map(cursor.knownJobs), structuredJobs: new Set(cursor.structuredJobs), listings: new Map(cursor.listings),
    searched: new Set(cursor.searched), backgroundChecked: new Set(cursor.backgroundChecked) };
}

function needsUserAction(state: WebJobDiscoveryState) {
  return state.searchFailure?.outcome === "blocked" || state.requestFailures?.some(item => item.outcome === "blocked");
}

function nextSweepReadyAt(state: WebJobDiscoveryState, time: number) {
  return webDiscoveryReadyAt({ ...state, round: 0, visited: new Set(),
    searchFailure: state.searchFailure?.outcome === "blocked" ? state.searchFailure : undefined }, time);
}

function scopedSeedTransport(transport: SourceTransport, state: WebJobDiscoveryState, now: () => number): SourceTransport {
  const blocked = new Set(state.requestFailures?.filter(item => item.outcome === "blocked").map(item => new URL(item.url).origin));
  function check(url: string) {
    const origin = new URL(url).origin;
    if (blocked.has(origin)) throw new ToolError("needs-human-verification");
    if ((state.originRetryAt?.[origin] ?? 0) > now()) throw new ToolError("rate-limited");
  }
  return {
    async request(request) { check(request.url); return transport.request(request); },
    ...(transport.searchWorkday ? { async searchWorkday(request) { check(request.url); return transport.searchWorkday!(request); } } : {}),
  };
}

function makeExecutionContext(actorScope: string, signal: AbortSignal, observedAt: string): OfficialJobDiscoveryExecution["context"] {
  const budget = { requests: 144, bytes: 64 * 1024 * 1024, timeoutMs: 120_000 };
  let requests = 0, bytes = 0;
  const check = () => { if (signal.aborted) throw new ToolError("cancelled"); };
  return {
    actorScope, requestId: randomUUID(), signal, budget, observedAt, throwIfCancelled: check,
    consumeRequests(count = 1) { check(); requests += count; if (requests > budget.requests) throw new ToolError("budget-exceeded"); },
    consumeBytes(count) { check(); bytes += count; if (bytes > budget.bytes) throw new ToolError("budget-exceeded"); },
  };
}

type Options = {
  databasePath: string;
  repository: JobRepository;
  transport: SourceTransport;
  detailTransport: SourceTransport;
  searchProvider?: CareerWebSearchProvider;
  enableWebSearch?: boolean;
  now?: () => number;
  seed?: typeof discoverAcrossSources;
  expand?: typeof expandWebJobDiscovery;
  /** Host/test controls. A watch request cannot choose timers or providers. */
  expansionIntervalMs?: number;
  autoStart?: boolean;
};

/** Durable public research and availability evidence for already indexed jobs. */
export function createBackgroundJobWatch(options: Options) {
  const now = options.now ?? Date.now;
  const provider = options.searchProvider
    ?? (options.enableWebSearch === true ? createCareerWebSearchProvider({ provider: "duckduckgo-html" }) : undefined);
  const seed = options.seed ?? discoverAcrossSources;
  const expand = options.expand ?? expandWebJobDiscovery;
  if (options.databasePath !== ":memory:") {
    try { closeSync(openSync(options.databasePath, "wx", 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  const db = new DatabaseSync(options.databasePath);
  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  const prep = (sql: string) => {
    if (db.prepare !== nativePrepare) return db.prepare(sql);
    let stmt = statements.get(sql);
    if (!stmt) {
      stmt = db.prepare(sql);
      statements.set(sql, stmt);
    }
    return stmt;
  };
  const hitTable = (name: "job_watch_hit" | "job_watch_hit_v2") => `
    CREATE TABLE IF NOT EXISTS ${name} (
      watch_id TEXT NOT NULL REFERENCES job_watch(id) ON DELETE CASCADE,
      id TEXT NOT NULL, url TEXT NOT NULL, company TEXT NOT NULL, job TEXT NOT NULL, match TEXT NOT NULL, tier TEXT NOT NULL,
      first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, unread INTEGER NOT NULL, alerted INTEGER NOT NULL,
      visible INTEGER NOT NULL DEFAULT 1, alert_at INTEGER, relevance INTEGER NOT NULL DEFAULT 0,
      source_key TEXT, closed_at INTEGER, closure TEXT, last_checked_at INTEGER, next_check_at INTEGER, missing_streak INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (watch_id, id)
    );`;
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA journal_size_limit = 4194304;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS job_watch (
      id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, actor_scope TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT 'local', config TEXT NOT NULL,
      phase TEXT NOT NULL, enabled INTEGER NOT NULL, generation INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER, last_at INTEGER, rounds INTEGER NOT NULL DEFAULT 0, pages INTEGER NOT NULL DEFAULT 0,
      pending_pages INTEGER NOT NULL DEFAULT 0, cursor TEXT, warnings TEXT NOT NULL DEFAULT '[]', crawl TEXT
    );
    ${hitTable("job_watch_hit")}
    CREATE INDEX IF NOT EXISTS job_watch_due ON job_watch(enabled, next_at);
  `);
  transaction(() => {
    const watchColumns = db.prepare("PRAGMA table_info(job_watch)").all().map(column => column.name);
    if (!watchColumns.includes("crawl")) db.exec("ALTER TABLE job_watch ADD COLUMN crawl TEXT");
    if (!watchColumns.includes("owner_id")) db.exec("ALTER TABLE job_watch ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
    const hitColumns = db.prepare("PRAGMA table_info(job_watch_hit)").all().map(column => column.name);
    if (!hitColumns.includes("source_key")) {
      const column = (name: string, fallback: string) => hitColumns.includes(name) ? name : fallback;
      db.exec(`${hitTable("job_watch_hit_v2")}
        INSERT INTO job_watch_hit_v2(watch_id,id,url,company,job,match,tier,first_at,last_at,unread,alerted,visible,alert_at,relevance)
        SELECT watch_id,id,url,company,job,match,tier,first_at,last_at,unread,alerted,
          ${column("visible", "1")},${column("alert_at", "NULL")},${column("relevance", "0")} FROM job_watch_hit;
        DROP TABLE job_watch_hit;
        ALTER TABLE job_watch_hit_v2 RENAME TO job_watch_hit;`);
    }
    if (hitColumns.includes("source_key") && !hitColumns.includes("last_checked_at")) {
      db.exec("ALTER TABLE job_watch_hit ADD COLUMN last_checked_at INTEGER; ALTER TABLE job_watch_hit ADD COLUMN next_check_at INTEGER; ALTER TABLE job_watch_hit ADD COLUMN missing_streak INTEGER NOT NULL DEFAULT 0");
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS job_watch_owner ON job_watch(owner_id, id);
      CREATE INDEX IF NOT EXISTS job_watch_inbox ON job_watch_hit(watch_id, unread, tier, last_at);
      CREATE INDEX IF NOT EXISTS job_watch_inbox_page ON job_watch_hit(watch_id, visible, unread DESC, CASE tier WHEN 'priority' THEN 0 WHEN 'confirm' THEN 1 ELSE 2 END, relevance DESC, first_at DESC, id);
      CREATE INDEX IF NOT EXISTS job_watch_hit_source ON job_watch_hit(watch_id, source_key);
      CREATE INDEX IF NOT EXISTS job_watch_hit_url_lookup ON job_watch_hit(watch_id, url, visible);
      CREATE INDEX IF NOT EXISTS job_watch_recheck ON job_watch_hit(watch_id, visible, next_check_at);
      CREATE TABLE IF NOT EXISTS job_watch_closure_outbox (
        id TEXT PRIMARY KEY, actor_scope TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT 'local', job TEXT NOT NULL, evidence TEXT NOT NULL, next_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS job_watch_closure_due ON job_watch_closure_outbox(next_at, id);
      CREATE TABLE IF NOT EXISTS job_watch_hit_url (
        watch_id TEXT NOT NULL, url TEXT NOT NULL, hit_id TEXT NOT NULL,
        PRIMARY KEY (watch_id, url, hit_id),
        FOREIGN KEY (watch_id, hit_id) REFERENCES job_watch_hit(watch_id,id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS job_watch_hit_url_by_hit ON job_watch_hit_url(watch_id, hit_id);
      CREATE TABLE IF NOT EXISTS job_watch_import_evidence (
        watch_id TEXT NOT NULL REFERENCES job_watch(id) ON DELETE CASCADE,
        command_key TEXT NOT NULL, fingerprint TEXT NOT NULL, observed_at TEXT NOT NULL, job TEXT NOT NULL,
        PRIMARY KEY (watch_id,command_key)
      );
    `);
    const outboxColumns = db.prepare("PRAGMA table_info(job_watch_closure_outbox)").all().map(column => column.name);
    if (!outboxColumns.includes("owner_id")) db.exec("ALTER TABLE job_watch_closure_outbox ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'");
    const rows = db.prepare(`SELECT hit.*,watch.config FROM job_watch_hit hit
      JOIN job_watch watch ON watch.id=hit.watch_id WHERE hit.source_key IS NULL`);
    const update = db.prepare("UPDATE job_watch_hit SET source_key=?,job=?,match=?,tier=?,unread=?,relevance=? WHERE watch_id=? AND id=?");
    const alias = db.prepare("INSERT OR IGNORE INTO job_watch_hit_url VALUES(?,?,?)");
    const quarantine = db.prepare("UPDATE job_watch_hit SET source_key=?,visible=0,unread=0 WHERE watch_id=? AND id=?");
    for (const hit of rows.all() as (StoredHit & { watch_id: string; config: string })[]) {
      const parsed = OfficialJobDiscoveryCandidateSchema.safeParse(JSON.parse(hit.job));
      const originalMatch = JobWatchMatchSchema.safeParse(JSON.parse(hit.match));
      if (!parsed.success || !originalMatch.success) {
        quarantine.run(JSON.stringify(["legacy", hit.url, hit.id]), hit.watch_id, hit.id);
        continue;
      }
      const job = parsed.data;
      if (job.description && job.company) {
        const { travel, travelEvidence } = describeJobPreferences(job.description, job.company);
        job.travel = travel;
        job.travelEvidence = travelEvidence;
      }
      const config = JobWatchConfigSchema.parse(JSON.parse(hit.config));
      const match = assessJobWatchMatch(job, config.criteria, config.rules) ?? originalMatch.data;
      update.run(officialSourceKey(job), JSON.stringify(job), JSON.stringify(match), match.tier, match.tier === "related" ? 0 : hit.unread,
        match.skillEvidence.length * 4 + match.secondaryMatches.length, hit.watch_id, hit.id);
      alias.run(hit.watch_id, hit.url, hit.id);
    }
  });
  db.prepare("UPDATE job_watch SET phase='scheduled', next_at=? WHERE enabled=1 AND phase='searching'").run(now());

  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: { id: string; controller: AbortController; task: Promise<void> } | undefined;
  let closed = false;
  let stopped = false;

  const row = (id: string) => prep("SELECT * FROM job_watch WHERE id=?").get(id) as StoredWatch | undefined;
  const configOf = (watch: StoredWatch) => JobWatchConfigSchema.parse(JSON.parse(watch.config));
  const authorize = (handle: JobWatchHandle, context: ToolHandlerContext) => {
    context.throwIfCancelled();
    const watch = row(handle.watchId);
    if (!watch) throw new ToolError("stale-version");
    const callerOwnerId = resolveOwnerId(context.actorScope);
    if (watch.actor_scope !== context.actorScope || (watch.owner_id ?? DEFAULT_OWNER_ID) !== callerOwnerId || !timingSafeEqual(Buffer.from(watch.key_hash, "hex"), Buffer.from(hash(handle.watchKey), "hex"))) throw new ToolError("not-authorized");
    return watch;
  };
  function transaction(operation: () => void) {
    db.exec("BEGIN IMMEDIATE");
    try { operation(); db.exec("COMMIT"); }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function interrupt(id: string) { if (current?.id === id) current.controller.abort(); }
  function wake() {
    if (closed || stopped || options.autoStart === false || current) return;
    if (timer) clearTimeout(timer);
    const next = prep(`SELECT next_at FROM (
      SELECT next_at FROM job_watch WHERE enabled=1 AND next_at IS NOT NULL
      UNION ALL SELECT next_at FROM job_watch_closure_outbox
    ) ORDER BY next_at LIMIT 1`).get() as { next_at: number } | undefined;
    if (!next) { timer = undefined; return; }
    // The configured schedule lives on disk. Cap long sleeps to account for host clock changes.
    timer = setTimeout(() => { timer = undefined; void runDue().catch(() => { if (!stopped && !closed) { timer = setTimeout(wake, 10_000); timer.unref(); } }); },
      Math.max(0, Math.min(60_000, next.next_at - now())));
    timer.unref();
  }

  function start(handle: JobWatchHandle, config: JobWatchConfig, context: ToolHandlerContext) {
    context.throwIfCancelled();
    const existing = row(handle.watchId);
    if (!existing) {
      const ownerId = resolveOwnerId(context.actorScope);
      prep("INSERT INTO job_watch(id,key_hash,actor_scope,owner_id,config,phase,enabled,next_at) VALUES (?,?,?,?,?, 'scheduled',1,?)")
        .run(handle.watchId, hash(handle.watchKey), context.actorScope, ownerId, JSON.stringify(config), now());
    } else {
      const watch = authorize(handle, context);
      if (isDeepStrictEqual(configOf(watch), config)) {
        if (!watch.enabled || watch.phase === "blocked") changeEnabled(handle, true, context);
      } else {
        // Changing only the polling cadence preserves the reviewed postings, frontier, and deduplication.
        const previous = configOf(watch);
        const criteriaChanged = !isDeepStrictEqual(previous.criteria, config.criteria) || !isDeepStrictEqual(previous.rules ?? [], config.rules ?? []);
        if (criteriaChanged) {
          transaction(() => {
            prep("UPDATE job_watch SET config=?,enabled=1,phase='scheduled',next_at=?,generation=generation+1,cursor=NULL,last_at=NULL,rounds=0,pages=0,pending_pages=0,warnings='[]',crawl=NULL WHERE id=?")
              .run(JSON.stringify(config), now(), watch.id);
            prep("DELETE FROM job_watch_hit WHERE watch_id=?").run(watch.id);
          });
        } else {
          prep("UPDATE job_watch SET config=?,enabled=1,phase='scheduled',next_at=?,generation=generation+1 WHERE id=?")
            .run(JSON.stringify(config), now(), watch.id);
        }
        interrupt(watch.id);
      }
    }
    wake();
  }
  function changeEnabled(handle: JobWatchHandle, enabled: boolean, context: ToolHandlerContext) {
    const watch = authorize(handle, context);
    if (Boolean(watch.enabled) !== enabled || enabled && (watch.phase === "blocked" || !!(watch.cursor && needsUserAction(decodeCursor(watch.cursor))))) {
      const cursor = enabled && watch.cursor ? decodeCursor(watch.cursor) : undefined;
      if (cursor) resumeBlockedWebDiscovery(cursor);
      prep("UPDATE job_watch SET enabled=?,phase=?,next_at=?,generation=generation+1,cursor=? WHERE id=?")
        .run(Number(enabled), enabled ? "scheduled" : "paused", enabled ? now() : null, cursor ? encodeCursor(cursor) : watch.cursor, watch.id);
      interrupt(watch.id);
    }
    wake();
  }
  function getStatus(watch: StoredWatch, offset?: number, view?: "matches" | "related"): JobWatchStatus {
    const counts = prep(`SELECT count(*) AS total, count(DISTINCT company) AS companies,
      coalesce(sum(tier='priority'),0) AS priority, coalesce(sum(tier='confirm'),0) AS confirm, coalesce(sum(unread),0) AS unread,
      max(CASE WHEN unread=1 THEN alert_at END) AS alert_at FROM job_watch_hit WHERE watch_id=? AND visible=1`).get(watch.id) as { total: number; companies: number; priority: number; confirm: number; unread: number; alert_at: number | null };
    const filter = view === "matches" ? " AND tier!='related'" : view === "related" ? " AND tier='related'" : "";
    const records = offset === undefined ? undefined : prep(`SELECT * FROM job_watch_hit WHERE watch_id=? AND visible=1${filter}
      ORDER BY unread DESC, CASE tier WHEN 'priority' THEN 0 WHEN 'confirm' THEN 1 ELSE 2 END, relevance DESC, first_at DESC, id LIMIT ? OFFSET ?`)
      .all(watch.id, pageSize, offset) as StoredHit[];
    const hits: JobWatchHit[] | undefined = records?.map(hit => ({ id: hit.id, job: JSON.parse(hit.job), match: JSON.parse(hit.match),
      firstSeenAt: date(hit.first_at), lastObservedAt: date(hit.last_at), unread: Boolean(hit.unread) }));
    const { alert_at, ...totals } = counts;
    return JobWatchStatusSchema.parse({ watchId: watch.id, config: configOf(watch), phase: watch.phase,
      ...(watch.next_at !== null && watch.enabled ? { nextRunAt: date(watch.next_at) } : {}),
      ...(watch.last_at !== null ? { lastRunAt: date(watch.last_at) } : {}), rounds: watch.rounds, pages: watch.pages,
      pendingPages: watch.pending_pages, ...totals, ...(alert_at !== null ? { latestAlertAt: date(alert_at) } : {}), warnings: JSON.parse(watch.warnings), ...(watch.crawl ? { crawl: JSON.parse(watch.crawl) } : {}), ...(hits ? { hits } : {}) });
  }

  function saveHit(watchId: string, candidate: OfficialJobDiscoveryCandidate, config: JobWatchConfig, observed: number) {
    const job = clean(candidate);
    delete job.candidateId;
    const url = normalizeSourceUrl(job.url);
    const company = job.company?.trim().normalize("NFKC").toLowerCase() ?? "";
    const sourceKey = officialSourceKey(job);
    const id = hash(sourceKey);
    // Native IDs may join URL aliases only inside the same publishing scope.
    const found = prep("SELECT * FROM job_watch_hit WHERE watch_id=? AND source_key=? ORDER BY first_at,id LIMIT 1")
      .get(watchId, sourceKey) as StoredHit | undefined;
    let parsedPrior: OfficialJobDiscoveryCandidate | undefined;
    let prior = found;
    if (!prior) {
      const aliases = prep(`SELECT hit.* FROM job_watch_hit_url alias JOIN job_watch_hit hit
        ON hit.watch_id=alias.watch_id AND hit.id=alias.hit_id WHERE alias.watch_id=? AND alias.url=? ORDER BY hit.last_at DESC,hit.id`)
        .all(watchId, url) as StoredHit[];
      for (const hit of aliases) {
        const previous = OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(hit.job));
        // The exact posting URL can promote an older observation with missing/late source metadata.
        if (!previous.jobId || !job.jobId || (previous.jobId === job.jobId && normalizeSourceUrl(previous.url) === url)) {
          prior = hit;
          parsedPrior = previous;
          break;
        }
      }
    }
    if (prior && (prior.last_at >= observed || (prior.closed_at !== null && prior.closed_at >= observed))) return;
    if (prior && job.verification === "official-detail" && job.availability === "open") {
      const previous = parsedPrior ?? OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(prior.job));
      if (normalizeSourceUrl(previous.url) === url && previous.company === job.company) {
        job.employerGroup ??= previous.employerGroup;
        job.companyWebsite ??= previous.companyWebsite;
        if (!job.sourceId && !job.sourceProposal) job.sourceProposal = previous.sourceProposal;
      }
    }
    const match = assessJobWatchMatch(job, config.criteria, config.rules);
    if (!match || !company) {
      if (prior && job.verification === "official-detail" && job.availability === "open") prep("UPDATE job_watch_hit SET visible=0,unread=0 WHERE watch_id=? AND id=?").run(watchId, prior.id);
      return;
    }
    const eligible = match.tier !== "related";
    const unread = eligible && (!prior?.alerted || prior.unread === 1);
    const alerted = eligible || Boolean(prior?.alerted);
    const alertAt = eligible && !prior?.alerted ? now() : prior?.alert_at ?? null;
    prep(`INSERT INTO job_watch_hit(watch_id,id,url,company,job,match,tier,first_at,last_at,unread,alerted,visible,alert_at,relevance,source_key,last_checked_at,next_check_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?) ON CONFLICT(watch_id,id) DO UPDATE SET url=excluded.url,company=excluded.company,
      job=excluded.job,match=excluded.match,tier=excluded.tier,last_at=excluded.last_at,unread=excluded.unread,alerted=excluded.alerted,visible=1,alert_at=excluded.alert_at,relevance=excluded.relevance,source_key=excluded.source_key,closed_at=NULL,closure=NULL,
      last_checked_at=MAX(COALESCE(job_watch_hit.last_checked_at,0),excluded.last_checked_at),
      next_check_at=MAX(COALESCE(job_watch_hit.next_check_at,0),excluded.next_check_at),missing_streak=0`)
      .run(watchId, prior?.id ?? id, url, company, JSON.stringify(job), JSON.stringify(match), match.tier, prior?.first_at ?? observed, observed, Number(unread), Number(alerted), alertAt, match.skillEvidence.length * 4 + match.secondaryMatches.length, sourceKey, observed, observed);
    const recordAlias = prep("INSERT OR IGNORE INTO job_watch_hit_url VALUES(?,?,?)");
    for (const alias of new Set([url, ...(job.urlAliases ?? []).map(normalizeSourceUrl)])) recordAlias.run(watchId, alias, prior?.id ?? id);
    if (prior && prior.closed_at !== null) {
      queueAvailability(row(watchId)!, job, { url, evidenceUrl: job.detailEvidenceUrl ?? url, observedAt: date(observed), reason: "availability-restored" });
    }
  }

  async function importHit(input: z.infer<typeof WatchImportInputSchema>, context: ToolHandlerContext, recoverOnly = false) {
    const { hitId, lastObservedAt, ...handle } = input;
    const watch = authorize(handle, context);
    if (!context.idempotencyKey) throw new ToolError("invalid-context");
    const command = {
      actorScope: context.actorScope,
      idempotencyKey: "watch-job:" + hash(context.idempotencyKey),
      requestFingerprint: hash(JSON.stringify([watch.id, hitId, lastObservedAt])),
    };
    let evidence: { job: OfficialJobDiscoveryCandidate; observedAt: string } | undefined;
    transaction(() => {
      const stored = prep("SELECT fingerprint,observed_at,job FROM job_watch_import_evidence WHERE watch_id=? AND command_key=?")
        .get(watch.id, command.idempotencyKey) as { fingerprint: string; observed_at: string; job: string } | undefined;
      if (stored) {
        if (stored.fingerprint !== command.requestFingerprint) throw new ToolError("idempotency-conflict");
        evidence = { observedAt: stored.observed_at, job: OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(stored.job)) };
      } else if (!recoverOnly) {
        const hit = prep("SELECT * FROM job_watch_hit WHERE watch_id=? AND id=? AND visible=1")
          .get(watch.id, hitId) as StoredHit | undefined;
        if (!hit || date(hit.last_at) !== lastObservedAt) throw new ToolError("stale-version");
        const job = OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(hit.job));
        if (job.verification !== "official-detail" || job.availability !== "open") throw new ToolError("stale-version");
        const aliases = prep("SELECT url FROM job_watch_hit_url WHERE watch_id=? AND hit_id=? AND url!=? ORDER BY url LIMIT 16")
          .all(watch.id, hit.id, hit.url) as { url: string }[];
        if (aliases.length) job.urlAliases = aliases.map(alias => alias.url);
        prep("INSERT INTO job_watch_import_evidence VALUES(?,?,?,?,?)")
          .run(watch.id, command.idempotencyKey, command.requestFingerprint, lastObservedAt, JSON.stringify(job));
        evidence = { observedAt: lastObservedAt, job };
      }
    });
    if (!evidence) return undefined;
    const saved = await saveOfficialJobEvidence(options.repository, evidence, command, context, recoverOnly);
    if (!saved) return undefined;
    const { title, description, url } = evidence.job;
    return { ...saved, jobId: saved.receipt.jobIds[0]!, title, description: description!, url };
  }

  function queueAvailability(watch: StoredWatch, job: OfficialJobDiscoveryCandidate, evidence: OfficialAvailabilityEvidence) {
    prep("INSERT OR IGNORE INTO job_watch_closure_outbox(id, actor_scope, owner_id, job, evidence, next_at) VALUES(?,?,?,?,?,?)")
      .run(hash(JSON.stringify([watch.actor_scope, officialSourceKey(job), evidence])), watch.actor_scope, watch.owner_id ?? resolveOwnerId(watch.actor_scope), JSON.stringify(job), JSON.stringify(evidence), now());
  }

  function saveClosure(watch: StoredWatch, closure: OfficialJobClosureEvidence) {
    const time = Date.parse(closure.observedAt);
    let hits: StoredHit[];
    if (closure.workday) {
      const { tenant, site, nativeJobId } = closure.workday;
      const sourceKey = workdayRequisitionKey(new URL(closure.evidenceUrl).origin, tenant, site, nativeJobId);
      hits = prep("SELECT * FROM job_watch_hit WHERE watch_id=? AND source_key=?").all(watch.id, sourceKey) as StoredHit[];
    } else {
      const url = normalizeSourceUrl(closure.url);
      hits = prep(`SELECT hit.* FROM job_watch_hit_url alias JOIN job_watch_hit hit
        ON hit.watch_id=alias.watch_id AND hit.id=alias.hit_id WHERE alias.watch_id=? AND alias.url=?`)
        .all(watch.id, url) as StoredHit[];
      if (closure.nativeJobId) hits = hits.filter(hit => OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(hit.job)).jobId === closure.nativeJobId);
      if (hits.length !== 1) return;
    }
    const close = prep("UPDATE job_watch_hit SET visible=0,unread=0,closed_at=?,closure=? WHERE watch_id=? AND id=?");
    for (const hit of hits) if (time >= hit.last_at && (hit.closed_at === null || time > hit.closed_at)) {
      close.run(time, JSON.stringify(closure), watch.id, hit.id);
      queueAvailability(watch, OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(hit.job)), closure);
    }
  }

  function recordChecks(watch: StoredWatch, cursor: WebJobDiscoveryState, interval: number) {
    const select = prep("SELECT * FROM job_watch_hit WHERE watch_id=? AND url=? AND visible=1");
    const update = prep("UPDATE job_watch_hit SET last_checked_at=?,next_check_at=?,missing_streak=? WHERE watch_id=? AND id=?");
    for (const check of cursor.postingChecks ?? []) {
      const matching = select.all(watch.id, normalizeSourceUrl(check.url)) as StoredHit[];
      if (matching.length !== 1) continue;
      const hit = matching[0]!;
      if (hit.last_checked_at !== null && hit.last_checked_at >= check.at) continue;
      const misses = check.outcome === "missing" ? hit.missing_streak + 1 : 0;
      update.run(check.at, check.at + interval * 2 ** Math.min(misses, missingThreshold - 1), misses, watch.id, hit.id);
      if (misses >= missingThreshold) {
        const job = OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(hit.job));
        saveClosure(watch, { url: hit.url, evidenceUrl: hit.url, observedAt: date(check.at), reason: "repeated-not-found",
          ...(job.jobId ? { nativeJobId: job.jobId } : {}) });
      }
    }
  }

  async function flushClosures() {
    const due = prep("SELECT * FROM job_watch_closure_outbox WHERE next_at<=? ORDER BY next_at,id LIMIT 12").all(now()) as
      { id: string; actor_scope: string; job: string; evidence: string; attempts: number }[];
    for (const entry of due) {
      if (stopped) return;
      try {
        const result = await applyOfficialJobAvailability(options.repository, OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(entry.job)),
          JSON.parse(entry.evidence) as OfficialAvailabilityEvidence, entry.actor_scope, () => { if (stopped) throw new ToolError("cancelled"); });
        if (result !== "ambiguous") {
          prep("DELETE FROM job_watch_closure_outbox WHERE id=?").run(entry.id);
          continue;
        }
      } catch { if (stopped) return; }
      if (!stopped) prep("UPDATE job_watch_closure_outbox SET attempts=attempts+1,next_at=? WHERE id=?")
        .run(now() + Math.min(60 * 60_000, 15_000 * 2 ** Math.min(8, entry.attempts)), entry.id);
    }
  }

  async function research(watch: StoredWatch, controller: AbortController) {
    const config = configOf(watch);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
    const observedAt = date(now());
    let pagesSaved = 0;
    let reservedRechecks: string[] = [];
    const persist = (cursor: WebJobDiscoveryState, result: OfficialJobDiscoveryResult, pages: number, finish: boolean) => {
      const latest = row(watch.id);
      if (!latest?.enabled || latest.generation !== watch.generation || stopped || controller.signal.aborted) return;
      const observed = Date.parse(result.observedAt);
      const completedAt = now();
      const interval = options.expansionIntervalMs ?? expansionInterval;
      const readyAt = webDiscoveryReadyAt(cursor, completedAt);
      const blocked = readyAt === undefined && needsUserAction(cursor) && nextSweepReadyAt(cursor, completedAt) === undefined;
      const settleAt = result.crawl?.nextRetryAt ?? 0;
      const retry = result.status === "provider-unavailable" || result.crawl?.status === "failed" || readyAt !== undefined && readyAt > completedAt;
      const nextAt = !finish ? latest.next_at
        : blocked ? null : readyAt === undefined ? Math.max(settleAt, completedAt + config.intervalMinutes * 60_000)
          : Math.max(completedAt + interval, readyAt);
      const warnings = blocked ? [...result.warnings.slice(0, 19), "招聘来源需要登录或验证。处理后可手动继续此任务。"] : result.warnings;
      transaction(() => {
        for (const job of result.candidates) saveHit(watch.id, job, config, observed);
        const interval = config.intervalMinutes * 60_000;
        const reserve = prep("UPDATE job_watch_hit SET next_check_at=? WHERE watch_id=? AND id=?");
        for (const id of reservedRechecks) reserve.run(completedAt + interval, watch.id, id);
        recordChecks(watch, cursor, interval);
        const closures = result.closures ?? cursor.closedEvidence;
        if (closures?.length) for (const closure of closures) saveClosure(watch, closure);
        else for (const url of cursor.closedUrls ?? []) saveClosure(watch, { url, evidenceUrl: url, reason: "page-disclosure", observedAt: result.observedAt });
        prep(`UPDATE job_watch SET phase=?,next_at=?,last_at=?,rounds=rounds+?,pages=pages+?,pending_pages=?,cursor=?,warnings=?,crawl=? WHERE id=?`)
          .run(finish ? blocked ? "blocked" : retry ? "retry" : "scheduled" : "searching", nextAt, finish ? completedAt : latest.last_at, Number(finish),
            Math.max(0, pages - pagesSaved), cursor.queued.length, encodeCursor(cursor), JSON.stringify(warnings), result.crawl ? JSON.stringify(result.crawl) : null, watch.id);
      });
      pagesSaved = Math.max(pagesSaved, pages);
    };
    try {
      let cursor = watch.cursor ? decodeCursor(watch.cursor) : undefined;
      const execution: OfficialJobDiscoveryExecution = {
        context: makeExecutionContext(watch.actor_scope, signal, observedAt),
        transport: options.transport, detailTransport: options.detailTransport, searchProvider: provider,
        registeredSources: await options.repository.readSourceDefinitions(), webDiscoveryNow: now,
        onWebDiscoveryCheckpoint: (state, result) => persist(state, result, result.crawl?.attempted ?? 0, false),
      };
      let result: OfficialJobDiscoveryResult;
      let pages = 0;
      execution.context.throwIfCancelled();
      const readyAt = cursor && webDiscoveryReadyAt(cursor, now());
      if (cursor && readyAt === undefined && needsUserAction(cursor) && nextSweepReadyAt(cursor, now()) === undefined) {
        prep("UPDATE job_watch SET phase='blocked',next_at=NULL,warnings=? WHERE id=?")
          .run(JSON.stringify(["招聘来源需要登录或验证。处理后可手动继续此任务。"]), watch.id);
        return;
      }
      if (cursor && readyAt !== undefined && readyAt > now()) {
        prep("UPDATE job_watch SET phase='retry',next_at=? WHERE id=?").run(readyAt, watch.id);
        return;
      }
      if (cursor && readyAt !== undefined) {
        const before = cursor.visited.size;
        result = await expand(config.criteria, cursor, execution);
        pages = result.crawl?.attempted ?? Math.max(0, cursor.visited.size - before);
      } else {
        const previous = cursor;
        result = await seed(config.criteria, previous ? {
          ...execution,
          transport: scopedSeedTransport(execution.transport, previous, now),
          detailTransport: execution.detailTransport && scopedSeedTransport(execution.detailTransport, previous, now),
          searchProvider: previous.searchFailure?.outcome === "blocked" ? undefined : execution.searchProvider,
        } : execution);
        cursor = createWebJobDiscoveryState(config.criteria, result);
        if (previous) {
          // Periodic sweeps carry over the still-unread frontier and rotate search phrases.
          cursor.searched = new Set([...previous.searched, ...cursor.searched].slice(-192));
          cursor.searchOffset = (previous.searchOffset ?? 0) + Math.max(1, previous.round);
          const deferrals = { ...previous.originRetryAt };
          for (const [origin, retryAt] of Object.entries(cursor.originRetryAt ?? {})) deferrals[origin] = Math.max(deferrals[origin] ?? 0, retryAt);
          cursor.originRetryAt = deferrals;
          const blocked = [...(previous.requestFailures?.filter(item => item.outcome === "blocked") ?? []), ...(cursor.requestFailures ?? [])];
          cursor.requestFailures = [...new Map(blocked.map(item => [item.url, item])).values()];
          cursor.searchFailure = previous.searchFailure?.outcome === "blocked" ? previous.searchFailure : undefined;
          cursor.searchRequest = previous.searchRequest;
          cursor.searchUnavailableUntil = previous.searchUnavailableUntil;
          const known = new Set([...cursor.visited, ...cursor.queued.map(lead => lead.url)]);
          const interval = config.intervalMinutes * 60_000;
          const alreadyQueued = new Set(previous.queued.map(lead => lead.url));
          const older = prep(`SELECT id,url,job FROM job_watch_hit WHERE watch_id=? AND visible=1 AND last_at<=?
            AND coalesce(next_check_at,last_at)<=? ORDER BY coalesce(next_check_at,last_at),coalesce(last_checked_at,last_at),id LIMIT 12`)
            .all(watch.id, now() - interval, now()) as { id: string; url: string; job: string }[];
          reservedRechecks = older.map(item => item.id);
          const rechecks = older.filter(item => !known.has(item.url) && !alreadyQueued.has(item.url)).map(item => {
            const job = OfficialJobDiscoveryCandidateSchema.parse(JSON.parse(item.job));
            return { url: item.url, label: job.title, company: job.company, depth: 0, priority: 200 };
          });
          for (const check of rechecks) known.add(check.url);
          cursor.queued = [...rechecks, ...previous.queued.filter(lead => !known.has(lead.url)).slice(0, Math.max(0, 240 - cursor.queued.length - rechecks.length)), ...cursor.queued];
        }
      }
      execution.context.throwIfCancelled();
      persist(cursor, result, pages, true);
    } catch {
      if (stopped || controller.signal.aborted) return;
      const latest = row(watch.id);
      if (latest?.enabled && latest.generation === watch.generation) {
        prep("UPDATE job_watch SET phase='retry',next_at=?,warnings=? WHERE id=?")
          .run(now() + config.intervalMinutes * 60_000, JSON.stringify(["本轮官网探索未完成，已保留进度和候选；到期自动重试。"]), watch.id);
      }
    }
  }

  async function runDue() {
    if (closed || stopped || current) return;
    const watch = prep("SELECT * FROM job_watch WHERE enabled=1 AND next_at<=? ORDER BY next_at,id LIMIT 1").get(now()) as StoredWatch | undefined;
    const controller = new AbortController();
    if (watch) prep("UPDATE job_watch SET phase='searching' WHERE id=?").run(watch.id);
    const task = (async () => {
      if (watch) await research(watch, controller);
      await flushClosures();
    })();
    current = { id: watch?.id ?? "", controller, task };
    try { await task; }
    finally { current = undefined; wake(); }
  }
  const definitions = [
    defineTool({ name: "jobs.watch-start", version: 1, description: "保存并开启用户选择的持续官网探索任务。", effect: "local-write",
      inputSchema: JobWatchStartSchema, outputSchema: JobWatchReceiptSchema,
      execute: ({ config, ...handle }, context) => { start(handle, config, context); return { saved: true as const }; } }),
    defineTool({ name: "jobs.watch-status", version: 1, description: "读取指定后台寻岗任务的持久进度与待审阅候选。", effect: "read-index",
      inputSchema: JobWatchReadSchema, outputSchema: JobWatchStatusSchema,
      execute: ({ offset, view, ...handle }, context) => getStatus(authorize(handle, context), offset, view) }),
    defineTool({ name: "jobs.watch-enable", version: 1, description: "暂停或继续指定后台寻岗任务。", effect: "local-write",
      inputSchema: JobWatchEnableSchema, outputSchema: JobWatchReceiptSchema,
      execute: ({ enabled, ...handle }, context) => { changeEnabled(handle, enabled, context); return { saved: true as const }; } }),
    defineTool({ name: "jobs.watch-import", version: 1, description: "保存当前后台寻岗收件箱中已核对的单条岗位原文。", effect: "local-write",
      inputSchema: WatchImportInputSchema, outputSchema: WatchImportResultSchema,
      execute: async (input, context) => (await importHit(input, context))!,
      recoverInterrupted: (input, context) => importHit(input, context, true) }),
    defineTool({ name: "jobs.watch-ack", version: 1, description: "将已审阅的确切岗位提醒标为已读。", effect: "local-write",
      inputSchema: JobWatchAckSchema, outputSchema: JobWatchReceiptSchema,
      execute: ({ hitIds, ...handle }, context) => {
        const watch = authorize(handle, context);
        transaction(() => { const statement = prep("UPDATE job_watch_hit SET unread=0 WHERE watch_id=? AND id=?"); for (const id of hitIds) statement.run(watch.id, id); });
        return { saved: true as const };
      } }),
  ] as const;
  wake();
  return { definitions, runDue, async stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    current?.controller.abort();
    await current?.task.catch(() => undefined);
    closed = true;
    statements.clear();
    db.close();
  } };
}
