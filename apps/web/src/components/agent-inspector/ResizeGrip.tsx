import { useLayoutEffect, useRef } from "react";
import { privateKey } from "../../lib/private-storage";
import type { UiTranslator } from "../../lib/ui-preferences";

type Grip = "panel" | "detail" | "names";
type Dimension = "panel" | "detail-width" | "detail-height" | "names";

export function ResizeGrip({ kind, controls, label, t, onCustomize }: {
  kind: Grip; controls: string; label: string; t: UiTranslator; onCustomize?: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const preference = privateKey("betterme:inspector-size:v1");
  useLayoutEffect(() => {
    const handle = ref.current!;
    const sheet = handle.closest<HTMLElement>(".agent-inspector, .bm-runs-index")!;
    const region = kind === "panel" ? sheet : kind === "detail" ? handle.parentElement! : handle.closest<HTMLElement>(".ai-trace")!;
    const pane = kind === "panel" ? sheet : kind === "detail" ? region.querySelector<HTMLElement>(".ai-node-pane")! : handle.parentElement!;
    const container = kind === "names" ? pane.parentElement! : region;
    const key = (dimension: Dimension) => preference + ":" + dimension;
    const variable = (dimension: Dimension) => "--ai-size-" + dimension;
    const dimensions: Dimension[] = kind === "detail" ? ["detail-width", "detail-height"] : [kind];
    for (const dimension of dimensions) {
      try {
        const value = Number(localStorage.getItem(key(dimension)));
        if (Number.isFinite(value) && value > 0) region.style.setProperty(variable(dimension), value + "px");
        else region.style.removeProperty(variable(dimension));
      } catch { /* The separator also works without storage. */ }
    }

    function measure() {
      const style = window.getComputedStyle(handle);
      const vertical = style.cursor !== "row-resize";
      const dimension: Dimension = kind === "detail" ? (vertical ? "detail-width" : "detail-height") : kind;
      const available = kind === "panel" ? window.innerWidth - (parseFloat(window.getComputedStyle(sheet).right) || 0) - 10
        : vertical ? container.clientWidth : container.clientHeight;
      const min = Math.min(available, parseFloat(style.getPropertyValue("--ai-grip-min")) || 0);
      const max = Math.max(min, available - (parseFloat(style.getPropertyValue("--ai-grip-reserve")) || 0));
      return { vertical, dimension, min, max, size: vertical ? pane.offsetWidth : pane.offsetHeight };
    }
    function announce(value: number) {
      handle.setAttribute("aria-valuenow", String(Math.round(value)));
      handle.setAttribute("aria-valuetext", Math.round(value) + " px");
    }
    function sync() {
      const { vertical, min, max, size } = measure();
      handle.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
      handle.setAttribute("aria-valuemin", String(Math.round(min)));
      handle.setAttribute("aria-valuemax", String(Math.round(max)));
      announce(size);
    }
    function remember(dimension: Dimension, value?: number) {
      try {
        if (value === undefined) localStorage.removeItem(key(dimension));
        else localStorage.setItem(key(dimension), String(value));
      } catch { /* Keep the live layout when storage is unavailable. */ }
    }
    const sign = kind === "names" ? 1 : -1;
    let drag: (ReturnType<typeof measure> & {
      id: number; start: number; previous: string; value: number; moved: boolean;
    }) | undefined;
    let frame = 0;
    function paint() {
      frame = 0;
      if (!drag) return;
      region.style.setProperty(variable(drag.dimension), drag.value + "px");
      announce(drag.value);
    }
    function finish(commit: boolean) {
      if (!drag) return;
      cancelAnimationFrame(frame);
      frame = 0;
      const { id, dimension, previous, moved, value } = drag;
      if (commit && moved) {
        paint();
        remember(dimension, value);
        onCustomize?.();
      } else {
        region.style.setProperty(variable(dimension), previous);
      }
      drag = undefined;
      delete sheet.dataset.resizing;
      delete handle.dataset.active;
      if (handle.hasPointerCapture?.(id)) handle.releasePointerCapture(id);
      sync();
    }
    function start(event: PointerEvent) {
      if (event.button !== 0 || !event.isPrimary || sheet.dataset.resizing) return;
      const metrics = measure();
      if (metrics.max <= metrics.min) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { ...metrics, id: event.pointerId, start: metrics.vertical ? event.clientX : event.clientY,
        previous: region.style.getPropertyValue(variable(metrics.dimension)), value: metrics.size, moved: false };
      region.style.setProperty(variable(metrics.dimension), metrics.size + "px");
      sheet.dataset.resizing = kind;
      handle.dataset.active = "true";
    }
    function move(event: PointerEvent) {
      if (!drag || drag.id !== event.pointerId) return;
      const delta = (drag.vertical ? event.clientX : event.clientY) - drag.start;
      if (!drag.moved && Math.abs(delta) < 2) return;
      drag.moved = true;
      drag.value = Math.round(Math.max(drag.min, Math.min(drag.max, drag.size + sign * delta)));
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function release(event: PointerEvent) {
      if (!drag || drag.id !== event.pointerId) return;
      move(event);
      finish(true);
    }
    function cancel(event: PointerEvent) { if (drag?.id === event.pointerId) finish(false); }
    function blur() { finish(false); }
    function reset() {
      const { dimension } = measure();
      region.style.removeProperty(variable(dimension));
      remember(dimension);
      onCustomize?.();
      sync();
    }
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape" && drag) {
        event.preventDefault(); event.stopPropagation(); finish(false); return;
      }
      if (drag) return;
      const { vertical, min, max, size, dimension } = measure();
      const step = (event.shiftKey ? 48 : 8) * sign;
      let next: number;
      switch (event.key) {
        case "Enter": event.preventDefault(); reset(); return;
        case "Home": next = min; break;
        case "End": next = max; break;
        case vertical ? "ArrowLeft" : "ArrowUp": next = size - step; break;
        case vertical ? "ArrowRight" : "ArrowDown": next = size + step; break;
        default: return;
      }
      event.preventDefault(); event.stopPropagation();
      const value = Math.max(min, Math.min(max, next));
      region.style.setProperty(variable(dimension), value + "px");
      remember(dimension, value);
      announce(value);
      onCustomize?.();
    }
    const events = new AbortController();
    const options = { signal: events.signal };
    handle.addEventListener("pointerdown", start, options);
    handle.addEventListener("pointermove", move, options);
    handle.addEventListener("pointerup", release, options);
    handle.addEventListener("pointercancel", cancel, options);
    handle.addEventListener("lostpointercapture", cancel, options);
    handle.addEventListener("dblclick", reset, options);
    handle.addEventListener("keydown", keydown, options);
    window.addEventListener("blur", blur, options);
    window.addEventListener("resize", blur, options);
    const observer = window.ResizeObserver && new window.ResizeObserver(() => { if (!drag) sync(); });
    observer?.observe(pane);
    observer?.observe(container);
    if (kind === "panel") observer?.observe(document.documentElement);
    sync();
    return () => { events.abort(); observer?.disconnect(); finish(false); };
  }, [kind, preference, onCustomize]);

  return <span ref={ref} className="ai-resize-grip" data-grip={kind} role="separator" aria-controls={controls}
    aria-label={label} tabIndex={0} title={t("拖动调整，双击恢复默认。方向键微调，Shift 加大步幅。",
      "Drag to resize. Double-click to reset. Use arrow keys to fine-tune or hold Shift for larger steps.")}><i aria-hidden="true"/></span>;
}
