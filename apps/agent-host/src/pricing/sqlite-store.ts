import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { instrumentSqliteStatement } from "../telemetry.js";
import {
  BUILT_IN_PRICING_ALIASES, BUILT_IN_PRICING_SEED,
  type ModelPriceRate, type PricingAlias, type PricingCatalogSnapshot, type PricingSyncSourceStatus,
} from "@better-me/core";
import { isRegistrySource, PRICING_PROVIDERS, PRICING_SOURCE_URLS, type PricingProvider } from "./sources.js";

type Validators = { etag?: string; lastModified?: string };
type SourceRecord = PricingSyncSourceStatus & Validators;
type SyncSuccess = Validators & {
  sourceUrl: string;
  rates: readonly ModelPriceRate[];
  fetchedAt: string;
  sourceTier: "official" | "registry";
};

const selectSource = `SELECT provider, source_url AS sourceUrl, status,
  last_attempt_at AS lastAttemptAt, last_success_at AS lastSuccessAt,
  last_error_code AS lastErrorCode, last_error_message AS lastErrorMessage,
  models_parsed AS modelsParsed, etag, last_modified AS lastModified FROM pricing_sync_sources`;
const insertRate = `INTO model_prices (provider, model_id, display_name, input_per_1m_usd,
  cached_input_per_1m_usd, output_per_1m_usd, context_tier, source_tier, source_url, fetched_at, updated_at, notes)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const updateRate = `ON CONFLICT (provider, model_id, context_tier) DO UPDATE SET
  display_name=excluded.display_name, input_per_1m_usd=excluded.input_per_1m_usd,
  cached_input_per_1m_usd=excluded.cached_input_per_1m_usd, output_per_1m_usd=excluded.output_per_1m_usd,
  source_tier=excluded.source_tier, source_url=excluded.source_url, fetched_at=excluded.fetched_at,
  updated_at=CASE WHEN model_prices.input_per_1m_usd IS excluded.input_per_1m_usd
    AND model_prices.output_per_1m_usd IS excluded.output_per_1m_usd
    AND model_prices.cached_input_per_1m_usd IS excluded.cached_input_per_1m_usd
    THEN model_prices.updated_at ELSE excluded.updated_at END, notes=excluded.notes`;

function withoutNulls<T>(row: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as T;
}

function mapRateRow(row: Record<string, unknown>): Readonly<ModelPriceRate> {
  const out: Record<string, unknown> = {
    provider: row.provider,
    id: row.id,
    inputPerMillionUsd: row.inputPerMillionUsd,
    outputPerMillionUsd: row.outputPerMillionUsd,
  };
  if (row.displayName !== null && row.displayName !== undefined) out.displayName = row.displayName;
  if (row.cachedInputPerMillionUsd !== null && row.cachedInputPerMillionUsd !== undefined) {
    out.cachedInputPerMillionUsd = row.cachedInputPerMillionUsd;
  }
  if (row.contextTier !== null && row.contextTier !== undefined) out.contextTier = row.contextTier;
  if (row.sourceTier !== null && row.sourceTier !== undefined) out.sourceTier = row.sourceTier;
  if (row.sourceUrl !== null && row.sourceUrl !== undefined) out.sourceUrl = row.sourceUrl;
  if (row.fetchedAt !== null && row.fetchedAt !== undefined) out.fetchedAt = row.fetchedAt;
  if (row.updatedAt !== null && row.updatedAt !== undefined) out.updatedAt = row.updatedAt;
  if (row.note !== null && row.note !== undefined) out.note = row.note;
  return Object.freeze(out as unknown as ModelPriceRate);
}

function checkFile(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || (process.platform !== "win32" && (stat.mode & 0o077) !== 0))) {
    throw new Error("unsafe_pricing_store");
  }
}

function writeRate(statement: StatementSync, rate: ModelPriceRate, tier: NonNullable<ModelPriceRate["sourceTier"]>,
  sourceUrl: string, timestamp: string, cutoff?: string) {
  statement.run(rate.provider, rate.id, rate.displayName ?? null, rate.inputPerMillionUsd,
    rate.cachedInputPerMillionUsd ?? null, rate.outputPerMillionUsd, rate.contextTier ?? "standard",
    tier, sourceUrl, timestamp, timestamp, rate.note ?? null, ...(cutoff === undefined ? [] : [cutoff]));
}

const nativePrepare = DatabaseSync.prototype.prepare;

function pricingDatabaseFile(file: string): string {
  const resolved = path.resolve(file);
  // macOS exposes these system directories through /private. Reject links below them.
  const absolute = process.platform === "darwin" && /^\/(?:tmp|var)(?:\/|$)/.test(resolved)
    ? "/private" + resolved : resolved;
  const directory = path.dirname(absolute);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) {
    throw new Error("unsafe_pricing_store");
  }
  for (const suffix of ["", "-wal", "-shm", "-journal"]) checkFile(absolute + suffix);
  try {
    fs.closeSync(fs.openSync(absolute, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    checkFile(absolute);
  }
  return absolute;
}

export class SqlitePricingStore {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private closed = false;
  private dataVersion: StatementSync;
  private cached?: { version: number; snapshot: PricingCatalogSnapshot };

  private prep(sql: string): StatementSync {
    if (this.db.prepare !== nativePrepare) return this.db.prepare(sql);
    let stmt = this.statements.get(sql);
    if (!stmt) {
      stmt = instrumentSqliteStatement(this.db.prepare(sql), sql);
      this.statements.set(sql, stmt);
    }
    return stmt;
  }

  constructor(file: string) {
    const location = file === ":memory:" ? file : pricingDatabaseFile(file);
    this.db = new DatabaseSync(location, { allowExtension: false });
    try {
      this.dataVersion = this.db.prepare("PRAGMA data_version");
      this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF;
        PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=4194304;
        PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000;
        CREATE TABLE IF NOT EXISTS model_prices (
          provider TEXT NOT NULL, model_id TEXT NOT NULL, display_name TEXT,
          input_per_1m_usd REAL NOT NULL CHECK(input_per_1m_usd BETWEEN 0 AND 500),
          cached_input_per_1m_usd REAL CHECK(cached_input_per_1m_usd BETWEEN 0 AND 500),
          output_per_1m_usd REAL NOT NULL CHECK(output_per_1m_usd BETWEEN 0 AND 500),
          context_tier TEXT NOT NULL DEFAULT 'standard',
          source_tier TEXT NOT NULL CHECK(source_tier IN ('official','registry','seed','user_override')),
          source_url TEXT NOT NULL, fetched_at TEXT NOT NULL, updated_at TEXT NOT NULL, notes TEXT,
          PRIMARY KEY (provider, model_id, context_tier)
        );
        CREATE TABLE IF NOT EXISTS pricing_sync_sources (
          provider TEXT PRIMARY KEY, source_url TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('pending','ok','failed')),
          last_attempt_at TEXT, last_success_at TEXT, last_error_code TEXT, last_error_message TEXT,
          models_parsed INTEGER NOT NULL DEFAULT 0, etag TEXT, last_modified TEXT
        );
        CREATE TABLE IF NOT EXISTS pricing_model_aliases (
          alias_id TEXT PRIMARY KEY, target_provider TEXT NOT NULL, target_model_id TEXT NOT NULL,
          match_kind TEXT NOT NULL CHECK(match_kind IN ('exact','family_fallback')),
          note TEXT, updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS model_prices_source ON model_prices(source_url, source_tier);`);
      this.transaction(() => {
        const timestamp = new Date().toISOString();
        const seed = this.db.prepare(`INSERT OR IGNORE ${insertRate}`);
        for (const rate of BUILT_IN_PRICING_SEED) writeRate(seed, rate, "seed", rate.sourceUrl ?? "", timestamp);
        const alias = this.db.prepare("INSERT OR IGNORE INTO pricing_model_aliases VALUES (?, ?, ?, ?, ?, ?)");
        for (const item of BUILT_IN_PRICING_ALIASES) {
          alias.run(item.aliasId, item.targetProvider, item.targetModelId, item.matchKind, item.note ?? null, timestamp);
        }
        const source = this.db.prepare("INSERT OR IGNORE INTO pricing_sync_sources (provider, source_url, status) VALUES (?, ?, 'pending')");
        for (const provider of PRICING_PROVIDERS) source.run(provider, PRICING_SOURCE_URLS[provider][0]);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private transaction<T>(operation: () => T, begin = "BEGIN IMMEDIATE"): T {
    this.db.exec(begin);
    try {
      const result = operation();
      this.db.exec("COMMIT");
      if (begin === "BEGIN IMMEDIATE") this.cached = undefined;
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  snapshot(): PricingCatalogSnapshot {
    const version = Number(this.dataVersion.get()?.data_version);
    if (this.cached?.version === version) return this.cached.snapshot;
    const snapshot = this.transaction(() => {
      const rates = this.prep(`SELECT provider, model_id AS id, display_name AS displayName,
        input_per_1m_usd AS inputPerMillionUsd, cached_input_per_1m_usd AS cachedInputPerMillionUsd,
        output_per_1m_usd AS outputPerMillionUsd, context_tier AS contextTier, source_tier AS sourceTier,
        source_url AS sourceUrl, fetched_at AS fetchedAt, updated_at AS updatedAt, notes AS note
        FROM model_prices ORDER BY provider, model_id, context_tier`).all().map(mapRateRow);
      const aliases = this.prep(`SELECT alias_id AS aliasId, target_provider AS targetProvider,
        target_model_id AS targetModelId, match_kind AS matchKind, note FROM pricing_model_aliases`).all().map(withoutNulls<PricingAlias>);
      const sources = this.prep(selectSource).all().map(row => this.publicSource(withoutNulls<SourceRecord>(row)));
      return Object.freeze({
        rates: Object.freeze(rates),
        aliases: Object.freeze(aliases.map(item => Object.freeze(item))),
        sources: Object.freeze(Object.fromEntries(sources.map(source => [source.provider, Object.freeze(source)]))),
      });
    }, "BEGIN");
    this.cached = { version, snapshot };
    return snapshot;
  }

  private publicSource({ etag: _etag, lastModified: _lastModified, ...status }: SourceRecord): PricingSyncSourceStatus {
    return status;
  }

  getSourceStatus(provider: string): PricingSyncSourceStatus | undefined {
    const source = this.getSyncSource(provider);
    return source && this.publicSource(source);
  }

  getSyncSource(provider: string): SourceRecord | undefined {
    const row = this.prep(`${selectSource} WHERE provider=?`).get(provider);
    return row && withoutNulls<SourceRecord>(row);
  }

  applyProviderSyncSuccess(provider: PricingProvider, result: SyncSuccess) {
    this.transaction(() => {
      const upsert = this.prep(`INSERT ${insertRate} ${updateRate}
        WHERE model_prices.source_tier <> 'user_override'
        AND NOT (excluded.source_tier='registry' AND model_prices.source_tier='official' AND model_prices.fetched_at >= ?)`);
      const cutoff = new Date(Date.parse(result.fetchedAt) - 7 * 86_400_000).toISOString();
      for (const rate of result.rates) writeRate(upsert, rate, result.sourceTier, result.sourceUrl, result.fetchedAt, cutoff);
      this.prep(`UPDATE pricing_sync_sources SET source_url=?, status='ok', last_attempt_at=?, last_success_at=?,
        last_error_code=NULL, last_error_message=NULL, models_parsed=?, etag=?, last_modified=? WHERE provider=?`)
        .run(result.sourceUrl, result.fetchedAt, result.fetchedAt, result.rates.length, result.etag ?? null, result.lastModified ?? null, provider);
    });
  }

  recordProviderNotModified(provider: PricingProvider, result: Validators & { sourceUrl: string; checkedAt: string }) {
    this.transaction(() => {
      this.prep(`UPDATE pricing_sync_sources SET source_url=?, status='ok', last_attempt_at=?, last_success_at=?,
        last_error_code=NULL, last_error_message=NULL, etag=COALESCE(?,etag), last_modified=COALESCE(?,last_modified) WHERE provider=?`)
        .run(result.sourceUrl, result.checkedAt, result.checkedAt, result.etag ?? null, result.lastModified ?? null, provider);
      this.prep(`UPDATE model_prices SET fetched_at=? WHERE source_url=? AND source_tier=?
        AND (? OR provider=?)`)
        .run(result.checkedAt, result.sourceUrl, isRegistrySource(provider) ? "registry" : "official", Number(isRegistrySource(provider)), provider);
    });
  }

  recordProviderSyncFailure(provider: PricingProvider, result: { sourceUrl: string; attemptedAt: string; errorCode: string; errorMessage: string }) {
    this.prep(`UPDATE pricing_sync_sources SET source_url=CASE WHEN last_success_at IS NULL THEN ? ELSE source_url END,
      status='failed', last_attempt_at=?, last_error_code=?, last_error_message=? WHERE provider=?`)
      .run(result.sourceUrl, result.attemptedAt, result.errorCode, result.errorMessage, provider);
    const version = Number(this.dataVersion.get()?.data_version);
    if (this.cached?.version === version) {
      const sources = this.prep(selectSource).all().map(row => this.publicSource(withoutNulls<SourceRecord>(row)));
      this.cached = {
        version,
        snapshot: Object.freeze({
          rates: this.cached.snapshot.rates,
          aliases: this.cached.snapshot.aliases,
          sources: Object.freeze(Object.fromEntries(sources.map(source => [source.provider, Object.freeze(source)]))),
        }),
      };
    } else {
      this.cached = undefined;
    }
  }

  setUserOverride(rate: ModelPriceRate) {
    writeRate(this.prep(`INSERT ${insertRate} ${updateRate}`),
      { ...rate, id: rate.id.toLowerCase() }, "user_override", "", new Date().toISOString());
    this.cached = undefined;
  }

  deleteUserOverride(provider: ModelPriceRate["provider"], modelId: string) {
    this.prep("DELETE FROM model_prices WHERE provider=? AND model_id=? AND source_tier='user_override'")
      .run(provider, modelId.toLowerCase());
    this.cached = undefined;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    this.db.close();
  }
}
