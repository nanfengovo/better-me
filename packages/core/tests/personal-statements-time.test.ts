import test from "node:test";
import assert from "node:assert/strict";
import { activePersonalStatements, PersonalStatementSchema } from "../src/schema/fact.js";

const time = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;
function statement(id: string, approvedDay: number, validDay: number, supersedes?: string, validUntil?: number) {
  return PersonalStatementSchema.parse({
    id, text: id, kind: "user_statement", taskId: "synthetic-task",
    evidence: [{ id: "claim", hash: "synthetic-hash", excerpt: id, label: "form", kind: "user_statement" }],
    approvedAt: time(approvedDay), validFrom: time(validDay), supersedes,
    ...(validUntil !== undefined ? { validUntil: time(validUntil) } : {}),
  });
}

test("backdated corrections preserve the previous view at earlier recording times", () => {
  const old = statement("previous", 2, 1);
  const corrected = statement("corrected", 20, 5, old.id, 26);
  const active = (validDay: number, knownDay: number) =>
    activePersonalStatements([old, corrected], { validAt: time(validDay), recordedAt: time(knownDay) }).map(row => row.id);
  assert.deepEqual(active(10, 18), [old.id]);
  assert.deepEqual(active(10, 21), [corrected.id]);
  assert.deepEqual(active(4, 21), [old.id]);
  assert.deepEqual(active(26, 28), []);
  assert.throws(() => statement("empty-window", 5, 5, undefined, 5));
});
