import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  checkRewriteFactPreservation,
  createDefaultResumeView,
  extractMetricFromText,
  hasUncitedWritingNumber,
  isDesignOnlyContribution,
  parseResumeWithAi,
} from "@better-me/core";
import { parseWritingReply, WritingReplyError } from "@better-me/core/experience-writing";
import { AgentActionCardSchema } from "@better-me/agent-contracts";
import { analyzeAiJobRelevance, normalizeCoreJobTitle, parseSalaryToMonthlyK, isCnySalary } from "@better-me/opportunities";
import { IndexedDbDraftRepository } from "@better-me/storage";
import { createChatGPT } from "../../../extensions/siwc-local/dist/index.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { safeHref, safeImageSrc } from "../src/lib/safe-href";
import { applyInlineWritingAction } from "../src/lib/inline-writing-actions";
import { validTranslation } from "../src/lib/resume-translation";
import { applyResumeProposal, createResumeAgentContext } from "../src/lib/resume-agent-context";
import { extractAndParseJobLink } from "../src/lib/jd-link-parser";
import { executeAgentGuide } from "../src/lib/agent-guide";
import { activatePrincipal, IdentityBoundaryError, privateKey } from "../src/lib/identity";
import { sourcesClient } from "../src/services/sources-client";
import { inventoryClient } from "../src/services/inventory-client";
import { AgentProposalListSection } from "../src/components/agent-workspace/AgentProposalListSection";
import { ProjectContributionReview } from "../src/components/ProjectContributionReview";
import { createInitialDocument } from "@better-me/storage";

function installDom(t: { after: (fn: () => void) => void }) {
  const dom = new Window({ url: "http://127.0.0.1:5173/" });
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  const keys = ["window", "document", "HTMLElement", "Element", "Node", "navigator", "localStorage", "CSS", "CustomEvent"] as const;
  const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  for (const key of keys) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: (dom.window as any)[key] });
  }
  t.after(() => {
    void dom.happyDOM.abort();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    for (const key of keys) {
      const prev = prevDescriptors.get(key);
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return dom;
}

// ── D-7: Unified Grounding Engine ────────────────────────────────────────────
test("D-7: unified grounding enforces multiset counts, CN 万/亿, currency separation, 2万QPS, and no magic-string bypass", () => {
  // Multiset: citing one "30%" cannot ground two "30%" claims
  assert.equal(hasUncitedWritingNumber("接口延迟降低30%，同时成本降低30%", ["接口延迟降低30%"], ["接口延迟降低30%"]), true);
  assert.equal(hasUncitedWritingNumber("接口延迟降低30%", ["接口延迟降低30%"], ["接口延迟降低30%"]), false);

  // CN 万/亿 magnitude + ASCII unit without space (2万QPS, 5亿UV)
  assert.equal(checkRewriteFactPreservation({ sourceText: "系统优化", candidateText: "系统支撑2万QPS与5亿UV" }).ok, false);
  assert.equal(checkRewriteFactPreservation({ sourceText: "系统支撑 2万QPS", candidateText: "系统稳定承载 20k QPS" }).ok, true);

  // Currency separation: ¥/CNY vs $/USD vs €/EUR vs JP¥/JPY
  assert.equal(checkRewriteFactPreservation({ sourceText: "节约成本 50万元", candidateText: "Saved $500,000" }).ok, false);
  assert.equal(checkRewriteFactPreservation({ sourceText: "节约成本 50万日元", candidateText: "节约成本 50万元" }).ok, false);
  assert.equal(checkRewriteFactPreservation({ sourceText: "节约成本 50万元", candidateText: "节约成本 ¥500,000" }).ok, true);
  assert.equal(checkRewriteFactPreservation({ sourceText: "Saved $500k", candidateText: "Saved €500k" }).ok, false);

  // Semantic design-only detection (NO magic string bypass!)
  assert.equal(isDesignOnlyContribution(["我只负责设计方案，未实现也未上线。"]), true);
  assert.equal(isDesignOnlyContribution(["I only designed the architecture, did not implement it."]), true);
  const source = { targetRef: { kind: "claim_text" as const }, text: "参与调度系统设计。" };
  const reply = parseWritingReply(
    JSON.stringify({
      questions: [],
      proposedText: "实现并上线了调度系统核心模块。",
      rationale: "改为交付表述",
      evidenceQuotes: ["我只负责设计方案，未实现也未上线。"],
    }),
    source,
    "我只负责设计方案，未实现也未上线。",
  );
  assert.equal(reply.proposedText, undefined, "design-only supplement without magic string must still block implementation wording");

  // Multiset block in parseWritingReply
  assert.throws(
    () => parseWritingReply(
      JSON.stringify({
        questions: [],
        proposedText: "将延迟降低30%，同时成本也降低30%。",
        rationale: "强调指标",
        evidenceQuotes: ["将延迟降低30%"],
      }),
      { targetRef: { kind: "claim_text" }, text: "将延迟降低30%" },
      "确认延迟降低30%",
    ),
    WritingReplyError,
  );

  // English & Chinese metric extraction
  assert.deepEqual(extractMetricFromText("Reduced latency by 40 percent"), { value: 40, unit: "percent", confirmed: false });
  assert.deepEqual(extractMetricFromText("Served 500 users across 120 devices"), { value: 500, unit: "users", confirmed: false });
  assert.deepEqual(extractMetricFromText("将接口延迟降低三成"), { value: 30, unit: "%", confirmed: false });
  assert.equal(extractMetricFromText("Migrated to Node 24 and React 19"), undefined);
});

test("D-7: resume-parser extracts English metrics from claim.text.en with confirmed: false", async (t) => {
  const fact = {
    schemaVersion: 1,
    updatedAt: "2026-11-27T00:00:00.000Z",
    profile: { displayName: { zh: "李明" }, links: [], traits: [], targetRoles: [], constraints: [] },
    experiences: [{
      id: "exp-1",
      type: "work",
      org: { zh: "Acme" },
      title: { zh: "Engineer" },
      start: "2023-01",
      end: "2024-06",
      techStack: [],
      claims: [{
        id: "c-en-1",
        kind: "action",
        text: { zh: "优化后端接口性能", en: "Cut latency by 45 percent for 120k users" },
        tags: [],
      }],
    }],
  };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(fact) } }] }),
  );
  const parsed = await parseResumeWithAi(
    { provider: "custom", baseUrl: "https://model.invalid/v1", apiKey: "k", model: "m", temperature: 0.1 },
    "Acme Engineer",
  );
  assert.equal(parsed.experiences[0]!.claims[0]!.kind, "metric");
  assert.equal(parsed.experiences[0]!.claims[0]!.metric?.confirmed, false);
  assert.equal(parsed.experiences[0]!.claims[0]!.metric?.value, 45);
});

// ── D-3: English view empty en targets en, never overwrites zh ───────────────
test("D-3: resume-agent-context in English view creates/updates en without overwriting zh", () => {
  const doc = createInitialDocument();
  doc.factBase.profile.headline = { zh: "后端架构师（中文原文）" };
  doc.factBase.experiences[0]!.claims[0]!.text = { zh: "负责核心支付路由开发" };
  const enView = { ...createDefaultResumeView(doc.factBase), id: "view-en", locale: "en" as const };
  doc.resumeViews = [enView];
  doc.activeResumeId = enView.id;

  const ctx = createResumeAgentContext(doc.factBase, enView);
  assert.equal(ctx.profile.headline?.targetRef.locale, "en");
  assert.equal(ctx.experiences[0]!.claims[0]!.targetRef.locale, "en");

  const headlineRes = applyResumeProposal(doc, {
    targetRef: ctx.profile.headline!.targetRef,
    originalText: ctx.profile.headline!.text,
    proposedText: "Backend Architect (English)",
  });
  assert.equal(headlineRes.ok, true);
  if (headlineRes.ok) {
    const iso = headlineRes.document.resumeViews[0]!.isolatedFactBase!;
    assert.equal(iso.profile.headline?.zh, "后端架构师（中文原文）", "Chinese headline must NOT be overwritten");
    assert.equal(iso.profile.headline?.en, "Backend Architect (English)");
  }

  const claimRes = applyResumeProposal(doc, {
    targetRef: ctx.experiences[0]!.claims[0]!.targetRef,
    originalText: ctx.experiences[0]!.claims[0]!.text,
    proposedText: "Built core payment routing service",
  });
  assert.equal(claimRes.ok, true);
  if (claimRes.ok) {
    const iso = claimRes.document.resumeViews[0]!.isolatedFactBase!;
    assert.equal(iso.experiences[0]!.claims[0]!.text.zh, "负责核心支付路由开发", "Chinese claim must NOT be overwritten");
    assert.equal(iso.experiences[0]!.claims[0]!.text.en, "Built core payment routing service");
  }
});

// ── D-4: Inline writing actions ──────────────────────────────────────────────
test("D-4: inline-writing-actions never escalates 参与 to 独立实现 or creates double verbs", () => {
  const part = applyInlineWritingAction("参与核心网关改造", 0, 8, "sharpen_verb", "zh");
  assert.equal(part.nextText.includes("独立实现"), false, "参与 must NEVER become 独立实现");
  assert.equal(part.nextText.includes("主导"), false);

  const alreadyStrongZh = applyInlineWritingAction("重构订单调度状态机", 0, 9, "sharpen_verb", "zh");
  assert.equal(alreadyStrongZh.changed, false, "already-strong Chinese bullet must be a no-op");
  assert.equal(alreadyStrongZh.nextText, "重构订单调度状态机");

  const alreadyStrongEn = applyInlineWritingAction("Designed distributed cache", 0, 26, "sharpen_verb", "en");
  assert.equal(alreadyStrongEn.changed, false, "already-strong English bullet must be a no-op");
  assert.equal(alreadyStrongEn.nextText, "Designed distributed cache");
});

// ── D-5: Resume translation magnitude normalization ──────────────────────────
test("D-5: resume-translation normalizes CN 万/亿 magnitudes and dates cleanly", () => {
  assert.equal(validTranslation("日活 50 万", "500,000 DAU"), true);
  assert.equal(validTranslation("日活 50 万", "500k DAU"), true);
  assert.equal(validTranslation("日活 50 万", "0.5M DAU"), true);
  assert.equal(validTranslation("日活 50 万", "50 million DAU"), false, "50万 must NEVER match 50 million");
  assert.equal(validTranslation("日处理 1 亿次请求", "100M requests per day"), true);
  assert.equal(validTranslation("日处理 1 亿次请求", "1M requests per day"), false);
  assert.equal(validTranslation("2020年9月加入团队", "Joined team in Sep 2020"), true);
  assert.equal(validTranslation("节约成本 50 万元", "Saved $500,000"), false, "CNY must NOT match USD");
  assert.equal(validTranslation("节约成本 50 万元", "Saved ¥500,000"), true);
});

// ── D-10 & D-11: Opportunities salary-bands & ai-job-relevance ───────────────
test("D-10: salary-bands divides 元 by 1000 and rejects JPY ¥ as CNY", () => {
  const baseItem = (raw: string, currency?: string) => ({
    salary: currency ? { raw, originalAnnual: { currency, min: 6_000_000, max: 9_000_000 } } : { raw },
    salaryCandidates: [],
    salarySelection: "selected" as const,
  }) as any;

  const rmbMonthly = parseSalaryToMonthlyK(baseItem("¥5000-8000元/月"));
  assert.equal(rmbMonthly.minK, 5);
  assert.equal(rmbMonthly.maxK, 8);

  assert.equal(isCnySalary(baseItem("¥600万-900万/年", "JPY"), "¥600万-900万/年"), false);
  assert.equal(isCnySalary(baseItem("600万-900万日元/年"), "600万-900万日元/年"), false);
  assert.equal(parseSalaryToMonthlyK(baseItem("JP¥600万-900万/年")).minK, undefined);
});

test("D-11: ai-job-relevance uses token-boundary domain matching and strips cohort prefix before suffixes", () => {
  assert.equal(normalizeCoreJobTitle("2026届校招-Java开发工程师"), "Java开发工程师");
  assert.equal(normalizeCoreJobTitle("2026届校招-高级后端工程师-上海"), "高级后端工程师");

  const mkJob = (title: string, description: string) => ({
    id: "j1",
    title: { value: title },
    description,
  }) as any;

  // JavaScript must map to frontend (NOT java)
  const jsRes = analyzeAiJobRelevance(mkJob("软件工程师", "精通 JavaScript、React 和 TypeScript"), "JavaScript");
  assert.equal(jsRes.isImplicitMatch, true);
  assert.ok(jsRes.extractedTechStack.some((s) => /javascript|react|typescript/i.test(s)));

  // Google / MongoDB / Algorithm must NOT match Go domain
  for (const query of ["Google", "MongoDB", "Algorithm"]) {
    const res = analyzeAiJobRelevance(mkJob("软件工程师", "熟悉 Golang 与 K8s"), query);
    assert.equal(res.isImplicitMatch, false, `${query} must not match Go domain`);
  }
});

// ── D-15: jd-link-parser rethrows extraction errors ──────────────────────────
test("D-15: jd-link-parser rethrows extraction errors instead of turning share blurbs into full JDs", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "抓取超时", failure: { code: "timeout", stage: "page", message: "抓取超时" } }, { status: 504 }),
  );
  try {
    await assert.rejects(
      extractAndParseJobLink(
        "【杭州·架构师】某头部电商科技公司诚聘全栈架构师！40k-60k·16薪，负责核心交易中台建设：https://www.zhipin.com/job_detail/abc.html",
        { signal: new AbortController().signal, mode: "static" },
      ),
      /抓取超时/,
    );
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
  }
});

// ── D-2: AgentProposalListSection edit Fact-Preservation Guard ───────────────
test("D-2: AgentProposalListSection runs Fact-Preservation Guard on Save edit and blocks unverified novel numbers", async (t) => {
  installDom(t);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let savedCount = 0;

  await act(async () => {
    root.render(
      React.createElement(AgentProposalListSection, {
        isDark: false,
        t: (zh: string) => zh,
        loading: false,
        proposals: [{
          id: "p-1",
          jdItem: "优化系统性能",
          evidenceType: "claimed",
          profileEntryId: "c-1",
          suggestion: "优化接口延迟。",
          rationale: "原建议",
        }],
        filteredProposals: [{
          id: "p-1",
          jdItem: "优化系统性能",
          evidenceType: "claimed",
          profileEntryId: "c-1",
          suggestion: "优化接口延迟。",
          rationale: "原建议",
        }],
        decisions: {},
        proposalFilter: "all",
        gapProposals: [],
        showGapsSummary: false,
        onToggleGapsSummary: () => {},
        onAskGap: () => {},
        editingProposalId: "p-1",
        editedText: "优化接口延迟，将 P99 降低 85% 并支撑 10万QPS。",
        onChangeEditedText: () => {},
        onCancelEdit: () => {},
        onSaveEdit: () => { savedCount += 1; },
        onStartEdit: () => {},
        onDecision: () => {},
        activeDiffProposalId: null,
        onSetActiveDiffProposalId: () => {},
        getClaimText: () => "优化订单接口延迟。",
      }),
    );
  });

  const saveBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("保存修改")) as HTMLButtonElement | undefined;
  assert.ok(saveBtn, "Save edit button must exist");
  assert.equal(saveBtn.disabled, true, "Save edit must be disabled when editedText introduces unverified novel numbers");
  assert.ok(container.textContent?.includes("85%"));

  // Click disabled button -> must not save
  await act(async () => { saveBtn.click(); });
  assert.equal(savedCount, 0);

  // Check verification checkbox -> Save edit unlocks
  const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  assert.ok(checkboxes.length > 0);
  await act(async () => { checkboxes[0]!.click(); });
  assert.equal(saveBtn.disabled, false);
  await act(async () => { saveBtn.click(); });
  assert.equal(savedCount, 1);

  await act(async () => { root.unmount(); });
});

// ── S13: ProjectContributionReview uses capturePrivateStorage ────────────────
test("S13: ProjectContributionReview stores private draft under owner-scoped capturePrivateStorage", async (t) => {
  installDom(t);
  activatePrincipal({ id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "Alice" });
  t.after(() => activatePrincipal(undefined));

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      React.createElement(ProjectContributionReview, {
        session: { id: "sess-1", summaryHash: "hash-1", evidence: [], messages: [] } as any,
        lead: { id: "lead-1", title: "Lead 1", hypothesis: "Hyp", question: "Q?", options: ["opt-a"], evidenceIds: [] } as any,
        enabled: true,
        onDiscuss: () => {},
      }),
    );
  });

  const optBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "opt-a");
  assert.ok(optBtn);
  await act(async () => { optBtn.click(); });

  const rawKey = "betterme.contribution.v1:sess-1:lead-1";
  assert.equal(globalThis.localStorage.getItem(rawKey), null, "must NOT write to global unscoped localStorage");
  assert.ok(globalThis.localStorage.getItem(privateKey(rawKey))?.includes("opt-a"), "must write to owner-scoped privateStorage key");

  await act(async () => { root.unmount(); });
});

// ── S14: sources-client & inventory-client identity lease + encoding ─────────
test("S14: sourcesClient checks identity lease & ownerId mismatch; inventoryClient URL-encodes keys", async (t) => {
  activatePrincipal({ id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "Bob" });
  t.after(() => activatePrincipal(undefined));

  // sourcesClient rejects mismatched ownerId in payload
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ownerId: "99999999-9999-4999-8999-999999999999", items: [] }),
  );
  await assert.rejects(() => sourcesClient.listLibrary(), IdentityBoundaryError);
  fetchMock.mock.restore();

  // inventoryClient encodes key with `/` and `?`
  let capturedUrl = "";
  const invMock = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    capturedUrl = String(input);
    return Response.json({ ownerId: "22222222-2222-4222-8222-222222222222", view: null });
  });
  await inventoryClient.get("../other?admin=1");
  assert.ok(capturedUrl.includes("..%2Fother%3Fadmin%3D1"), `expected encoded key in URL, got ${capturedUrl}`);
  invMock.mock.restore();
});

// ── safeHref, AgentActionCardSchema, agent-guide CSS.escape ──────────────────
test("D9: safeHref, safeImageSrc, AgentActionCardSchema, and agent-guide CSS.escape block XSS / selector injection", (t) => {
  assert.equal(safeHref("https://example.com/jobs/1"), "https://example.com/jobs/1");
  assert.equal(safeHref("javascript:alert(1)"), undefined);
  assert.equal(safeHref("data:text/html,<script>alert(1)</script>"), undefined);
  assert.equal(safeHref("mailto:a@b.com"), undefined);
  assert.equal(safeHref("mailto:a@b.com", { allowMailtoTel: true }), "mailto:a@b.com");

  assert.equal(safeImageSrc("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
  assert.equal(safeImageSrc("data:image/svg+xml;base64,PHN2Zz4="), undefined);
  assert.equal(safeImageSrc("javascript:alert(1)"), undefined);

  assert.equal(
    AgentActionCardSchema.safeParse({
      type: "company_card",
      companyName: "Evil",
      summary: "x",
      officialUrl: "javascript:alert(1)",
    }).success,
    false,
  );
  assert.equal(
    AgentActionCardSchema.safeParse({
      type: "badge_3d",
      title: "Badge",
      highlight: "x",
      imageUrl: "javascript:alert(1)",
    }).success,
    false,
  );

  installDom(t);
  // Malicious selector characters must not throw SyntaxError
  assert.equal(executeAgentGuide({ anchor: '"][data-x="' }), false);
});

// ── Package P1s: siwc-local & storage IndexedDbDraftRepository ───────────────
test("Package P1s: siwc-local handles ms earliestRefreshAt & IndexedDbDraftRepository retries closing connections", async () => {
  // 1. IndexedDbDraftRepository reset + closing connection reconnect retry
  let openCalls = 0;
  let txCalls = 0;
  const fakeDb = () => ({
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    onversionchange: null as any,
    onclose: null as any,
    onerror: null as any,
    transaction: () => {
      txCalls += 1;
      if (txCalls === 1) {
        const err = new Error("The database connection is closing.");
        err.name = "InvalidStateError";
        throw err;
      }
      const tx: any = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          get: () => {
            const req: any = { result: "recovered-draft" };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
        }),
      };
      return tx;
    },
  });
  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        openCalls += 1;
        const req: any = { result: fakeDb() };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
  });
  try {
    const repo = new IndexedDbDraftRepository("active", "test-db");
    const loaded = await repo.load();
    assert.equal(loaded, "recovered-draft");
    assert.equal(openCalls, 2, "must reopen after InvalidStateError connection closing");
    repo.reset();
  } finally {
    if (prevIdb) Object.defineProperty(globalThis, "indexedDB", prevIdb);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }

  // 2. siwc-local: earliestRefreshAt ms-vs-sec overflow & non-active profileId error isolation
  const dir = mkdtempSync(join(tmpdir(), "siwc-test-"));
  try {
    const noopEncryption = {
      id: "test-enc",
      isAvailable: () => true,
      encrypt: (p: string) => Buffer.from(p, "utf8"),
      decrypt: (c: Uint8Array) => Buffer.from(c).toString("utf8"),
    };
    const client = createChatGPT({
      appName: "TestApp",
      appId: "test-app",
      redirectPort: 0,
      storageDir: dir,
      credentialEncryption: noopEncryption,
    });
    const initial = await client.getSession();
    assert.equal(initial.status, "disconnected");

    // Seed two connected profiles directly into chatgpt-auth.json (0600) to test ms earliestRefreshAt & non-active error isolation
    const { writeFileSync, chmodSync } = await import("node:fs");
    const now = Date.now();
    const authFile = join(dir, "chatgpt-auth.json");
    writeFileSync(authFile, JSON.stringify({
      version: 2,
      activeProfileId: "p-active",
      pendingRegistrations: [],
      profiles: [
        {
          version: 1,
          id: "p-active",
          label: "Active",
          status: "connected",
          clientId: "cid-1",
          subject: "sub-1",
          scopes: ["chatgpt.tokens.use.direct"],
          savedAt: new Date(now).toISOString(),
          credentials: {
            accessToken: "tok-active",
            refreshToken: "ref-active",
            expiresAt: now + 3_600_000,
          },
        },
        {
          version: 1,
          id: "p-other",
          label: "Other",
          status: "connected",
          clientId: "cid-2",
          subject: "sub-2",
          scopes: ["chatgpt.tokens.use.direct"],
          savedAt: new Date(now).toISOString(),
          credentials: {
            accessToken: "tok-other",
            refreshToken: "ref-other",
            // Expired, with earliestRefreshAt supplied in epoch milliseconds (past)
            expiresAt: now - 5_000,
            earliestRefreshAt: now - 10_000,
          },
        },
      ],
    }));
    chmodSync(authFile, 0o600);

    const refreshCalls: string[] = [];
    const clientWithFetch = createChatGPT({
      appName: "TestApp",
      appId: "test-app",
      redirectPort: 0,
      storageDir: dir,
      credentialEncryption: noopEncryption,
      fetch: async (url) => {
        refreshCalls.push(String(url));
        return new Response(JSON.stringify({ error: "server_error" }), { status: 500 });
      },
    });
    const restored = await clientWithFetch.getSession();
    assert.equal(restored.profileId, "p-active");
    assert.equal(restored.error, undefined);

    // Calling listModels targeting non-active p-other should attempt refresh (proving ms earliestRefreshAt did NOT overflow to year 58000!)
    // and when it fails, must NOT pollute active profile's published session error!
    await assert.rejects(() => clientWithFetch.listModels({ profileId: "p-other" }));
    assert.ok(refreshCalls.length >= 1, "ms earliestRefreshAt in the past must trigger refresh rather than overflowing");
    const afterSession = await clientWithFetch.getSession();
    assert.equal(afterSession.profileId, "p-active");
    assert.equal(afterSession.error, undefined, "non-active profileId error must not pollute active session state");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
