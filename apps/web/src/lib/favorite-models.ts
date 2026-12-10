import { useCallback, useEffect, useMemo, useState } from "react";
import type { NativeProviderId } from "@better-me/agent-contracts";

export const FAVORITE_MODELS_STORAGE_KEY = "betterme.favoriteModels.v1";
const FAVORITE_MODELS_CHANGED_EVENT = "betterme:favorite-models-changed";

export interface FavoriteModelEntry {
  key: string;
  kind: "antigravity" | "native-cli" | "chatgpt" | "local-free" | "api-current";
  modelId: string;
  title: string;
  subtitle?: string;
  providerId?: NativeProviderId;
  localSource?: "ollama" | "lmstudio" | "opencode-free";
  baseUrl?: string;
}

function isValidEntry(raw: unknown): raw is FavoriteModelEntry {
  if (typeof raw !== "object" || raw === null) return false;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate["key"] !== "string" ||
    !candidate["key"] ||
    typeof candidate["modelId"] !== "string" ||
    !candidate["modelId"] ||
    typeof candidate["title"] !== "string" ||
    !candidate["title"]
  ) {
    return false;
  }
  return (
    candidate["kind"] === "antigravity" ||
    candidate["kind"] === "native-cli" ||
    candidate["kind"] === "chatgpt" ||
    candidate["kind"] === "local-free" ||
    candidate["kind"] === "api-current"
  );
}

/**
 * Reads user-customized favorites from localStorage WITHOUT ever writing on mount/read.
 * Returns `null` when the user has not customized their star list yet.
 */
export function readPersistedFavorites(): FavoriteModelEntry[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(FAVORITE_MODELS_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(isValidEntry).slice(0, 32);
  } catch {
    return null;
  }
}

function writePersistedFavorites(entries: readonly FavoriteModelEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FAVORITE_MODELS_STORAGE_KEY, JSON.stringify(entries.slice(0, 32)));
    const EventCtor = window.CustomEvent ?? CustomEvent;
    window.dispatchEvent(new EventCtor(FAVORITE_MODELS_CHANGED_EVENT));
  } catch {
    /* ignore storage quota failures */
  }
}

export function toggleFavoriteModel(
  entry: FavoriteModelEntry,
  currentEffectiveList: readonly FavoriteModelEntry[],
): FavoriteModelEntry[] {
  const existing = readPersistedFavorites();
  const base = existing !== null ? [...existing] : [...currentEffectiveList];
  const idx = base.findIndex((item) => item.key === entry.key);
  const next =
    idx >= 0
      ? base.filter((item) => item.key !== entry.key)
      : [entry, ...base].slice(0, 32);
  writePersistedFavorites(next);
  return next;
}

export function clearPersistedFavorites(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(FAVORITE_MODELS_STORAGE_KEY);
    const EventCtor = window.CustomEvent ?? CustomEvent;
    window.dispatchEvent(new EventCtor(FAVORITE_MODELS_CHANGED_EVENT));
  } catch {
    /* ignore */
  }
}

export function useFavoriteModels(defaultEntries: readonly FavoriteModelEntry[]) {
  const [persisted, setPersisted] = useState<FavoriteModelEntry[] | null>(() => readPersistedFavorites());

  useEffect(() => {
    const sync = () => setPersisted(readPersistedFavorites());
    window.addEventListener(FAVORITE_MODELS_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(FAVORITE_MODELS_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const favorites = useMemo<readonly FavoriteModelEntry[]>(
    () => (persisted !== null ? persisted : defaultEntries),
    [persisted, defaultEntries],
  );

  const favoriteKeys = useMemo(() => new Set(favorites.map((item) => item.key)), [favorites]);

  const isFavorite = useCallback((key: string) => favoriteKeys.has(key), [favoriteKeys]);

  const toggleFavorite = useCallback(
    (entry: FavoriteModelEntry, initialFavorites: readonly FavoriteModelEntry[] = favorites) => {
      const next = toggleFavoriteModel(entry, initialFavorites);
      setPersisted(next);
    },
    [favorites],
  );

  const restoreDefaults = useCallback(() => {
    clearPersistedFavorites();
    setPersisted(null);
  }, []);

  return {
    favorites,
    hasCustomized: persisted !== null,
    isFavorite,
    toggleFavorite,
    restoreDefaults,
  };
}
