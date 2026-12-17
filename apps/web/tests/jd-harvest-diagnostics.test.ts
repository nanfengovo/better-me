import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { classifyHarvestFailure, HARVEST_PAGE_OBSERVATION, HarvestDiagnosticSchema, retainHarvestDiagnostic } from "../server/jd-harvest-diagnostics";

// happy-dom has no layout engine. Give rendered fixtures a box, leaving
// deliberately collapsed placeholders with their default zero-size bounds.
function renderLoadingBoxes(dom: Window, selector: string) {
  for (const node of dom.document.querySelectorAll(selector)) {
    Object.defineProperty(node, "getBoundingClientRect", { value: () => ({ width: 20, height: 20 }) });
  }
}

test("retained diagnostics allow only fixed labels and numbers, never page secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "betterme-safe-diagnostic-"));
  const input = { provider: "51job", cookies: "SECRET", observations: [{ page: 1, phase: "initial", failure: "timeout", html: "SECRET", url: "https://example.test/?token=SECRET", error: "SECRET" }] };
  const safe = HarvestDiagnosticSchema.parse(input);
  const id = await retainHarvestDiagnostic(safe, directory);
  assert.ok(id);
  const path = join(directory, `${id}.json`);
  const saved = await readFile(path, "utf8");
  assert.doesNotMatch(saved, /SECRET|cookies|https:|html|token/);
  assert.equal(JSON.parse(saved).observations[0].failure, "timeout");
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(await retainHarvestDiagnostic({ ...safe, observations: Array(101).fill(safe.observations[0]) }, directory), undefined);
  assert.equal((await readdir(directory)).length, 1);
});

test("a full diagnostic store reports capacity without deleting historical evidence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "betterme-full-diagnostic-"));
  await Promise.all(Array.from({ length: 200 }, (_, n) => writeFile(join(directory, `${n}.json`), "historical-evidence")));
  const result = await retainHarvestDiagnostic({ provider: "51job", observations: [{ page: 1, phase: "initial", failure: "timeout" }] }, directory);
  assert.deepEqual(result, { reason: "capacity" });
  assert.equal((await readdir(directory)).length, 200);
  assert.equal(await readFile(join(directory, "0.json"), "utf8"), "historical-evidence");
});

test("owned-page probe returns only structural evidence even on an account page", async () => {
  const dom = new Window();
  try {
    dom.document.body.innerHTML = '<p>请先登录 SECRET</p><input value="SECRET"><a href="/job/1?token=SECRET">SECRET</a>';
    const observed = runInNewContext(HARVEST_PAGE_OBSERVATION, { document: dom.document, location: { pathname: "/login" } });
    assert.equal(observed.failure, "login");
    assert.equal(observed.candidateLinks, 1);
    assert.doesNotMatch(JSON.stringify(observed), /SECRET|token|\/login/);
    dom.document.body.innerHTML = '<p>请完成人机验证 SECRET</p>';
    assert.equal(runInNewContext(HARVEST_PAGE_OBSERVATION, { document: dom.document, location: { pathname: "/search" } }).failure, "verification");
  } finally { await dom.happyDOM.abort(); }
});

test("timeout, platform limits and HTTP errors stay distinct", () => {
  assert.equal(classifyHarvestFailure(new DOMException("request timed out", "TimeoutError")), "timeout");
  assert.equal(classifyHarvestFailure(new Error("浏览器操作超时，尚未确认操作结果。")), "timeout");
  assert.equal(classifyHarvestFailure(new TypeError("fetch failed")), "network");
  assert.equal(classifyHarvestFailure(undefined, 429), "platform_limit");
  assert.equal(classifyHarvestFailure(undefined, 403), "platform_limit");
  assert.equal(classifyHarvestFailure(undefined, 503), "http");
});

test("hidden loading placeholders do not extend the owned-page readiness budget", async () => {
  const dom = new Window();
  try {
    dom.document.body.innerHTML = '<div class="loading" hidden></div><div class="skeleton" style="display:none"></div><div class="loading" style="visibility:hidden"></div><div class="job-list-loading"></div>';
    renderLoadingBoxes(dom, "div");
    const observed = runInNewContext(HARVEST_PAGE_OBSERVATION, { document: dom.document, location: { pathname: "/search" }, getComputedStyle: dom.getComputedStyle.bind(dom) });
    assert.equal(observed.loadingIndicators, 1);
  } finally { await dom.happyDOM.abort(); }
});

test("recognizes the BOSS loading shell without mistaking a hidden spinner for an active page", async () => {
  const dom = new Window();
  try {
    dom.document.body.innerHTML = '<div class="page-loading">加载中，请稍候</div><div style="opacity:0"><div class="page-loading"></div></div>';
    renderLoadingBoxes(dom, ".page-loading");
    const observed = runInNewContext(HARVEST_PAGE_OBSERVATION, { document: dom.document,
      location: { pathname: "/web/geek/jobs" }, getComputedStyle: dom.getComputedStyle.bind(dom) });
    assert.equal(observed.loadingIndicators, 1);
  } finally { await dom.happyDOM.abort(); }
});

test("loading probes ignore sidebar activity and collapsed spinners while retaining the active list", async () => {
  const dom = new Window();
  try {
    dom.document.body.innerHTML = `<header aria-busy="true"></header><main>
      <div class="joblist-item"><a href="https://jobs.51job.com/shanghai/123456789.html">示例岗位</a></div>
      <div class="loading"></div><div class="job-list-loading"></div></main>
      <aside><div class="skeleton"></div></aside><div role="complementary" aria-busy="true"></div>`;
    renderLoadingBoxes(dom, "header,.job-list-loading,.skeleton,[role=complementary]");
    const observed = runInNewContext(HARVEST_PAGE_OBSERVATION, { document: dom.document,
      location: { pathname: "/pc/search" }, getComputedStyle: dom.getComputedStyle.bind(dom) });
    assert.equal(observed.loadingIndicators, 1);
    assert.equal(observed.listRoots, 1);
    assert.equal(observed.candidateLinks, 1);
  } finally { await dom.happyDOM.abort(); }
});

test("BOSS only signals a login boundary for a rendered list footer, separately from blocking dialogs", async () => {
  const dom = new Window();
  try {
    const login = '<div class="zp-job-list-login-card">登录账号，查看更多好职位<button>立即登录</button></div>';
    const probe = (footer: string) => {
      dom.document.body.innerHTML = `<header>登录 / 注册</header><main class="job-list-container">
        <ul class="rec-job-list"><li class="job-card-box"><a href="/job_detail/1.html">登录模块工程师 研发验证码 立即登录</a></li></ul>${footer}</main>
        <aside class="job-card-box"><a href="/job_detail/2.html">详情区其他职位</a></aside>`;
      return runInNewContext(HARVEST_PAGE_OBSERVATION, { document: dom.document,
        location: { pathname: "/web/geek/jobs" }, getComputedStyle: dom.getComputedStyle.bind(dom) });
    };
    assert.equal(probe("").bossListLoginRequired, false);
    assert.equal(probe('<div class="zp-job-list-login-card">立即登录</div>').bossListLoginRequired, false);
    assert.equal(probe(`<div class="job-list-container" hidden>${login}</div>`).bossListLoginRequired, false);
    const visible = probe(login);
    assert.equal(visible.bossListLoginRequired, true);
    assert.equal(visible.listRoots, 1);
    assert.equal(visible.candidateLinks, 1);
    assert.equal(visible.failure, "unknown", "the list above the footer can still be read");
    assert.equal(visible.route, "search");
    assert.doesNotMatch(JSON.stringify(visible), /登录|职位/);
    assert.equal(probe(login + "请完成人机验证").failure, "verification");
  } finally { await dom.happyDOM.abort(); }
});

test("lightweight gate probing shares prompts across languages and keeps a role's security vocabulary", async () => {
  const { runInNewContext } = await import("node:vm");
  const { HARVEST_PAGE_OBSERVATION } = await import("../server/jd-harvest-diagnostics");
  const check = (text: string, title = "招聘列表", path = "/web/geek/jobs") => {
    const document = { title, readyState: "complete", body: { innerText: text }, querySelectorAll: () => [], querySelector: () => null };
    return runInNewContext(HARVEST_PAGE_OBSERVATION, { document, location: { pathname: path, protocol: "https:" } }).failure;
  };
  assert.equal(check("安全验证工程师。开发验证码、Captcha 和登录模块。"), "unknown");
  assert.equal(check("请完成访问验证后继续"), "verification");
  assert.equal(check("Please verify that you are human"), "verification");
  assert.equal(check("访问前请验证", "猎聘网-验证码", "/page/liepin/captchaPage_ip_PC"), "verification");
  assert.equal(check("访问前请验证", "猎聘网-验证码"), "verification");
  assert.equal(check("Please confirm you are a human to continue."), "verification");
  assert.equal(check("Human resources officer"), "unknown");
  assert.equal(check("访问验证模块开发", "验证码工程师"), "unknown");
  assert.equal(check("请先登录查看"), "login");
  assert.equal(check("Sign in to continue"), "login");
  assert.equal(check(""), "unknown");
  assert.equal(check("", "Access denied"), "platform_limit");
  assert.equal(check("", "招聘列表", "/web/passport/zp/security.html"), "verification");
  assert.equal(check("", "招聘列表", "/account/v1/toLogin"), "login");
});
