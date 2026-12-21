const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { tmpdir } = require("node:os");
const posix = { skip: typeof process.getuid !== "function" && "POSIX paths" };
const day = 86_400_000;

async function fixture(t) {
  const { maintainLocal, stageInventory } = await import("../scripts/local-retention.mjs");
  const base = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "bm-local-retention-")));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, "repo"), temp = path.join(base, "temp");
  const store = path.join(base, ".betterme-app-backups");
  const marker = path.join(root, "output/.desktop-distribution/retention.local");
  await fs.mkdir(path.dirname(marker), { recursive: true });
  await fs.mkdir(temp);
  await fs.writeFile(marker, "betterme-v1\n" + root + "\n", { mode: 0o600 });
  async function build(parent, n) {
    const app = path.join(parent, "BetterMe.app");
    for (const f of ["Info.plist", "MacOS/BetterMe", "Resources/app.asar", "Resources/runtime/web/index.html"]) {
      const file = path.join(app, "Contents", f);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, String(n));
    }
    return app;
  }
  const installed = await build(base, 0);
  const backups = [];
  for (let i = 1; i <= 4; i++) backups.push(await build(path.join(store, "backup-" + i), i));
  const identify = async app => {
    const id = await fs.readFile(path.join(app, "Contents/Info.plist"), "utf8");
    assert.match(id, /^\d$/);
    return id;
  };
  const run = (opts = {}) => maintainLocal(root, {
    now: Date.now() + 8 * day, temp, busy: () => false, identify, apply: true, ...opts,
  });
  async function stage(suffix, props = {}) {
    const dir = path.join(temp, "betterme-distribution-" + suffix);
    await fs.mkdir(dir, { mode: 0o700 });
    await fs.mkdir(path.join(dir, "runtime"));
    const data = { stage: dir, root, inventory: stageInventory(dir), pid: 2147483646, inode: (await fs.lstat(dir)).ino, ...props };
    await fs.writeFile(path.join(dir, ".betterme-stage-v1"), JSON.stringify(data), { mode: 0o600 });
    return dir;
  }
  return { root, marker, store, installed, backups, run, identify, stage, temp, build };
}

test("installation policy is opt-in and scoped to the checkout", posix, async t => {
  const { marker, run, backups } = await fixture(t);
  await fs.writeFile(marker, "betterme-v1\n/another/checkout\n");
  assert.equal((await run()).enabled, false);
  await fs.unlink(marker);
  assert.equal((await run()).enabled, false);
  await fs.access(backups[0]);
});

test("preview, age grace, busy checks, latest three, siblings and idempotence", posix, async t => {
  const { run, installed, backups, store, root } = await fixture(t);
  const sibling = path.join(store, "backup-1/jobs.sqlite");
  const ledger = path.join(root, "output/.app-backups/older/BetterMe.app");
  await fs.mkdir(ledger, { recursive: true });
  await fs.writeFile(sibling, "original");
  assert.deepEqual((await run({ now: Date.now() })).rollbacks, []);
  assert.deepEqual((await run({ busy: () => true })).rollbacks, []);
  assert.deepEqual((await run({ apply: false })).rollbacks, [backups[0]]);
  await fs.access(backups[0]);
  assert.deepEqual((await run()).rollbacks, [backups[0]]);
  await assert.rejects(fs.access(backups[0]), { code: "ENOENT" });
  for (const app of [installed, ledger, ...backups.slice(1)]) await fs.access(app);
  assert.equal(await fs.readFile(sibling, "utf8"), "original");
  assert.deepEqual((await run()).rollbacks, []);
});

test("invalid retained build, data inside old app and symlinks fail closed", posix, async t => {
  const { run, installed, backups, store } = await fixture(t);
  const plist = path.join(backups[3], "Contents/Info.plist");
  await fs.writeFile(plist, "unsigned");
  assert.equal((await run()).warnings.length, 1);
  await fs.writeFile(plist, "4");
  const data = path.join(backups[0], "Contents/real.sqlite");
  await fs.writeFile(data, "keep");
  assert.equal((await run()).warnings.length, 1);
  assert.equal(await fs.readFile(data, "utf8"), "keep");
  await fs.unlink(data);
  await fs.mkdir(path.join(store, "link"));
  await fs.symlink(installed, path.join(store, "link/BetterMe.app"));
  assert.equal((await run()).warnings.length, 1);
  await fs.access(backups[0]);
});

test("concurrent installation changes and failed open-file check stop removal", posix, async t => {
  const { run, installed, backups } = await fixture(t);
  assert.equal((await run({ busy: () => { throw Error("unavailable"); } })).warnings.length, 1);
  const result = await run({ busy: async () => {
    await fs.rename(installed, installed + ".moved");
    return false;
  } });
  assert.equal(result.warnings.length, 1);
  await fs.access(backups[0]);
});

test("only prune old, owned, inactive distribution stages without user files", posix, async t => {
  const { run, stage, temp } = await fixture(t);
  const stale = await stage("abc123");
  const live = await stage("abc456", { pid: process.pid });
  const other = await stage("abc789", { root: "/somewhere-else" });
  const busy = await stage("abc000");
  const mixed = await stage("abc111");
  const legacy = path.join(temp, "betterme-distribution-abc222");
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(mixed, "runtime/data.sqlite-wal"), "keep");
  await fs.symlink(stale, path.join(temp, "betterme-distribution-abc333"));
  assert.deepEqual((await run({ now: Date.now() })).stages, []);
  const opts = { busy: p => p === busy };
  assert.deepEqual((await run({ ...opts, apply: false })).stages, [stale]);
  await fs.access(stale);
  assert.deepEqual((await run(opts)).stages, [stale]);
  await assert.rejects(fs.access(stale), { code: "ENOENT" });
  for (const dir of [live, other, busy, mixed, legacy]) await fs.access(dir);
});

test("a late database or recovery export survives the busy check and the original paths are restored", posix, async t => {
  const { run, backups, stage } = await fixture(t);
  const old = await stage("abc999");
  const db = path.join(backups[0], "Contents/Resources/jobs.sqlite");
  const json = path.join(old, "runtime/betterme-local-backup-2026.json");
  const results = await run({ busy: async item => {
    if (item === backups[0]) await fs.writeFile(db, "database");
    if (item === old) await fs.writeFile(json, "export");
    return false;
  } });
  assert.deepEqual(results.rollbacks, []);
  assert.deepEqual(results.stages, []);
  assert.equal(await fs.readFile(db, "utf8"), "database");
  assert.equal(await fs.readFile(json, "utf8"), "export");
});

test("new or changed nested files without a known extension invalidate a receipt", posix, async t => {
  const { stage, run } = await fixture(t);
  const old = await stage("abc987");
  const file = path.join(old, "runtime/session");
  await fs.writeFile(file, "SQLite format 3");
  assert.deepEqual((await run()).stages, []);
  assert.equal(await fs.readFile(file, "utf8"), "SQLite format 3");
});

test("a protected old copy does not block independent eligible copies", posix, async t => {
  const { backups, run, store, build } = await fixture(t);
  await build(path.join(store, "backup-5"), 5);
  const protectedFile = path.join(backups[0], "Contents/db.sqlite");
  await fs.writeFile(protectedFile, "keep");
  const result = await run();
  assert.equal(result.warnings.length, 1);
  assert.deepEqual(result.rollbacks, [backups[1]]);
  assert.equal(await fs.readFile(protectedFile, "utf8"), "keep");
});

test("stage-only maintenance leaves installation rollbacks alone", posix, async t => {
  const { backups, run, stage } = await fixture(t);
  const folder = await stage("qa1000");
  const result = await run({ stagesOnly: true });
  assert.deepEqual(result.stages, [folder]);
  assert.deepEqual(result.rollbacks, []);
  await fs.access(backups[0]);
});

test("both artifacts protect exported backups and archives regardless of signature", posix, async t => {
  const { backups, run, stage } = await fixture(t);
  const { stageInventory } = await import("../scripts/local-retention.mjs");
  const dir = await stage("abc010");
  for (const name of ["better-me-backup-recovery.json", "betterme-local-backup-2026.json", "backup.zip"]) {
    const file = path.join(backups[0], "Contents/Resources", name);
    const staged = path.join(dir, "runtime", name);
    await fs.writeFile(file, "keep");
    await fs.writeFile(staged, "keep");
    assert.throws(() => stageInventory(dir), /Unexpected data/);
    const report = await run();
    assert.deepEqual(report.rollbacks, []);
    assert.equal(await fs.readFile(file, "utf8"), "keep");
    await fs.unlink(file);
    await fs.unlink(staged);
  }
});
