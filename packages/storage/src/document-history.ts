export {
  DRAFT_STORAGE_KEY,
  PREVIOUS_DRAFT_STORAGE_KEY,
  HISTORY_LIMIT,
  AUTO_SNAPSHOT_COALESCE_MS,
  DraftDocumentSchema,
  documentFingerprint,
  describeDocumentChanges,
  type VersionKind,
  type DocumentVersion,
  type VersionRepository,
  type DraftRepository,
  type PersistenceStatus,
  type PersistenceState,
} from "./history-fingerprint.js";
export {
  IndexedDbVersionRepository,
  IndexedDbDraftRepository,
  LocalDocumentHistory,
} from "./history-idb.js";
export { DocumentPersistenceController } from "./history-controller.js";
