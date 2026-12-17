import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { createEmbeddedBatchSearch } from "../server/jd-embedded-batch";
import { embeddedBossSnapshot } from "../server/jd-embedded-boss";
import { createEmbeddedJobSessionBackend } from "../server/jd-embedded-session";
import type { LiveBatchProviderProgress } from "../server/jd-live-search-cards";

const input = { keyword: "C#", regionId: "cn-shanghai", providers: ["boss"] };
const row = (id: number) => `<div class="card-area"><div class="job-card-wrap"><li class="job-card-box">
  <a class="job-name" href="/job_detail/synthetic_${id}.html">C# 开发</a>
  <div class="job-card-footer"><a class="boss-info" href="/gongsi/sample.html"><span class="boss-name">合成企业</span></a>
  <span class="company-location">上海</span></div></li></div></div>`;
const rows = (first: number, length: number) =>
  `<ul class="rec-job-list">${Array.from({ length }, (_, i) => row(first + i)).join("")}</ul>`;

async function run(mode: "append" | "replace" | "login" | "verify" | "stalled" | "cancel" | "limit" | "changed" | "loginAtLimit" | "invalidFooter" | "limited" | "timeout") {
  const progress: LiveBatchProviderProgress[] = [];
  const controller = new AbortController();
  let url = "", steps = 0, closed = false;
  const backend = createEmbeddedJobSessionBackend(async raw => {
    const msg = raw as { op: string; script: string; url: string };
    if (msg.op === "open") {
      url = msg.url;
      return { url, title: "", state: "loading", loading: true };
    }
    if (msg.op === "close-all" || msg.op === "close") { closed = true; return {}; }
    assert.equal(msg.op, "snapshot");
    const envelope = { url, title: "搜索", state: "ready", loading: false };
    const advance = msg.script === embeddedBossSnapshot(url);
    const snapshot = { url, title: "搜索", html: "" };
    if (advance) {
      steps++;
      if (mode === "limited") return { ...envelope, snapshot: { ...snapshot, blockedReason: "rate_limited" } };
      if (mode === "login") return { ...envelope, snapshot: { ...snapshot, gate: "login_required" } };
      return { ...envelope, snapshot: { ...snapshot, advanced: mode !== "stalled" } };
    }
    if (steps && mode === "verify") return { ...envelope, gate: "verification_required" };
    if (steps && mode === "timeout") return { ...envelope, snapshot: { ...snapshot, bossListLoading: true } };
    if (steps && mode === "changed") envelope.url = snapshot.url = url.replace("101020100", "101010100");
    if (steps && mode === "invalidFooter") return { ...envelope, snapshot: {
      ...snapshot, html: rows(3, 2).replaceAll("boss-name", "missing"), bossListLoginRequired: true,
    } };
    snapshot.html = mode === "append" ? rows(0, steps ? 125 : 30)
      : mode === "replace" ? rows(steps * 25, 36) : rows(0, 2);
    return { ...envelope, snapshot: { ...snapshot, bossListLoginRequired: mode === "loginAtLimit" && steps === 20 } };
  }, { routeProxy: async () => null, sleep: async () => {}, pollLimit: 3 });
  try {
    const batch = await createEmbeddedBatchSearch(backend)({ ...input, depth: mode === "limit" || mode === "loginAtLimit" ? "quick" : "standard" },
      controller.signal, { onProviderProgress(event) {
        progress.push(event);
        if (mode === "cancel") controller.abort();
      } });
    return { result: batch.results[0]!, progress, steps, closed };
  } finally { await backend.closeAll(); }
}

test("embedded BOSS drains retained prefixes and overlapping replacement lists up to 100 distinct jobs", async () => {
  for (const mode of ["append", "replace"] as const) {
    const { result, progress, closed } = await run(mode);
    assert.equal(result.status, "ready");
    assert.equal(result.coverage.cardLimit, 100);
    assert.equal(result.rawCardCount, 100);
    assert.equal(result.coverage.scrollLimit, 80);
    assert.equal(result.coverage.stopReason, "card_limit");
    assert.equal(new Set(result.cards.map(c => c.url)).size, 100);
    assert.deepEqual(progress.flatMap(p => p.cards ?? []), result.cards);
    assert.ok(progress.every(p => (p.cards?.length ?? 0) <= 50));
    assert.equal(progress.at(-1)?.cardsCaptured, 100);
    assert.equal(closed, true);
  }
});

test("embedded BOSS keeps partial results at gates, cancellation, plan drift and bounded stalls", async () => {
  for (const [mode, stop, steps] of [
    ["login", "gate", 1], ["verify", "gate", 1], ["cancel", "cancelled", 0], ["changed", "error", 1],
    ["stalled", "no_progress", 3], ["limit", "scroll_limit", 20], ["loginAtLimit", "gate", 20], ["invalidFooter", "gate", 1], ["limited", "error", 1],
    ["timeout", "error", 1],
  ] as const) {
    const receipt = await run(mode);
    assert.equal(receipt.result.status, "ready", mode);
    assert.equal(receipt.result.cards.length, 2, mode);
    assert.equal(receipt.result.coverage.stopReason, stop, mode);
    assert.equal(receipt.steps, steps, mode);
    assert.equal(receipt.closed, stop !== "gate", mode);
    if (mode === "limited") assert.equal(receipt.result.coverage.failureKind, "platform_limit");
    if (mode === "timeout") {
      assert.equal(receipt.result.coverage.failureKind, "timeout");
      assert.equal(receipt.result.rawCardCount, 2);
      assert.deepEqual(receipt.progress.flatMap(event => event.cards ?? []), receipt.result.cards);
    }
    if (stop === "gate") assert.equal(receipt.result.coverage.failureKind, mode === "verify" ? "verification" : "login");
  }
});

test("embedded advance only scrolls the checked list and respects login and verification prompts", async () => {
  const url = "https://www.zhipin.com/web/geek/jobs?query=C%23&city=101020100";
  const dom = new Window({ url, settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true,
    disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableIframePageLoading: true } });
  try {
    dom.document.body.innerHTML = `<div class="job-list-container" style="overflow-y:auto">${rows(0, 1)}
      <div class="zp-job-list-login-card">登录账号，查看更多好职位<button>立即登录</button></div></div>`;
    for (const el of dom.document.querySelectorAll("*")) Object.defineProperty(el, "getBoundingClientRect", { value: () => ({ width: 200, height: 40 }) });
    const root = dom.document.querySelector(".job-list-container")!;
    Object.defineProperties(root, { clientHeight: { value: 500 }, scrollHeight: { value: 2000 } });
    const script = embeddedBossSnapshot(url);
    const first = dom.eval(embeddedBossSnapshot());
    assert.ok(first.html.includes("synthetic_0"));
    assert.equal(first.bossListLoginRequired, true);
    assert.doesNotMatch(embeddedBossSnapshot(), /scrollTop\s*=/);
    assert.equal(dom.eval(script).gate, "login_required");
    dom.document.querySelector(".zp-job-list-login-card")!.remove();
    dom.eval(embeddedBossSnapshot(url.replace("101020100", "101010100")));
    dom.eval(embeddedBossSnapshot(url.replace("C%23", "Java")));
    assert.equal(root.scrollTop, 0);
    assert.equal(dom.eval(script).advanced, true);
    assert.equal(root.scrollTop, 400);
    root.setAttribute("style", "overflow-y:visible");
    const html = dom.document.documentElement;
    Object.defineProperty(dom.document, "scrollingElement", { value: html });
    Object.defineProperties(html, { clientHeight: { value: 823 }, scrollHeight: { value: 2434 } });
    dom.eval(embeddedBossSnapshot(url.replace("101020100", "101010100")));
    assert.equal(html.scrollTop, 0);
    assert.equal(dom.eval(script).advanced, true);
    assert.equal(html.scrollTop, 658);
    dom.document.title = "安全验证 | BOSS直聘";
    assert.equal(dom.eval(script).gate, "verification_required");
    dom.document.title = "搜索";
    root.prepend("请求过于频繁");
    assert.equal(dom.eval(script).blockedReason, "rate_limited");
    root.removeChild(root.firstChild!);
    root.prepend("请完成安全验证");
    assert.equal(dom.eval(script).gate, "verification_required");
    assert.equal(html.scrollTop, 658);
    assert.equal(root.scrollTop, 400);
    root.className = "page-loading";
    root.replaceChildren();
    assert.equal(dom.eval(embeddedBossSnapshot()).bossListLoading, true);
    root.setAttribute("hidden", "");
    assert.equal(dom.eval(embeddedBossSnapshot()).bossListLoading, false);
  } finally { await dom.happyDOM.abort(); }
});

test("only an observed initial BOSS loading shell gets bounded extra polls, and gates or abort still stop it", async () => {
  for (const mode of ["navigation", "shell", "unknown", "never", "neverNavigation", "gate", "cancel"] as const) {
    let reads = 0, url = "";
    const controller = new AbortController();
    const backend = createEmbeddedJobSessionBackend(async raw => {
      const msg = raw as { op: string; url: string };
      if (msg.op === "open") { url = msg.url; return { url, title: "", state: "loading", loading: true }; }
      if (msg.op !== "snapshot") return {};
      reads++;
      const envelope = { url, title: "合成列表", state: "ready", loading: false };
      if (reads === 27 && mode === "gate") return { ...envelope, gate: "verification_required" };
      if (reads === 27 && mode === "cancel") controller.abort();
      if (mode === "neverNavigation" || (mode === "navigation" && reads <= 27)) return { ...envelope, state: "loading", loading: true };
      const waiting = reads <= 27 || mode === "never";
      return { ...envelope, snapshot: { url, title: envelope.title, html: waiting ? "" : rows(0, 2),
        bossListLoading: waiting && mode !== "unknown", bossListLoginRequired: !waiting } };
    }, { routeProxy: async () => null, sleep: async () => {} });
    try {
      const result = (await createEmbeddedBatchSearch(backend)(input, controller.signal)).results[0]!;
      if (mode === "navigation" || mode === "shell") {
        assert.equal(reads, 29);
        assert.equal(result.cards.length, 2);
      } else if (mode === "unknown") {
        assert.equal(reads, 25);
        assert.equal(result.status, "unknown_layout");
        assert.equal(result.coverage.stopReason, "no_progress");
      } else if (mode === "never" || mode === "neverNavigation") {
        assert.equal(reads, 225);
        assert.equal(result.status, "error");
        assert.equal(result.coverage.stopReason, "error");
        assert.equal(result.coverage.failureKind, "timeout");
        assert.equal(result.cards.length, 0);
      } else {
        assert.equal(reads, 27);
        assert.equal(result.coverage.stopReason, mode === "gate" ? "gate" : "cancelled");
      }
    } finally { await backend.closeAll(); }
  }
});

test("retry after independent sign-in restores a held BOSS login footer once, never a verification page", async () => {
  for (const mode of ["restored", "unchanged", "verification"] as const) {
    let search = "", account = "", url = "", restores = 0, opens = 0;
    const backend = createEmbeddedJobSessionBackend(async raw => {
      const msg = raw as { op: string; id: string; url: string; script: string; interactive?: boolean };
      if (msg.op === "open") {
        if (msg.interactive) account = msg.id;
        else { search = msg.id; url = msg.url; opens++; }
        return { url: msg.url, title: "", state: "loading", loading: true };
      }
      if (msg.op === "restore-search") { assert.equal(msg.id, search); restores++; return {}; }
      if (msg.op !== "snapshot") return {};
      const envelope = { url, title: "搜索", state: "ready", loading: false };
      if (msg.id === account) return { ...envelope, url: "https://www.zhipin.com/", snapshot: { signedIn: true } };
      assert.equal(msg.id, search);
      if (account && mode === "verification") return { ...envelope, gate: "verification_required" };
      const restored = restores === 1 && mode === "restored";
      return { ...envelope, snapshot: { url, title: envelope.title, html: rows(0, restored ? 100 : 2), bossListLoginRequired: !restored } };
    }, { routeProxy: async () => null, sleep: async () => {} });
    try {
      const batch = createEmbeddedBatchSearch(backend);
      const first = (await batch(input)).results[0]!;
      assert.equal(first.cards.length, 2);
      assert.equal(first.coverage.failureKind, "login");
      assert.equal(restores, 0);
      await backend.account("internal", "boss", "open-login");
      const second = (await batch(input)).results[0]!;
      if (mode === "restored") assert.equal(second.cards.length, 100);
      if (mode === "unchanged") assert.equal((await batch(input)).results[0]?.coverage.failureKind, "login");
      if (mode === "verification") assert.equal(second.coverage.failureKind, "verification");
      assert.equal(restores, mode === "verification" ? 0 : 1);
      assert.equal(opens, 1);
    } finally { await backend.closeAll(); }
  }
});
