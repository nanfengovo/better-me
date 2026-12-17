import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AtlasHarvestProgress } from "../src/components/atlas/AtlasHarvestProgress";
import { AtlasBackgroundEnrichmentStatus } from "../src/components/atlas/AtlasBackgroundEnrichmentStatus";

Object.assign(globalThis, { React });

test("a settled run with missing import receipts shows the unconfirmed count instead of a success state", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "平台读取已结束",
      stats: { committedCards: 2, failedCards: 1 } },
    busy: false, discoveredCards: 3,
  }));
  const headline = markup.slice(0, markup.indexOf("</header>"));
  assert.match(headline, /data-state="attention"/);
  assert.match(headline, /发现<\/dt><dd>3/);
  assert.match(headline, /已确认入库<\/dt><dd>2/);
  assert.match(headline, /入库待核对<\/dt><dd>1/);
});

test("a completed receipt with partial source coverage keeps the next step visible", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "平台读取已结束",
      stats: { committedCards: 2, partialPlatforms: 1 } },
    busy: false, discoveredCards: 2,
  }));
  assert.match(markup.slice(0, markup.indexOf("<details")), /仅覆盖部分来源/);
  assert.match(markup, /<summary>[^<]*(?:<svg[\s\S]*?<\/svg>)?<span>查看来源状态<\/span>/);
});

test("the visible failure summary stays compact and keeps optional advice inside the disclosure", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "读取结束", stats: { queryTermError: "超时", committedCards: 0 } },
    busy: false, failed: true, discoveredCards: 0, onResume: () => {},
  }));
  const summary = markup.slice(0, markup.indexOf("<details"));
  assert.match(summary, /检索遇到异常/);
  assert.match(summary, /后台核对并继续/);
  assert.doesNotMatch(summary, /atlas-harvest-advisor/);
  assert.match(markup.slice(markup.indexOf("<details")), /atlas-harvest-advisor/);
});

test("a recovered journal is visible without a current run or fabricated counters", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: null, busy: false, onResume: () => {}, onDiscardRecovery: () => {},
  }));
  assert.match(markup, /可继续上次采集/);
  assert.match(markup, /后台核对并继续/);
  assert.match(markup, /丢弃恢复记录/);
  assert.doesNotMatch(markup, /本轮卡片处理状态|采集处理阶段/);
});

test("address coverage is separate from captured and saved cards, with review only when needed", () => {
  const props = {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "读取结束", stats: { committedCards: 3 } } as const,
    busy: false, discoveredCards: 5, onViewLiveCards: () => {}, onReviewAddresses: () => {},
  };
  const render = (mappableJobs: number) => renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    ...props, addressCoverage: { indexedJobs: 2, mappableJobs },
  }));
  assert.match(render(1), /办公地址.*1 \/ 2 岗可上图.*1 岗待核对/);
  assert.match(render(1), /查看原站卡片/);
  assert.match(render(1), /核对待补办公地址/);
  assert.doesNotMatch(render(2), /核对待补办公地址/);
});

test("a known failure category is visible and its exact diagnostic remains available in details", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "采集已结束", stats: {
      queryTermError: "51JOB：页面加载超时", failedPlatforms: 1,
      committedCards: 1122, pendingCards: 0, failedCards: 15,
    } }, busy: false, failed: true, discoveredCards: 1220,
  }));
  const summary = markup.slice(0, markup.indexOf("<details"));
  assert.match(summary, /检索遇到异常/, "the failure category must remain visible");
  assert.match(markup, /51JOB：页面加载超时/, "the exact reported diagnostic must remain accessible");
  assert.doesNotMatch(summary, /读取失败、登录验证拦截或达到采集预算/, "do not guess a bundle of unrelated causes");
});

test("missing failure diagnostics are admitted explicitly instead of guessed", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "平台读取已结束", stats: { failedPlatforms: 1 } },
    busy: false, failed: true,
  }));
  const summary = markup.slice(0, markup.indexOf("<details"));
  assert.match(summary, /未返回.*原因|原因.*未返回/, "unknown cause needs a truthful and visible fallback");
  assert.doesNotMatch(markup, /本轮有平台读取失败、登录验证拦截或达到采集预算/);
});

test("receipt-confirmed import errors are visible without guessing source failure", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "平台读取结束", stats: { committedCards: 1122, pendingCards: 0, failedCards: 15 } },
    importFailures: [{ platform: "51JOB", cards: 15, error: "岗位服务响应超时" }],
    providers: [], busy: false, failed: true,
  }));
  const summary = markup.slice(0, markup.indexOf("<details"));
  assert.match(summary, /入库回执尚未确认/);
  assert.match(markup, /岗位服务响应超时/);
  assert.match(summary, /1122/);
  const visibleReasons = [...summary.matchAll(/<p class="atlas-harvest-issue-reason">(.*?)<\/p>/g)].map(match => match[1]).join(" ");
  assert.doesNotMatch(visibleReasons, /验证码|登录验证/);
  assert.match(summary, /不会自动重试平台、登录、处理验证码/, "a safety disclaimer is not a diagnosed failure cause");
  assert.doesNotMatch(markup, /<details[^>]+open/);
});

test("one-click background continuation is visible before diagnostics and is never dispatched by rendering", () => {
  let continuations = 0;
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "部分未完成", stats: { committedCards: 0, failedCards: 3 } },
    failed: true, busy: false, onResume: () => { continuations++; },
  }));
  assert.match(markup.slice(0, markup.indexOf("<details")), />后台核对并继续<\/button>/);
  assert.equal((markup.match(/>后台核对并继续<\/button>/g) ?? []).length, 1);
  assert.equal(continuations, 0);
  const busy = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: null, busy: true, onResume: () => { continuations++; },
  }));
  assert.doesNotMatch(busy, />后台核对并继续<\/button>/);
});

test("settled counters and background metrics stay available but do not compete with the cause", () => {
  const markup = renderToStaticMarkup(React.createElement(AtlasHarvestProgress, {
    progress: { stage: "completed", stageIndex: 5, totalStages: 5, message: "读取结束", stats: { committedCards: 1122, pendingCards: 0, totalAdded: 2, totalUpdated: 243 } },
    busy: false, discoveredCards: 1220,
  }));
  assert.doesNotMatch(markup.slice(0, markup.indexOf("<details")), /待处理|新增入库|更新入库/);
  assert.match(markup, /新增入库<\/dt><dd>2/);
  assert.match(markup, /更新入库<\/dt><dd>243/);
  const background = renderToStaticMarkup(React.createElement(AtlasBackgroundEnrichmentStatus, { state: { loading: false, refreshingSnapshot: false,
    status: { revision: 4, pending: 0, running: 0, completed: 1633, failed: 0, workerState: "idle" },
  } }));
  assert.match(background, /^<details/);
  assert.doesNotMatch(background, /<details[^>]+open/);
  assert.doesNotMatch(background.slice(0, background.indexOf("</summary>")), /1633|按地区\/企业任务项/);
  assert.match(background, /1633/);
});
