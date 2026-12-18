import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach, mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";

const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith(".css") ? { source: "export {};", format: "module", shortCircuit: true } : nextLoad(url, context);
} });
const { PlatformSearchLinks } = await import("../src/components/atlas/PlatformSearchLinks.tsx");
const dom = new Window({ url: "https://platform-search-fixture.invalid" });
type Props = Parameters<typeof PlatformSearchLinks>[0];
function render(patch: Partial<Props> = {}) {
  const html = renderToStaticMarkup(createElement(PlatformSearchLinks, {
    keyword: "C#", regionText: "上海", countryCode: "CN", ...patch,
  }));
  dom.document.body.innerHTML = html;
  return dom.document;
}
afterEach(() => { mock.restoreAll(); dom.document.body.replaceChildren(); });
after(() => { hooks.deregister(); dom.happyDOM.abort(); });

test("collapsed original-site search renders eight encoded Shanghai links and no collection or network effect", () => {
  const fetcher = mock.method(globalThis, "fetch", async () => { throw new Error("Rendering cannot fetch jobs"); });
  let reads = 0;
  const document = render({ onOpenSingleJob: () => { reads++; } });
  assert.equal(document.querySelector("details")!.hasAttribute("open"), false);
  assert.equal(document.querySelectorAll("a").length, 8);
  const zhaopin = document.querySelector('[data-platform-search="zhaopin"] a')!;
  assert.equal(new URL(zhaopin.getAttribute("href")!).searchParams.get("jl"), "538");
  assert.match(document.body.textContent!, /打开原站搜索；尚未采集到地图/);
  assert.match(document.body.textContent!, /BOSS 当前仅核对搜索参数/);
  assert.match(document.body.textContent!, /读取 \/ 收藏单个岗位/);
  for (const anchor of document.querySelectorAll("a")) {
    const url = new URL(anchor.href);
    assert.ok([...url.searchParams.values()].includes("C#"));
    assert.equal(url.hash, "");
    assert.equal(anchor.target, "_blank");
    assert.equal(anchor.rel, "noopener noreferrer");
  }
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal(reads, 0);
});

test("an unmapped city blocks every platform instead of falling back to the selected country", () => {
  const document = render({ regionText: "未配置的城市" });
  assert.equal(document.querySelectorAll("a").length, 0);
  assert.equal(document.querySelectorAll('[aria-disabled="true"]').length, 8);
  assert.match(document.querySelector('[role="status"]')!.textContent!, /未配置的城市.*尚无明确的平台映射/);
  assert.equal(document.body.textContent!.includes("平台默认地区"), false);
});

test("conflicting country and resolved city cannot quietly lose the country constraint", () => {
  const document = render({ countryCode: "US", regionText: "上海市" });
  assert.equal(document.querySelectorAll("a").length, 0);
  assert.match(document.querySelector('[role="status"]')!.textContent!, /上海.*US.*不一致/);
});

test("an overseas country enables LinkedIn and Indeed while unmapped domestic providers remain disabled", () => {
  const document = render({ regionText: "", countryCode: "US" });
  const links = document.querySelectorAll("a");
  assert.equal(links.length, 2);
  const hostnames = [...links].map((link) => new URL(link.href).hostname);
  assert.ok(hostnames.includes("www.linkedin.com"));
  assert.ok(hostnames.includes("www.indeed.com"));
  assert.equal(document.querySelectorAll('[aria-disabled="true"]').length, 6);
  assert.equal(document.querySelectorAll(".atlas-platform-search-grid .atlas-platform-search-error").length, 6);
});

test("country-only CN retains nationwide platform mappings and empty scope discloses defaults", () => {
  let document = render({ regionText: "", countryCode: "CN" });
  const liepin = document.querySelector('[data-platform-search="liepin"] a')!;
  assert.equal(new URL(liepin.getAttribute("href")!).searchParams.get("dq"), "410");
  document = render({ regionText: "", countryCode: "" });
  assert.equal(document.querySelectorAll("a").length, 8);
  assert.match(document.body.textContent!, /不代表全国或全球搜索/);
  assert.equal(new URL(document.querySelector('[data-platform-search="boss"] a')!.getAttribute("href")!).searchParams.has("city"), false);
});

test("empty keywords allow browsing the selected region and invalid keywords remain rejected", () => {
  for (const keyword of ["", "  "]) {
    const document = render({ keyword });
    assert.equal(document.querySelectorAll("a").length, 8);
    assert.match(document.body.textContent!, /按所选地区浏览岗位/);
  }
  for (const keyword of ["C#\n开发", "x".repeat(301)]) {
    const document = render({ keyword });
    assert.equal(document.querySelectorAll("a").length, 0);
    assert.equal(document.querySelectorAll('[aria-disabled="true"]').length, 8);
  }
});

test("untrusted keyword is escaped in the scope and stays text in the fixed platform query", () => {
  const keyword = '<img src=x onerror=alert(1)> & city=010#evil';
  const document = render({ keyword });
  assert.equal(document.querySelector("img"), null);
  assert.match(document.querySelector(".atlas-platform-search-scope")!.textContent!, /<img src=x/);
  const url = new URL(document.querySelector('[data-platform-search="boss"] a')!.getAttribute("href")!);
  assert.equal(url.origin, "https://www.zhipin.com");
  assert.equal(url.searchParams.get("query"), keyword);
  assert.equal(url.searchParams.get("city"), "101020100");
  assert.equal(url.hash, "");
});

test("Zhaopin original search is available but the batch reader requires explicit runtime enablement and supported scope", () => {
  const scope = { regionText: "", countryCode: "CN" };
  const selector = 'select[aria-label="读取岗位平台"] option[value="zhaopin"]';
  let document = render(scope);
  const link = document.querySelector('[data-platform-search="zhaopin"] a')!;
  assert.equal(new URL(link.getAttribute("href")!).searchParams.get("jl"), "489");
  assert.equal(document.querySelector(selector), null);
  assert.match(document.body.textContent!, /智联当前页批量读取尚未启用/);
  document = render({ ...scope, zhaopinBatchAvailable: true });
  assert.ok(document.querySelector(selector));
  document = render({ ...scope, keyword: "", zhaopinBatchAvailable: true });
  assert.equal(document.querySelector(selector), null);
  document = render({ ...scope, districtCode: "310115", zhaopinBatchAvailable: true });
  assert.equal(document.querySelector(selector), null);
});


test("ready local browser tools are folded with only one batch action and no per-site Chrome clone", () => {
  const document = render({ dedicatedBrowserAvailable: true, standaloneChromeAvailable: true });
  const tools = document.querySelector(".atlas-platform-local-tools")!;
  assert.ok(tools);
  assert.equal(tools.hasAttribute("open"), false);
  assert.equal(tools.querySelectorAll(".atlas-platform-open-chrome-all-btn").length, 1);
  assert.equal(document.querySelector(".atlas-platform-open-all-btn, .atlas-platform-btn-real-chrome"), null);
  assert.ok(tools.querySelector('[aria-label="读取岗位平台"]'));
});

test("hosted recruitment hides both dedicated Chrome entry points, but keeps original links and paste", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: dom, configurable: true, writable: true });
  Object.assign(dom, { __BETTER_ME_RUNTIME__: { mode: "docker", origin: dom.location.origin, sessionAuth: true } });
  try {
    // Host policy must hold even if a delayed capability probe says ready.
    const document = render({ dedicatedBrowserAvailable: true, onOpenRecruitmentAccounts: () => {} });
    assert.equal(document.querySelectorAll(".atlas-platform-btn-real-chrome, .atlas-platform-open-chrome-all-btn, .atlas-platform-reader, .atlas-platform-local-tools").length, 0);
    assert.equal(document.querySelectorAll(".atlas-platform-link-actions a[target='_blank']").length, 8);
    assert.match(document.body.textContent!, /粘贴岗位正文/);
  } finally {
    Reflect.deleteProperty(dom, "__BETTER_ME_RUNTIME__");
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
