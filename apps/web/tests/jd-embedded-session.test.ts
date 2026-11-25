import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createEmbeddedJobSessionBackend, type EmbeddedRecruitmentRequest } from "../server/jd-embedded-session.ts";
import { createJobSessionRouter, type JobSessionBackend } from "../server/jd-session-router.ts";
import { JdExtractionError, type JdFailureCode } from "../src/lib/jd-errors.ts";
import { createJdStartRequestId } from "../src/lib/jd-start-request.ts";

const owner = "isolated-owner";
const search = { provider: "zhaopin", keyword: "C#", regionId: "cn" } as const;
const job = "https://www.zhaopin.com/jobdetail/CCL1000J12345.htm";
const listing = readFileSync(new URL("./fixtures/zhaopin/search-visible-anchor-contract.html", import.meta.url), "utf8");
const guest = readFileSync(new URL("./fixtures/zhaopin/standalone-guest.html", import.meta.url), "utf8");
const full = guest.replace(" describtion-card__detail-content--guest-clamp", "")
  .replace(/<div class="job-detail-login-gate">[\s\S]*?<\/div>\s*<\/div>\s*(?=<\/div>)/, "");
const isCode = (code: JdFailureCode) => (error: unknown) => error instanceof JdExtractionError && error.failure.code === code;

type Reply = { url: string; title: string; loading: boolean; state: "loading" | "ready" | "failed" | "blocked"; gate?: "login_required" | "verification_required"; httpStatus?: number; snapshot?: unknown };
type Command = { op: string; id?: string; platform?: string; owner?: string; url?: string; proxyUrl?: string | null; bounds?: { x: number; y: number; width: number; height: number } };
const visible = (url: string, html: string, title = "合成软件工程师"): Reply => ({ url, title, state: "ready", loading: false, snapshot: { url, title, html } });
function transport() {
  const pages = new Map<string, Reply>();
  const calls: Command[] = [];
  const request: EmbeddedRecruitmentRequest = async (message, signal) => {
    signal?.throwIfAborted();
    const command = message as Command;
    calls.push(command);
    if (command.op === "open") {
      assert.ok(command.id && command.url);
      const reply = { state: "loading", url: command.url, title: "", loading: true } as const;
      pages.set(command.id, reply);
      return reply;
    }
    if (command.op === "snapshot") {
      assert.ok(command.id);
      return pages.get(command.id) ?? assert.fail("unowned host page");
    }
    if (command.op === "close") pages.delete(command.id!);
    if (command.op === "close-all") pages.clear();
    return { ok: true };
  };
  const options = { routeProxy: async () => "http://127.0.0.1:7890", sleep: async () => undefined, pollLimit: 3 };
  return { request, pages, calls, options, backend: createEmbeddedJobSessionBackend(request, options) };
}

test("embedded gate retains owner and query while another provider starts, then reads the original search without reopening", async () => {
  const f = transport();
  try {
    const pending = await f.backend.startSearch(owner, search);
    f.pages.set(pending.sessionId, { url: "https://passport.zhaopin.com/login", title: "智联招聘", state: "ready", loading: false, gate: "login_required" });
    await assert.rejects(f.backend.readSearch(owner, pending.sessionId), isCode("login_required"));
    const parallel = await f.backend.startSearch(owner, { provider: "51job", keyword: "C#" });
    assert.equal(parallel.platform, "51JOB");
    await assert.rejects(f.backend.readSearch("another owner", pending.sessionId), isCode("browser_session_expired"));
    assert.deepEqual(await f.backend.account("another owner", "zhaopin", "check"), { provider: "zhaopin", state: "not_connected" });
    const bounds = { x: 50, y: 40, width: 640, height: 440 };
    assert.deepEqual(await f.backend.account(owner, "zhaopin", "open", bounds), { provider: "zhaopin", state: "login_required", pending: true });
    assert.deepEqual(f.calls.find(command => command.op === "show"), { op: "show", id: pending.sessionId, bounds });
    assert.equal(f.calls.filter(command => command.op === "open").length, 2);
    await assert.rejects(f.backend.startSearch(owner, { ...search, keyword: "Java" }), isCode("browser_unavailable"));
    f.pages.set(pending.sessionId, visible(pending.url, listing));
    assert.equal((await f.backend.startSearch(owner, search)).sessionId, pending.sessionId);
    const result = await f.backend.readSearch(owner, pending.sessionId);
    assert.equal(result.status, "ready");
    assert.equal(result.partial, true);
    assert.equal(result.cards.length, 2);
    assert.equal(f.calls[0]?.proxyUrl, "http://127.0.0.1:7890");
    assert.equal(f.calls.filter(command => command.op === "open").length, 2);
    await f.backend.close(owner, pending.sessionId);
    assert.ok(f.pages.has(parallel.sessionId));
  } finally { await f.backend.closeAll(); }
});

test("embedded detail rejects the live Zhaopin guest clamp and conflicting job identity before accepting complete visible JD", async () => {
  const f = transport();
  try {
    const receipt = await f.backend.start(owner, job);
    f.pages.set(receipt.sessionId, visible(job, guest));
    await assert.rejects(f.backend.read(owner, receipt.sessionId), isCode("login_required"));
    f.pages.set(receipt.sessionId, visible(job.replace("12345", "12346"), full));
    await assert.rejects(f.backend.read(owner, receipt.sessionId), isCode("job_mismatch"));
    f.pages.set(receipt.sessionId, visible(job, full));
    const loaded = await f.backend.read(owner, receipt.sessionId);
    assert.equal(loaded.provenance.url, job);
    assert.equal(loaded.provenance.title, "合成软件工程师");
    assert.match(loaded.text, /设备管理服务[\s\S]*合成任职要求/);
    await assert.rejects(f.backend.readSearch(owner, receipt.sessionId), isCode("unsupported_page"));
    f.pages.set(receipt.sessionId, { ...visible(job, full), httpStatus: 403 });
    await assert.rejects(f.backend.read(owner, receipt.sessionId), isCode("access_denied"));
    f.pages.set(receipt.sessionId, { ...visible(job, full), httpStatus: 403, gate: "verification_required" });
    await assert.rejects(f.backend.read(owner, receipt.sessionId), isCode("verification_required"));
  } finally { await f.backend.closeAll(); }
});

test("embedded account stays unchecked on restart and explicit disconnect touches only its isolated platform", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-embedded-account-test-"));
  const f = transport();
  const initial = createEmbeddedJobSessionBackend(f.request, { ...f.options, stateDirectory: dir });
  const restarted = createEmbeddedJobSessionBackend(f.request, { ...f.options, stateDirectory: dir });
  try {
    assert.deepEqual(await initial.account(owner, "51job", "check"), { provider: "51job", state: "not_connected" });
    assert.equal(f.calls.length, 0);
    await initial.account(owner, "51job", "open");
    const account = f.calls.find(command => command.op === "open")!;
    assert.equal(account.url, "https://login.51job.com/");
    f.pages.set(account.id!, { url: "https://we.51job.com/pc/", state: "ready", loading: false, title: "官网", snapshot: { signedIn: true } });
    assert.deepEqual(await initial.account(owner, "51job", "check"), { provider: "51job", state: "connected" });
    await initial.account(owner, "51job", "resize", { x: 10, y: 20, width: 640, height: 440 });
    await initial.account(owner, "51job", "hide");
    assert.equal(f.calls.filter(command => command.op === "open").length, 1);
    await initial.closeAll();
    const before = f.calls.length;
    assert.deepEqual(await restarted.account(owner, "51job", "check"), { provider: "51job", state: "unchecked" });
    assert.equal(f.calls.length, before);
    assert.deepEqual(await restarted.account("other", "51job", "check"), { provider: "51job", state: "not_connected" });
    assert.deepEqual(await restarted.account(owner, "51job", "disconnect"), { provider: "51job", state: "not_connected" });
    assert.deepEqual(f.calls.at(-1), { op: "disconnect", owner, platform: "51JOB" });
    assert.deepEqual(await restarted.account(owner, "51job", "check"), { provider: "51job", state: "not_connected" });
  } finally { await restarted.closeAll(); await rm(dir, { recursive: true, force: true }); }
});

test("desktop router binds search and detail to embedded provider while a gate in another provider remains active", async () => {
  const f = transport();
  const legacy: JobSessionBackend = {
    start: async () => assert.fail("external browser launched"),
    startSearch: async () => assert.fail("external search launched"),
    read: async () => assert.fail("external browser read"),
    inspect: async () => assert.fail("external browser inspect"),
    focus: async () => assert.fail("external browser focus"),
    close: async () => assert.fail("external browser close"),
    closeAll: async () => undefined,
    stopBrowser: async () => undefined,
    owns: () => false,
    hasSession: () => false,
  };
  const router = createJobSessionRouter(legacy, legacy);
  router.configure({ useNativeLiepin: false, embedded: f.backend });
  try {
    const pending = await router.startSearchRequest(owner, search, createJdStartRequestId());
    f.pages.set(pending.sessionId, { url: "https://passport.zhaopin.com/login", title: "智联招聘", state: "ready", loading: false, gate: "login_required" });
    await assert.rejects(router.readSearch(owner, pending.sessionId), isCode("login_required"));
    const boss = "https://www.zhipin.com/job_detail/bossFixture.html";
    const reading = await router.startRequest(owner, boss, createJdStartRequestId());
    assert.equal(reading.platform, "BOSS直聘");
    assert.ok(f.pages.has(pending.sessionId));
    f.pages.set(reading.sessionId, { url: "https://www.zhipin.com/web/common/security-check.html", title: "安全验证", state: "ready", loading: false });
    await assert.rejects(router.readOnce(owner, boss), isCode("verification_required"));
    assert.ok(f.pages.has(reading.sessionId));
    assert.equal(f.calls.some(command => command.op === "show"), false);
    await router.close(owner, reading.sessionId);
    assert.ok(f.pages.has(pending.sessionId));
  } finally { await router.closeAll(); }
});
