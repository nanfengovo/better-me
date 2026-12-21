// Only successful, signature-verified macOS builds are eligible. Neither a
// directory timestamp nor a successful electron-builder exit is proof of a good build.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const bundle = "BetterMe.app";
const keep = 5;
const validHash = /^[a-f0-9]{40}$/;
const absent = error => { if (error.code !== "ENOENT") throw error; return null; };

async function directory(dir, create = false) {
  if (create) await mkdir(dir, { mode: 0o700 }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  const s = await lstat(dir);
  assert(s.isDirectory() && s.uid === process.getuid() && await realpath(dir) === dir, "Unsafe directory " + dir);
  return s;
}

// The CDHash identifies the signed version, including its sealed web resources.
// Distinct local builds often have the very same CFBundleShortVersionString.
export function macBuildID(app, verify = true) {
  assert.equal(path.basename(app), bundle);
  const plist = path.join(app, "Contents/Info.plist");
  const id = execFileSync("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist], { encoding: "utf8" });
  assert.equal(id.trim(), "io.github.nanfengovo.betterme");
  if (verify) execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", app], { timeout: 60_000 });
  const display = spawnSync("/usr/bin/codesign", ["-d", "--verbose=4", app], { encoding: "utf8", timeout: 15_000 });
  assert.equal(display.status, 0, "Cannot read macOS signature");
  const info = display.stderr;
  const hash = info.match(/^CDHash=([a-f0-9]{40})$/m)?.[1];
  assert(hash, "No signed build ID");
  return hash;
}

export function protectedName(item) {
  return /^(?:\.git|\.env(?:\..*)?|userData)$|\.(?:sqlite\d*|db|backup|bak|docx?|pdf|zip)(?:[.-]|$)|backup[^/]*\.json$/i.test(item);
}

export async function safeContents(app) {
  const root = await directory(app);
  assert.deepEqual(await readdir(app), ["Contents"]);
  for (const file of ["Info.plist", "MacOS/BetterMe", "Resources/app.asar", "Resources/runtime/web/index.html"]) {
    const p = path.join(app, "Contents", file);
    assert((await lstat(p)).isFile() && await realpath(p) === p);
  }
  const pending = [app];
  while (pending.length) {
    const parent = pending.pop();
    for (const item of await readdir(parent, { withFileTypes: true })) {
      const file = path.join(parent, item.name);
      assert(!protectedName(item.name), "Unexpected data in " + app);
      if (item.isDirectory()) pending.push(file);
      else if (item.isSymbolicLink()) assert((await realpath(file)).startsWith(app + path.sep));
      else assert(item.isFile());
    }
  }
  return root.ino;
}

export function retentionPlan(entries) {
  const kept = [], expired = [], versions = new Set();
  for (const item of [...entries].sort((a, b) => b.time - a.time || b.app.localeCompare(a.app))) {
    if (versions.has(item.id) || versions.size >= keep) expired.push(item);
    else { versions.add(item.id); kept.push(item); }
  }
  return { kept, expired };
}

function inUse(app) {
  const processes = execFileSync("/bin/ps", ["-ax", "-o", "comm="], { encoding: "utf8" });
  return processes.includes(app + "/");
}

export async function maintainBackups(root, success, {
  apply = false, identify = macBuildID, running = inUse,
  copy = (from, to) => execFileSync("/bin/cp", ["-cR", from, to]),
} = {}) {
  const output = path.join(root, "output");
  const store = path.join(output, ".app-backups");
  const installed = path.resolve(root, "..", bundle);
  const ledger = path.join(store, ".successful-builds");
  await directory(output);
  await directory(store, apply);
  const known = new Set();
  if (apply || await lstat(ledger).catch(absent)) {
    await directory(ledger, apply);
    for (const file of await readdir(ledger)) {
      if (!validHash.test(file)) continue;
      const entry = path.join(ledger, file);
      const meta = await lstat(entry);
      if (meta.isFile() && meta.nlink === 1 && meta.size < 512 &&
          await readFile(entry, "utf8") === "betterme-smoke-v1 " + file + "\n") known.add(file);
    }
  }
  if (success) {
    const { app, id } = success;
    assert(validHash.test(id) && path.basename(app) === bundle);
    await safeContents(app);
    assert.equal(await identify(app), id, "Application changed during smoke validation");
    if (apply && !known.has(id)) {
      await writeFile(path.join(ledger, id), "betterme-smoke-v1 " + id + "\n", { mode: 0o600, flag: "wx" });
    }
    known.add(id);
  }

  const entries = [], skipped = [];
  // Only one level of rollback directories. Never traverse database backups,
  // arbitrary nested outputs, QA/Dev bundles, unverified or incomplete versions.
  for (const parent of await readdir(store, { withFileTypes: true })) {
    if (!parent.isDirectory() || parent.name.startsWith(".")) continue;
    const dir = path.join(store, parent.name);
    const app = path.join(dir, bundle);
    if (!await lstat(app).catch(absent)) continue;
    try {
      const meta = await directory(dir);
      const ino = await safeContents(app);
      const id = await identify(app);
      if (!known.has(id)) { skipped.push(app); continue; }
      entries.push({ app, id, ino, time: meta.birthtimeMs });
    } catch { skipped.push(app); }
  }
  // Never replace the installed app. Keep a clone of a new verified artifact
  // before retiring anything. The current installation has its own permanent path.
  if (success && success.app !== installed && !entries.some(e => e.id === success.id)) {
    const current = await lstat(installed).catch(absent);
    if (current) await directory(installed);
    if (!current || await identify(installed) !== success.id) {
      if (apply) {
        const stage = await mkdtemp(path.join(store, ".pending-"));
        const tmp = path.join(stage, bundle);
        try {
          await copy(success.app, tmp);
          const ino = await safeContents(tmp);
          assert.equal(await identify(tmp), success.id, "Backup verification failed");
          const dir = path.join(store, "verified-" + randomUUID());
          await rename(stage, dir);
          entries.push({ app: path.join(dir, bundle), id: success.id, ino, time: (await lstat(dir)).birthtimeMs });
        } catch (error) {
          await rm(stage, { recursive: true, force: true });
          throw error;
        }
      }
    }
  }
  const { kept, expired } = retentionPlan(entries);
  const removed = [];
  if (apply && expired.length) {
    // A failed/incomplete scan must never reduce the number of distinct good builds.
    for (const item of kept) assert.equal((await directory(item.app)).ino, item.ino);
    for (const item of expired) {
      if (await running(item.app)) { skipped.push(item.app); continue; }
      assert.equal(await safeContents(item.app), item.ino);
      assert.equal(await identify(item.app), item.id);
      await rm(item.app, { recursive: true });
      removed.push(item.app);
    }
  }
  return { kept: kept.map(e => e.app), skipped, expired: expired.map(e => e.app), removed };
}

