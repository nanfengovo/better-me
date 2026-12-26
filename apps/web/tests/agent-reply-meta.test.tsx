import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import type { AgentMessageMeta } from "../src/services/agent-client";

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://agent-reply-meta-fixture.invalid" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { AgentReplyMeta, normalizeReplyProvenance } = await import("../src/components/AgentReplyMeta.tsx");

test("a loopback relay does not prove the model runs locally or uses Ollama", () => {
  const meta: AgentMessageMeta = {
    provider: "openai-compatible", providerLabel: "http://127.0.0.1:45678/v1 · relay-model",
    model: "relay-model", source: "agent-host", status: "ready", observedAt: "2026-12-26T00:00:00.000Z",
  };
  const relay = normalizeReplyProvenance(meta);
  assert.equal(relay.providerDisplay, "127.0.0.1:45678");
  assert.equal(relay.modelDisplay, "relay-model");
  assert.equal(relay.tone, "openai");
  const custom = normalizeReplyProvenance({ ...meta, provider: "custom", providerLabel: "http://[::1]:1234" });
  assert.equal(custom.providerDisplay, "[::1]:1234");
  assert.equal(custom.tone, "custom");
  const ollama = normalizeReplyProvenance({ ...meta, provider: "ollama", providerLabel: "http://localhost:11434" });
  assert.equal(ollama.providerDisplay, "Ollama");
  assert.equal(ollama.tone, "ollama");
  assert.equal(normalizeReplyProvenance({ ...meta, providerLabel: "https://api.openai.com.example.invalid" }).providerDisplay, "api.openai.com.example.invalid");
});

test("provider evidence qualifies the selected model without replacing the answer status", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  for (const [modelReport, expected] of [
    ["matched", "供应商报告一致"], ["different", "供应商报告了其他模型名"],
    ["conflicting", "供应商报告不一致"], ["not_reported", "供应商未报告模型"],
    ["invalid", "供应商报告无效"], ["unverified", "仅确认请求模型"],
  ] as const) {
    const meta: AgentMessageMeta = {
      provider: "openai-compatible", providerLabel: "Synthetic", model: "my-model", modelReport,
      source: "agent-host", status: "ready", observedAt: "2026-12-26T00:00:00.000Z",
    };
    await act(async () => {
      root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(AgentReplyMeta, { meta, compact: true })));
    });
    const view = dom.document.querySelector(".agent-reply-meta")!;
    assert.ok(view.textContent?.includes(expected), modelReport);
    assert.ok(view.textContent?.includes("my-model"));
    assert.ok(view.textContent?.includes("回复完成"));
  }
  await act(async () => root.unmount());
});

test("AgentReplyMeta exposes provider, model, source, status and fallback reason in readable text", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const meta: AgentMessageMeta = {
    provider: "ollama",
    providerLabel: "Ollama · 本地",
    model: "gemma4:31b-cloud",
    source: "browser-direct",
    status: "fallback",
    observedAt: "2026-10-27T20:15:00.000Z",
    warning: "Agent Host 不可用，已由浏览器直连模型服务。",
  };
  await act(async () => {
    root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(AgentReplyMeta, { meta })));
  });
  const content = dom.document.getElementById("fixture")?.textContent ?? "";
  assert.match(content, /Ollama · 本地/);
  assert.match(content, /gemma4:31b-cloud/);
  assert.match(content, /浏览器直连/);
  assert.match(content, /已回退/);
  assert.match(content, /Agent Host 不可用/);
  assert.ok(dom.document.querySelector('[aria-label="回复来源与状态"]'));
  await act(async () => root.unmount());
});

test("AgentReplyMeta distinguishes a request for user input from a completed answer", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const at = "2026-12-11T08:00:00.000Z";
  const meta: AgentMessageMeta = {
    provider: "ollama", providerLabel: "Ollama", model: "fixture", source: "agent-host", status: "ready", observedAt: at,
    runTrace: { startedAt: at, replyAt: at, modelCalls: 1,
      activity: [{ stage: "validating", assessment: "needs_input", sequence: 3, at }] },
  };
  await act(async () => {
    root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentReplyMeta, { meta })));
  });
  assert.equal(dom.document.querySelector(".agent-reply-status")?.textContent?.trim(), "等待你的回应");
  await act(async () => root.unmount());
});

test("AgentReplyMeta marks a missing provenance record as unverifiable instead of implying success", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  await act(async () => {
    root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentReplyMeta, {})));
  });
  const content = dom.document.getElementById("fixture")?.textContent ?? "";
  assert.match(content, /未记录 Provider/);
  assert.match(content, /未记录模型/);
  assert.match(content, /失败/);
  assert.match(content, /没有可验证的模型来源/);
  await act(async () => root.unmount());
});

test("AgentReplyMeta visibly marks a length-limited model answer as incomplete", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const meta: AgentMessageMeta = {
    provider: "gemini",
    providerLabel: "Google Gemini",
    model: "gemini-2.5-pro",
    source: "agent-host",
    status: "truncated",
    completeness: "truncated",
    finishReason: "length",
    observedAt: "2026-10-27T20:15:00.000Z",
    warning: "模型输出仍触及长度上限，回复可能不完整；可让 Agent 继续补完。",
  };
  await act(async () => {
    root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "dark" } }, h(AgentReplyMeta, { meta })));
  });
  const content = dom.document.getElementById("fixture")?.textContent ?? "";
  assert.match(content, /Google Gemini/);
  assert.match(content, /gemini-2.5-pro/);
  assert.match(content, /回复不完整/);
  assert.match(content, /可能不完整/);
  await act(async () => root.unmount());
});

test("AgentReplyMeta normalizes raw URL runtime bindings into clean provider + model badges without duplication", async () => {
  dom.document.body.innerHTML = '<main id="fixture"></main>';
  const root = createRoot(dom.document.getElementById("fixture")!);
  const meta: AgentMessageMeta = {
    provider: "custom",
    providerLabel: "https://generativelanguage.googleapis.com · gemini-4-hydrogen",
    model: "https://generativelanguage.googleapis.com · gemini-4-hydrogen",
    source: "agent-host",
    status: "ready",
    observedAt: "2026-12-06T08:40:00.000Z",
  };
  await act(async () => {
    root.render(h(UiPreferencesProvider, { initialPreferences: { locale: "zh", theme: "light" } }, h(AgentReplyMeta, { meta, compact: true })));
  });
  const providerEl = dom.document.querySelector(".agent-reply-provider");
  const modelEl = dom.document.querySelector(".agent-reply-model");
  assert.ok(providerEl);
  assert.ok(modelEl);
  assert.equal(providerEl.textContent?.trim(), "Gemini");
  assert.ok(providerEl.className.includes("tone-gemini"));
  assert.equal(modelEl.textContent?.trim(), "gemini-4-hydrogen");
  assert.doesNotMatch(dom.document.getElementById("fixture")?.textContent ?? "", /https:\/\/generativelanguage/);
  assert.equal(providerEl.getAttribute("title"), "https://generativelanguage.googleapis.com · gemini-4-hydrogen");
  assert.equal(dom.document.querySelector(".agent-reply-status")?.textContent?.trim(), "回复完成");
  await act(async () => root.unmount());
});

test("a partial Host reply must use a warning badge rather than a green completion icon", async()=>{
  dom.document.body.innerHTML='<main id="fixture"></main>';
  const root=createRoot(dom.document.getElementById("fixture")!);
  const meta: AgentMessageMeta={provider:"ollama",providerLabel:"Ollama",model:"fixture",source:"agent-host",status:"ready",completeness:"partial",observedAt:"2026-12-23T10:00:00.000Z"};
  try{
    await act(async()=>root.render(h(UiPreferencesProvider,{initialPreferences:{locale:"zh",theme:"dark"}},h(AgentReplyMeta,{meta}))));
    const badge=dom.document.querySelector(".agent-reply-status")!;
    assert.equal(badge.textContent?.trim(),"部分交付");
    assert.ok(badge.classList.contains("status-partial"));
    assert.ok(!badge.classList.contains("status-ready"));
  }finally{await act(async()=>root.unmount());}
});

test("Host rejection receipt overrides missing completeness metadata; protected prior inputs cannot request a presentation retry",async()=>{
  const {ChatReplyStatus,canRequestPartialReplyRepair}=await import("../src/components/agent-workspace/ChatReplyStatus");
  dom.document.body.innerHTML='<main id="fixture"></main>';const root=createRoot(dom.document.getElementById("fixture")!);
  const request={id:"user",role:"user" as const,content:"Build an interactive example"};
  const response={id:"assistant",role:"assistant" as const,content:"Here is the promised interaction",documentFailure:{kind:"partial" as const,rejected:[0]},
    meta:{provider:"ollama" as const,providerLabel:"Ollama",model:"fixture",source:"agent-host" as const,status:"ready" as const,observedAt:"2026-12-23T10:00:00.000Z"}};
  try{
    await act(async()=>root.render(h(UiPreferencesProvider,{initialPreferences:{locale:"zh",theme:"light"}},h(ChatReplyStatus,{message:response,previous:request,pending:false}))));
    assert.equal(dom.document.querySelector(".agent-reply-status")?.textContent?.trim(),"部分交付");
    assert.ok(canRequestPartialReplyRepair(response,request));
    assert.ok(!canRequestPartialReplyRepair(response,{...request,attachments:[{name:"fixture",mimeType:"image/png",dataUrl:"fake"}]}));
    assert.ok(!canRequestPartialReplyRepair({...response,meta:{...response.meta,localInvestigation:true}},request));
  }finally{await act(async()=>root.unmount());}
});

test("compact provenance keeps routine metadata discoverable without hiding critical receipt states",async()=>{
  dom.document.body.innerHTML='<main id="fixture"></main>';
  const root=createRoot(dom.document.getElementById("fixture")!);
  const at="2026-12-24T10:00:00.000Z";
  const meta:AgentMessageMeta={provider:"ollama",providerLabel:"Ollama",model:"fixture",source:"agent-host",status:"ready",observedAt:at,effort:"high",durationMs:1234};
  const render=(value:AgentMessageMeta)=>act(async()=>root.render(h(UiPreferencesProvider,{initialPreferences:{locale:"zh",theme:"dark"}},h(AgentReplyMeta,{meta:value,compact:true}))));
  try{
    await render(meta);
    const detail=dom.document.querySelector<HTMLDetailsElement>(".agent-reply-details")!;
    assert.equal(detail.open,false);
    assert.ok(detail.querySelector(".agent-reply-source"));
    assert.ok(detail.querySelector(".agent-reply-duration"));
    assert.ok(detail.querySelector(".agent-reply-status.status-ready"));
    assert.ok(dom.document.querySelector(".agent-reply-meta>.agent-reply-model"));
    await act(()=>{detail.open=true;});
    assert.equal(detail.open,true);
    await render({...meta,completeness:"partial",warning:"Fixture incomplete"});
    assert.ok(dom.document.querySelector(".agent-reply-meta>.agent-reply-status.status-partial"));
    assert.equal(dom.document.querySelector(".agent-reply-warning")?.textContent?.trim(),"Fixture incomplete");
    await render({...meta,source:"browser-direct",status:"fallback",warning:"Fixture fallback"});
    assert.ok(dom.document.querySelector(".agent-reply-meta>.agent-reply-source"));
    assert.ok(dom.document.querySelector(".agent-reply-meta>.agent-reply-status.status-fallback"));
  }finally{await act(()=>root.unmount());}
});
