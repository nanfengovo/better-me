import assert from "node:assert/strict";
import { test } from "node:test";
import { probeMirrorPermissions } from "../src/main/mirror-permission-probe.js";

const helper = "/fixture/BetterMe.app/Contents/Resources/app.asar.unpacked/dist/native/iphone-mirror-helper";
const denied = { screenRecording: "denied", accessibility: "denied" };
const screenOnly = { screenRecording: "granted", accessibility: "denied" };
const ready = { screenRecording: "granted", accessibility: "granted" };

function fixture(states: Array<Partial<typeof ready>>) {
  const calls: string[][] = [];
  let elapsed = 0;
  let index = 0;
  const execute = async (target: string, args: readonly string[]) => {
    assert.equal(target, helper);
    calls.push([...args]);
    const permissions = args[0] === "status" ? states[Math.min(index++, states.length - 1)] : undefined;
    return { code: 0, stdout: JSON.stringify({ permissions, window: { title: "redact" }, ok: true }), stderr: "" };
  };
  return {
    calls,
    run: (mode: string) => probeMirrorPermissions(helper, mode, execute, async ms => { elapsed += ms; }, () => elapsed),
  };
}

test("a passive check and a healthy repair never prompt or export window information", async () => {
  for (const [mode, permissions] of [["check", denied], ["repair", ready]] as const) {
    const env = fixture([permissions]);
    assert.deepEqual(await env.run(mode), { permissions, requested: [] });
    assert.deepEqual(env.calls, [["status"]]);
  }
});

test("repair requests a missing pane once and observes its grant before moving on", async () => {
  const env = fixture([denied, denied, screenOnly, screenOnly, ready]);
  const result = await env.run("repair");
  assert.deepEqual(result, { permissions: ready, requested: ["screenRecording", "accessibility"] });
  assert.deepEqual(env.calls, [
    ["status"], ["request-permission", "screen-recording"], ["status"], ["status"],
    ["request-permission", "accessibility"], ["status"], ["status"],
  ]);
});

test("only the missing permission is requested and a persistent denial terminates", async () => {
  const env = fixture([screenOnly]);
  const result = await env.run("repair");
  assert.deepEqual(result, { permissions: screenOnly, requested: ["accessibility"] });
  assert.equal(env.calls.filter(args => args[0] === "request-permission").length, 1);
  assert.ok(env.calls.length <= 50);
});

test("unusable helper data and unexpected actions fail closed", async () => {
  const env = fixture([{ accessibility: "denied" }]);
  assert.deepEqual((await env.run("repair")).requested, []);
  await assert.rejects(env.run("anything-else"), /Invalid mirror permission mode/);
  assert.deepEqual(env.calls, [["status"]]);
  await assert.rejects(probeMirrorPermissions(helper, "repair", async () =>
    ({ code: 1, stdout: "", stderr: "unavailable" })), /check failed/);
});
