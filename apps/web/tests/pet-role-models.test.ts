import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";
import { activateStorageOwner } from "../src/lib/private-storage";
import { loadPetRoleModel, petRoleModelDatabase, savePetRoleModel } from "../src/lib/pet-role-models";

test("character assets stay within the captured identity and role across model changes", async () => {
  activateStorageOwner("model-fixture-a");
  const firstOwner = petRoleModelDatabase();
  activateStorageOwner("model-fixture-b");
  const secondOwner = petRoleModelDatabase();
  activateStorageOwner(undefined);

  const asset = { name: "Codex.glb", blob: new Blob(["fixture"], { type: "model/gltf-binary" }) };
  await savePetRoleModel(firstOwner, "codex", asset);
  assert.equal((await loadPetRoleModel(firstOwner, "codex"))?.name, asset.name);
  assert.equal(await loadPetRoleModel(firstOwner, "claude"), undefined);
  assert.equal(await loadPetRoleModel(secondOwner, "codex"), undefined);

  await savePetRoleModel(firstOwner, "codex", null);
  assert.equal(await loadPetRoleModel(firstOwner, "codex"), null);
  await savePetRoleModel(firstOwner, "codex");
  assert.equal(await loadPetRoleModel(firstOwner, "codex"), undefined);
});
