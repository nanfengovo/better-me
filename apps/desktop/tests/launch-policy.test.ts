import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { desktopRuntimePorts, externalUrl, validateSmokeProfile, packagedSmokeLaunch } from "../src/main/launch-policy.js";

test("the packaged QA workspace runs alongside an existing BetterMe installation", () => {
  const production = desktopRuntimePorts("BetterMe");
  assert.deepEqual(production, [32741, 32742, 32743]);
  assert.deepEqual(desktopRuntimePorts(), production);
  assert.deepEqual(desktopRuntimePorts("BetterMe QA"), [32751, 32752, 32753]);
});

test("desktop smoke can claim only an empty private temp profile", async () => {
  // Match the async launcher, including native Windows long-path expansion.
  const profile = await realpath(mkdtempSync(path.join(tmpdir(), "betterme-desktop-smoke-")));
  assert.equal(validateSmokeProfile(profile), profile);
  if (process.platform === "win32") {
    const alternateCase = path.join(path.dirname(profile).toUpperCase(), path.basename(profile));
    assert.equal(validateSmokeProfile(alternateCase), alternateCase);
  }
  writeFileSync(path.join(profile, "existing-account-marker"), "untouched");
  assert.throws(() => validateSmokeProfile(profile), /new, empty and private/);
  assert.throws(() => validateSmokeProfile(realpathSync(tmpdir())));
});
test("interactive smoke needs a private smoke profile and cannot mix with separate probes", async t => {
  const { rmSync } = await import("node:fs");
  const root = await realpath(mkdtempSync(path.join(tmpdir(), "betterme-desktop-smoke-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launch = (...flags: string[]) => packagedSmokeLaunch({
    hasSwitch: name => flags.includes(name),
    getSwitchValue: name => name === "betterme-smoke-profile" ? root : "",
  });
  const base = "betterme-smoke-test", interactive = "betterme-smoke-interactive";
  assert.equal(launch(), undefined);
  assert.throws(() => launch(interactive), /smoke test/);
  assert.deepEqual(launch(base), { profile: root, interactive: false });
  assert.deepEqual(launch(base, interactive), { profile: root, interactive: true });
  for (const other of ["betterme-smoke-background", "mirror-preflight", "mirror-permissions"]) {
    assert.throws(() => launch(base, interactive, other), /smoke test/);
  }
  writeFileSync(path.join(root, "data"), "preserve");
  assert.throws(() => launch(base, interactive), /private/);
});
test("external links cannot invoke local programs, file handlers or credential-bearing URLs", () => {
  assert.equal(externalUrl("https://github.com/nanfengovo/better-me"), "https://github.com/nanfengovo/better-me");
  for (const url of ["file:///private/account", "javascript:alert(1)", "data:text/html,test", "ms-settings:privacy", "https://name:password@example.com", {}, null]) assert.equal(externalUrl(url), undefined);
});
