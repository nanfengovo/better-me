import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
// Initialize SWR before installing the synthetic document so focus revalidation
// doesn't subscribe to the Electron visibility events under test.
import "swr";
import type { AgentCompanionCommand, AgentCompanionSnapshot } from "../src/lib/agent-companion-bridge";

registerHooks({ load(url, context, next) { return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context); } });
const dom = new Window({ url: "http://synthetic.invalid" });
const React = await import("react");
const { act } = React;
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
  ResizeObserver: dom.ResizeObserver, MutationObserver: dom.MutationObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React, IS_REACT_ACT_ENVIRONMENT: true, fetch: async () => Response.json({ runtimes: [], data: [] }),
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createRoot } = await import("react-dom/client");
const { AgentPetLauncher } = await import("../src/components/AgentPetLauncher");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
let root: ReturnType<typeof createRoot>;
function fixture() {
  const container = document.createElement("div");
  const slot = document.createElement("span");
  document.body.append(container, slot);
  root = createRoot(container);
  return slot;
}
afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(dom, "desktopApi");
  Reflect.deleteProperty(document, "hidden");
  document.body.replaceChildren();
  localStorage.clear();
});
after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("Atlas replaces the whole floating launcher with a single Agent shortcut and keeps the collection notice reachable", async () => {
  const slot = fixture();
  let opens = 0, revealed = "";
  const saved = JSON.stringify({ x: .31, y: .48, zoom: 1.4 });
  localStorage.setItem("betterme.pet.placement.v1", saved);
  const render = (docked: boolean) => act(async () => root.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", agentCompanionSurface: "window", agentPetDisplay: "codex" }}>
      <AgentPetLauncher followAgentAvailable atlasSlot={docked ? slot : undefined} running={1} open={false} controlsId="panel" onOpen={() => opens++}
        phoneNotice={{ sessionId: "fixture", label: "采集中", tone: "running", reveal: id => { revealed = id; } }} />
    </UiPreferencesProvider>,
  ));
  await render(false);
  assert.ok(document.querySelector(".agent-pet-dock[data-pet-telemetry]"));
  const x = () => document.querySelector<HTMLElement>(".agent-pet-dock")?.style.getPropertyValue("--pet-float-x");
  const originalX = x();
  assert.ok(originalX);
  await render(true);
  assert.equal(document.querySelectorAll(".agent-pet-dock").length, 0);
  const launch = slot.querySelector<HTMLButtonElement>("button[aria-controls=panel]");
  assert.ok(launch?.querySelector("[data-character=codex]"));
  await act(async () => launch!.click());
  assert.equal(opens, 1);
  await act(async () => slot.querySelector<HTMLButtonElement>("[aria-label*=采集中]")?.click());
  assert.equal(revealed, "fixture");
  await act(async () => {
    launch!.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }) as unknown as KeyboardEvent);
  });
  assert.ok(document.querySelector(".agent-pet-wardrobe"));
  await act(async () => {
    document.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as KeyboardEvent);
  });
  assert.equal(document.querySelectorAll(".agent-pet-dock").length, 0);
  await render(false);
  assert.equal(slot.childElementCount, 0);
  assert.equal(document.querySelectorAll(".agent-pet-dock[data-pet-telemetry]").length, 1);
  assert.equal(x(), originalX);
  assert.equal(localStorage.getItem("betterme.pet.placement.v1"), saved);
});

test("docking sends a transient native flag and preserves the user's desktop selection", async () => {
  const slot = fixture();
  const snapshots: (AgentCompanionSnapshot | null)[] = [];
  let command: (value: AgentCompanionCommand) => void;
  Object.assign(dom, { desktopApi: {
    onAgentCompanionCommand: (callback: typeof command) => { command = callback; },
    platform: "darwin", syncAgentCompanion: async (value: AgentCompanionSnapshot | null) => {
      snapshots.push(value);
      return value?.surface === "desktop" && !value.toolbarDocked;
    },
  } });
  const render = (docked: boolean) => act(async () => root.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", agentCompanionSurface: "desktop", agentPetDisplay: "codex" }}>
      <AgentPetLauncher followAgentAvailable atlasSlot={docked ? slot : undefined} running={0} open={false} controlsId="panel" onOpen={() => {}} />
    </UiPreferencesProvider>,
  ));
  await render(false);
  await render(true);
  assert.equal(snapshots.at(-1)?.toolbarDocked, true);
  assert.equal(slot.querySelectorAll("[aria-controls=panel]").length, 1);
  const minimize = (hidden: boolean) => act(async () => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    dom.document.dispatchEvent(new dom.Event("visibilitychange"));
  });
  await minimize(true);
  assert.ok(!snapshots.at(-1)?.toolbarDocked, "the native companion is available when the main app is minimized");
  await minimize(false);
  assert.ok(snapshots.at(-1)?.toolbarDocked);
  await act(async () => command({ type: "set-surface", surface: "desktop" }));
  assert.ok(!snapshots.at(-1)?.toolbarDocked, "respect an explicit native Show Agent request");
  assert.equal(slot.childElementCount, 0);
  await render(false);
  await render(true);
  assert.ok(snapshots.at(-1)?.toolbarDocked, "the explicit request only applies to this Atlas visit");
  await render(false);
  assert.equal(slot.childElementCount, 0);
  assert.ok(!snapshots.at(-1)?.toolbarDocked);
  assert.ok(snapshots.every(value => value?.surface === "desktop"));
  assert.equal(document.querySelector(".agent-pet-dock:not([hidden])"), null);
});

test("a retained Atlas slot is only active on the visible map page", async () => {
  const { AgentPetAtlasSlot } = await import("../src/components/AgentPetAtlasSlot");
  const { AgentSidebarProvider } = await import("../src/components/AgentSidebar");
  const { BetterMeAgentProvider } = await import("../src/lib/betterme-agent/react");
  const { createMemoryAgentRepository } = await import("../src/lib/betterme-agent/storage");
  const repository = createMemoryAgentRepository();
  fixture();
  const render = (desktopPage: "atlas" | "resume", mainWindowHidden = false, narrow = false) => act(async () => root.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", agentCompanionSurface: "window" }}>
      <BetterMeAgentProvider repository={repository} workspaceKey="synthetic-atlas">
        <AgentSidebarProvider desktopPage={desktopPage} mainWindowHidden={mainWindowHidden}>
          <div hidden={desktopPage !== "atlas" || mainWindowHidden}><AgentPetAtlasSlot key={String(narrow)} /></div>
        </AgentSidebarProvider>
      </BetterMeAgentProvider>
    </UiPreferencesProvider>,
  ));
  const buttons = () => document.querySelectorAll(".atlas-agent-slot button").length;
  await render("atlas");
  assert.equal(buttons(), 1);
  await render("atlas", false, true);
  assert.equal(buttons(), 1);
  await render("atlas", true);
  assert.equal(buttons(), 0);
  assert.equal(document.querySelectorAll(".agent-pet-dock:not([hidden])").length, 1);
  await render("atlas");
  assert.equal(buttons(), 1);
  await render("resume");
  assert.equal(buttons(), 0);
  assert.equal(document.querySelectorAll(".agent-pet-dock:not([hidden])").length, 1);
});

test("the hidden preference leaves the toolbar slot empty", async () => {
  const slot = fixture();
  await act(async () => root.render(
    <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light", agentCompanionSurface: "hidden" }}>
      <AgentPetLauncher followAgentAvailable atlasSlot={slot} running={1} open={false} controlsId="panel" onOpen={() => {}} />
    </UiPreferencesProvider>,
  ));
  assert.equal(slot.childElementCount, 0);
  assert.equal(document.querySelector(".agent-pet-dock:not([hidden])"), null);
});
