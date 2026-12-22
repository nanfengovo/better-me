import { z } from "zod";
import {
  agentOrigin,
  captureIdentityLease,
  currentPrincipal,
  ownedFetch,
  privateStorage,
  subscribeIdentityChange,
} from "./identity";
import { readRuntimeConnection } from "./runtime-connection";
import { isStaticPublicPreview } from "./runtime-mode";

const STORAGE_KEY = "betterme.session-continuity.v1";
const SERVER_RECORD_KEY = "session-checkpoint.v1";
const NAVIGATION_RECOVERY_KEY = "betterme.recovery.v1:navigation";
const FLUSH_DEBOUNCE_MS = 750;
const HYDRATE_TIMEOUT_MS = 1_200;

export const ContinuityPageSchema = z.enum([
  "home",
  "resume",
  "opportunities",
  "resources",
  "atlas",
  "agent",
  "growth",
  "autopilot",
]);

export const NavigationContinuitySchema = z.object({
  page: ContinuityPageSchema,
  workspaceTab: z.enum(["content", "design"]),
  agentMode: z.enum(["advisor", "growth", "studio"]),
});

export const DesktopShellContinuitySchema = z.object({
  windowSnapMode: z.enum([
    "maximized",
    "split-left",
    "split-right",
    "centered",
    "compact",
    "top-left",
    "top-right",
    "bottom-left",
    "bottom-right",
    "custom",
  ]).optional(),
  mainHidden: z.boolean().optional(),
  focused: z.boolean().optional(),
});

export const AtlasCameraContinuitySchema = z.object({
  zoom: z.number().finite().min(0.5).max(24),
  center: z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-85.051129).max(85.051129)]),
  pitch: z.number().finite().min(0).max(85),
  bearing: z.number().finite().min(-360).max(360),
});

export const AtlasCustomConditionsContinuitySchema = z.object({
  workModes: z.array(z.enum(["on-site", "hybrid", "remote", "unknown"])).max(8),
  employmentTypes: z.array(z.enum(["social", "campus", "internship", "unknown"])).max(8),
  statuses: z.array(z.enum(["open", "closed", "unknown"])).max(8),
  searchMode: z.enum(["fuzzy", "exact"]),
  titleInclude: z.string().max(400),
  titleExclude: z.string().max(400),
  companyInclude: z.string().max(400),
  companyExclude: z.string().max(400),
});

export const AtlasFiltersContinuitySchema = z.object({
  mode: z.enum(["global", "domestic"]).optional(),
  text: z.string().max(500).optional(),
  country: z.string().max(32).optional(),
  region: z.string().max(120).optional(),
  regionText: z.string().max(160).optional(),
  chinaSelection: z.object({
    provinceCode: z.string().max(32).optional(),
    cityCode: z.string().max(32).optional(),
    districtCode: z.string().max(32).optional(),
  }).optional(),
  explicitOrigin: z.string().max(64).optional(),
  ownership: z.string().max(64).optional(),
  source: z.string().max(128).optional(),
  salaryMin: z.string().max(32).optional(),
  salaryMax: z.string().max(32).optional(),
  maxKm: z.string().max(32).optional(),
  includeUnclassified: z.boolean().optional(),
  requestedSort: z.enum(["relevance", "companies", "updated", "distance", "salary"]).optional(),
  direction: z.enum(["asc", "desc"]).optional(),
  originalCurrency: z.boolean().optional(),
  platformFilter: z.string().max(64).optional(),
  salaryFilter: z.string().max(64).optional(),
  distanceFilter: z.string().max(64).optional(),
  pubFilter: z.string().max(64).optional(),
  filtersCollapsed: z.boolean().optional(),
  aiPenetratedOnly: z.boolean().optional(),
  mncView: z.enum(["", "china-mnc", "remote-apac", "overseas"]).optional(),
  customConditions: AtlasCustomConditionsContinuitySchema.optional(),
  employmentSignalFilter: z.enum(["", "fte", "exclude-contractor"]).optional(),
  hybridOnly: z.boolean().optional(),
  englishEnvOnly: z.boolean().optional(),
  rndCenterOnly: z.boolean().optional(),
  pageSize: z.number().int().min(10).max(200).optional(),
  matchProfile: z.boolean().optional(),
  savedOnly: z.boolean().optional(),
  weekendsOff: z.boolean().optional(),
  littleTravel: z.boolean().optional(),
});

export const AtlasContinuitySchema = z.object({
  filters: AtlasFiltersContinuitySchema.optional(),
  mapPresentationMode: z.enum(["flat", "spatial"]).optional(),
  layerMode: z.enum(["satellite", "street", "dark"]).optional(),
  basemapId: z.string().max(80).optional(),
  camera: AtlasCameraContinuitySchema.optional(),
  selectedId: z.string().max(256).optional(),
  selectedBucketId: z.string().max(256).optional(),
  pageIndex: z.number().int().min(0).max(500).optional(),
  listScrollTop: z.number().finite().min(0).max(2_000_000).optional(),
  detailScrollTop: z.number().finite().min(0).max(2_000_000).optional(),
});

export const OpportunitiesContinuitySchema = z.object({
  filters: z.record(z.string(), z.string().max(200)).optional(),
  selectedId: z.string().max(256).nullable().optional(),
  viewMode: z.enum(["cards", "compact", "board"]).optional(),
  showEvaluation: z.boolean().optional(),
  scrollTop: z.number().finite().min(0).max(2_000_000).optional(),
});

export const SessionContinuitySchema = z.object({
  version: z.literal(1),
  updatedAt: z.number().int().nonnegative(),
  navigation: NavigationContinuitySchema.optional(),
  desktopShell: DesktopShellContinuitySchema.optional(),
  atlas: AtlasContinuitySchema.optional(),
  opportunities: OpportunitiesContinuitySchema.optional(),
});

export type SessionContinuitySnapshot = z.infer<typeof SessionContinuitySchema>;
export type AtlasFiltersContinuity = z.infer<typeof AtlasFiltersContinuitySchema>;
export type AtlasContinuityState = z.infer<typeof AtlasContinuitySchema>;
export type OpportunitiesContinuityState = z.infer<typeof OpportunitiesContinuitySchema>;
export type DesktopShellContinuityState = z.infer<typeof DesktopShellContinuitySchema>;
export type NavigationContinuityState = z.infer<typeof NavigationContinuitySchema>;

type OwnerRuntimeState = {
  ownerId: string;
  revision: number;
  dirty: boolean;
  snapshot: SessionContinuitySnapshot | undefined;
  hydrated: boolean;
  hydratePromise?: Promise<SessionContinuitySnapshot | undefined>;
  flushTimer?: ReturnType<typeof setTimeout>;
  inFlightFlush?: Promise<void>;
};

let activeState: OwnerRuntimeState | undefined;
const hydrationListeners = new Set<(snapshot: SessionContinuitySnapshot) => void>();
let lifecycleInstalled = false;

function continuityRecordUrl(): string {
  return new URL(`/api/v1/agent/records/continuity?key=${encodeURIComponent(SERVER_RECORD_KEY)}`, agentOrigin()).href;
}

function remoteHeaders(): Record<string, string> {
  const runtime = readRuntimeConnection();
  return {
    "Content-Type": "application/json",
    ...(!runtime?.sessionAuth
      ? { Authorization: `Bearer ${runtime?.agentToken ?? "better-me-agent-token"}` }
      : {}),
  };
}

function canSyncRemote(): boolean {
  if (isStaticPublicPreview()) return false;
  try {
    const origin = agentOrigin();
    return /^https?:\/\//i.test(origin);
  } catch {
    return false;
  }
}

function readLocalSnapshot(): SessionContinuitySnapshot | undefined {
  if (!currentPrincipal()?.id) return undefined;
  try {
    const raw = privateStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = SessionContinuitySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function writeLocalSnapshot(snapshot: SessionContinuitySnapshot): void {
  if (!currentPrincipal()?.id) return;
  try {
    privateStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    /* Local quota/private-mode failures never block UI interaction. */
  }
}

function ensureState(): OwnerRuntimeState | undefined {
  const ownerId = currentPrincipal()?.id;
  if (!ownerId) return undefined;
  if (activeState && activeState.ownerId === ownerId) return activeState;
  if (activeState?.flushTimer) clearTimeout(activeState.flushTimer);
  activeState = {
    ownerId,
    revision: 0,
    dirty: false,
    snapshot: readLocalSnapshot(),
    hydrated: false,
  };
  return activeState;
}

function notifyHydration(snapshot: SessionContinuitySnapshot): void {
  for (const listener of [...hydrationListeners]) {
    try {
      listener(snapshot);
    } catch {
      /* Listener failures must not break continuity hydration. */
    }
  }
}

function mergeSnapshots(
  local: SessionContinuitySnapshot | undefined,
  remote: SessionContinuitySnapshot,
): SessionContinuitySnapshot {
  if (!local) return remote;
  if (remote.updatedAt >= local.updatedAt) {
    return {
      version: 1,
      updatedAt: remote.updatedAt,
      navigation: remote.navigation ?? local.navigation,
      desktopShell: remote.desktopShell ? { ...local.desktopShell, ...remote.desktopShell } : local.desktopShell,
      atlas: remote.atlas
        ? {
            ...local.atlas,
            ...remote.atlas,
            filters: remote.atlas.filters ? { ...local.atlas?.filters, ...remote.atlas.filters } : local.atlas?.filters,
          }
        : local.atlas,
      opportunities: remote.opportunities
        ? { ...local.opportunities, ...remote.opportunities }
        : local.opportunities,
    };
  }
  return {
    version: 1,
    updatedAt: local.updatedAt,
    navigation: local.navigation ?? remote.navigation,
    desktopShell: local.desktopShell ? { ...remote.desktopShell, ...local.desktopShell } : remote.desktopShell,
    atlas: local.atlas
      ? {
          ...remote.atlas,
          ...local.atlas,
          filters: local.atlas.filters ? { ...remote.atlas?.filters, ...local.atlas.filters } : remote.atlas?.filters,
        }
      : remote.atlas,
    opportunities: local.opportunities
      ? { ...remote.opportunities, ...local.opportunities }
      : remote.opportunities,
  };
}

function syncNavigationRecoveryStorage(navigation: NavigationContinuityState | undefined): void {
  if (!navigation || !currentPrincipal()?.id) return;
  try {
    privateStorage.setItem(NAVIGATION_RECOVERY_KEY, JSON.stringify({ version: 1, value: navigation }));
  } catch {
    /* Best-effort sync with navigation recovery key. */
  }
}

function installLifecycleHooks(): void {
  if (lifecycleInstalled || typeof window === "undefined") return;
  lifecycleInstalled = true;
  subscribeIdentityChange(() => {
    if (activeState?.flushTimer) clearTimeout(activeState.flushTimer);
    activeState = undefined;
  });
  const flushKeepalive = () => {
    void flushSessionContinuity({ keepalive: true }).catch(() => undefined);
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushKeepalive();
  });
  window.addEventListener("pagehide", flushKeepalive);
  window.addEventListener("betterme:before-sign-out", (event) => {
    const detail = (event as CustomEvent<Promise<void>[] | undefined>).detail;
    const work = flushSessionContinuity({ keepalive: false }).catch(() => undefined);
    if (Array.isArray(detail)) detail.push(work);
  });
}

installLifecycleHooks();

/** Synchronously reads the current signed-in owner's continuity snapshot (returns undefined when anonymous). */
export function readSessionContinuity(): SessionContinuitySnapshot | undefined {
  const state = ensureState();
  return state?.snapshot;
}

/** Returns true once L2 hydration for the current owner has settled (or remote sync is unavailable). */
export function isSessionContinuityHydrated(): boolean {
  const state = ensureState();
  if (!state) return false;
  return state.hydrated || !canSyncRemote();
}

/** Subscribes to server-hydrated continuity snapshots that supersede local state. */
export function subscribeSessionContinuityHydrated(
  listener: (snapshot: SessionContinuitySnapshot) => void,
): () => void {
  hydrationListeners.add(listener);
  return () => { hydrationListeners.delete(listener); };
}

/** Merges a partial continuity update into L1 storage synchronously and schedules a debounced L2 push. */
export function patchSessionContinuity<K extends "navigation" | "desktopShell" | "atlas" | "opportunities">(
  section: K,
  patch: Partial<NonNullable<SessionContinuitySnapshot[K]>>,
): void {
  const state = ensureState();
  if (!state) return;
  const previous = state.snapshot;
  const prevSection = previous?.[section];
  let mergedSection: unknown;
  if (section === "atlas") {
    const prevAtlas = prevSection as AtlasContinuityState | undefined;
    const nextAtlas = patch as Partial<AtlasContinuityState>;
    mergedSection = {
      ...prevAtlas,
      ...nextAtlas,
      ...(nextAtlas.filters !== undefined
        ? { filters: { ...prevAtlas?.filters, ...nextAtlas.filters } }
        : prevAtlas?.filters !== undefined
          ? { filters: prevAtlas.filters }
          : {}),
    };
  } else {
    mergedSection = { ...(prevSection as Record<string, unknown> | undefined), ...(patch as Record<string, unknown>) };
  }
  const candidate: SessionContinuitySnapshot = {
    version: 1,
    updatedAt: Date.now(),
    ...(previous?.navigation ? { navigation: previous.navigation } : {}),
    ...(previous?.desktopShell ? { desktopShell: previous.desktopShell } : {}),
    ...(previous?.atlas ? { atlas: previous.atlas } : {}),
    ...(previous?.opportunities ? { opportunities: previous.opportunities } : {}),
    [section]: mergedSection,
  };
  const parsed = SessionContinuitySchema.safeParse(candidate);
  if (!parsed.success) return;
  // Avoid redundant writes when semantic section payload has not changed.
  if (previous && JSON.stringify(previous[section]) === JSON.stringify(parsed.data[section])) {
    return;
  }
  state.snapshot = parsed.data;
  state.dirty = true;
  writeLocalSnapshot(parsed.data);
  if (canSyncRemote()) {
    if (state.flushTimer) clearTimeout(state.flushTimer);
    state.flushTimer = setTimeout(() => {
      state.flushTimer = undefined;
      void flushSessionContinuity({ keepalive: false }).catch(() => undefined);
    }, FLUSH_DEBOUNCE_MS);
  }
}

async function readRemoteRecord(signal?: AbortSignal): Promise<{ revision: number; snapshot?: SessionContinuitySnapshot } | undefined> {
  if (!canSyncRemote()) return undefined;
  const response = await ownedFetch(continuityRecordUrl(), {
    method: "GET",
    headers: remoteHeaders(),
    signal,
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const payload = await response.json().catch(() => undefined) as {
    revision?: unknown;
    value?: { checkpoint?: unknown } | null;
  } | undefined;
  const revision = typeof payload?.revision === "number" && Number.isInteger(payload.revision) && payload.revision >= 0
    ? payload.revision
    : 0;
  const checkpoint = SessionContinuitySchema.safeParse(payload?.value?.checkpoint);
  return { revision, snapshot: checkpoint.success ? checkpoint.data : undefined };
}

/** Pulls the signed-in owner's latest server continuity checkpoint and merges newer state into L1. */
export async function hydrateSessionContinuity(timeoutMs = HYDRATE_TIMEOUT_MS): Promise<SessionContinuitySnapshot | undefined> {
  const state = ensureState();
  if (!state) return undefined;
  if (state.hydrated) return state.snapshot;
  if (state.hydratePromise) return state.hydratePromise;
  if (!canSyncRemote()) {
    state.hydrated = true;
    return state.snapshot;
  }
  const lease = captureIdentityLease();
  const ownerId = state.ownerId;
  const work = (async () => {
    try {
      const remote = await readRemoteRecord(AbortSignal.any([lease.signal, AbortSignal.timeout(timeoutMs)]));
      lease.assert();
      if (!activeState || activeState.ownerId !== ownerId) return undefined;
      if (remote) {
        activeState.revision = remote.revision;
        if (remote.snapshot) {
          const hadLocal = activeState.snapshot;
          const merged = mergeSnapshots(hadLocal, remote.snapshot);
          const remoteWon = !hadLocal || remote.snapshot.updatedAt > hadLocal.updatedAt;
          const remoteFilledMissingSection = Boolean(
            (remote.snapshot.navigation && !hadLocal?.navigation)
            || (remote.snapshot.desktopShell && !hadLocal?.desktopShell)
            || (remote.snapshot.atlas && !hadLocal?.atlas)
            || (remote.snapshot.opportunities && !hadLocal?.opportunities),
          );
          activeState.snapshot = merged;
          writeLocalSnapshot(merged);
          if (remoteWon || remoteFilledMissingSection) {
            syncNavigationRecoveryStorage(merged.navigation);
            notifyHydration(merged);
          }
          if (!remoteWon && hadLocal && hadLocal.updatedAt > remote.snapshot.updatedAt) {
            activeState.dirty = true;
          }
        } else if (activeState.snapshot) {
          activeState.dirty = true;
        }
      }
      activeState.hydrated = true;
      return activeState.snapshot;
    } catch {
      if (activeState && activeState.ownerId === ownerId) {
        activeState.hydrated = true;
      }
      return activeState?.snapshot;
    }
  })();
  state.hydratePromise = work;
  void work.finally(() => {
    if (activeState && activeState.ownerId === ownerId && activeState.hydratePromise === work) {
      activeState.hydratePromise = undefined;
    }
  });
  return work;
}

/** Persists pending L1 continuity updates to the owner's durable server-side continuity record. */
export async function flushSessionContinuity(options: { keepalive?: boolean } = {}): Promise<void> {
  const state = ensureState();
  if (!state || !state.dirty || !state.snapshot || !canSyncRemote()) return;
  if (state.flushTimer) {
    clearTimeout(state.flushTimer);
    state.flushTimer = undefined;
  }
  if (state.inFlightFlush) {
    await state.inFlightFlush.catch(() => undefined);
    if (!state.dirty) return;
  }
  const lease = captureIdentityLease();
  const ownerId = state.ownerId;
  const run = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!activeState || activeState.ownerId !== ownerId || !activeState.snapshot) return;
      lease.assert();
      const snapshotToSave = activeState.snapshot;
      const expectedRevision = activeState.revision;
      const response = await ownedFetch(continuityRecordUrl(), {
        method: "POST",
        headers: remoteHeaders(),
        keepalive: options.keepalive === true,
        body: JSON.stringify({
          expectedRevision,
          value: {
            workspaceKey: SERVER_RECORD_KEY,
            revision: expectedRevision + 1,
            ownerId,
            checkpoint: snapshotToSave,
          },
        }),
      });
      lease.assert();
      if (response.ok) {
        const body = await response.json().catch(() => undefined) as { revision?: number } | undefined;
        if (activeState && activeState.ownerId === ownerId) {
          activeState.revision = typeof body?.revision === "number" ? body.revision : expectedRevision + 1;
          if (activeState.snapshot === snapshotToSave) {
            activeState.dirty = false;
          }
        }
        return;
      }
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 409 && attempt === 0) {
        const latest = await readRemoteRecord();
        lease.assert();
        if (!latest || !activeState || activeState.ownerId !== ownerId) return;
        activeState.revision = latest.revision;
        if (latest.snapshot) {
          activeState.snapshot = mergeSnapshots(activeState.snapshot, latest.snapshot);
          writeLocalSnapshot(activeState.snapshot);
        }
        continue;
      }
      return;
    }
  })();
  state.inFlightFlush = run;
  try {
    await run;
  } catch {
    /* Transient server unavailability keeps L1 privateStorage intact for next flush. */
  } finally {
    if (state.inFlightFlush === run) state.inFlightFlush = undefined;
  }
}

/** Test helper: resets in-memory continuity cache without touching localStorage. */
export function resetSessionContinuityMemoryForTests(): void {
  if (activeState?.flushTimer) clearTimeout(activeState.flushTimer);
  activeState = undefined;
}
