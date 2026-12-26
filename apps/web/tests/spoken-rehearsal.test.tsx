import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { Window } from "happy-dom";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});
const dom = new Window({ url: "https://practice.invalid/" });
const React = await import("react");
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement, Element: dom.Element,
  Node: dom.Node, Event: dom.Event, React, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

const { act, createElement: h } = React;
const { createRoot } = await import("react-dom/client");
const { SpokenRehearsal } = await import("../src/components/SpokenRehearsal");

function mockProperty(obj: object, name: string, value: unknown) {
  Object.defineProperty(obj, name, { value, configurable: true });
}

async function mount(t: TestContext) {
  const spoken: SpeechSynthesisUtterance[] = [];
  const voices = [
    { lang: "en-US", localService: false, default: true },
    { lang: "en-GB", localService: true },
    { lang: "fr-FR", localService: true },
  ];
  const records: number[] = [];
  const players: Player[] = [];
  const revoked: string[] = [];
  const recorders: Recorder[] = [];
  const track = { stop: t.mock.fn(), onended: null as (() => void) | null };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  const media = { getUserMedia: t.mock.fn(async (_options: MediaStreamConstraints) => stream) };
  class Recorder {
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    onerror?: () => void;
    start() { this.state = "recording"; recorders.push(this); }
    stop() { this.state = "inactive"; }
    deliver(audio = "synthetic") { this.ondataavailable?.({ data: new Blob([audio]) }); this.onstop?.(); }
  }
  class Player {
    pause = t.mock.fn();
    play = t.mock.fn(async () => {});
    onended?: () => void;
    onerror?: () => void;
    constructor(readonly src: string) { players.push(this); }
  }
  const engine = {
    getVoices: () => voices, cancel: t.mock.fn(),
    speak: (u: SpeechSynthesisUtterance) => { spoken.push(u); u.onstart?.call(u, {} as SpeechSynthesisEvent); },
  };
  const desktop = { armInventoryMicrophone: t.mock.fn(async () => true), disarmInventoryMicrophone: t.mock.fn() };
  mockProperty(dom, "speechSynthesis", engine);
  mockProperty(dom, "SpeechSynthesisUtterance", class { constructor(readonly text: string) {} });
  mockProperty(dom, "isSecureContext", true);
  mockProperty(dom, "__BETTER_ME_DESKTOP__", false);
  mockProperty(dom, "desktopApi", desktop);
  mockProperty(dom.navigator, "mediaDevices", media);
  mockProperty(dom, "MediaRecorder", Recorder);
  mockProperty(dom, "Audio", Player);
  let urls = 0;
  mockProperty(dom.URL, "createObjectURL", () => "blob:test-" + ++urls);
  mockProperty(dom.URL, "revokeObjectURL", (url: string) => revoked.push(url));
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const main = dom.document.createElement("main");
  dom.document.body.appendChild(main);
  const root = createRoot(main as unknown as HTMLElement);
  const show = async (text = "I build tools. I test them.", lang = "en-US") => act(async () => {
    root.render(h(SpokenRehearsal, { text, lang, onRecorded: (seconds: number) => records.push(seconds) }));
  });
  const button = (label: string) => [...main.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent).includes(label));
  const click = async (label: string) => act(async () => {
    const target = button(label);
    assert.ok(target && !target.disabled, "Active " + label + " button in " + main.textContent);
    target.click();
  });
  await show();
  t.after(async () => { await act(async () => { root.unmount(); }); main.remove(); });
  return { main, show, click, button, spoken, voices, engine, media, desktop, stream, track, records, recorders, players, revoked,
    advance: (ms: number) => { now += ms; }, close: () => act(async () => { root.render(null); }) };
}

test("demo is opt-in, honors speed and language, never falls back to remote TTS and invalidates stale callbacks", async t => {
  const f = await mount(t);
  assert.equal(f.spoken.length, 0);
  assert.equal(f.media.getUserMedia.mock.callCount(), 0);
  const speed = f.main.querySelector("select")!;
  await act(async () => { speed.value = "0.8"; speed.dispatchEvent(new dom.Event("change", { bubbles: true })); });
  await f.click("听示范");
  assert.equal(f.spoken[0]!.rate, 0.8);
  assert.equal(f.spoken[0]!.lang, "en-GB");
  assert.equal(f.spoken[0]!.voice?.localService, true);
  await f.click("停止示范");
  f.spoken[0]!.onend?.call(f.spoken[0]!, {} as SpeechSynthesisEvent);
  assert.equal(f.spoken.length, 1);
  await f.show("Bonjour.", "fr-FR");
  await f.click("听示范");
  assert.equal(f.spoken[1]!.lang, "fr-FR");
  await f.show();
  f.voices.splice(1);
  await f.click("听示范");
  assert.equal(f.spoken.length, 2);
  assert.match(f.main.textContent, /音色/);
  assert.equal(f.media.getUserMedia.mock.callCount(), 0);
});

test("explicit desktop permit, microphone only, timer, replay, retake, removal and cleanup", async t => {
  const f = await mount(t);
  mockProperty(dom, "__BETTER_ME_DESKTOP__", true);
  await f.click("听示范");
  await f.click("开始录音");
  assert.equal(f.engine.cancel.mock.callCount(), 1);
  assert.equal(f.desktop.armInventoryMicrophone.mock.callCount(), 1);
  assert.equal(f.media.getUserMedia.mock.calls[0]!.arguments[0]!.video, false);
  assert.ok(f.media.getUserMedia.mock.calls[0]!.arguments[0]!.audio);
  f.advance(14_000);
  await f.click("结束录音");
  assert.equal(f.track.stop.mock.callCount(), 1, "microphone stops before late data delivery");
  assert.ok(f.desktop.disarmInventoryMicrophone.mock.callCount() >= 1);
  assert.deepEqual(f.records, []);
  await act(async () => { f.recorders[0]!.deliver(); });
  assert.deepEqual(f.records, [14]);
  assert.match(f.main.textContent, /00:14/);
  assert.equal(f.players.length, 0);
  await f.click("回听");
  assert.equal(f.players[0]!.src, "blob:test-1");
  assert.equal(f.players[0]!.play.mock.callCount(), 1);
  await f.click("重录");
  assert.equal(f.players[0]!.pause.mock.callCount(), 1);
  f.advance(5_000);
  await f.click("结束录音");
  await act(async () => { f.recorders[1]!.deliver(); });
  assert.deepEqual(f.records, [14, 5]);
  assert.deepEqual(f.revoked, ["blob:test-1"]);
  await f.click("删除录音");
  assert.deepEqual(f.revoked, ["blob:test-1", "blob:test-2"]);
  assert.equal(f.button("回听"), undefined);
});

test("permission denial, cancellation and late getUserMedia cannot start or leak capture", async t => {
  const f = await mount(t);
  mockProperty(dom, "__BETTER_ME_DESKTOP__", true);
  f.desktop.armInventoryMicrophone.mock.mockImplementationOnce(async () => false);
  await f.click("开始录音");
  assert.equal(f.media.getUserMedia.mock.callCount(), 0);
  assert.match(f.main.textContent, /麦克风/);
  const latePermit = Promise.withResolvers<boolean>();
  f.desktop.armInventoryMicrophone.mock.mockImplementationOnce(() => latePermit.promise);
  await f.click("开始录音");
  await f.click("取消");
  await act(async () => { latePermit.resolve(true); });
  assert.equal(f.media.getUserMedia.mock.callCount(), 0);
  const lateMic = Promise.withResolvers<typeof f.stream>();
  f.media.getUserMedia.mock.mockImplementationOnce(() => lateMic.promise);
  await f.click("开始录音");
  await f.show("Next question");
  await act(async () => { lateMic.resolve(f.stream); });
  assert.equal(f.track.stop.mock.callCount(), 1);
  assert.equal(f.recorders.length, 0);
  assert.deepEqual(f.records, []);
});

test("empty audio, cancellation, disconnection and late stop never report a recording", async t => {
  const f = await mount(t);
  await f.click("开始录音");
  f.advance(4_000);
  await f.click("结束录音");
  await act(async () => { f.recorders[0]!.deliver(""); });
  assert.match(f.main.textContent, /重试|重录/);
  await f.click("开始录音");
  await f.click("取消");
  await f.click("开始录音");
  await act(async () => { f.track.onended?.(); });
  await f.click("开始录音");
  await act(async () => { dom.dispatchEvent(new dom.Event("pagehide")); });
  await f.click("开始录音");
  await f.close();
  assert.equal(f.track.stop.mock.callCount(), 5);
  for (const recorder of f.recorders) recorder.deliver();
  assert.deepEqual(f.records, []);
});

test("recording is time bounded and navigation releases playback and object URL", async t => {
  const f = await mount(t);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  await f.click("开始录音");
  await act(async () => { f.advance(120_000); t.mock.timers.tick(120_000); });
  assert.equal(f.track.stop.mock.callCount(), 1);
  await act(async () => { f.recorders[0]!.deliver(); });
  assert.deepEqual(f.records, [120]);
  await f.click("回听");
  await f.close();
  assert.equal(f.players[0]!.pause.mock.callCount(), 1);
  assert.deepEqual(f.revoked, ["blob:test-1"]);
});

test("unsafe pages and permission timeouts fail closed, and the user can retry", async t => {
  const f = await mount(t);
  mockProperty(dom, "isSecureContext", false);
  await f.click("开始录音");
  assert.equal(f.media.getUserMedia.mock.callCount(), 0);
  assert.match(f.main.textContent, /无法录音/);
  mockProperty(dom, "isSecureContext", true);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const lateMic = Promise.withResolvers<typeof f.stream>();
  f.media.getUserMedia.mock.mockImplementationOnce(() => lateMic.promise);
  await f.click("开始录音");
  await act(async () => { t.mock.timers.tick(15_000); });
  assert.match(f.main.textContent, /麦克风/);
  await act(async () => { lateMic.resolve(f.stream); });
  assert.equal(f.track.stop.mock.callCount(), 1);
  assert.equal(f.recorders.length, 0);
  await f.click("开始录音");
  await act(async () => { f.advance(3000); t.mock.timers.tick(3000); });
  assert.match(f.main.textContent, /00:03/);
  await f.click("结束录音");
  await act(async () => { t.mock.timers.tick(5_000); });
  f.recorders[0]!.deliver();
  assert.deepEqual(f.records, []);
  assert.match(f.main.textContent, /重试/);
});

test("replay and retake errors preserve the last clip and a hidden page ends listening", async t => {
  const f = await mount(t);
  await f.click("开始录音");
  f.advance(3000);
  await f.click("结束录音");
  await act(async () => { f.recorders[0]!.deliver(); });
  await f.click("回听");
  await act(async () => { f.players[0]!.onerror?.(); });
  assert.match(f.main.textContent, /无法回听/);
  await f.click("重录");
  await act(async () => { f.recorders[1]!.onerror?.(); });
  assert.deepEqual(f.revoked, []);
  assert.deepEqual(f.records, [3]);
  await f.click("回听");
  assert.equal(f.players[1]!.src, "blob:test-1");
  mockProperty(dom.document, "visibilityState", "hidden");
  try {
    await act(async () => { dom.document.dispatchEvent(new dom.Event("visibilitychange")); });
    assert.equal(f.players[1]!.pause.mock.callCount(), 1);
    await f.click("重录");
    assert.equal(f.recorders.length, 2);
  } finally { Reflect.deleteProperty(dom.document, "visibilityState"); }
});

test("another mounted question takes exclusive control without accepting the previous take", async t => {
  const a = await mount(t);
  const b = await mount(t);
  await a.click("开始录音");
  assert.equal(b.recorders.length, 1);
  await b.click("听示范");
  assert.equal(b.track.stop.mock.callCount(), 1);
  b.recorders[0]!.deliver();
  assert.deepEqual(a.records, []);
  assert.match(a.main.textContent, /中断/);
  assert.equal(b.spoken.length, 1);
});

const { useAgentSpeech, useSessionAutoSpeech } = await import("../src/components/AgentSpeechControl");

async function mountAutoReader(t: TestContext) {
  function Reader({ ids, thread }: { ids: string[]; thread: string }) {
    const speech = useAgentSpeech("companion:" + thread, true);
    const auto = useSessionAutoSpeech(ids.map(id => ({
      id, role: "assistant", content: id,
      meta: { provider: "ollama", providerLabel: "Ollama", model: "fixture", source: "agent-host",
        status: "ready", completeness: "complete", observedAt: "2026-12-25T00:00:00Z" },
    })), speech, true, "same-workspace");
    return h("button", { "aria-pressed": auto.enabled, onClick: auto.toggle });
  }
  const aside = dom.document.createElement("aside");
  dom.document.body.appendChild(aside);
  const root = createRoot(aside as unknown as HTMLElement);
  const show = async (ids: string[], thread = "first") => act(async () => {
    root.render(h(Reader, { ids, thread }));
  });
  await show([]);
  const button = aside.querySelector("button")!;
  const toggle = async () => act(async () => { button.click(); });
  await toggle();
  t.after(async () => { await act(async () => { root.unmount(); }); aside.remove(); });
  return { show, button, toggle };
}

test("incoming replies never auto-read over a take or replay later, including permission and finalization", async t => {
  const f = await mount(t);
  const auto = await mountAutoReader(t);
  const pending = Promise.withResolvers<typeof f.stream>();
  f.media.getUserMedia.mock.mockImplementationOnce(() => pending.promise);
  await f.click("开始录音");
  await auto.show(["opening"]);
  assert.equal(f.spoken.length, 0);
  await act(async () => { pending.resolve(f.stream); });
  await auto.show(["opening", "recording"]);
  assert.equal(f.track.stop.mock.callCount(), 0);
  assert.equal(f.spoken.length, 0);
  f.advance(5_000);
  await f.click("结束录音");
  await auto.show(["opening", "recording", "finishing"]);
  await act(async () => { f.recorders[0]!.deliver(); });
  await auto.show(["opening", "recording", "finishing"]);
  assert.deepEqual(f.records, [5]);
  assert.equal(f.spoken.length, 0);
  await auto.show(["opening", "recording", "finishing", "fresh"]);
  assert.deepEqual(f.spoken.map(u => u.text), ["fresh"]);
  await f.click("重录");
  await auto.show(["cancelling"]);
  await f.click("取消录音");
  await auto.show(["cancelling", "later"]);
  assert.deepEqual(f.spoken.map(u => u.text), ["fresh", "later"]);
});

test("a scope change revokes auto-read before the new thread's history can play in the same workspace", async t => {
  const f = await mount(t);
  const auto = await mountAutoReader(t);
  await auto.show(["First. Second."]);
  assert.deepEqual(f.spoken.map(u => u.text), ["First."]);
  await auto.show(["Old reply from another thread."], "second");
  assert.equal(auto.button.getAttribute("aria-pressed"), "false");
  assert.equal(f.engine.cancel.mock.callCount(), 1);
  f.spoken[0]!.onend?.call(f.spoken[0]!, {} as SpeechSynthesisEvent);
  await auto.toggle();
  assert.deepEqual(f.spoken.map(u => u.text), ["First."]);
  await auto.show(["Old reply from another thread.", "Fresh."], "second");
  assert.deepEqual(f.spoken.map(u => u.text), ["First.", "Fresh."]);
});
