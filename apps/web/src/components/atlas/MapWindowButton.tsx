import { Maximize2, Minimize2 } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

// A hidden pane, an external dialog or a request to read jobs ends only
// the expanded view. Keep the map mounted and its subscriptions untouched.
export const MapWindowSession = createContext<string | null>(null);

export function MapWindowButton() {
  const session = useContext(MapWindowSession);
  if (session === null || typeof HTMLElement === "undefined" || typeof HTMLElement.prototype.showPopover !== "function") return null;
  return <WindowToggle key={session} />;
}

// Promote the existing viewport to the browser's top layer. Reparenting it
// into a portal would recreate MapLibre, the street renderer and the camera.
function WindowToggle() {
  const returnFocus = useRef<(() => void) | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (!expanded) {
      returnFocus.current?.();
      returnFocus.current = null;
      return;
    }
    const trigger = button.current;
    const panel = trigger?.closest<HTMLElement>(".atlas-map-viewport");
    if (!trigger || !panel?.isConnected) { setExpanded(false); return; }
    const menu = panel.querySelector<HTMLDetailsElement>(".atlas-scene-options");
    if (menu) menu.open = false;
    panel.popover = "manual";
    try { panel.showPopover(); } catch {
      panel.removeAttribute("popover");
      setExpanded(false);
      return;
    }
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "全窗口地图");
    const paused: HTMLElement[] = [];
    for (let node: HTMLElement = panel; node.parentElement && node.parentElement !== document.body; node = node.parentElement) {
      for (const peer of node.parentElement.children) {
        if (peer === node || !(peer instanceof HTMLElement) || peer.inert || peer.matches("dialog")) continue;
        peer.inert = true;
        paused.push(peer);
      }
    }
    const focusView = () => (panel.querySelector<HTMLCanvasElement>(".atlas-street-scene canvas") ?? trigger).focus({ preventScroll: true });
    returnFocus.current = focusView;
    focusView();
    function keyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        panel?.querySelector("dialog[open], .atlas-street-scene")) return;
      event.preventDefault();
      if (menu?.open) {
        menu.open = false;
        menu.querySelector("summary")?.focus();
        return;
      }
      setExpanded(false);
    }
    const onToggle = () => { if (!panel.matches(":popover-open")) setExpanded(false); };
    panel.addEventListener("toggle", onToggle);
    window.addEventListener("keydown", keyDown);
    return () => {
      panel.removeEventListener("toggle", onToggle);
      window.removeEventListener("keydown", keyDown);
      if (panel.isConnected && panel.matches(":popover-open")) panel.hidePopover();
      for (const key of ["popover", "role", "aria-label", "aria-modal"]) panel.removeAttribute(key);
      for (const peer of paused) peer.inert = false;
    };
  }, [expanded]);

  const label = expanded ? "还原地图窗口" : "地图铺满窗口";
  const Icon = expanded ? Minimize2 : Maximize2;
  return <button ref={button} type="button" className="atlas-window-button" aria-label={label} title={label}
    aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>
    <Icon aria-hidden size={16} /><span>{expanded ? "还原窗口" : "铺满窗口"}</span>
  </button>;
}
