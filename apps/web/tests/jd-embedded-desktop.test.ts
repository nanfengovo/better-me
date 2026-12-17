import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configureDesktopJdBridge, handleDesktopJdRequest, stopDesktopJdBrowser } from "../server/jd-desktop-bridge";

test("desktop account gate retains the exact embedded search while other sources collect, then reads its matching JD", async () => {
  const directory = await mkdtemp(join(tmpdir(), "betterme-embedded-bridge-"));
  const token = "a".repeat(64);
  const pages = new Map<string, { url: string; platform: string }>();
  const opens: string[] = [];
  const shown: string[] = [];
  let verifyBoss = true;
  await configureDesktopJdBridge(directory, { windowToken: token, async request(raw) {
    const message = raw as { op: string; id: string; platform: string; url: string };
    const { id, op } = message;
    if (op === "close-all") { pages.clear(); return { ok: true }; }
    if (op === "close") { pages.delete(id); return { ok: true }; }
    if (op === "open") {
      const { platform, url } = message;
      pages.set(id, { url, platform }); opens.push(url);
      return { url, title: "", state: "loading", loading: true };
    }
    if (op === "show") { shown.push(id); return { ok: true }; }
    assert.equal(op, "snapshot");
    const page = pages.get(id);
    assert.ok(page);
    const { url, platform } = page;
    if (platform === "BOSS直聘" && verifyBoss) {
      return { url: "https://www.zhipin.com/web/common/security-check.html", title: "", state: "ready", loading: false, gate: "verification_required" };
    }
    if (platform === "智联招聘") {
      const html = '<main><article><h2><a href="/jobdetail/CCL100001J100001.htm">C# 合成工程师</a></h2><div><a href="/companydetail/CZL100001.htm">甲示例公司</a></div></article></main>';
      return { state: "ready", loading: false, title: "智联招聘", url, httpStatus: 200, snapshot: { html, title: "智联招聘", url } };
    }
    const isBoss = platform === "BOSS直聘";
    const isDetail = new URL(url).pathname.startsWith("/job_detail/");
    const title = "C# 合成工程师";
    const company = "合成公司";
    const job = isBoss ? "https://www.zhipin.com/job_detail/atlasFixture123.html" : "https://jobs.51job.com/shanghai/123456789.html";
    const detail = "岗位职责：研发设备通信服务并交付完整回归测试。任职要求：熟悉 C#、SQL Server、异步编程、单元测试与接口文档。";
    const html = isDetail ? `<title>${title}</title><div class="job-sec-text">${detail}</div>`
      : `<article class="${isBoss ? "job-card-wrapper" : "joblist-item"}"><a href="${job}"><span class="${isBoss ? "job-name" : "jobname"}">${title}</span></a><span class="company-name">${company}</span></article>`;
    return { state: "ready", loading: false, title, url, httpStatus: 200, snapshot: { html, title, url } };
  } });
  const server = createServer((req, res) => { void handleDesktopJdRequest(req, res, () => res.writeHead(404).end()); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const call = (path: string, body: unknown, authorized = true) => fetch(origin + path, {
    method: "POST", body: JSON.stringify(body), headers: {
      Origin: origin, "Content-Type": "application/json", ...(authorized ? { "X-BetterMe-Recruitment-Window": token } : {}),
    },
  });
  const account = "/api/jd/embedded-accounts", search = "/api/jd/search-session";
  const query = { action: "live-batch-search", input: { keyword: "C#", regionId: "cn-beijing", providers: ["boss", "zhaopin", "51job"], browserMode: "managed-background" } };
  try {
    const denied = await call(account, { action: "list" }, false);
    assert.equal(denied.status, 403);
    await denied.body?.cancel();
    const cap = await (await call(search, { action: "capabilities" })).json();
    assert.equal(cap.embedded, true);
    assert.equal(cap.batch, "ready");
    const first = await (await call(search, query)).json();
    assert.deepEqual(first.results.map(({ provider, status, cards, coverage }: Record<string, any>) => [
      provider, status, cards.length, coverage.pageLimit,
    ]), [["boss", "verification_required", 0, 1], ["zhaopin", "error", 0, 1], ["51job", "ready", 1, 1]]);
    assert.equal(shown.length, 0);
    assert.equal(opens.length, 2);
    const pending = await (await call(account, { action: "open", provider: "boss", bounds: { x: 150, y: 100, width: 780, height: 610 } })).json();
    assert.deepEqual(pending.accounts, [{ provider: "boss", state: "verification_required", pending: true }]);
    assert.equal(shown.length, 1);
    assert.equal(opens.length, 2);
    verifyBoss = false;
    const resumed = await (await call(search, { ...query, input: { ...query.input, browserMode: "chrome-cdp" } })).json();
    assert.deepEqual(resumed.results.map(({ status }: { status: string }) => status), ["ready", "error", "ready"]);
    assert.equal(opens.filter(url => /zhipin/.test(url)).length, 1);
    const url = resumed.results[0].cards[0].url;
    const detail = await call("/api/jd/extract", { input: url, mode: "browser" });
    assert.equal(detail.status, 200);
    const jd = await detail.json();
    assert.equal(jd.provenance.url, url);
    assert.match(jd.text, /任职要求/);
    assert.match(jd.method, /桌面内嵌/);
    const shanghai = await (await call(search, { ...query, input: { ...query.input, regionId: "cn-shanghai", providers: ["zhaopin"] } })).json();
    assert.equal(new URL(opens.at(-1)!).searchParams.get("jl"), "538");
    assert.equal(shanghai.results[0].status, "ready");
    assert.equal(shanghai.results[0].cards.length, 1);
    assert.equal(pages.size, 0);
  } finally {
    try { await stopDesktopJdBrowser(); }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(directory, { force: true, recursive: true });
    }
  }
});
