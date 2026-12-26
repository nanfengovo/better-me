import { createHash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentExecutionEventSchema, type AgentExecutionEvent } from "@better-me/agent-contracts";

const CURSOR_BLOCK = 64;
const MAX_ROWS = 8192;
const TASK_ROWS = 256;

function hideProviderCallIds(event: AgentExecutionEvent): AgentExecutionEvent {
  // Provider-controlled IDs are opaque, not inherently non-sensitive. Alias
  // both live and replayed events so tool progress remains correlated.
  const alias = (id: string) => createHash("sha256").update(JSON.stringify([event.taskId, id])).digest("hex").slice(0, 32);
  switch (event.type) {
    case "tool_call": return { ...event, toolCall: { ...event.toolCall, toolCallId: alias(event.toolCall.toolCallId) } };
    case "tool_call_update": return { ...event, toolCallId: alias(event.toolCallId) };
    case "completed": return { ...event, summary: { ...event.summary,
      toolCalls: event.summary.toolCalls.map(call => ({ ...call, toolCallId: alias(call.toolCallId) })),
    } };
    default: return event;
  }
}

// This is a projection for observation only. In particular, a tool event is
// never used as an execution checkpoint or as authority to repeat a tool.
function observation(event: AgentExecutionEvent): AgentExecutionEvent | undefined {
  const base = { seq: event.seq, taskId: event.taskId, timestamp: event.timestamp };
  switch (event.type) {
    case "text_delta": case "thought_delta": case "plan_update": case "bmui_static_preview": case "offline_html_preview":
      return undefined;
    case "phase":
      return { ...base, type: "phase", phase: event.phase };
    case "error":
      return { ...base, type: "error", code: "execution_error",
        message: "执行未完成，请查看任务记录。", ...(event.fragmentTiming ? { fragmentTiming: event.fragmentTiming } : {}) };
    case "tool_call":
      return { ...base, type: "tool_call", toolCall: {
        toolCallId: event.toolCall.toolCallId,
        name: event.toolCall.kind, title: event.toolCall.kind, kind: event.toolCall.kind, status: event.toolCall.status,
        startedAt: event.toolCall.startedAt, finishedAt: event.toolCall.finishedAt, durationMs: event.toolCall.durationMs,
      } };
    case "tool_call_update":
      return { ...base, type: "tool_call_update", toolCallId: event.toolCallId, status: event.status,
        kind: event.kind, finishedAt: event.finishedAt, durationMs: event.durationMs };
    case "completed": {
      const { summary: s } = event;
      return { ...base, type: "completed", summary: {
        durationMs: s.durationMs, effort: s.effort, thoughtDurationMs: s.thoughtDurationMs,
        thoughtTokens: s.thoughtTokens, thoughtNodeCount: s.thoughtNodeCount,
        ...(s.fragmentTiming ? { fragmentTiming: s.fragmentTiming } : {}),
        contextUsedTokens: s.contextUsedTokens, contextWindowTokens: s.contextWindowTokens,
        toolCount: s.toolCount, toolCalls: [],
      } };
    }
    case "effort_applied": return { ...base, type: event.type, effort: event.effort };
    case "model_finished": return { ...base, type: event.type, ok: event.ok,
      ...(event.fragmentTiming ? { fragmentTiming: event.fragmentTiming } : {}) };
    case "reply_block_progress": return {...base,type:event.type,attemptId:event.attemptId,blockIndex:event.blockIndex,status:event.status,...(event.programCandidateDigest?{programCandidateDigest:event.programCandidateDigest}:{}),...(event.programRegionCount?{programRegionCount:event.programRegionCount}:{})};
    case "usage_update": return { ...base, type: event.type, usedTokens: event.usedTokens, contextWindow: event.contextWindow,
      thoughtTokens: event.thoughtTokens, inputTokens: event.inputTokens, outputTokens: event.outputTokens,
      cachedReadTokens: event.cachedReadTokens };
    default:
      return undefined;
  }
}

/** A cache of owner-scoped, non-payload observations. Only committed task
 * snapshots contain final user-visible answers. Never archive partial output,
 * raw provider thought text, prompts, tool inputs/outputs or file locations. */
export class TaskExecutionJournal {
  private db?: DatabaseSync;
  private readonly lastUsageAt = new Map<string, number>();
  constructor(private readonly owner: string, private readonly directory: string) {}

  private open(): DatabaseSync {
    if (this.db) return this.db;
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const dir = lstatSync(this.directory);
    if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077))) throw Error("unsafe_execution_journal");
    const file = path.join(this.directory, "events.sqlite");
    try { closeSync(openSync(file, "wx", 0o600)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== "win32" && (stat.mode & 0o077))) throw Error("unsafe_execution_journal");
    const db = new DatabaseSync(file, { allowExtension: false });
    try {
      db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS cursors (id TEXT PRIMARY KEY, max_seq INTEGER NOT NULL, first_seq INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS observations (task_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(task_id, seq));`);
      db.prepare("INSERT OR IGNORE INTO owner VALUES(1,?)").run(this.owner);
      if (db.prepare("SELECT name FROM owner WHERE id=1").get()?.name !== this.owner) throw Error("execution_owner_mismatch");
      this.db = db;
      return db;
    } catch (e) { db.close(); throw e; }
  }

  restore(taskId: string) {
    const db = this.open();
    const row = db.prepare("SELECT max_seq, first_seq FROM cursors WHERE id = ?").get(taskId);
    if (!row) return undefined;
    const events = db.prepare("SELECT body FROM observations WHERE task_id = ? AND seq >= ? ORDER BY seq")
      .all(taskId, Number(row.first_seq)).map(row => AgentExecutionEventSchema.parse(JSON.parse(String(row.body))));
    const last = events.at(-1);
    return { seq: Number(row.max_seq), firstSeq: Number(row.first_seq), events,
      settled: last?.type === "completed" || last?.type === "error" };
  }

  reserve(taskId: string, seq: number, firstSeq: number): number {
    // Reserve before emitting even transient frames. After a crash, skip the
    // unused tail of the block: a cursor already seen by a client is never
    // reused even if its text was deliberately not journaled.
    const upper = seq + CURSOR_BLOCK;
    const result = this.open().prepare(`INSERT INTO cursors VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET max_seq=excluded.max_seq, first_seq=excluded.first_seq WHERE cursors.max_seq<=?`)
      .run(taskId, upper, firstSeq, seq);
    if (result.changes !== 1) throw Error("stale_execution_cursor");
    return upper;
  }

  start(taskId: string, firstSeq: number): void {
    this.open().prepare("UPDATE cursors SET first_seq=? WHERE id=?").run(firstSeq, taskId);
  }

  record(raw: AgentExecutionEvent): AgentExecutionEvent {
    const event = hideProviderCallIds(raw);
    if (!event.taskId) return event;
    if (event.type === "usage_update") {
      const now = Date.now();
      const last = this.lastUsageAt.get(event.taskId);
      if (last !== undefined && now - last < 750) return event;
      this.lastUsageAt.delete(event.taskId);
      this.lastUsageAt.set(event.taskId, now);
      if (this.lastUsageAt.size > 64) {
        const oldest = this.lastUsageAt.keys().next().value;
        if (oldest !== undefined) this.lastUsageAt.delete(oldest);
      }
    }
    const safe = observation(event);
    if (!safe) return event;
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO observations VALUES (?,?,?)").run(event.taskId, event.seq, JSON.stringify(safe));
      db.prepare("DELETE FROM observations WHERE task_id=? AND seq<=?").run(event.taskId, event.seq - TASK_ROWS);
      db.prepare("DELETE FROM observations WHERE rowid<=coalesce((SELECT rowid FROM observations ORDER BY rowid DESC LIMIT 1 OFFSET ?),0)").run(MAX_ROWS);
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    return event;
  }

  close(): void { this.db?.close(); this.db = undefined; }
}
