import type { Locale, ResumeView } from "@better-me/core";
import { currentPrincipal, privateStorage } from "./identity";

export interface AtsEnglishPresetSnapshot {
  locale: Locale;
  templateId: string;
  resumePreset?: ResumeView["resumePreset"];
  photo: boolean | undefined;
  hadPhotoKey: boolean;
}

export interface AtsEnglishPresetStore {
  get(viewId: string): AtsEnglishPresetSnapshot | undefined;
  set(viewId: string, snapshot: AtsEnglishPresetSnapshot): void;
  delete(viewId: string): void;
}

const PRESET_RESTORE_STORAGE_KEY = "betterme.ats-en-preset-restore.v1";

function scopedMemoryKey(viewId: string): string {
  return `${currentPrincipal()?.id ?? "__anon__"}::${viewId}`;
}

function readStorageSnapshots(): Record<string, AtsEnglishPresetSnapshot> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = privateStorage.getItem(PRESET_RESTORE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, AtsEnglishPresetSnapshot>;
  } catch {
    return {};
  }
}

function writeStorageSnapshots(snapshots: Record<string, AtsEnglishPresetSnapshot>): void {
  try {
    if (typeof localStorage === "undefined") return;
    const keys = Object.keys(snapshots);
    if (keys.length === 0) privateStorage.removeItem(PRESET_RESTORE_STORAGE_KEY);
    else privateStorage.setItem(PRESET_RESTORE_STORAGE_KEY, JSON.stringify(snapshots));
  } catch {
    /* Storage failure must never block view updates. */
  }
}

export function createMemoryPresetStore(): AtsEnglishPresetStore {
  const map = new Map<string, AtsEnglishPresetSnapshot>();
  return {
    get: viewId => map.get(viewId),
    set: (viewId, snapshot) => {
      map.set(viewId, snapshot);
    },
    delete: viewId => {
      map.delete(viewId);
    },
  };
}

const memorySnapshots = new Map<string, AtsEnglishPresetSnapshot>();

export const defaultAtsEnglishPresetStore: AtsEnglishPresetStore = {
  get(viewId) {
    const memKey = scopedMemoryKey(viewId);
    const cached = memorySnapshots.get(memKey);
    if (cached) return cached;
    const stored = readStorageSnapshots()[viewId];
    if (stored && (stored.locale === "zh" || stored.locale === "en") && typeof stored.templateId === "string") {
      if (memorySnapshots.size >= 128) {
        const oldest = memorySnapshots.keys().next().value;
        if (oldest !== undefined) memorySnapshots.delete(oldest);
      }
      memorySnapshots.set(memKey, stored);
      return stored;
    }
    return undefined;
  },
  set(viewId, snapshot) {
    const memKey = scopedMemoryKey(viewId);
    if (memorySnapshots.size >= 128 && !memorySnapshots.has(memKey)) {
      const oldest = memorySnapshots.keys().next().value;
      if (oldest !== undefined) memorySnapshots.delete(oldest);
    }
    memorySnapshots.set(memKey, snapshot);
    const all = readStorageSnapshots();
    all[viewId] = snapshot;
    writeStorageSnapshots(all);
  },
  delete(viewId) {
    memorySnapshots.delete(scopedMemoryKey(viewId));
    const all = readStorageSnapshots();
    if (Object.hasOwn(all, viewId)) {
      delete all[viewId];
      writeStorageSnapshots(all);
    }
  },
};

export function isAtsEnglishPreset(view: Pick<ResumeView, "resumePreset"> | null | undefined): boolean {
  return view?.resumePreset === "ats-en";
}

function restoreProfileVisibility(
  current: ResumeView["profileVisibility"],
  snapshot: AtsEnglishPresetSnapshot | undefined,
): ResumeView["profileVisibility"] {
  if (!snapshot) {
    return { ...current, photo: true };
  }
  if (snapshot.hadPhotoKey) {
    return { ...current, photo: snapshot.photo };
  }
  if (!current) return undefined;
  const next = { ...current };
  delete next.photo;
  return Object.keys(next).length > 0 ? next : undefined;
}

export function activateAtsEnglishPreset(
  view: ResumeView,
  store: AtsEnglishPresetStore = defaultAtsEnglishPresetStore,
  now = new Date().toISOString(),
): ResumeView {
  if (!isAtsEnglishPreset(view)) {
    const hadPhotoKey = Boolean(view.profileVisibility && Object.hasOwn(view.profileVisibility, "photo"));
    store.set(view.id, {
      locale: view.locale,
      templateId: view.templateId,
      resumePreset: view.resumePreset,
      photo: view.profileVisibility?.photo,
      hadPhotoKey,
    });
  }
  return {
    ...view,
    resumePreset: "ats-en",
    locale: "en",
    templateId: "en-ats",
    profileVisibility: { ...view.profileVisibility, photo: false },
    updatedAt: now,
  };
}

export function deactivateAtsEnglishPreset(
  view: ResumeView,
  store: AtsEnglishPresetStore = defaultAtsEnglishPresetStore,
  now = new Date().toISOString(),
): ResumeView {
  if (!isAtsEnglishPreset(view)) return view;
  const snapshot = store.get(view.id);
  store.delete(view.id);
  return {
    ...view,
    resumePreset: snapshot?.resumePreset === "ats-en" ? "default" : (snapshot?.resumePreset ?? "default"),
    locale: snapshot?.locale ?? "zh",
    templateId: snapshot?.templateId ?? "zh-classic",
    profileVisibility: restoreProfileVisibility(view.profileVisibility, snapshot),
    updatedAt: now,
  };
}

export function toggleAtsEnglishPreset(
  view: ResumeView,
  store: AtsEnglishPresetStore = defaultAtsEnglishPresetStore,
  now = new Date().toISOString(),
): ResumeView {
  return isAtsEnglishPreset(view)
    ? deactivateAtsEnglishPreset(view, store, now)
    : activateAtsEnglishPreset(view, store, now);
}
