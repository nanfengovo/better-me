import { useEffect, useState, useSyncExternalStore } from "react";
import type { AgentPetCharacterId } from "./agent-pet-characters";
import { identityGenerationSnapshot, subscribeIdentityChange } from "./identity";
import { PetGlbFileError, validateLocalPetGlb } from "./pet-glb-file";
import {
  loadLocalCodexModel,
  loadPetRoleModel,
  petRoleModelDatabase,
  savePetRoleModel,
  type PetRoleModelAsset,
  type PetRoleModelIssue,
  type PetRoleModelRecord,
} from "./pet-role-models";

type RoleModelSnapshot = { key: string; asset?: PetRoleModelAsset };

export function usePetRoleModel(character?: AgentPetCharacterId) {
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const db = petRoleModelDatabase();
  const key = `${identity}:${character ?? ""}`;
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<RoleModelSnapshot>();
  const current = snapshot?.key === key ? snapshot : undefined;

  useEffect(() => {
    if (!character) return;
    const request = new AbortController();
    let url: string | undefined;
    void (async () => {
      const record = await loadPetRoleModel(db, character).catch(() => undefined);
      if (request.signal.aborted) return;
      if (record) url = URL.createObjectURL(record.blob);
      setSnapshot({
        key,
        asset: record && url ? {
          name: record.name,
          src: url,
          attribution: record.source === "local-codex" ? "ZipZipPipe" : undefined,
        } : undefined,
      });
    })();
    return () => {
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [character, db, key, revision]);

  async function update(entry: PetRoleModelRecord | "local-codex" | null): Promise<PetRoleModelIssue | undefined> {
    if (!character) return "storage";
    try {
      let record: PetRoleModelRecord | null;
      if (entry === "local-codex") {
        const sample = await loadLocalCodexModel(character, new AbortController().signal).catch(() => undefined);
        if (!sample) return "unavailable";
        record = sample;
      } else {
        record = entry;
        if (record) await validateLocalPetGlb(record.blob);
      }
      if (identityGenerationSnapshot() !== identity) return "storage";
      await savePetRoleModel(db, character, record);
      if (identityGenerationSnapshot() === identity) setRevision(previous => previous + 1);
    } catch (error) {
      return error instanceof PetGlbFileError ? error.code : "storage";
    }
  }

  return { asset: current?.asset, update };
}
