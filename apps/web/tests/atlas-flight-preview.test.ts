import assert from "node:assert/strict";
import test from "node:test";
import { flightPreview, tileReveal } from "../src/components/atlas/prototypes/maplibre/flight-preview";
import { returnTextures } from "../src/components/atlas/prototypes/maplibre/flight-return";
import { flightTiming } from "../src/components/atlas/prototypes/maplibre/flight-timing";
import { flightTiles } from "../src/components/atlas/prototypes/maplibre/flight-tiles";

const shanghai: [number, number] = [121.501, 31.236];
const cells = flightTiles(shanghai, 1.9, 15.4);

test("out-of-order arrival only clears the view that the shader can actually display", () => {
  const preview = flightPreview(shanghai, cells, false);
  preview.accept("14/13721/6694", 1);
  preview.accept("12/3430/1673", 2);
  preview.accept("7/106/52", 3);
  for (const zoom of [7.6, 8.5, 9.5, 10.5, 11.4]) {
    assert.equal(tileReveal(12, zoom), 0);
    assert.equal(preview.tint(zoom, 500), .5);
    assert.ok(preview.pace(zoom) < .1);
  }
  assert.equal(preview.pace(12.2), 1, "the visible district supersedes the two older levels");
  preview.accept("7/107/52", 600);
  assert.equal(preview.pace(7.7), 1);
  assert.equal(preview.tint(8, 700), .75);
  assert.ok(preview.pace(10.6) < .1);
  preview.accept("10/857/418", 800);
  assert.equal(preview.pace(10.6), 1);
  assert.equal(preview.tint(10.6, 1050), 1);
});

test("only requested scales can slow the trip, including a cache-only return", () => {
  const city = flightPreview(shanghai, flightTiles(shanghai, 1.9, 9.9), false);
  city.accept("7/107/52", 30);
  assert.equal(city.pace(9.4), 1);
  const exit = flightPreview(shanghai, cells, true);
  assert.equal(exit.pace(15.4), 1);
  assert.ok(exit.pace(12.6) < .1);
  exit.accept("10/857/418", 30);
  assert.ok(exit.pace(14.5) < .05);
  exit.accept("12/3430/1673", 35);
  assert.equal(exit.pace(12.6), 1);
  assert.ok(exit.pace(9.5) < .1);
  exit.accept("7/107/52", 90);
  assert.equal(exit.pace(9.5), 1);
  assert.equal(flightPreview(shanghai, [], true).pace(9.5), 1);
});

test("late imagery and a 1.616 second stall share one deadline without a jump across the city", () => {
  for (const start of [1.9, 5.49, 5.51]) {
    const preview = flightPreview(shanghai, flightTiles(shanghai, start, 17), false);
    let z = start, biggest = 0;
    const { easing, duration } = flightTiming(start < 2 ? 3328 : 2576, 17 - start, () => {}, () => preview.pace(z));
    function sample(ms: number) {
      const next = start + (17 - start) * easing(ms / duration);
      assert.ok(next >= z);
      biggest = Math.max(biggest, next - z);
      z = next;
    }
    for (let ms = 0; ms <= 2896; ms += 16) {
      if (ms === 2736) for (const cell of cells) preview.accept(cell, ms);
      sample(ms);
      if (ms === 2240) assert.ok(z > 6 && z < 9);
    }
    for (let ms = 4512; ms < duration; ms += 16) sample(ms);
    sample(duration);
    assert.equal(z, 17);
    assert.ok(biggest < .9, "max jump " + biggest + " from " + start);
  }
});

test("return textures have a strict lease, capacity, palette and lifetime", t => {
  let now = 2400;
  t.mock.method(performance, "now", () => now);
  const removed: WebGLTexture[] = [];
  const store = returnTextures(texture => removed.push(texture));
  t.after(store.clear);
  const a = {} as WebGLTexture, b = {} as WebGLTexture, c = {} as WebGLTexture, d = {} as WebGLTexture;
  const lease = () => ({ until: now + 90_000 });
  const first = lease(), second = lease(), third = lease();
  assert.equal(store.keep({ until: now }, a, "street"), false, "no-store or expired");
  assert.ok(store.keep(first, a, "street"));
  assert.ok(store.keep(second, b, "street"));
  assert.ok(store.keep(third, c, "street"));
  assert.equal(store.keep(lease(), d, "street"), false, "at most three parents per map");
  assert.equal(store.take(lease(), "street"), undefined, "same expiry but new content");
  assert.strictEqual(store.take(first, "street"), a);
  store.check("dark");
  assert.equal(removed.length, 2);
  assert.ok(removed.includes(b) && removed.includes(c) && !removed.includes(a));
  assert.ok(store.keep(first, a, "dark"));
  now += 45_000;
  assert.equal(store.take(first, "dark"), undefined);
  assert.equal(removed.length, 3);
  assert.ok(store.keep({until: now + 123}, d, "dark"));
  now += 125;
  store.check("dark");
  assert.strictEqual(removed.at(-1), d);
  assert.equal(removed.length, 4);

  const medium = lease(), long = lease();
  assert.ok(store.keep({ until: now + 1000 }, a, "street"));
  assert.ok(store.keep(medium, b, "street"));
  assert.ok(store.keep(long, c, "street"));
  now += 2500;
  store.check("street");
  assert.equal(removed.length, 5, "a short HTTP lease must not evict siblings");
  assert.strictEqual(removed.at(-1), a);
  assert.strictEqual(store.take(medium, "street"), b);
  assert.strictEqual(store.take(long, "street"), c);
});
