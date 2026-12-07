import { createHash } from "node:crypto";

export interface TaskExcerptInput {
  sourceId: string;
  excerpt: string;
  startOffset: number;
  endOffset: number;
  startLine?: number;
  endLine?: number;
  grantId?: string;
}

export interface TrackedEvidenceRecord {
  key: string;
  sourceId: string;
  sha256: string;
  startOffset: number;
  endOffset: number;
  startLine?: number;
  endLine?: number;
  firstTurn: number;
  grantId?: string;
}

export interface TaskContextCompilerState {
  lastTurn: number;
  contextFloor: number;
  delivered: Map<string, TrackedEvidenceRecord>;
  knownGrantIds: Set<string>;
}

export type CompiledContextEntry =
  | {
      kind: "full";
      sourceId: string;
      sha256: string;
      startOffset: number;
      endOffset: number;
      startLine?: number;
      endLine?: number;
      firstTurn: number;
      grantId?: string;
      text: string;
    }
  | {
      kind: "pointer";
      sourceId: string;
      sha256: string;
      startOffset: number;
      endOffset: number;
      startLine?: number;
      endLine?: number;
      firstTurn: number;
      grantId?: string;
      pointer: string;
      text: string;
    };

export interface CompileMultiTurnContextInput {
  turn: number;
  excerpts: readonly TaskExcerptInput[];
  state?: TaskContextCompilerState;
  revokedGrantIds?: readonly string[];
  activeGrantIds?: readonly string[];
}

export interface CompileMultiTurnContextResult {
  turn: number;
  contextFloor: number;
  purgedOnRevocation: boolean;
  revokedGrantsDetected: string[];
  excludedRevokedSourceIds: string[];
  entries: CompiledContextEntry[];
  compiledText: string;
  fullCount: number;
  foldedCount: number;
  nextState: TaskContextCompilerState;
}

export function createTaskContextCompilerState(): TaskContextCompilerState {
  return {
    lastTurn: 0,
    contextFloor: 1,
    delivered: new Map<string, TrackedEvidenceRecord>(),
    knownGrantIds: new Set<string>(),
  };
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function excerptKey(sourceId: string, sha256: string, startOffset: number, endOffset: number): string {
  return `${sourceId}\0${sha256}\0${startOffset}\0${endOffset}`;
}

export function formatEvidencePointer(record: {
  sourceId: string;
  firstTurn: number;
  sha256: string;
  startOffset: number;
  endOffset: number;
  startLine?: number;
  endLine?: number;
}): string {
  const s = record.startLine ?? record.startOffset;
  const e = record.endLine ?? record.endOffset;
  return `[evidence-ref: ${record.sourceId}@turn${record.firstTurn} sha256:${record.sha256.slice(0, 12)} lines:${s}..${e}]`;
}

/**
 * R-03: Lossless Multi-Turn Pointer-Folding TaskContextCompiler (0% LLM summarization).
 * - Tracks `(sourceId, sha256(excerpt), startOffset, endOffset)` across turns `1..T`.
 * - Folds duplicate previously-delivered excerpts into deterministic pointers:
 *     `[evidence-ref: <id>@turn<k> sha256:<12hex> lines:<s..e>]`
 * - Whenever ANY grant is revoked, automatically purges ALL folded pointers and
 *   advances `contextFloor` to `turn` so zero revoked/stale references persist.
 */
export function compileMultiTurnTaskContext(
  input: CompileMultiTurnContextInput,
): CompileMultiTurnContextResult {
  const { turn, excerpts } = input;
  if (!Number.isSafeInteger(turn) || turn < 1) {
    throw new Error("invalid_compiler_turn");
  }

  const prev = input.state ?? createTaskContextCompilerState();
  const nextDelivered = new Map<string, TrackedEvidenceRecord>(prev.delivered);
  const nextKnownGrants = new Set<string>(prev.knownGrantIds);
  let contextFloor = prev.contextFloor;

  const revokedSet = new Set<string>(
    (input.revokedGrantIds ?? []).map((id) => id.trim()).filter(Boolean),
  );
  const activeSet = input.activeGrantIds
    ? new Set(input.activeGrantIds.map((id) => id.trim()).filter(Boolean))
    : undefined;

  const revokedGrantsDetected = new Set<string>(revokedSet);
  if (activeSet) {
    for (const grantId of nextKnownGrants) {
      if (!activeSet.has(grantId)) {
        revokedGrantsDetected.add(grantId);
      }
    }
    for (const record of nextDelivered.values()) {
      if (record.grantId && !activeSet.has(record.grantId)) {
        revokedGrantsDetected.add(record.grantId);
      }
    }
  }
  for (const record of nextDelivered.values()) {
    if (record.grantId && revokedSet.has(record.grantId)) {
      revokedGrantsDetected.add(record.grantId);
    }
  }

  const purgedOnRevocation = revokedGrantsDetected.size > 0;
  if (purgedOnRevocation) {
    nextDelivered.clear();
    contextFloor = Math.max(contextFloor, turn);
    for (const revokedId of revokedGrantsDetected) {
      nextKnownGrants.delete(revokedId);
    }
  }

  const entries: CompiledContextEntry[] = [];
  const excludedRevokedSourceIds: string[] = [];
  let fullCount = 0;
  let foldedCount = 0;

  for (const item of excerpts) {
    const grantId = item.grantId?.trim() || undefined;
    if (grantId && (revokedGrantsDetected.has(grantId) || (activeSet && !activeSet.has(grantId)))) {
      excludedRevokedSourceIds.push(item.sourceId);
      continue;
    }
    if (grantId) nextKnownGrants.add(grantId);

    const hash = sha256Hex(item.excerpt);
    const key = excerptKey(item.sourceId, hash, item.startOffset, item.endOffset);
    const existing = nextDelivered.get(key);

    if (existing && existing.firstTurn >= contextFloor) {
      const pointer = formatEvidencePointer({
        sourceId: item.sourceId,
        firstTurn: existing.firstTurn,
        sha256: hash,
        startOffset: item.startOffset,
        endOffset: item.endOffset,
        startLine: item.startLine ?? existing.startLine,
        endLine: item.endLine ?? existing.endLine,
      });
      entries.push({
        kind: "pointer",
        sourceId: item.sourceId,
        sha256: hash,
        startOffset: item.startOffset,
        endOffset: item.endOffset,
        ...(item.startLine !== undefined ? { startLine: item.startLine } : {}),
        ...(item.endLine !== undefined ? { endLine: item.endLine } : {}),
        firstTurn: existing.firstTurn,
        ...(grantId ? { grantId } : {}),
        pointer,
        text: pointer,
      });
      foldedCount += 1;
    } else {
      const record: TrackedEvidenceRecord = {
        key,
        sourceId: item.sourceId,
        sha256: hash,
        startOffset: item.startOffset,
        endOffset: item.endOffset,
        ...(item.startLine !== undefined ? { startLine: item.startLine } : {}),
        ...(item.endLine !== undefined ? { endLine: item.endLine } : {}),
        firstTurn: turn,
        ...(grantId ? { grantId } : {}),
      };
      nextDelivered.set(key, record);
      entries.push({
        kind: "full",
        sourceId: item.sourceId,
        sha256: hash,
        startOffset: item.startOffset,
        endOffset: item.endOffset,
        ...(item.startLine !== undefined ? { startLine: item.startLine } : {}),
        ...(item.endLine !== undefined ? { endLine: item.endLine } : {}),
        firstTurn: turn,
        ...(grantId ? { grantId } : {}),
        text: item.excerpt,
      });
      fullCount += 1;
    }
  }

  return {
    turn,
    contextFloor,
    purgedOnRevocation,
    revokedGrantsDetected: [...revokedGrantsDetected].sort(),
    excludedRevokedSourceIds,
    entries,
    compiledText: entries.map((e) => e.text).join("\n"),
    fullCount,
    foldedCount,
    nextState: {
      lastTurn: turn,
      contextFloor,
      delivered: nextDelivered,
      knownGrantIds: nextKnownGrants,
    },
  };
}
