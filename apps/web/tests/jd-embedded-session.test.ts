import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { browserSessionMiddleware } from "../server/jd-extractor.ts";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { createEmbeddedBatchSearch } from "../server/jd-embedded-batch.ts";
import { ACCOUNT_SNAPSHOT, createEmbeddedJobSessionBackend, type EmbeddedRecruitmentRequest } from "../server/jd-embedded-session.ts";
import { createJobSessionRouter, type JobSessionBackend } from "../server/jd-session-router.ts";
import { JdExtractionError, type JdFailureCode } from "../src/lib/jd-errors.ts";
import { createJdStartRequestId } from "../src/lib/jd-start-request.ts";
import { inspectJdBrowserSession } from "../src/lib/jd-import.ts";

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
  const restored = new Map<string, Reply>();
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
    if (command.op === "restore-search") {
      assert.ok(command.id);
      pages.set(command.id, restored.get(command.id) ?? assert.fail("Unexpected search restore"));
    }
    if (command.op === "close") pages.delete(command.id!);
    if (command.op === "close-all") pages.clear();
    return { ok: true };
  };
  const options = { routeProxy: async () => "http://127.0.0.1:7890", sleep: async () => undefined, pollLimit: 3 };
  return { request, pages, restored, calls, options, backend: createEmbeddedJobSessionBackend(request, options) };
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

test("slow embedded lists wait only for observed loading and preserve gates, cancellation and timeouts", async () => {
  for (const mode of ["ready", "unknown", "timeout", "login_required", "verification_required", "cancel"] as const) {
    const provider = mode === "timeout" ? "51job" : mode === "verification_required" ? "liepin" : "zhaopin";
    const controller = new AbortController();
    let reads = 0, url = "", closed = false;
    const backend = createEmbeddedJobSessionBackend(async raw => {
      const command = raw as Command;
      if (command.op === "open") url = command.url!;
      else if (command.op === "snapshot") {
        reads++;
        if (mode === "unknown") return visible(url, "<main>其他内容</main>");
        if (reads > 27) {
          if (mode === "ready") return visible(url, listing);
          if (mode === "login_required") return { ...visible(url, ""), gate: mode };
          if (mode === "verification_required") return {
            url: "https://safe.liepin.com/page/liepin/captchaPage_ip_PC", title: "",
            state: "loading", loading: true, gate: mode, httpStatus: 200,
          };
          if (mode === "cancel") controller.abort();
        }
      } else if (command.op === "close") closed = true;
      return { url, title: "", state: "loading", loading: true };
    }, { routeProxy: async () => null, sleep: async () => {} });
    try {
      const input = { keyword: "C#", regionId: "cn-shanghai", providers: [provider] };
      const result = (await createEmbeddedBatchSearch(backend)(input, controller.signal)).results[0]!;
      const gated = mode === "verification_required" || mode === "login_required";
      assert.equal(closed, !gated, mode);
      if (mode === "ready") {
        assert.equal(reads, 29);
        assert.equal(result.cards.length, 2);
      } else if (mode === "unknown") {
        assert.equal(reads, 25);
        assert.equal(result.status, "unknown_layout");
      } else if (mode === "timeout") {
        assert.equal(reads, 113);
        assert.equal(result.status, "error");
        assert.equal(result.coverage.failureKind, "timeout");
      } else {
        assert.equal(reads, 28);
        assert.equal(result.coverage.stopReason, gated ? "gate" : "cancelled");
        if (gated) {
          assert.equal(result.status, mode);
          assert.equal(result.coverage.failureKind, mode === "login_required" ? "login" : "verification");
        }
      }
    } finally { await backend.closeAll(); }
  }
});

test("loading gate requires a committed provider document, not an old URL, a foreign host or a title", async () => {
  const f = transport();
  try {
    const { sessionId } = await f.backend.startSearch(owner, search);
    const login = { url: "https://passport.zhaopin.com/login", title: "", state: "loading", loading: true, gate: "login_required" } as const;
    for (const pending of [
      login,
      { ...login, url: "https://passport.zhaopin.com.example.test/login", httpStatus: 200 },
      { ...login, title: "登录", gate: undefined, httpStatus: 200 },
    ]) {
      f.pages.set(sessionId, pending);
      assert.equal((await f.backend.inspect(owner, sessionId)).navigationGate, undefined);
    }
    f.pages.set(sessionId, { ...login, httpStatus: 200 });
    assert.equal((await f.backend.inspect(owner, sessionId)).navigationGate, "login_required");
  } finally { await f.backend.closeAll(); }
});

test("slow embedded lists still enforce the original query and job details keep their poll limit", async () => {
  const f = transport();
  let polls = 0;
  const backend = createEmbeddedJobSessionBackend(f.request, { ...f.options, sleep: async () => {
    if (++polls === 27) {
      const [id] = f.pages.keys();
      f.pages.set(id!, visible("https://www.zhaopin.com/jobs/?kw=Java", listing));
    }
  } });
  try {
    const pending = await backend.startSearch(owner, search);
    await assert.rejects(backend.readSearch(owner, pending.sessionId), isCode("job_mismatch"));
    await backend.close(owner, pending.sessionId);
    polls = 0;
    const detail = await backend.start(owner, job);
    await assert.rejects(backend.read(owner, detail.sessionId), isCode("unsupported_page"));
    assert.equal(polls, f.options.pollLimit - 1);
  } finally { await backend.closeAll(); }
});

test("embedded BOSS reads cards from the observed official search with its planned keyword and city", async () => {
  const f = transport();
  try {
    const pending = await f.backend.startSearch(owner, { provider: "boss", keyword: "C#", regionId: "cn-shanghai" });
    const official = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100&industry=&position=";
    assert.equal(pending.url, "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100");
    const html = '<article class="job-card-wrapper"><a href="/job_detail/synthetic_123.html"><span class="job-name">C# 工程师</span></a><span class="company-name">示例公司</span></article>';
    f.pages.set(pending.sessionId, visible(official, html));
    const captured = await f.backend.readSearch(owner, pending.sessionId);
    assert.equal(captured.status, "ready");
    assert.equal(captured.url, official);
    assert.deepEqual(captured.cards.map(({ url, title, company }) => ({ url, title, company })), [{
      url: "https://www.zhipin.com/job_detail/synthetic_123.html", title: "C# 工程师", company: "示例公司",
    }]);
    f.pages.set(pending.sessionId, visible(official.replace("101020100", "101010100"), html));
    await assert.rejects(f.backend.readSearch(owner, pending.sessionId), isCode("job_mismatch"));
    assert.equal(f.calls.filter(command => command.op === "open").length, 1);
  } finally { await f.backend.closeAll(); }
});

test("embedded inspection distinguishes pending navigation, official gates and unavailable snapshots through the read client", async t => {
  const f = transport();
  try {
    const pending = await f.backend.startSearch(owner, search);
    let current = pending;
    t.mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { action: "inspect", sessionId: current.sessionId });
      return Response.json(await f.backend.inspect(owner, current.sessionId));
    });
    const inspect = () => inspectJdBrowserSession(current, new AbortController().signal);
    f.pages.set(pending.sessionId, { url: "about:blank", title: "", state: "loading", loading: true });
    const loading = await inspect();
    assert.equal(loading.snapshotState, "navigation_in_progress");
    assert.equal(loading.pageState, "unknown");
    assert.equal(loading.navigationGate, undefined);
    assert.deepEqual(loading.mainDocument, { state: "pending" });
    assert.equal(loading.scriptErrorsCollected, false);

    f.pages.set(pending.sessionId, { url: "https://passport.zhaopin.com/login", title: "", state: "ready", loading: false, gate: "login_required" });
    const login = await inspect();
    assert.equal(login.snapshotState, "failed");
    assert.equal(login.pageState, "unknown");
    assert.equal(login.gate, undefined);
    assert.equal(login.navigationGate, "login_required");

    f.pages.set(pending.sessionId, { url: "https://outside.example.test/login", title: "登录", state: "failed", loading: false });
    const failed = await inspect();
    assert.equal(failed.snapshotState, "failed");
    assert.equal(failed.navigationGate, undefined);
    assert.deepEqual(failed.mainDocument, { state: "failed" });

    current = await f.backend.startSearch(owner, { provider: "boss", keyword: "C#" });
    f.pages.set(current.sessionId, { url: "https://www.zhipin.com/web/common/security-check.html", title: "", state: "ready", loading: false, gate: "verification_required", httpStatus: 403 });
    const verification = await inspect();
    assert.equal(verification.navigationGate, "verification_required");
    assert.deepEqual(verification.mainDocument, { state: "response", status: 403 });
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

test("a confirmed profile stays saved across close and restart without claiming a current login", async () => {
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
    assert.deepEqual(await initial.account(owner, "51job", "check"), { provider: "51job", state: "connected", sessionSaved: true });
    await initial.account(owner, "51job", "resize", { x: 10, y: 20, width: 640, height: 440 });
    await initial.account(owner, "51job", "hide");
    assert.equal(f.calls.filter(command => command.op === "open").length, 1);
    await initial.closeAll();
    const before = f.calls.length;
    assert.deepEqual(await restarted.account(owner, "51job", "check"), { provider: "51job", state: "unchecked", sessionSaved: true });
    assert.equal(f.calls.length, before);
    assert.deepEqual(await restarted.account(owner, "51job", "open"), { provider: "51job", state: "unchecked", sessionSaved: true });
    assert.deepEqual(await restarted.account("other", "51job", "check"), { provider: "51job", state: "not_connected" });
    assert.deepEqual(await restarted.account(owner, "51job", "disconnect"), { provider: "51job", state: "not_connected" });
    assert.deepEqual(f.calls.at(-1), { op: "disconnect", owner, platform: "51JOB" });
    assert.deepEqual(await restarted.account(owner, "51job", "check"), { provider: "51job", state: "not_connected" });
  } finally { await restarted.closeAll(); await rm(dir, { recursive: true, force: true }); }
});

test("explicit official sign-in keeps the paused search and checks the account page currently shown", async () => {
  const f = transport();
  try {
    const pending = await f.backend.startSearch(owner, search);
    f.pages.set(pending.sessionId, { ...visible(pending.url, listing), gate: "login_required" });
    await assert.rejects(f.backend.readSearch(owner, pending.sessionId), isCode("login_required"));
    assert.deepEqual(await f.backend.account(owner, "zhaopin", "open-login"), { provider: "zhaopin", state: "unchecked", pending: true });
    const login = f.calls.filter(command => command.op === "open").at(-1)!;
    assert.equal(login.url, "https://passport.zhaopin.com/login");
    assert.notEqual(login.id, pending.sessionId);
    assert.equal(login.owner, owner);
    assert.equal(login.platform, pending.platform);
    assert.equal(f.calls.at(-2)?.id, login.id);
    f.pages.set(login.id!, { url: "https://www.zhaopin.com/", state: "ready", loading: false, title: "官网", snapshot: { signedIn: true } });
    assert.deepEqual(await f.backend.account(owner, "zhaopin", "check"), { provider: "zhaopin", state: "connected", pending: true, sessionSaved: true });
    assert.ok(f.pages.has(pending.sessionId));
    await assert.rejects(f.backend.readSearch(owner, pending.sessionId), isCode("login_required"));
    assert.equal(f.calls.some(command => command.op === "restore-search"), false);
    f.pages.set(login.id!, { url: "https://passport.zhaopin.com/login", state: "ready", loading: false, title: "登录", gate: "login_required", snapshot: { signedIn: true } });
    assert.deepEqual(await f.backend.account(owner, "zhaopin", "check"), { provider: "zhaopin", state: "login_required", pending: true, sessionSaved: true });
    await assert.rejects(f.backend.readSearch(owner, pending.sessionId, undefined, true), isCode("login_required"));
    assert.equal(f.calls.some(command => command.op === "restore-search"), false);
    f.pages.set(login.id!, { url: "https://www.zhaopin.com/", state: "ready", loading: false, title: "官网", snapshot: { signedIn: true } });
    f.restored.set(pending.sessionId, visible(pending.url, listing));
    const receipt = await f.backend.readSearch(owner, pending.sessionId, undefined, true);
    assert.equal(receipt.status, "ready");
    assert.equal(receipt.cards.length, 2);
    f.pages.set(pending.sessionId, { ...visible(pending.url, listing), gate: "login_required" });
    await assert.rejects(f.backend.readSearch(owner, pending.sessionId), isCode("login_required"));
    await assert.rejects(f.backend.readSearch(owner, pending.sessionId, undefined, true), isCode("login_required"));
    assert.deepEqual(f.calls.filter(command => command.op === "restore-search"), [{ op: "restore-search", id: pending.sessionId }]);
  } finally { await f.backend.closeAll(); }
});

test("prior opened marker remains unchecked until sign-in is observed when the panel closes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "betterme-embedded-legacy-"));
  const f = transport();
  const artifacts = join(dir, "recruitment-accounts");
  const marker = join(artifacts, createHash("sha256").update(JSON.stringify([owner, "boss"])).digest("hex"));
  const backend = createEmbeddedJobSessionBackend(f.request, { ...f.options, stateDirectory: dir });
  try {
    await mkdir(artifacts);
    await writeFile(marker, "opened\n");
    assert.deepEqual(await backend.account(owner, "boss", "check"), { provider: "boss", state: "unchecked" });
    await backend.account(owner, "boss", "open-login");
    const account = f.calls.find(command => command.op === "open")!;
    f.pages.set(account.id!, { url: "https://www.zhipin.com/web/geek/job", state: "ready", loading: false, title: "职位", snapshot: { signedIn: true } });
    assert.deepEqual(await backend.account(owner, "boss", "hide"), { provider: "boss", state: "connected", sessionSaved: true });
    assert.equal(readFileSync(marker, "utf8"), "confirmed\n");
    assert.deepEqual(await backend.account(owner, "liepin", "check"), { provider: "liepin", state: "not_connected" });
  } finally { await backend.closeAll(); await rm(dir, { recursive: true, force: true }); }
});

test("grounded BOSS account toolbar can prove sign-in without exposing the account name", async () => {
  const window = new Window({ url: "https://www.zhipin.com/web/geek/job" });
  const accountTools = '<a href="/web/geek/chat">消息</a><a href="/web/geek/resume">在线简历</a>';
  const avatar = '<div class="nav-figure"><img alt="synthetic-account" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></div>';
  const snapshot = (html: string) => {
    window.document.body.innerHTML = html;
    for (const element of window.document.querySelectorAll("*")) element.getClientRects = () => ({ length: 1 }) as ReturnType<typeof element.getClientRects>;
    return JSON.stringify(runInNewContext(ACCOUNT_SNAPSHOT, { document: window.document, getComputedStyle: window.getComputedStyle.bind(window), location: window.location, URL }));
  };
  try {
    assert.equal(snapshot(`<div class="user-nav">${accountTools}<a href="/web/user/">登录/注册</a></div>`), '{"signedIn":false}');
    assert.equal(snapshot(`<div class="user-nav">${accountTools}${avatar}</div>`), '{"signedIn":true}');
    assert.equal(snapshot(`<div class="user-nav">${accountTools}<div hidden>${avatar}</div></div>`), '{"signedIn":false}');
  } finally { await window.happyDOM.close(); }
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
    const bounds = { x: 120.25, y: 84, width: 620, height: 460 };
    const resized = { ...bounds, width: 540 };
    await assert.rejects(router.focus(owner, pending.sessionId, undefined, bounds), isCode("unsupported_page"));
    await assert.rejects(router.focus(owner, "external-browser-id", undefined, bounds), isCode("unsupported_page"));
    await assert.rejects(router.focus("another owner", reading.sessionId, undefined, bounds), isCode("browser_session_expired"));
    assert.equal(f.calls.some(command => command.op === "show"), false);
    const before = f.calls.filter(command => command.op === "open").length;
    assert.deepEqual(await router.focus(owner, reading.sessionId, undefined, bounds), { activationRequested: true });
    await router.focus(owner, reading.sessionId, undefined, resized);
    assert.deepEqual(f.calls.filter(command => command.op === "show"), [
      { op: "show", id: reading.sessionId, bounds },
      { op: "show", id: reading.sessionId, bounds: resized },
    ]);
    assert.equal(f.calls.filter(command => command.op === "open").length, before);
    await router.close(owner, reading.sessionId);
    assert.ok(f.pages.has(pending.sessionId));
  } finally { await router.closeAll(); }
});

test("preview starts neither reuse regular pages nor open a non-embedded backend", async () => {
  const f = transport();
  const legacy = { ...f.backend, start: async () => assert.fail("external browser launched") };
  const router = createJobSessionRouter(legacy, legacy);
  try {
    await assert.rejects(router.startRequest(owner, job, createJdStartRequestId(), undefined, true), isCode("unsupported_page"));
    assert.equal(f.calls.length, 0);
    router.configure({ useNativeLiepin: false, embedded: f.backend });
    const regular = await router.startRequest(owner, job, createJdStartRequestId());
    const refusedId = createJdStartRequestId();
    await assert.rejects(router.startRequest(owner, job, refusedId, undefined, true), isCode("browser_unavailable"));
    await router.cancelStart(owner, job, refusedId, true);
    assert.equal(f.pages.has(regular.sessionId), true);
    await router.close(owner, regular.sessionId);

    const previewId = createJdStartRequestId();
    const preview = await router.startRequest(owner, job, previewId, undefined, true);
    assert.notEqual(preview.sessionId, regular.sessionId);
    assert.equal(f.calls.some(command => command.op === "show"), false);
    assert.equal((await router.startRequest(owner, job, previewId, undefined, true)).sessionId, preview.sessionId);
    await assert.rejects(router.startRequest(owner, job, previewId), isCode("job_mismatch"));
    await assert.rejects(router.startRequest(owner, job, createJdStartRequestId()), isCode("browser_unavailable"));
    await assert.rejects(router.cancelStart(owner, job, previewId), isCode("job_mismatch"));
    assert.equal(f.pages.has(preview.sessionId), true);
    await router.cancelStart(owner, job, previewId, true);
    assert.equal(f.pages.has(preview.sessionId), false);
  } finally { await router.closeAll(); }
});

test("bounded preview HTTP contract rejects off-origin and malformed placement before reaching native code", async () => {
  const f = transport();
  const router = createJobSessionRouter(f.backend, f.backend);
  router.configure({ useNativeLiepin: false, embedded: f.backend });
  const server = createServer((request, response) => { void browserSessionMiddleware(request, response, router); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (value: unknown, requestOrigin = origin) => fetch(origin, {
    method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(value),
  });
  try {
    const requestId = createJdStartRequestId();
    const opened = await post({ action: "start-preview", input: job, requestId });
    assert.equal(opened.status, 200);
    const { sessionId } = await opened.json() as { sessionId: string };
    const bounds = { x: 20, y: 90, width: 640, height: 400 };
    const focus = { action: "focus", sessionId, bounds };
    assert.equal((await post(focus, "https://untrusted.example")).status, 403);
    for (const invalid of [null, [], { ...bounds, height: 0 }, { ...bounds, x: "0" }, { ...bounds, width: 1e12 }]) {
      assert.equal((await post({ ...focus, bounds: invalid })).status, 400);
    }
    assert.equal(f.calls.some(command => command.op === "show"), false);
    assert.equal((await post(focus)).status, 200);
    assert.deepEqual(f.calls.find(command => command.op === "show"), { op: "show", id: sessionId, bounds });
    const closed = await post({ action: "cancel-preview-start", input: job, requestId });
    assert.equal(closed.status, 200);
    assert.equal(f.pages.has(sessionId), false);
  } finally {
    await router.closeAll();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
