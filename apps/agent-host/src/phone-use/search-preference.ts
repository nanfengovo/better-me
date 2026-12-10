import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { PhoneSearchPreferences } from "@better-me/agent-contracts";
import { PhoneUseError } from "./types.js";

export const phonePreferenceChange = z.object({
  expectedRevision: z.number().int().nonnegative(),
  criteria: PhoneSearchPreferences.refine(value => Boolean(value.city || value.minMonthlyCny)).nullable(),
}).strict();

type Change = z.infer<typeof phonePreferenceChange>;

export function readPhonePreference(db?: DatabaseSync) {
  const empty = { revision: 0, fact: null };
  if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='search_preference'").get()) return empty;
  const row = db.prepare("SELECT revision,city,monthly,confirmed_at FROM search_preference WHERE id=1").get();
  if (!row) return empty;
  return { revision: Number(row.revision), fact: row.city === null ? null : {
    source: "user_confirmation" as const, city: String(row.city),
    ...(row.monthly !== null ? { minMonthlyCny: Number(row.monthly) } : {}),
    confirmedAt: String(row.confirmed_at),
  } };
}

export function changePhonePreference(db: DatabaseSync, change: Change) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS search_preference(
      id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,city TEXT,monthly INTEGER,confirmed_at TEXT)`);
    const previous = readPhonePreference(db);
    if (previous.revision !== change.expectedRevision) throw new PhoneUseError("preference_version_conflict", 409);
    const next = change.criteria;
    db.prepare("INSERT OR REPLACE INTO search_preference(id,revision,city,monthly,confirmed_at) VALUES(1,?,?,?,?)")
      .run(previous.revision + 1, next?.city ?? null, next?.minMonthlyCny ?? null, next ? new Date().toISOString() : null);
    const result = readPhonePreference(db);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
