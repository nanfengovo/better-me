/**
 * checkpointer.ts — Initialize the LangGraph SQLite checkpointer.
 *
 * Checkpoint file is placed outside the repo, alongside jobs.sqlite,
 * so it survives repo cleans and is not accidentally committed.
 *
 * Default path: ~/Library/Application Support/BetterMe/agent/checkpoints.sqlite
 * Override with: --checkpoint-dir <path>  or  AGENT_CHECKPOINT_DIR env var
 *
 * The SqliteSaver from @langchain/langgraph/checkpoint/sqlite stores only:
 *   - thread_id, checkpoint_id, parent_checkpoint_id
 *   - serialized graph state (which, per our state schema, contains NO
 *     resume text, NO API keys — those are excluded by design)
 */

import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { MemorySaver } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";

export function resolveCheckpointPath(override?: string): string {
  if (override) {
    const trimmed = override.trim();
    const isSqliteFile = /\.(?:sqlite|sqlite3|db)$/i.test(trimmed);
    let isExistingDir: boolean;
    try {
      isExistingDir = fs.statSync(trimmed).isDirectory();
    } catch {
      isExistingDir = false;
    }
    if (isExistingDir || !isSqliteFile) {
      return path.join(trimmed, "checkpoints.sqlite");
    }
    return trimmed;
  }
  const fromEnv = process.env["AGENT_CHECKPOINT_DIR"];
  if (fromEnv) return path.join(fromEnv, "checkpoints.sqlite");

  const dataHome =
    process.platform === "darwin"
      ? path.join(process.env["HOME"] ?? os.homedir(), "Library", "Application Support", "BetterMe", "agent")
      : process.platform === "win32"
        ? path.join(process.env["LOCALAPPDATA"] || path.join(os.homedir(), "AppData", "Local"), "BetterMe", "agent")
        : path.join(process.env["XDG_DATA_HOME"] || path.join(os.homedir(), ".local", "share"), "better-me", "agent");

  return path.join(dataHome, "checkpoints.sqlite");
}

export function createCheckpointer(dbPath: string): SqliteSaver {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  try {
    const saver = SqliteSaver.fromConnString(dbPath);
    try {
      const db = (saver as unknown as { db?: { exec?: (sql: string) => unknown } }).db;
      db?.exec?.("PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=4194304; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000;");
    } catch {
      // Best-effort tuning; preserve default SqliteSaver behavior if pragma exec is unavailable.
    }
    return saver;
  } catch (error) {
    console.warn(
      `[agent-host] SqliteSaver native addon unavailable (${error instanceof Error ? error.message.split("\n")[0] : "unknown"}); falling back to in-memory checkpointer.`
    );
    return new MemorySaver() as unknown as SqliteSaver;
  }
}
