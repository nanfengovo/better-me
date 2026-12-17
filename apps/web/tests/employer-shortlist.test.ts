import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { EMPLOYER_LIST_KEY, readEmployerShortlist, updateEmployerShortlist } from "../src/lib/employer-shortlist";
import { groupEmployers } from "../src/lib/employer-evidence";

test("explicit following keeps just a quote, checks concurrent edits, and leaves unrelated data intact", () => {
  const storage = new Window().localStorage as unknown as Storage;
  storage.setItem("jobs", "unchanged");
  const quote = "Coastal Works formed a team in Porto.";
  const add = groupEmployers([{ name: "Coastal Works", quote, source: { kind: "excerpt", observedAt: "2026-12-15T00:00:00Z",
    id: "S1", title: "用户摘录", text: quote + " unrelated material" } }])[0]!;
  const empty = readEmployerShortlist(storage);
  const first = updateEmployerShortlist(storage, empty, { add });
  assert.equal(first.companies.length, 1);
  assert.ok(!storage.getItem(EMPLOYER_LIST_KEY)?.includes("unrelated material"));
  assert.deepEqual(updateEmployerShortlist(storage, first, { add }), first);
  assert.throws(() => updateEmployerShortlist(storage, empty, { priorities: [] }), /其他窗口/);
  const next = updateEmployerShortlist(storage, first, { priorities: ["社区服务", "大型团队"] });
  assert.deepEqual(updateEmployerShortlist(storage, next, { remove: add.key }), { companies: [], priorities: next.priorities });
  assert.equal(storage.getItem("jobs"), "unchanged"); assert.equal(storage.length, 2);
  storage.setItem(EMPLOYER_LIST_KEY, "{broken");
  assert.throws(() => updateEmployerShortlist(storage, next, { add }), /保留/);
  assert.equal(storage.getItem(EMPLOYER_LIST_KEY), "{broken");
});
