const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { tmpdir } = require("node:os");

// The macOS bundle scanner requires POSIX directory ownership and symlinks.
// The retention policy itself also runs on Windows CI.
const posix = { skip: typeof process.getuid !== "function" && "macOS archive ownership requires POSIX UIDs" };

test("retention keeps the newest copy of each of the last five distinct builds", async () => {
  const { retentionPlan } = await import("../scripts/app-backups.mjs");
  const entries = ["a", "b", "c", "d", "e", "f", "d"].map((id, time) => ({ id, time, app: "app-" + time }));
  const { kept, expired } = retentionPlan(entries);
  assert.deepEqual(kept.map(entry => entry.time), [6, 5, 4, 2, 1]);
  assert.deepEqual(expired.map(entry => entry.time), [3, 0]);
});

async function setup(t) {
  const { maintainBackups } = await import("../scripts/app-backups.mjs");
  const base = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "bm-retention-")));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, "repo");
  const store = path.join(root, "output/.app-backups");
  await fs.mkdir(store, { recursive: true });
  const build = async (parent, n) => {
    const app = path.join(parent, "BetterMe.app");
    const id = n.toString(16).padStart(40, "0");
    for (const f of ["Info.plist", "MacOS/BetterMe", "Resources/app.asar", "Resources/runtime/web/index.html"]) {
      const file = path.join(app, "Contents", f);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, id);
    }
    return { app, id };
  };
  const identify = app => fs.readFile(path.join(app, "Contents/Info.plist"), "utf8");
  const run = (candidate, opts = {}) => maintainBackups(root, candidate, {
    apply: true, identify, running: () => false,
    copy: (from, to) => fs.cp(from, to, { recursive: true }), ...opts,
  });
  const save = async n => run(await build(path.join(root, "build-" + n), n));
  return { base, store, root, build, identify, run, save };
}

test("retention counts five distinct successful builds, ignores repeats and preserves sibling data", posix, async t => {
  const { base, store, root, build, run, save, identify } = await setup(t);
  const installed = await build(base, 22);
  const legacy = await build(path.join(store, "unknown"), 23);
  const qa = path.join(store, "qa/BetterMe QA.app");
  await fs.mkdir(qa, { recursive: true });
  const first = (await save(1)).kept[0];
  const db = path.join(path.dirname(first), "jobs.sqlite");
  await fs.writeFile(db, "original");
  for (let i = 2; i <= 5; i++) assert.equal((await save(i)).removed.length, 0);
  assert.equal((await save(5)).kept.length, 5);
  const candidate = await build(path.join(root, "candidate"), 6);
  await assert.rejects(run(candidate, { copy: () => { throw Error("disk full"); } }), /disk full/);
  assert.equal((await run(null, { apply: false })).kept.length, 5);
  const result = await run(candidate);
  assert.deepEqual(result.removed, [first]);
  assert.equal(result.kept.length, 5);
  assert.equal(await fs.readFile(db, "utf8"), "original");
  assert.equal(await identify(installed.app), installed.id);
  assert.equal(await identify(legacy.app), legacy.id);
  assert((await fs.stat(qa)).isDirectory());
  assert.equal((await run(installed)).removed.length, 0);
});

test("invalid, modified, active and linked bundles never displace a valid rollback", posix, async t => {
  const { store, root, run, build, save } = await setup(t);
  const old = (await save(1)).kept[0];
  for (let i = 2; i <= 5; i++) await save(i);
  const other = await build(path.join(root, "other"), 6);
  await assert.rejects(run({ ...other, id: "b".repeat(40) }), /changed/);
  await fs.symlink(old, path.join(store, "symlink-to-app"), "dir");
  const link = path.join(store, "outside");
  await fs.mkdir(link);
  await fs.symlink(other.app, path.join(link, "BetterMe.app"), "dir");
  const result = await run(other, { running: app => app === old });
  assert.equal(result.removed.length, 0);
  assert(result.skipped.includes(old));
  const plan = await run(null, { apply: false });
  assert.deepEqual(plan.expired, [old]);
  const db = path.join(old, "Contents/Resources/data.sqlite");
  await fs.writeFile(db, "keep");
  assert.deepEqual((await run(null)).removed, []);
  assert.equal(await fs.readFile(db, "utf8"), "keep");
  assert((await fs.lstat(path.join(link, "BetterMe.app"))).isSymbolicLink());
});

test("unmarked and fake receipts, incomplete copies and linked storage are not eligible", posix, async t => {
  const { base, store, run, build } = await setup(t);
  const legacy = await build(path.join(store, "unmarked"), 8);
  const dir = path.join(store, ".successful-builds");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, legacy.id), "incomplete");
  assert.equal((await run(null)).kept.length, 0);
  await fs.rename(store, path.join(base, "moved"));
  await fs.symlink(path.join(base, "moved"), store, "dir");
  await assert.rejects(run(null), /Unsafe directory/);
});
