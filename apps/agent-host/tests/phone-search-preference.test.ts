import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PhoneCollectionMemory } from "../src/phone-use/collection-memory.js";
import { changePhonePreference, readPhonePreference, phonePreferenceChange } from "../src/phone-use/search-preference.js";

test("confirmed search facts are owner-specific, versioned, survive reopening and can be forgotten", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "phone-semantic-test-"));
  const a = randomUUID(), b = randomUUID();
  let store = new PhoneCollectionMemory(dir);
  try {
    assert.equal(readPhonePreference(store.database(a, false)).fact, null);
    const db = store.database(a, true)!;
    const first = changePhonePreference(db, {expectedRevision: 0, criteria: {city: "上海", minMonthlyCny: 20000}});
    assert.equal(first.fact?.source, "user_confirmation");
    assert.equal(first.revision, 1);
    assert.equal(readPhonePreference(store.database(b, false)).fact, null);
    assert.throws(() => changePhonePreference(db, {expectedRevision: 0, criteria: null}), /preference_version_conflict/);
    store.close();
    store = new PhoneCollectionMemory(dir);
    assert.deepEqual(readPhonePreference(store.database(a, false)), first);
    assert.deepEqual(changePhonePreference(store.database(a, true)!, {expectedRevision: 1, criteria: null}), {revision: 2, fact: null});
    assert.equal(phonePreferenceChange.safeParse({expectedRevision: 2, criteria: {city: "", notes: "external text"}}).success, false);
  } finally { store.close(); rmSync(dir, {recursive: true, force: true}); }
});
