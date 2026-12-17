const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const config = require("../electron-builder.json");

test("legacy permission checks require explicit window consent and never launch in the background", async () => {
  const { runProbe } = await import("../scripts/mirror-permissions.mjs");
  assert.deepEqual(await runProbe({ headless: false }, true, false), { state: "legacy" });
});

test("rebind only targets a confirmed denial for the installed BetterMe bundle", async () => {
  const { resetDeniedPermissions } = await import("../scripts/mirror-permissions.mjs");
  const calls = [];
  const run = (binary, args) => calls.push([binary, ...args]);
  const attempt = (screenRecording, accessibility) =>
    resetDeniedPermissions({ state: "needs-consent", permissions: { screenRecording, accessibility } }, run);
  attempt("granted", "granted");
  attempt("unknown", "denied");
  attempt("denied", undefined);
  assert.deepEqual(calls, []);
  attempt("granted", "denied");
  attempt("denied", "granted");
  assert.deepEqual(calls, [
    ["/usr/bin/tccutil", "reset", "Accessibility", config.appId],
    ["/usr/bin/tccutil", "reset", "ScreenCapture", config.appId],
  ]);
});

test("local upgrade compares the installed requirements for the app and its mirror helper independently", async () => {
  const { compareMacMirrorIdentity, mirrorHelper } = await import("../scripts/distribute.mjs");
  const installed = "/installed/BetterMe.app";
  const candidate = "/staged/BetterMe.app";
  const expected = 'identifier "io.github.nanfengovo.betterme" and anchor apple generic';
  const run = (binary, args) => {
    assert.equal(binary, "/usr/bin/codesign");
    const target = args.at(-1);
    if (args.includes("-r-")) {
      assert.ok([path.join(installed), path.join(installed, mirrorHelper)].includes(target));
      const req = target.endsWith(".app") ? 'cdhash H"1234"' : expected;
      return { status: 0, stdout: "", stderr: "Executable=fixture\n# designated => " + req + "\n" };
    }
    const rule = args.find(arg => arg.startsWith("-R="));
    if (!rule) return { status: 0 };
    assert.ok([path.join(candidate), path.join(candidate, mirrorHelper)].includes(target));
    return { status: rule === "-R=" + expected ? 0 : 3 };
  };
  assert.deepEqual(compareMacMirrorIdentity(installed, candidate, run), { app: "changed", helper: "compatible" });
  assert.deepEqual(compareMacMirrorIdentity(installed, candidate, () => ({ status: 1 })), { app: "unknown", helper: "unknown" });
  assert.deepEqual(compareMacMirrorIdentity(installed, candidate, () => ({ status: 0, stdout: "" })), { app: "unknown", helper: "unknown" });
});

test("release and local-art paths stay compatible, dev and QA have distinct app identities and outputs", async () => {
  const { distributionPlan } = await import("../scripts/distribute.mjs");
  const plan = (...args) => distributionPlan(config, args, "darwin", "arm64");
  const release = plan("--dir");
  assert.deepEqual(release.options, config);
  assert.ok(release.output.endsWith(path.join("release", "darwin-arm64")));
  assert.ok(plan("--dir", "--local-agent-art").output.endsWith(path.join("output/agent-speed/desktop", "darwin-arm64")));
  const qa = plan("--dir", "--qa");
  const dev = plan("--dir", "--dev");
  assert.equal(qa.options.appId, config.appId + ".qa");
  assert.equal(dev.options.appId, config.appId + ".dev");
  assert.equal(qa.options.extraMetadata.productName, "BetterMe QA");
  assert.equal(dev.options.extraMetadata.productName, "BetterMe Dev");
  assert.equal(new Set([qa.output, dev.output, release.output, plan("--dir", "--qa", "--local-agent-art").output]).size, 4);
  assert.throws(() => plan("--qa"), /--dir/);
  assert.throws(() => plan("--dir", "--qa", "--dev"), /one local variant/);
});

test("an explicit keychain identity fails closed and verifies both app and mirror helper", async () => {
  const { distributionPlan } = await import("../scripts/distribute.mjs");
  const hash = "A1".repeat(20);
  const calls = [];
  const run = (binary, args) => {
    if (binary === "/usr/bin/security") return `  1) ${hash} "Developer ID Application: Synthetic (DEMO)"\n`;
    assert.equal(binary, "/usr/bin/codesign");
    calls.push(args);
  };
  const plan = identity => distributionPlan(config, ["--dir"], "darwin", "arm64", identity, run);
  assert.throws(() => plan(""), /fingerprint/);
  assert.throws(() => plan("-"), /fingerprint/);
  assert.throws(() => plan("B".repeat(40)), /unavailable/);
  const { options, assertSigned } = plan(hash.toLowerCase());
  assert.throws(assertSigned, /not verified/);
  assert.equal(options.forceCodeSigning, true);
  assert.equal(options.mac.identity, hash);
  assert.match(options.mac.binaries[0], /app\.asar\.unpacked\/dist\/native\/iphone-mirror-helper$/);
  await options.afterSign({ appOutDir: "/fixture" });
  assert.doesNotThrow(assertSigned);
  assert.deepEqual(calls.map(args => args.at(-1)), [
    path.join("/fixture", "BetterMe.app"), path.join("/fixture", "BetterMe.app", options.mac.binaries[0]),
  ]);
  for (const args of calls) assert.ok(args.includes(`-R=certificate leaf = H"${hash}"`));
  const badHelper = distributionPlan(config, ["--dir", "--qa"], "darwin", "arm64", hash, (binary, args) => {
    if (args.at(-1).endsWith("iphone-mirror-helper")) throw new Error("Signer mismatch");
    return run(binary, args);
  });
  await assert.rejects(badHelper.options.afterSign({ appOutDir: "/fixture" }), /Signer mismatch/);
  assert.throws(badHelper.assertSigned, /not verified/);
});

test("concurrent deployment fails before writing artifacts and a failed build releases its lock", async () => {
  const { withDistributionLock } = await import("../scripts/distribute.mjs");
  const root = await mkdtemp(path.join(tmpdir(), "betterme-dist-test-"));
  const dir = path.join(root, "staging");
  try {
    await assert.rejects(withDistributionLock(dir, async () => {
      await assert.rejects(withDistributionLock(dir, () => assert.fail("ran twice")), { code: "ELOCKED" });
      throw new Error("synthetic failure");
    }), /synthetic failure/);
    assert.equal(await withDistributionLock(dir, async () => "recovered"), "recovered");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
