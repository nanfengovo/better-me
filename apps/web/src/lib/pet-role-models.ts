import type { AgentPetCharacterId } from "./agent-pet-characters";
import { ownerDatabase } from "./private-storage";
import { publicAssetUrl } from "./public-assets";
import { validateLocalPetGlb } from "./pet-glb-file";

const database = "betterme-pet-role-models-v1";
const store = "models";
export const LOCAL_CODEX_MODEL_PATH = "agent-characters/local/codex.glb";

export type PetRoleModelIssue = "format" | "size" | "external-resources" | "storage" | "unavailable";
export type PetRoleModelRecord = { name: string; blob: Blob; source?: "local-codex" };
export type PetRoleModelAsset = { name: string; src: string; attribution?: string };

export function petRoleModelDatabase() { return ownerDatabase(database); }

function openModelDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transactModel<T>(name: string, mode: IDBTransactionMode, action: (models: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openModelDb(name);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = action(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadPetRoleModel(db: string, character: AgentPetCharacterId): Promise<PetRoleModelRecord | null | undefined> {
  const entry: PetRoleModelRecord | null | undefined = await transactModel(db, "readonly", models => models.get(character));
  if (entry === null) return null;
  if (entry?.blob instanceof Blob && typeof entry.name === "string") return entry;
}

export async function savePetRoleModel(db: string, character: AgentPetCharacterId, entry?: PetRoleModelRecord | null) {
  if (entry === undefined) {
    await transactModel(db, "readwrite", models => models.delete(character));
  } else {
    await transactModel(db, "readwrite", models => models.put(entry, character));
  }
}

export async function loadLocalCodexModel(character: AgentPetCharacterId, signal: AbortSignal): Promise<PetRoleModelRecord | undefined> {
  if (character !== "codex" || !window.desktopApi?.isElectron) return;
  const response = await fetch(publicAssetUrl(LOCAL_CODEX_MODEL_PATH), { signal, redirect: "error" });
  if (!response.ok || response.headers.get("content-type")?.includes("text/html")) return;
  const blob = await response.blob();
  await validateLocalPetGlb(blob);
  return { name: "Codex.glb", blob, source: "local-codex" };
}
