import assert from "node:assert/strict";
import test from "node:test";
import { interactiveAtlasSourceConcurrency } from "../src/components/atlas/interactive-collection-budget";

test("stale high concurrency preferences do not take the query connection budget", () => {
  assert.equal(interactiveAtlasSourceConcurrency(16), 4);
  assert.equal(interactiveAtlasSourceConcurrency(6), 4);
  assert.equal(interactiveAtlasSourceConcurrency(4), 4);
  assert.equal(interactiveAtlasSourceConcurrency(2), 2);
  assert.equal(interactiveAtlasSourceConcurrency(0), 1);
  assert.equal(interactiveAtlasSourceConcurrency(Number.NaN), 4);
});
