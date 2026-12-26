import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../../../", import.meta.url);
const text = file => readFile(new URL(file, root), "utf8");
const vendor = "vendor/better-me-ui/";

test("a fresh container can install the exact reviewed UI package before copying source", async () => {
  const manifest = JSON.parse(await text(vendor + "provenance.json"));
  assert.match(manifest.tarball, /^better-me-ui-[a-zA-Z0-9.-]+\.tgz$/);
  const file = vendor + manifest.tarball;
  assert.equal(JSON.parse(await text("apps/web/package.json")).dependencies["@better-me/ui"], "file:../../" + file);
  const bytes = await readFile(new URL(file, root));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.sha256);
  const lock = await text("pnpm-lock.yaml");
  assert.ok(lock.includes("integrity: sha512-" + createHash("sha512").update(bytes).digest("base64") + ", tarball: file:" + file));
  const ignore = (await text(".dockerignore")).split(/\r?\n/);
  assert.ok(ignore.includes("!" + file), "only the pinned UI dependency belongs in the build context");
  assert.ok(!ignore.includes("!" + vendor + "**"));
  const docker = (await text("Dockerfile")).split(/\r?\n/);
  const install = docker.findIndex(line => line.startsWith("RUN pnpm install --frozen-lockfile"));
  const copy = docker.indexOf("COPY " + file + " ./" + vendor);
  assert.ok(copy >= 0 && copy < install, "the local tarball must be copied before the frozen install");
});
