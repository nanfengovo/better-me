import { FactBaseSchema, type PersonalStatement } from "@better-me/core";
import { DocumentSchema, STORAGE_KEY } from "./local-json.js";
import type { BetterMeDocument } from "./types.js";
import type { LocalDocumentHistory } from "./history-idb.js";
import { DraftEnvelopeSchema, decodeDraft } from "./history-fingerprint.js";

// A document can outlive the bounded list of résumé versions or its named checkpoints.
const evidenceArchiveKey = (documentId: string) => `${STORAGE_KEY}:requirement-evidence:v1:${documentId}`;
const personalStatementsArchiveKey = (documentId: string) => `${STORAGE_KEY}:personal-statements:v1:${documentId}:ledger`;

export class EvidenceArchiveError extends Error {}

export function mergePersonalStatements(
  older: readonly PersonalStatement[] | undefined,
  newer: readonly PersonalStatement[] | undefined,
  historicalSets: readonly (readonly PersonalStatement[])[] = [],
): PersonalStatement[] | undefined {
  if (older === undefined && newer === undefined && historicalSets.length === 0) return undefined;
  const all = [...(older ?? []), ...historicalSets.flat(), ...(newer ?? [])];
  if (all.length === 0) return newer !== undefined || older !== undefined ? [] : undefined;
  const superseded = new Set<string>();
  for (const item of all) {
    if (item.supersedes && item.supersedes !== item.id) superseded.add(item.supersedes);
  }
  const byId = new Map<string, PersonalStatement>();
  for (const item of all) {
    const existing = byId.get(item.id);
    if (!existing || Date.parse(item.approvedAt) >= Date.parse(existing.approvedAt)) {
      byId.set(item.id, item);
    }
  }
  const latestReference = newer ?? historicalSets.at(-1);
  const latestIds = new Set((latestReference ?? []).map((item) => item.id));
  const merged = [...byId.values()].filter((item) => {
    if (!superseded.has(item.id)) return true;
    // Keep superseded audit-chain entries only if the newest ledger retained them and the target did not compact them away.
    const compactedInTarget = Boolean(
      older && !older.some((entry) => entry.id === item.id) && older.some((entry) => entry.supersedes === item.id),
    );
    return latestIds.has(item.id) && !compactedInTarget;
  });
  return FactBaseSchema.shape.personalStatements.unwrap().parse(merged.slice(-2000));
}

export async function retainRequirementReviewsForRestore(params: {
  storage: Pick<Storage, "getItem" | "setItem">;
  history: LocalDocumentHistory;
  target: BetterMeDocument;
  previous: BetterMeDocument | null;
  current: () => boolean;
}): Promise<void> {
  const { storage, history, target, previous, current } = params;
  try {
    if (target.documentId && previous?.documentId === target.documentId && previous.requirementEvidence !== undefined) {
      target.requirementEvidence = previous.requirementEvidence;
      return;
    }
    // Keep the outgoing document's last decisions even if the user later removes
    // its last history entry. The storage adapter scopes each key by owner and space.
    if (previous?.documentId && previous.requirementEvidence !== undefined) {
      storage.setItem(evidenceArchiveKey(previous.documentId), JSON.stringify(previous.requirementEvidence));
    }
    if (!target.documentId) {
      // Old résumé versions without an identity can restore their text; their
      // evidence cannot safely be attributed to the active or a different document.
      delete target.requirementEvidence;
      return;
    }
    const archived = storage.getItem(evidenceArchiveKey(target.documentId));
    if (archived !== null) {
      target.requirementEvidence = DocumentSchema.shape.requirementEvidence.unwrap().parse(JSON.parse(archived));
      return;
    }
    // An existing installation may have switched away before this archive existed.
    const versions = await history.list();
    if (!current()) return;
    const known = versions
      .reverse()
      .filter((version) => version.document.documentId === target.documentId && version.document.requirementEvidence !== undefined);
    if (known.length) {
      // Older releases could have appended a restored copy of an earlier decision.
      // Seeing the identical event twice does not make it a new review.
      const unique = new Map<string, NonNullable<BetterMeDocument["requirementEvidence"]>[number]>();
      for (const version of known) {
        for (const event of version.document.requirementEvidence!) {
          unique.set(JSON.stringify(event), event);
        }
      }
      target.requirementEvidence = DocumentSchema.shape.requirementEvidence.unwrap().parse([...unique.values()]);
    }
  } catch (cause) {
    throw new EvidenceArchiveError("无法核对这份简历最新的岗位证据记录，当前简历已保留。请检查浏览器存储后重试。", { cause });
  }
}

export async function retainPersonalStatementsForRestore(params: {
  storage: Pick<Storage, "getItem" | "setItem">;
  history: LocalDocumentHistory;
  target: BetterMeDocument;
  previous: BetterMeDocument | null;
  current: () => boolean;
}): Promise<void> {
  const { storage, history, target, previous, current } = params;
  try {
    if ((target.documentId && previous?.documentId === target.documentId) || (!target.documentId && previous && !previous.documentId)) {
      const merged = mergePersonalStatements(target.factBase.personalStatements, previous.factBase.personalStatements);
      if (merged !== undefined) target.factBase.personalStatements = merged;
      return;
    }
    if (previous?.documentId && previous.factBase.personalStatements !== undefined) {
      storage.setItem(personalStatementsArchiveKey(previous.documentId), JSON.stringify(previous.factBase.personalStatements));
    }
    if (!target.documentId) {
      if (target.factBase.personalStatements) {
        target.factBase.personalStatements = target.factBase.personalStatements.filter((item) => !item.inventoryBinding?.documentId);
      }
      return;
    }
    const archived = storage.getItem(personalStatementsArchiveKey(target.documentId));
    if (archived !== null) {
      const parsedArchived = FactBaseSchema.shape.personalStatements.unwrap().parse(JSON.parse(archived));
      const merged = mergePersonalStatements(target.factBase.personalStatements, parsedArchived);
      if (merged !== undefined) target.factBase.personalStatements = merged;
      return;
    }
    const versions = await history.list();
    if (!current()) return;
    const known = versions
      .reverse()
      .filter(
        (version) => version.document.documentId === target.documentId && version.document.factBase.personalStatements !== undefined,
      )
      .map((version) => version.document.factBase.personalStatements!);
    if (known.length) {
      const merged = mergePersonalStatements(target.factBase.personalStatements, known.at(-1), known.slice(0, -1));
      if (merged !== undefined) target.factBase.personalStatements = merged;
    }
  } catch (cause) {
    throw new EvidenceArchiveError("无法核对这份简历最新的个人补充陈述记录，当前简历已保留。请检查浏览器存储后重试。", { cause });
  }
}

export function resolveLatestDraftCandidate(
  localDraftRaw: string | null,
  indexedDraftRaw: string | null,
): {
  latestDraft?: { raw: string; savedAt: string; document: BetterMeDocument };
  rawDraftRecovery?: string;
} {
  let rawDraftRecovery: string | undefined;
  const candidates = [localDraftRaw, indexedDraftRaw]
    .filter((raw): raw is string => raw !== null)
    .map((raw) => {
      try {
        const envelope = DraftEnvelopeSchema.parse(decodeDraft(raw));
        return { raw, savedAt: envelope.savedAt, document: envelope.document as BetterMeDocument };
      } catch {
        rawDraftRecovery ??= raw;
        return null;
      }
    })
    .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
  return { latestDraft: candidates[0], rawDraftRecovery };
}
