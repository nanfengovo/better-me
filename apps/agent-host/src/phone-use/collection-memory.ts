import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SearchYield } from "./search-budget.js";
import { PhoneUseError, type PhoneCollectedJob, type PhoneCollectSessionState, type PhonePlatform } from "./types.js";

export interface PhoneCursor {
  searchQuery?: string;
  lastVerifiedQuery?: string;
  recentPages?: SearchYield[];
  budgetAdviceCalls?: number;
  triedQueries: string[];
  searchAdviceCalls: number;
  needsDiscovery: boolean;
  consecutiveEmptyScrolls: number;
}

type State = PhoneCollectSessionState;
type Episode = NonNullable<State["recalledEpisodes"]>[number];

function scopeKey(requester?: string) {
  return createHash("sha256").update(requester ?? "").digest("hex");
}

function goalKey(keyword?: string) {
  return (keyword ?? "").normalize("NFKC").toLowerCase()
    .replace(/c\s*#|dotnet/gu, ".net").replace(/full[ -]?stack/gu, "全栈")
    .replace(/开发工程师|工程师|developer|engineer|\s+/gu, "");
}

// Only owned, structured business data is durable. Trace details and helper errors
// may contain temporary paths, model diagnostics, or ad-hoc screen content.
function checkpointState(s: State) {
  return {
    sessionId: s.sessionId, ownerId: s.ownerId, platform: s.platform, platformName: s.platformName,
    allApps: s.allApps, targetPlatforms: s.targetPlatforms, completedPlatforms: s.completedPlatforms,
    skippedPlatforms: s.skippedPlatforms?.map(({ platform }) => ({ platform, reason: "来源未完成" })),
    currentPlatformIndex: s.currentPlatformIndex, perPlatformMaxJobs: s.perPlatformMaxJobs,
    deviceType: s.deviceType, serial: s.serial, status: s.status, maxJobs: s.maxJobs, openDetail: s.openDetail,
    maxScrolls: s.maxScrolls, adaptiveScrollLimit: s.adaptiveScrollLimit, autoRun: s.autoRun, keyword: s.keyword, city: s.city,
    preferredStack: s.preferredStack, minMonthlyCny: s.minMonthlyCny, criteriaVersion: s.criteriaVersion,
    procedureVersion: s.procedureVersion, autoNavigate: s.autoNavigate, phase: s.phase, screenState: s.screenState,
    scrollCount: s.scrollCount, stepCount: s.stepCount, consecutiveBottomCount: s.consecutiveBottomCount,
    humanGate: null, pauseReason: s.pauseReason, startedAt: s.startedAt, updatedAt: s.updatedAt,
    finishedAt: s.finishedAt, pendingDetailJobId: s.pendingDetailJobId, recalledEpisodes: s.recalledEpisodes,
    recoveryPending: s.recoveryPending, lastScreenshotHash: s.lastScreenshotHash,
    trace: [], jobs: [],
  } satisfies State;
}

function durableJob(j: PhoneCollectedJob) {
  return {
    id: j.id, platform: j.platform, platformName: j.platformName, title: j.title, company: j.company,
    salaryText: j.salaryText, locationText: j.locationText, experienceText: j.experienceText,
    educationText: j.educationText, recruiterText: j.recruiterText, tags: j.tags, cardText: j.cardText, jdText: j.jdText,
    screenshotHash: j.screenshotHash, listScreenshotHash: j.listScreenshotHash, capturedAt: j.capturedAt,
    review: j.review,
  } satisfies PhoneCollectedJob;
}

/** SQLite transaction couples the cursor to exactly the evidence rows it has consumed. */
export class PhoneCollectionMemory {
  private readonly databases = new Map<string, DatabaseSync>();

  constructor(private readonly ownersDirectory: string) {}

  database(owner: string, create: boolean): DatabaseSync | undefined {
    if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(owner)) throw new PhoneUseError("invalid_owner", 400);
    const existing = this.databases.get(owner);
    if (existing) return existing;
    const dir = path.join(this.ownersDirectory, owner, "phone-use");
    const file = path.join(dir, "collections-v1.sqlite");
    if (!create && !existsSync(file)) return undefined;
    for (const segment of [this.ownersDirectory, path.dirname(dir), dir]) {
      const existingSegment = lstatSync(segment, { throwIfNoEntry: false });
      if (existingSegment && !existingSegment.isDirectory()) throw new PhoneUseError("invalid_collection_store", 500);
    }
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const existingFile = lstatSync(file, { throwIfNoEntry: false });
    if (existingFile && !existingFile.isFile()) {
      throw new PhoneUseError("invalid_collection_store", 500);
    }
    const db = new DatabaseSync(file, { allowExtension: false });
    try {
      chmodSync(file, 0o600);
      db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2500;
        CREATE TABLE IF NOT EXISTS runs(
          id TEXT PRIMARY KEY, scope TEXT NOT NULL, goal TEXT NOT NULL, city TEXT NOT NULL, platform TEXT NOT NULL,
          revision INTEGER NOT NULL, state TEXT NOT NULL, cursor TEXT, episode TEXT);
        CREATE TABLE IF NOT EXISTS evidence(
          run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, id TEXT NOT NULL, job TEXT NOT NULL,
          PRIMARY KEY(run_id,id));`);
    } catch (error) { db.close(); throw error; }
    this.databases.set(owner, db);
    return db;
  }

  save(s: State, requester: string | undefined, revision: number, cursor: PhoneCursor, changed: PhoneCollectedJob[]) {
    const db = this.database(s.ownerId, true)!;
    const scope = scopeKey(requester);
    const terminal = s.status === "completed" || s.status === "stopped" || s.status === "error";
    const episode: Episode | undefined = terminal ? {
      sessionId: s.sessionId, platform: s.platform, ...(s.allApps ? { allApps: true } : {}), finishedAt: s.finishedAt ?? s.updatedAt,
      matched: s.jobs.length, reviewed: s.reviewedJobs?.length ?? 0,
      userExcludedCount: s.reviewedJobs?.filter(job => job.review?.userExcluded).length ?? 0,
      outcome: s.status as Episode["outcome"], keyword: s.keyword, city: s.city, minMonthlyCny: s.minMonthlyCny,
    } : undefined;
    const state = JSON.stringify(checkpointState(s));
    const working = s.status === "completed" || s.status === "stopped" ? null : JSON.stringify(cursor);
    const archived = episode ? JSON.stringify(episode) : null;
    const source = s.allApps ? "all" : s.platform;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (revision === 0) {
        db.prepare("INSERT INTO runs VALUES (?,?,?,?,?,1,?,?,?)").run(s.sessionId, scope, goalKey(s.keyword), s.city ?? "", source, state, working, archived);
        db.prepare("DELETE FROM runs WHERE rowid IN (SELECT rowid FROM runs ORDER BY rowid DESC LIMIT -1 OFFSET 10)").run();
      } else {
        const update = db.prepare("UPDATE runs SET revision=revision+1,state=?,cursor=?,episode=?,platform=? WHERE id=? AND scope=? AND revision=?")
          .run(state, working, archived, source, s.sessionId, scope, revision);
        if (!update.changes) throw new PhoneUseError("collection_checkpoint_conflict", 409);
      }
      const put = db.prepare("INSERT INTO evidence VALUES (?,?,?) ON CONFLICT(run_id,id) DO UPDATE SET job=excluded.job");
      for (const job of changed) put.run(s.sessionId, job.id, JSON.stringify(durableJob(job)));
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return revision + 1;
  }

  revision(owner: string, requester: string | undefined, id: string): number | undefined {
    const row = this.database(owner, false)?.prepare("SELECT revision FROM runs WHERE id=? AND scope=?").get(id, scopeKey(requester));
    return typeof row?.revision === "number" ? row.revision : undefined;
  }

  latestId(owner: string, requester?: string): string | undefined {
    const row = this.database(owner, false)?.prepare("SELECT id FROM runs WHERE scope=? ORDER BY rowid DESC LIMIT 1").get(scopeKey(requester));
    return typeof row?.id === "string" ? row.id : undefined;
  }

  load(owner: string, requester?: string, id?: string) {
    const db = this.database(owner, false);
    if (!db) return undefined;
    const scope = scopeKey(requester);
    const row = id ? db.prepare("SELECT * FROM runs WHERE id=? AND scope=?").get(id, scope)
      : db.prepare("SELECT * FROM runs WHERE scope=? ORDER BY rowid DESC LIMIT 1").get(scope);
    if (!row) return undefined;
    const state = JSON.parse(String(row.state)) as State;
    if (state.ownerId !== owner || state.sessionId !== row.id) throw new PhoneUseError("invalid_collection_checkpoint", 500);
    const reviewedJobs = db.prepare("SELECT job FROM evidence WHERE run_id=? ORDER BY rowid").all(state.sessionId)
      .map(item => JSON.parse(String(item.job)) as PhoneCollectedJob);
    const cursor: PhoneCursor | undefined = row.cursor ? JSON.parse(String(row.cursor)) : undefined;
    return { state: { ...state, reviewedJobs, jobs: reviewedJobs.filter(j => j.review?.status === "matched") },
      cursor, revision: Number(row.revision) };
  }

  recall(owner: string, platform: PhonePlatform | "all", keyword?: string, city?: string): Episode[] {
    const goal = goalKey(keyword);
    if (!goal) return [];
    const rows = this.database(owner, false)?.prepare(
      "SELECT episode FROM runs WHERE goal=? AND platform=? AND city=? AND episode IS NOT NULL ORDER BY rowid DESC LIMIT 3",
    ).all(goal, platform, city ?? "") ?? [];
    return rows.map(row => JSON.parse(String(row.episode)) as Episode);
  }

  close() {
    for (const db of this.databases.values()) db.close();
    this.databases.clear();
  }
}
