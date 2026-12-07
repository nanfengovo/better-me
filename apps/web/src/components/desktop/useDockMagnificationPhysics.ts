import { useEffect, type MutableRefObject, type RefObject } from "react";
import type { MinimizeChoreoDetail } from "../../lib/desktop-minimize-effect";

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span <= 0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

export interface UseDockMagnificationPhysicsParams {
  dockRef: RefObject<HTMLElement | null>;
  pointerRef: MutableRefObject<number | null>;
  choreoRef: MutableRefObject<MinimizeChoreoDetail | null>;
  animateRef: MutableRefObject<() => void>;
  reduceMotion: boolean;
  pinnedMicroAppsCount: number;
  isVertical: boolean;
  dockPosition: "bottom" | "left" | "right";
  dockMagnification: boolean;
  dockMagScale: number;
  dockSize: number;
}

export function useDockMagnificationPhysics({
  dockRef,
  pointerRef,
  choreoRef,
  animateRef,
  reduceMotion,
  pinnedMicroAppsCount,
  isVertical,
  dockPosition,
  dockMagnification,
  dockMagScale,
  dockSize,
}: UseDockMagnificationPhysicsParams) {
  useEffect(() => {
    const element = dockRef.current;
    if (!element) return;
    const buttons = Array.from(
      element.querySelectorAll<HTMLButtonElement>("button[data-dock-app], button[data-dock-microapp]"),
    );
    const icons = buttons.map((btn) => btn.querySelector<HTMLElement>(".os-app-icon"));
    const states = buttons.map(() => ({ value: 1, velocity: 0 }));
    const extras = new Float64Array(buttons.length);
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const fine = window.matchMedia("(hover: hover) and (pointer: fine) and (min-width: 941px)");
    let frame = 0;
    let previous = 0;
    let dockOrigin = 0;
    let dockBaseLength = 0;
    let offsets = buttons.map(() => 0);
    let dimensions = buttons.map(() => dockSize);
    let geometryDirty = true;

    let smoothPointer: number | null = null;
    let envelope = 0;
    let envelopeVelocity = 0;
    let welcomeValue = 0;
    let welcomeTargetIdx = -1;

    const ITEM_STIFFNESS = 310;
    const ITEM_DAMPING = 34.2;
    const ENVELOPE_STIFFNESS = 250;
    const ENVELOPE_DAMPING = 30.8;
    const MAX_SUBSTEP = 0.004;

    function measureGeometry() {
      if (!element) return;
      const rect = element.getBoundingClientRect();
      dockOrigin = isVertical ? rect.top : rect.left;
      dockBaseLength =
        (isVertical ? element.offsetHeight : element.offsetWidth) ||
        Math.max(1, buttons.length * (dockSize + 12) + 28);
      offsets = buttons.map((btn) => (isVertical ? btn.offsetTop : btn.offsetLeft));
      dimensions = buttons.map((btn) => (isVertical ? btn.offsetHeight : btn.offsetWidth) || dockSize);
      geometryDirty = false;
    }

    function markGeometryDirty() {
      geometryDirty = true;
    }

    function reset() {
      cancelAnimationFrame(frame);
      frame = 0;
      pointerRef.current = null;
      smoothPointer = null;
      envelope = 0;
      envelopeVelocity = 0;
      welcomeValue = 0;
      welcomeTargetIdx = -1;
      buttons.forEach((button, i) => {
        states[i] = { value: 1, velocity: 0 };
        button.style.removeProperty("transform");
        button.style.removeProperty("--dock-item-scale");
        button.style.removeProperty("--dock-dot-offset");
        icons[i]?.style.removeProperty("--dock-welcome-glow");
      });
      element?.style.setProperty("--dock-expansion", "0px");
      element?.style.setProperty("--dock-bg-scale", "1");
      geometryDirty = true;
    }

    function tick(now: number) {
      if (geometryDirty) measureGeometry();
      const rawDt = Math.min(Math.max((now - previous) / 1000 || 1 / 60, 0.001), 1 / 24);
      previous = now;

      const hasPointer = pointerRef.current !== null;
      if (hasPointer) {
        if (smoothPointer === null) {
          smoothPointer = pointerRef.current;
        } else {
          const alpha = 1 - Math.exp(-34 * rawDt);
          smoothPointer += (pointerRef.current! - smoothPointer) * alpha;
        }
      }

      const activeChoreo = choreoRef.current;
      let welcomeTarget = 0;
      if (activeChoreo && activeChoreo.mode === "minimize") {
        const idx = buttons.findIndex((b) => b.dataset.dockApp === activeChoreo.targetAppId);
        if (idx >= 0) {
          welcomeTargetIdx = idx;
          welcomeTarget = smoothstep(0.42, 0.82, activeChoreo.p) * (1 - smoothstep(0.84, 0.96, activeChoreo.p));
        }
      }
      const welcomeAlpha = 1 - Math.exp(-26 * rawDt);
      welcomeValue += (welcomeTarget - welcomeValue) * welcomeAlpha;
      if (welcomeTarget === 0 && welcomeValue < 0.002) {
        welcomeValue = 0;
        welcomeTargetIdx = -1;
      }

      const effectiveMaxScale = dockMagnification
        ? 1 + Math.min(0.22, Math.max(0, dockMagScale - 1) * 0.45)
        : 1;
      const maxBoost = effectiveMaxScale - 1;
      const envelopeTarget = hasPointer && maxBoost > 0 ? 1 : 0;
      const sigma = Math.max(82, dockSize * 1.75);
      const cutoff = sigma * 3.1;
      const twoSigmaSq = 2 * sigma * sigma;

      const steps = Math.max(1, Math.ceil(rawDt / MAX_SUBSTEP));
      const dt = rawDt / steps;

      for (let step = 0; step < steps; step++) {
        envelopeVelocity += ((envelopeTarget - envelope) * ENVELOPE_STIFFNESS - envelopeVelocity * ENVELOPE_DAMPING) * dt;
        envelope += envelopeVelocity * dt;
        if (envelope < 0) {
          envelope = 0;
          if (envelopeVelocity < 0) envelopeVelocity = 0;
        }

        for (let i = 0; i < states.length; i++) {
          const state = states[i]!;
          let target = 1;
          if (smoothPointer !== null && envelope > 0.0005 && maxBoost > 0) {
            const center = dockOrigin + offsets[i]! + dimensions[i]! / 2;
            const d = Math.abs(smoothPointer - center);
            if (d < cutoff) {
              const gauss = Math.exp(-(d * d) / twoSigmaSq);
              const edgeRatio = d / cutoff;
              const windowFade = 1 - edgeRatio * edgeRatio;
              target = 1 + maxBoost * envelope * gauss * windowFade;
            }
          }
          state.velocity += ((target - state.value) * ITEM_STIFFNESS - state.velocity * ITEM_DAMPING) * dt;
          state.value += state.velocity * dt;
          if (state.value < 1 && target >= 1) {
            state.value = 1;
            if (state.velocity < 0) state.velocity = 0;
          }
        }
      }

      let moving =
        Math.abs(envelope - envelopeTarget) > 0.0008 ||
        Math.abs(envelopeVelocity) > 0.003 ||
        (hasPointer && smoothPointer !== null && Math.abs(pointerRef.current! - smoothPointer) > 0.25) ||
        welcomeValue > 0.002 ||
        welcomeTarget > 0.002;

      let expansionSum = 0;
      for (let i = 0; i < states.length; i++) {
        const state = states[i]!;
        if (!hasPointer && Math.abs(state.value - 1) < 0.0006 && Math.abs(state.velocity) < 0.003) {
          state.value = 1;
          state.velocity = 0;
        } else if (Math.abs(state.velocity) > 0.003 || (hasPointer && Math.abs(state.value - 1) > 0.0006)) {
          moving = true;
        }
        const extra = (state.value - 1) * dimensions[i]!;
        extras[i] = extra;
        expansionSum += extra;
      }

      if (!moving && !hasPointer) {
        smoothPointer = null;
        envelope = 0;
        envelopeVelocity = 0;
      }

      const expansion = expansionSum / 2;
      const bgScale = dockBaseLength > 0 ? (dockBaseLength + expansion * 2) / dockBaseLength : 1;

      if (isVertical) {
        let y = -expansion;
        for (let i = 0; i < states.length; i++) {
          const s = states[i]!;
          const extra = extras[i]!;
          const lift = (s.value - 1) * 14;
          const reach = i === welcomeTargetIdx ? 2.5 * welcomeValue : 0;
          const partOffset =
            welcomeTargetIdx >= 0 && welcomeValue > 0.002
              ? i === welcomeTargetIdx - 1
                ? -2.5 * welcomeValue
                : i === welcomeTargetIdx + 1
                  ? 2.5 * welcomeValue
                  : 0
              : 0;
          const popX = dockPosition === "left" ? lift + reach : -(lift + reach);
          const button = buttons[i]!;
          button.style.transform = `translate3d(${popX.toFixed(2)}px,${(y + extra / 2 + partOffset).toFixed(2)}px,0) scale(${s.value.toFixed(4)})`;
          button.style.setProperty("--dock-item-scale", s.value.toFixed(4));
          button.style.setProperty("--dock-dot-offset", `${(-popX / s.value).toFixed(2)}px`);
          const iconEl = icons[i];
          if (iconEl) {
            if (i === welcomeTargetIdx && welcomeValue > 0.002) {
              iconEl.style.setProperty("--dock-welcome-glow", welcomeValue.toFixed(3));
            } else if (iconEl.style.getPropertyValue("--dock-welcome-glow")) {
              iconEl.style.removeProperty("--dock-welcome-glow");
            }
          }
          y += extra;
        }
      } else {
        let x = -expansion;
        for (let i = 0; i < states.length; i++) {
          const s = states[i]!;
          const extra = extras[i]!;
          const lift = (s.value - 1) * 14;
          const reach = i === welcomeTargetIdx ? 2.5 * welcomeValue : 0;
          const partOffset =
            welcomeTargetIdx >= 0 && welcomeValue > 0.002
              ? i === welcomeTargetIdx - 1
                ? -2.5 * welcomeValue
                : i === welcomeTargetIdx + 1
                  ? 2.5 * welcomeValue
                  : 0
              : 0;
          const totalLift = lift + reach;
          const button = buttons[i]!;
          button.style.transform = `translate3d(${(x + extra / 2 + partOffset).toFixed(2)}px,${(-totalLift).toFixed(2)}px,0) scale(${s.value.toFixed(4)})`;
          button.style.setProperty("--dock-item-scale", s.value.toFixed(4));
          button.style.setProperty("--dock-dot-offset", `${(totalLift / s.value).toFixed(2)}px`);
          const iconEl = icons[i];
          if (iconEl) {
            if (i === welcomeTargetIdx && welcomeValue > 0.002) {
              iconEl.style.setProperty("--dock-welcome-glow", welcomeValue.toFixed(3));
            } else if (iconEl.style.getPropertyValue("--dock-welcome-glow")) {
              iconEl.style.removeProperty("--dock-welcome-glow");
            }
          }
          x += extra;
        }
      }
      element!.style.setProperty("--dock-expansion", `${expansion.toFixed(2)}px`);
      element!.style.setProperty("--dock-bg-scale", bgScale.toFixed(5));

      frame = moving ? requestAnimationFrame(tick) : 0;
    }

    animateRef.current = () => {
      if (reduceMotion || media.matches || !fine.matches) {
        reset();
        return;
      }
      if (!frame) {
        measureGeometry();
        previous = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    const stageResizeObserver =
      typeof ResizeObserver !== "undefined" && element.parentElement
        ? new ResizeObserver(() => markGeometryDirty())
        : null;
    if (stageResizeObserver && element.parentElement) {
      stageResizeObserver.observe(element.parentElement);
    }

    window.addEventListener("resize", markGeometryDirty, { passive: true });
    media.addEventListener("change", reset);
    fine.addEventListener("change", reset);
    return () => {
      reset();
      stageResizeObserver?.disconnect();
      window.removeEventListener("resize", markGeometryDirty);
      media.removeEventListener("change", reset);
      fine.removeEventListener("change", reset);
      animateRef.current = () => {};
    };
  }, [
    animateRef,
    choreoRef,
    dockMagScale,
    dockMagnification,
    dockPosition,
    dockRef,
    dockSize,
    isVertical,
    pinnedMicroAppsCount,
    pointerRef,
    reduceMotion,
  ]);
}
