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
  if (override) return override;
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
    return SqliteSaver.fromConnString(dbPath);
  } catch (error) {
    console.warn(
      `[agent-host] SqliteSaver native addon unavailable (${error instanceof Error ? error.message.split("\n")[0] : "unknown"}); falling back to in-memory checkpointer.`
    );
    return new MemorySaver() as unknown as SqliteSaver;
  }
}
