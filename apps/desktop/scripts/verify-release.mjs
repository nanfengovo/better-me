import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const root = path.resolve(process.argv[2] ?? "release-assets");
const version = JSON.parse(await readFile("package.json", "utf8")).version;
assert.equal(process.env.GITHUB_REF_NAME, "v" + version, "Tag and packaged version must agree.");
async function walk(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await walk(file));
    else {
      assert.ok(entry.isFile(), `Unexpected release entry: ${entry.name}`);
      result.push(file);
    }
  }
  return result;
}

async function checksum(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const files = await walk(root);
const names = new Map();
for (const file of files) {
  const name = path.basename(file);
  assert.ok(!names.has(name), `Duplicate release asset: ${name}`);
  names.set(name, file);
}

const desktopAssets = ["macos-arm64.dmg", "macos-arm64.zip", "macos-x64.dmg", "macos-x64.zip", "windows-x64-setup.exe", "linux-x64.AppImage"]
  .map(suffix => `BetterMe-${version}-${suffix}`);
const dockerAssets = ["static", "runtime"].map(target => `BetterMe-${version}-docker-${target}-linux-amd64.tar.gz`);
const dockerChecksums = "SHA256SUMS-docker-linux-amd64.txt";
const expected = new Set([...desktopAssets, ...dockerAssets]);
for (const name of [...expected, dockerChecksums]) assert.ok(names.has(name), `Missing release asset: ${name}`);

const verified = new Set();
const checksumFiles = [...names].filter(([name]) => /^SHA256SUMS-[a-z0-9-]+\.txt$/.test(name));
for (const [name, file] of checksumFiles) {
  for (const line of (await readFile(file, "utf8")).trim().split(/\r?\n/).filter(Boolean)) {
    const match = /^([a-f0-9]{64})  ([^/\\]+)$/.exec(line);
    assert.ok(match, "Invalid checksum entry.");
    const [, digest, filename] = match;
    assert.ok(expected.has(filename), `Unexpected checksum target: ${filename}`);
    assert.equal(dockerAssets.includes(filename), name === dockerChecksums, `Artifact belongs in a different checksum manifest: ${filename}`);
    assert.ok(!verified.has(filename), `Duplicate checksum target: ${filename}`);
    assert.equal(await checksum(names.get(filename)), digest, `Artifact checksum mismatch: ${filename}`);
    verified.add(filename);
  }
}
for (const name of expected) assert.ok(verified.has(name), `Release asset has no checksum: ${name}`);
console.log(`Verified ${desktopAssets.length} desktop assets, ${dockerAssets.length} Docker archives and all checksums for v${version}.`);

if (process.argv.includes("--publish")) {
  const assets = [...expected].map(name => names.get(name)).concat(checksumFiles.map(([, file]) => file));
  const result = spawnSync("gh", ["release", "create", "v" + version, "--verify-tag", "--title", "BetterMe v" + version, "--notes-file", `docs/releases/v${version}.md`, ...assets], { stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
