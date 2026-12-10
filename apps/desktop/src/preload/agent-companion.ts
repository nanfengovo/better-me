import { ipcRenderer } from "electron";
import type { CompanionScene } from "../main/agent-companion-contract.js";

const effortLabels = {
  low: { zh: "低", en: "Low" },
  medium: { zh: "中", en: "Medium" },
  high: { zh: "高", en: "High" },
  xhigh: { zh: "超高", en: "Extra High" },
};

window.addEventListener("DOMContentLoaded", () => {
  const button = document.getElementById("agent") as HTMLButtonElement;
  const art = document.getElementById("art")!;
  const initials = document.getElementById("initials")!;
  const caption = document.getElementById("caption")!;
  const name = document.getElementById("name")!;
  const model = document.getElementById("model")!;
  const phase = document.getElementById("phase")!;
  const details = document.getElementById("details")!;
  const effort = document.getElementById("effort")!;
  let generation = 0;
  let artKey = "";
  let artFamily = "";
  let drag: { id: number; x: number; y: number; moved: boolean } | undefined;
  let moveFrame = 0;
  let suppressClick = false;

  function image(url: string) {
    const node = new Image();
    node.alt = "";
    node.draggable = false;
    node.decoding = "async";
    node.src = url;
    return node.decode().then(() => node);
  }

  async function firstArtwork(...urls: Array<string | undefined>) {
    for (const url of urls) {
      if (!url) continue;
      const frame = await image(url).catch(() => null);
      if (frame) return frame;
    }
    return null;
  }

  async function showArtwork(scene: CompanionScene) {
    const key = [scene.artwork, scene.detailArtwork, scene.effortArtwork, scene.detailEffortArtwork, ...scene.layers ?? []].join("|");
    if (artKey === key) return;
    artKey = key;
    const current = ++generation;
    const oldFrames = Array.from(art.querySelectorAll("img"));
    const base = scene.artwork ?? "";
    const family = base.includes("/agent-characters/local/agent-speed/") ? base.slice(0, base.lastIndexOf("/")) : base;
    if (artFamily !== family) {
      oldFrames.forEach(frame => frame.remove());
      initials.hidden = false;
      artFamily = family;
    }
    const effortFrame = await firstArtwork(scene.detailEffortArtwork, scene.effortArtwork);
    if (current !== generation) return;
    const frame = effortFrame ?? await firstArtwork(scene.detailArtwork, scene.artwork);
    if (current !== generation || !frame) return;
    frame.dataset.frame = "";
    frame.style.opacity = scene.motion ? "0" : "1";
    art.append(frame);
    initials.hidden = true;
    requestAnimationFrame(() => { frame.style.opacity = "1"; });
    setTimeout(() => oldFrames.forEach(node => node.remove()), scene.motion ? 170 : 0);

    if (effortFrame || !scene.layers) return;
    const layers = await Promise.all(scene.layers.map(image)).catch(() => []);
    if (current !== generation || layers.length !== 2) return;
    layers[0]!.dataset.back = "";
    art.append(...layers);
    frame.remove();
  }

  function showScene(scene: CompanionScene) {
    document.documentElement.lang = scene.locale === "zh" ? "zh-CN" : "en";
    document.documentElement.toggleAttribute("data-still", !scene.motion);
    const text = scene.phase === "running" ? (scene.locale === "zh" ? "执行中" : "Running") :
      scene.phase === "attention" ? (scene.locale === "zh" ? "待关注" : "Needs attention") : "";
    const effortText = scene.effort ? effortLabels[scene.effort][scene.locale] : "";
    button.title = [scene.name, scene.model, text, effortText].filter(Boolean).join(" · ");
    button.setAttribute("aria-label", (scene.locale === "zh" ? "打开 Agent · " : "Open Agent · ") + button.title);
    caption.dataset.phase = scene.phase ?? "idle";
    caption.hidden = !scene.showName;
    name.textContent = scene.name;
    model.textContent = scene.model ?? "";
    model.hidden = !scene.model;
    effort.textContent = effortText;
    effort.hidden = !effortText;
    details.hidden = model.hidden && effort.hidden;
    phase.textContent = text;
    phase.hidden = !text;
    initials.textContent = scene.name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
    void showArtwork(scene);
  }

  function updateHit(x: number, y: number) {
    const box = art.getBoundingClientRect();
    const captionBox = caption.getBoundingClientRect();
    // The outer corners remain transparent and usable by the window behind us.
    const fraction = (y - box.top) / box.height;
    const inset = box.width * (fraction < 0.20 ? 0.20 : 0.07);
    const inArt = fraction >= 0 && fraction <= 1 && x >= box.left + inset && x <= box.right - inset;
    const inCaption = !caption.hidden && x >= captionBox.left && x <= captionBox.right && y >= captionBox.top && y <= captionBox.bottom;
    ipcRenderer.send("companion:hit", inArt || inCaption);
  }

  button.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    suppressClick = false;
    drag = { id: event.pointerId, x: event.screenX, y: event.screenY, moved: false };
    button.setPointerCapture(event.pointerId);
    ipcRenderer.send("companion:grab");
  });
  window.addEventListener("pointermove", event => {
    if (!drag) { updateHit(event.clientX, event.clientY); return; }
    if (!drag.moved && Math.hypot(event.screenX - drag.x, event.screenY - drag.y) >= 5) {
      drag.moved = true;
      suppressClick = true;
    }
    if (drag.moved && !moveFrame) moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      if (drag?.moved) ipcRenderer.send("companion:move");
    });
  });
  function finish(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    if (moveFrame) cancelAnimationFrame(moveFrame);
    moveFrame = 0;
    ipcRenderer.send("companion:drop", drag.moved);
    drag = undefined;
  }
  button.addEventListener("pointerup", finish);
  button.addEventListener("pointercancel", finish);
  button.addEventListener("lostpointercapture", finish);
  button.addEventListener("click", event => {
    if (!suppressClick || event.detail === 0) ipcRenderer.send("companion:open");
    suppressClick = false;
  });
  window.addEventListener("contextmenu", event => {
    event.preventDefault();
    ipcRenderer.send("companion:menu");
  });
  button.addEventListener("wheel", event => {
    if (drag || !event.deltaY) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    const delta = Math.max(-160, Math.min(160, event.deltaY * units));
    ipcRenderer.send("companion:zoom", Math.exp(-delta * (event.ctrlKey ? .008 : .002)));
  }, { passive: false });
  window.addEventListener("mouseout", event => {
    if (!drag && !event.relatedTarget) ipcRenderer.send("companion:hit", false);
  });
  ipcRenderer.on("companion:scene", (_event, scene: CompanionScene) => showScene(scene));
  ipcRenderer.send("companion:ready");
});
