// This local policy is opt-in per checkout. The smoke-tested five-build ledger
// in output/.app-backups remains independent of installation rollbacks.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import { lstat, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { macBuildID, protectedName, safeContents } from "./app-backups.mjs";

const day = 86_400_000;
const receipt = ".betterme-stage-v1";
const name = "BetterMe.app";
const stamp = s => [s.dev, s.ino, s.mtimeMs, s.ctimeMs].join("/");
const missing = error => { if (error.code !== "ENOENT") throw error; return null; };

async function owned(p, directory = true) {
  const s = await lstat(p);
  assert(s.uid === process.getuid() && await realpath(p) === p &&
    (directory ? s.isDirectory() : s.isFile() && s.nlink === 1 && s.size <= 4096), "Unsafe path " + p);
  return s;
}

async function enabled(root) {
  const marker = path.join(root, "output/.desktop-distribution/retention.local");
  const s = await owned(marker, false).catch(missing);
  return s && !(s.mode & 0o022) && await readFile(marker, "utf8") === "betterme-v1\n" + root + "\n";
}

// Record the *completed* staging tree, before electron-builder starts. If a
// subsequent write changes even a nested file, leave the entire stage alone.
export function stageInventory(stage) {
  const hash = createHash("sha256");
  const queue = [stage];
  const device = lstatSync(stage).dev;
  while (queue.length) {
    const dir = queue.pop();
    for (const item of readdirSync(dir).sort()) {
      if (dir === stage && item === receipt) continue;
      const file = path.join(dir, item);
      const s = lstatSync(file, { bigint: true });
      if (dir === stage) assert(s.isDirectory() && ["app", "linked", "runtime"].includes(item));
      assert(Number(s.uid) === process.getuid() && Number(s.dev) === device);
      assert(!protectedName(item), "Unexpected data in staging directory");
      if (s.isDirectory()) queue.push(file);
      else assert(s.isFile() || s.isSymbolicLink());
      const link = s.isSymbolicLink() ? readlinkSync(file) : "";
      hash.update(JSON.stringify([path.relative(stage, file), link, String(s.ino), String(s.size), String(s.ctimeNs), String(s.mtimeNs)]));
    }
  }
  return hash.digest("hex");
}

export async function markStage(root, stage) {
  if (process.platform !== "darwin" || process.env.CI || !await enabled(path.resolve(root))) return;
  const real = await realpath(stage);
  await writeFile(path.join(real, receipt), JSON.stringify({
    root: path.resolve(root), stage: real, inventory: stageInventory(real), pid: process.pid, inode: (await owned(real)).ino,
  }), { flag: "wx", mode: 0o600 });
}

function inUse(target) {
  const files = execFileSync("/usr/sbin/lsof", ["-nP", "-u", String(process.getuid()), "-Fn"], {
    encoding: "utf8", timeout: 20_000, maxBuffer: 64 * 1024 * 1024,
  });
  assert(files.includes("\nn/"), "Incomplete open-file inventory");
  return files.split("\n").some(line => line === "n" + target || line.startsWith("n" + target + "/"));
}

async function snapshot(base) {
  const installed = path.join(base, name);
  const store = path.join(base, ".betterme-app-backups");
  const dir = await owned(store);
  const current = await owned(installed);
  const apps = [];
  for (const entry of await readdir(store, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const parent = path.join(store, entry.name);
    const app = path.join(parent, name);
    const s = await owned(app).catch(missing);
    if (!s) continue;
    const parentStat = await owned(parent);
    apps.push({ app, time: parentStat.birthtimeMs, parent: stamp(parentStat), id: stamp(s) });
  }
  apps.sort((a, b) => b.time - a.time || a.app.localeCompare(b.app));
  return { installed, apps, directory: stamp(dir), current: stamp(current) };
}

// Move just the candidate into a private sibling directory and validate it
// there. A new entry appearing at the original path must never be deleted.
async function retire(item, verify) {
  const parent = path.dirname(item);
  const holding = await mkdtemp(path.join(parent, ".betterme-retiring-"));
  const isolated = path.join(holding, path.basename(item));
  try {
    await rename(item, isolated);
    try { await verify(isolated); }
    catch (error) {
      if (!await lstat(item).catch(missing)) await rename(isolated, item);
      else throw Error("Changed artifact preserved at " + isolated, { cause: error });
      throw error;
    }
    await rm(isolated, { recursive: true });
  } finally { await rmdir(holding).catch(() => {}); }
}

async function rollbacks(base, { identify, busy, apply, now }, result) {
  const skipped = new Set();
  // Take fresh snapshots after each removal. Never use a partial scan to rank builds.
  for (;;) {
    const state = await snapshot(base);
    const { apps, installed } = state;
    if (apps.length <= 3) return;
    const candidates = apps.slice(3).filter(x => !skipped.has(x.app) && x.time > 0 && now - x.time >= 3_600_000);
    if (!candidates.length) return;
    for (const p of [installed, ...apps.slice(0, 3).map(x => x.app)]) {
      await safeContents(p);
      await identify(p);
    }
    let removed = false;
    for (const { app, id } of candidates.reverse()) {
      let inode, signature;
      try {
        inode = await safeContents(app);
        signature = await identify(app);
      } catch (error) {
        result.warnings.push("Preserved " + app + ": " + error.message);
        skipped.add(app);
        continue;
      }
      if (await busy(app)) { skipped.add(app); continue; }
      assert.deepEqual(await snapshot(base), state, "Installation or backups changed during verification");
      if (apply) {
        assert.equal(stamp(await owned(app)), id);
        await retire(app, async isolated => {
          assert(!await busy(isolated), "Backup still in use");
          assert.equal(await safeContents(isolated), inode);
          assert.equal(await identify(isolated), signature);
          assert.equal(stamp(await owned(installed)), state.current);
          for (const kept of apps.slice(0, 3)) assert.equal(stamp(await owned(kept.app)), kept.id);
        });
        await rmdir(path.dirname(app)).catch(e => { if (e.code !== "ENOTEMPTY") throw e; });
        removed = true;
      }
      result.rollbacks.push(app);
      if (removed) break;
    }
    if (!removed) return;
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

async function staleStage(root, stage, cutoff) {
  const s = await owned(stage);
  if (s.mtimeMs > cutoff || s.mode & 0o077) return false;
  const file = path.join(stage, receipt);
  const marker = await owned(file, false).catch(missing);
  if (!marker || marker.mtimeMs > cutoff || marker.mode & 0o077) return false;
  const data = JSON.parse(await readFile(file, "utf8"));
  if (data.root !== root || data.stage !== stage || data.inode !== s.ino ||
      !Number.isSafeInteger(data.pid) || data.pid <= 1 || alive(data.pid)) return false;
  if (!data.inventory || data.inventory !== stageInventory(stage)) return false;
  return stamp(s) === stamp(await owned(stage)) ? data : false;
}

// Caller owns the distribution lock. Database backups, smoke profiles, other
// worktrees and unmarked temporary folders are outside this policy.
export async function maintainLocal(root, {
  apply = false, stagesOnly = false, now = Date.now(), identify = macBuildID, busy = inUse, temp = tmpdir(),
} = {}) {
  root = path.resolve(root);
  const result = { enabled: false, rollbacks: [], stages: [], warnings: [] };
  if (!await enabled(root)) return result;
  result.enabled = true;
  try {
    if (!stagesOnly) await rollbacks(path.dirname(root), { identify, busy, apply, now }, result);
  } catch (e) { result.warnings.push(e.message); }
  const tmp = await realpath(temp);
  for (const d of await readdir(tmp, { withFileTypes: true })) {
    if (!d.isDirectory() || !/^betterme-distribution-[A-Za-z0-9]{6}$/.test(d.name)) continue;
    const stage = path.join(tmp, d.name);
    try {
      const id = stamp(await owned(stage));
      const data = await staleStage(root, stage, now - 7 * day);
      if (!data || await busy(stage)) continue;
      if (apply) {
        assert.equal(stamp(await owned(stage)), id);
        await retire(stage, async isolated => {
          assert.equal((await owned(isolated)).ino, data.inode);
          assert.deepEqual(JSON.parse(await readFile(path.join(isolated, receipt), "utf8")), data);
          assert(!await busy(isolated), "Stage still in use");
          assert.equal(stageInventory(isolated), data.inventory);
        });
      }
      result.stages.push(stage);
    } catch (e) { result.warnings.push(e.message); }
  }
  return result;
}

export async function afterLocalBuild(root, stagesOnly = false) {
  if (process.platform !== "darwin" || process.env.CI) return;
  try {
    const result = await maintainLocal(root, { apply: true, stagesOnly });
    if (result.enabled) console.error("BetterMe local retention", result);
  } catch (e) { console.warn("Skipped BetterMe local maintenance:", e.message); }
}
