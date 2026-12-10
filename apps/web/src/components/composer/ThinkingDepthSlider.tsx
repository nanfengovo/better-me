import { useCallback, useEffect, useRef, useState } from "react";
import { ANTIGRAVITY_EFFORT_LEVELS, type AntigravityEffortLevel } from "@better-me/agent-contracts";
import { AgentPetEffortBadge } from "../AgentPetEffortBadge";
import type { AgentPetCharacterId } from "../../lib/agent-pet-characters";
import { ThinkingCharacterPreview } from "./ThinkingCharacterPreview";

export interface ThinkingDepthSliderProps {
  effort: AntigravityEffortLevel;
  supportedEfforts: readonly AntigravityEffortLevel[];
  defaultEffort?: AntigravityEffortLevel;
  isOrchestrator?: boolean;
  modelShortName?: string;
  character: AgentPetCharacterId;
  disabled?: boolean;
  locale?: "zh" | "en";
  onChange: (nextEffort: AntigravityEffortLevel) => void;
}

interface TierSpec {
  index: number;
  pos: number;
  key: AntigravityEffortLevel;
  /** Full inline label shown on model rows & composer trigger pill (e.g. "Extra High"). */
  inlineLabel: string;
  /** Label shared by the card header and the slider stops. */
  headerLabel: string;
  zhHint: string;
  enHint: string;
  inkVar: string;
  nebulaFill: string;
  cardBorder: string;
  cardBg: string;
}

const TIER_SPECS: readonly TierSpec[] = [
  {
    index: 0,
    pos: 0,
    key: "low",
    inlineLabel: "Low",
    headerLabel: "Low",
    zhHint: "轻量直出",
    enHint: "Fast & light",
    inkVar: "var(--bm-tier-low-ink)",
    nebulaFill: "linear-gradient(90deg, #0f2942 0%, #0369a1 52%, #38bdf8 100%)",
    cardBorder: "rgba(56, 189, 248, 0.24)",
    cardBg: "rgba(14, 30, 48, 0.42)",
  },
  {
    index: 1,
    pos: 1 / 3,
    key: "medium",
    inlineLabel: "Medium",
    headerLabel: "Medium",
    zhHint: "日常均衡",
    enHint: "Balanced",
    inkVar: "var(--bm-tier-med-ink)",
    nebulaFill: "linear-gradient(90deg, #172554 0%, #1d4ed8 48%, #3b82f6 88%, #60a5fa 100%)",
    cardBorder: "rgba(96, 165, 250, 0.26)",
    cardBg: "rgba(19, 28, 56, 0.46)",
  },
  {
    index: 2,
    pos: 2 / 3,
    key: "high",
    inlineLabel: "High",
    headerLabel: "High",
    zhHint: "深度推演",
    enHint: "Deep reasoning",
    inkVar: "var(--bm-tier-high-ink)",
    nebulaFill: "linear-gradient(90deg, #1e1b4b 0%, #4338ca 42%, #6d28d9 78%, #8b5cf6 100%)",
    cardBorder: "rgba(129, 140, 248, 0.30)",
    cardBg: "rgba(26, 22, 54, 0.52)",
  },
  {
    index: 3,
    pos: 1,
    key: "xhigh",
    inlineLabel: "Extra High",
    headerLabel: "Extra High",
    zhHint: "极限星云",
    enHint: "Max compute",
    inkVar: "var(--bm-tier-extra-ink)",
    nebulaFill: "linear-gradient(90deg, #271052 0%, #5b21b6 30%, #7c3aed 62%, #9333ea 82%, #c084fc 100%)",
    cardBorder: "rgba(168, 85, 247, 0.38)",
    cardBg: "rgba(32, 18, 58, 0.62)",
  },
];

/** Deterministic cosmic starfield coordinates inside the nebula pill track. */
const STARFIELD_PARTICLES: ReadonlyArray<{
  left: string;
  top: string;
  size: number;
  delay: string;
  sparkle?: boolean;
}> = [
  { left: "7%", top: "58%", size: 2, delay: "0.1s" },
  { left: "12%", top: "28%", size: 3, delay: "0.7s", sparkle: true },
  { left: "19%", top: "70%", size: 1.8, delay: "1.3s" },
  { left: "26%", top: "36%", size: 2.4, delay: "0.4s" },
  { left: "33%", top: "64%", size: 3.2, delay: "1.0s" },
  { left: "40%", top: "24%", size: 2, delay: "0.2s" },
  { left: "47%", top: "56%", size: 2.6, delay: "1.5s" },
  { left: "53%", top: "30%", size: 4, delay: "0.5s", sparkle: true },
  { left: "60%", top: "72%", size: 2.2, delay: "0.9s" },
  { left: "66%", top: "38%", size: 2.8, delay: "1.2s" },
  { left: "73%", top: "62%", size: 2, delay: "0.3s" },
  { left: "79%", top: "26%", size: 3.2, delay: "0.8s", sparkle: true },
  { left: "85%", top: "66%", size: 2.4, delay: "1.4s" },
  { left: "91%", top: "34%", size: 2, delay: "0.6s" },
];

export function effortDisplayLabel(effort: AntigravityEffortLevel): string {
  return TIER_SPECS.find(item => item.key === effort)?.inlineLabel ?? "High";
}

export function effortHeaderLabel(effort: AntigravityEffortLevel): string {
  return TIER_SPECS.find(item => item.key === effort)?.headerLabel ?? "High";
}

function getTierSpec(effort: AntigravityEffortLevel): TierSpec {
  return TIER_SPECS.find(item => item.key === effort) ?? TIER_SPECS[2]!;
}

function appleRubberBand(overshoot: number, dimension = 1, constant = 0.24): number {
  const abs = Math.abs(overshoot);
  const damped = (abs * dimension * constant) / (dimension + constant * abs);
  return overshoot < 0 ? -damped : damped;
}

function isReducedMotionActive(): boolean {
  if (typeof window === "undefined") return false;
  const root = document.documentElement;
  if (root.getAttribute("data-reduce-motion") === "true" || root.getAttribute("data-reduced-motion") === "true") {
    return true;
  }
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ThinkingDepthSlider({
  effort,
  supportedEfforts,
  defaultEffort = "high",
  isOrchestrator = false,
  modelShortName = "",
  character,
  disabled = false,
  locale = "zh",
  onChange,
}: ThinkingDepthSliderProps) {
  const isZh = locale === "zh";
  const [dragging, setDragging] = useState(false);

  const managed = isOrchestrator || supportedEfforts.length === 0;
  const locked = disabled || managed;
  const allowedSpecs = managed
    ? [getTierSpec(defaultEffort)]
    : TIER_SPECS.filter(spec => supportedEfforts.includes(spec.key));
  const safeAllowed = allowedSpecs.length > 0 ? allowedSpecs : [TIER_SPECS[2]!];
  const minPos = safeAllowed[0]!.pos;
  const maxPos = safeAllowed[safeAllowed.length - 1]!.pos;

  const resolvedEffort: AntigravityEffortLevel = managed
    ? defaultEffort
    : supportedEfforts.includes(effort)
      ? effort
      : safeAllowed[safeAllowed.length - 1]!.key;
  const activeTier = getTierSpec(resolvedEffort);

  const surfaceRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  const posRef = useRef<number>(activeTier.pos);
  const targetPosRef = useRef<number>(activeTier.pos);
  const velRef = useRef<number>(0);
  const isDraggingRef = useRef<boolean>(false);
  const rafRef = useRef<number | null>(null);

  const paintPosition = useCallback((pos: number) => {
    const surface = surfaceRef.current;
    const fill = fillRef.current;
    const thumb = thumbRef.current;
    if (!surface || !fill || !thumb) return;

    const clamped01 = Math.max(0, Math.min(1, pos));
    const width = surface.clientWidth || 296;
    const thumbSize = 26;
    const pad = 4;
    const travel = Math.max(32, width - pad * 2 - thumbSize);
    const xPx = pad + clamped01 * travel;
    const fillWidth = Math.max(thumbSize + pad * 2, xPx + thumbSize + pad);

    let over = 0;
    if (pos > maxPos) over = pos - maxPos;
    else if (pos < minPos) over = pos - minPos;

    if (Math.abs(over) > 0.001 && !isReducedMotionActive()) {
      const stretchX = 1 + Math.min(0.045, Math.abs(over) * 0.18);
      const squishY = 1 - Math.min(0.03, Math.abs(over) * 0.12);
      surface.style.transformOrigin = over > 0 ? "left center" : "right center";
      surface.style.transform = `translate3d(${(over * 7).toFixed(2)}px, 0, 0) scale3d(${stretchX.toFixed(4)}, ${squishY.toFixed(4)}, 1)`;
    } else {
      surface.style.transform = "translate3d(0, 0, 0) scale3d(1, 1, 1)";
    }

    const scale = isDraggingRef.current && !isReducedMotionActive() ? 1.06 : 1;
    fill.style.width = `${fillWidth.toFixed(1)}px`;
    thumb.style.transform = `translate3d(${xPx.toFixed(2)}px, 0, 0) scale(${scale})`;
  }, [maxPos, minPos]);

  const animateSpringTo = useCallback((nextTargetPos: number, initialVel = 0) => {
    targetPosRef.current = nextTargetPos;
    velRef.current = initialVel;
    if (isReducedMotionActive() || typeof window === "undefined") {
      posRef.current = nextTargetPos;
      velRef.current = 0;
      paintPosition(nextTargetPos);
      return;
    }
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    let lastTime = performance.now();

    const tick = (now: number) => {
      if (isDraggingRef.current) {
        rafRef.current = null;
        return;
      }
      const dt = Math.min(0.032, (now - lastTime) / 1000);
      lastTime = now;

      // Critically damped Apple-style spring (damping ratio ~1.0, zero jarring bounce)
      const stiffness = 440;
      const damping = 42;
      const disp = posRef.current - targetPosRef.current;
      const accel = -stiffness * disp - damping * velRef.current;
      velRef.current += accel * dt;
      posRef.current += velRef.current * dt;

      paintPosition(posRef.current);

      if (Math.abs(posRef.current - targetPosRef.current) < 0.0006 && Math.abs(velRef.current) < 0.004) {
        posRef.current = targetPosRef.current;
        velRef.current = 0;
        paintPosition(posRef.current);
        rafRef.current = null;
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [paintPosition]);

  useEffect(() => {
    if (!isDraggingRef.current) {
      animateSpringTo(activeTier.pos, 0);
    }
  }, [activeTier.pos, animateSpringTo]);

  useEffect(() => {
    paintPosition(posRef.current);
    const onResize = () => paintPosition(posRef.current);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [paintPosition]);

  function nearestAllowedSpec(pos: number): TierSpec {
    let best = safeAllowed[0]!;
    let bestDist = Infinity;
    for (const candidate of safeAllowed) {
      const dist = Math.abs(pos - candidate.pos);
      if (dist < bestDist) {
        bestDist = dist;
        best = candidate;
      }
    }
    return best;
  }

  const grabOffsetRef = useRef(0);
  const pointerHistoryRef = useRef<Array<{ pos: number; t: number }>>([]);

  function clientXToNormalizedPos(clientX: number): number {
    const surface = surfaceRef.current;
    if (!surface) return activeTier.pos;
    const rect = surface.getBoundingClientRect();
    const pad = 17;
    const usable = Math.max(36, rect.width - pad * 2);
    return (clientX - (rect.left + pad)) / usable;
  }

  function applyDraggedPosition(desired: number) {
    let next = desired;
    if (next > maxPos) {
      next = maxPos + appleRubberBand(next - maxPos, 1, 0.24);
    } else if (next < minPos) {
      next = minPos + appleRubberBand(next - minPos, 1, 0.24);
    } else {
      for (const spec of safeAllowed) {
        const delta = spec.pos - next;
        if (Math.abs(delta) < 0.04) {
          next += delta * 0.3;
          break;
        }
      }
    }
    posRef.current = next;
    paintPosition(next);

    const liveSpec = nearestAllowedSpec(next);
    if (liveSpec.key !== resolvedEffort) {
      onChange(liveSpec.key);
    }
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (locked || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.preventDefault();
    const surface = surfaceRef.current;
    if (!surface) return;
    try { surface.setPointerCapture(event.pointerId); } catch { /* Happy-DOM fallback */ }
    surface.focus({ preventScroll: true });
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    isDraggingRef.current = true;
    setDragging(true);
    const raw = clientXToNormalizedPos(event.clientX);
    grabOffsetRef.current = Math.abs(raw - posRef.current) < 0.14 ? posRef.current - raw : 0;
    const adjusted = raw + grabOffsetRef.current;
    pointerHistoryRef.current = [{ pos: adjusted, t: performance.now() }];
    applyDraggedPosition(adjusted);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!isDraggingRef.current || locked) return;
    const adjusted = clientXToNormalizedPos(event.clientX) + grabOffsetRef.current;
    const now = performance.now();
    pointerHistoryRef.current.push({ pos: adjusted, t: now });
    while (pointerHistoryRef.current.length > 6 && now - pointerHistoryRef.current[0]!.t > 90) {
      pointerHistoryRef.current.shift();
    }
    applyDraggedPosition(adjusted);
  }

  function finishDrag(event: React.PointerEvent<HTMLDivElement>) {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    setDragging(false);
    try { surfaceRef.current?.releasePointerCapture(event.pointerId); } catch { /* ignore */ }

    let releaseVel = 0;
    const hist = pointerHistoryRef.current;
    if (hist.length >= 2) {
      const dt = (hist[hist.length - 1]!.t - hist[0]!.t) / 1000;
      if (dt > 0.004) releaseVel = (hist[hist.length - 1]!.pos - hist[0]!.pos) / dt;
    }
    const projected = Math.max(minPos, Math.min(maxPos, posRef.current + releaseVel * 0.08));
    const snapped = nearestAllowedSpec(projected);
    if (snapped.key !== resolvedEffort) {
      onChange(snapped.key);
    }
    animateSpringTo(snapped.pos, releaseVel * 0.32);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (locked) return;
    const curIdx = safeAllowed.findIndex(item => item.key === resolvedEffort);
    let nextSpec: TierSpec | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      nextSpec = safeAllowed[Math.min(safeAllowed.length - 1, curIdx + 1)];
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      nextSpec = safeAllowed[Math.max(0, curIdx - 1)];
    } else if (event.key === "Home") {
      event.preventDefault();
      nextSpec = safeAllowed[0];
    } else if (event.key === "End") {
      event.preventDefault();
      nextSpec = safeAllowed[safeAllowed.length - 1];
    }
    if (nextSpec && nextSpec.key !== resolvedEffort) {
      onChange(nextSpec.key);
      animateSpringTo(nextSpec.pos, 0);
    }
  }

  const previewForm = managed ? "default" : resolvedEffort;
  const badgeText = managed ? (isZh ? "默认" : "Default") : activeTier.headerLabel;

  return (
    <div
      className="bm-thinking-pane bm-thinking-card"
      data-effort={managed ? "auto" : resolvedEffort}
      style={{
        "--bm-card-accent-border": managed ? "rgba(148, 163, 184, 0.24)" : activeTier.cardBorder,
      } as React.CSSProperties}
    >
      <div className="bm-slider-header">
        <span className="bm-thinking-kicker">
          {isZh ? "推理等级" : "Reasoning level"}
        </span>
        <span
          className="bm-thinking-tier-value"
          data-effort={managed ? "auto" : resolvedEffort}
          title={locked
            ? isOrchestrator
              ? (isZh ? `${modelShortName || "Orchestrator"} 自动调配 Planner 与 Executor 推理强度` : "Auto-managed Planner & Executor effort")
              : disabled
                ? (isZh ? "当前任务执行期间暂不可调整" : "Adjustment is unavailable during this run")
                : (isZh ? "当前运行时采用默认推理强度" : "This runtime uses its default effort")
            : (isZh ? `预览 · ${activeTier.zhHint}` : `Preview · ${activeTier.enHint}`)}
        >
          <AgentPetEffortBadge form={previewForm} />
          {badgeText}
        </span>
      </div>

      <div className="bm-horiz-slider-wrap">
        <div
          ref={surfaceRef}
          role="slider"
          tabIndex={locked ? -1 : 0}
          aria-label={isZh ? "推理等级滑杆" : "Reasoning level slider"}
          aria-valuemin={0}
          aria-valuemax={ANTIGRAVITY_EFFORT_LEVELS.length - 1}
          aria-valuenow={activeTier.index}
          aria-valuetext={locked ? badgeText : `${activeTier.inlineLabel} (${isZh ? activeTier.zhHint : activeTier.enHint})`}
          aria-disabled={locked}
          data-dragging={dragging}
          data-locked={locked}
          className="bm-horiz-slider-surface"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onKeyDown={handleKeyDown}
        >
          <div className={`bm-pill-track bm-pill-track--nebula ${!locked ? "is-starry" : "is-locked"}`}>
            <div
              ref={fillRef}
              className="bm-pill-fill bm-pill-fill--nebula"
              style={{
                background: locked
                  ? "linear-gradient(90deg, #1e293b 0%, #334155 100%)"
                  : activeTier.nebulaFill,
              }}
            >
              {!locked && STARFIELD_PARTICLES.map((star, idx) =>
                star.sparkle ? (
                  <svg
                    key={idx}
                    className="bm-nebula-sparkle"
                    viewBox="0 0 12 12"
                    style={{
                      left: star.left,
                      top: star.top,
                      width: star.size * 2.3,
                      height: star.size * 2.3,
                      animationDelay: star.delay,
                    }}
                    aria-hidden="true"
                  >
                    <path
                      d="M6 0.6L7.2 4.8L11.4 6L7.2 7.2L6 11.4L4.8 7.2L0.6 6L4.8 4.8L6 0.6Z"
                      fill="#ffffff"
                    />
                  </svg>
                ) : (
                  <span
                    key={idx}
                    className="bm-nebula-star"
                    style={{
                      width: star.size,
                      height: star.size,
                      left: star.left,
                      top: star.top,
                      animationDelay: star.delay,
                    }}
                  />
                ),
              )}
            </div>

            {/* Subtle internal stop ticks */}
            <div className="bm-pill-stops-overlay" aria-hidden="true">
              {TIER_SPECS.map(spec => {
                const isSupported = !locked && supportedEfforts.includes(spec.key);
                return (
                  <span
                    key={spec.key}
                    className="bm-pill-stop-dot"
                    style={{ opacity: isSupported ? 0.52 : 0.16 }}
                  />
                );
              })}
            </div>

            {/* Pure Crisp White Circular Thumb matching Antigravity reference */}
            <div ref={thumbRef} className="bm-pill-thumb bm-pill-thumb--nebula" />
          </div>
        </div>

        {/* Compact accessible stop pills beneath track */}
        <div className="bm-pill-labels-row" role="radiogroup" aria-label={isZh ? "推理等级档位选择" : "Reasoning level stops"}>
          {TIER_SPECS.map(spec => {
            const supported = !locked && supportedEfforts.includes(spec.key);
            const checked = !managed && resolvedEffort === spec.key;
            return (
              <button
                key={spec.key}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={!supported}
                data-effort-stop={spec.key}
                className="bm-pill-stop-btn"
                title={!supported
                  ? (locked
                    ? (isZh ? "编排器自动托管推理等级" : "Auto-managed by Orchestrator")
                    : (isZh ? `该模型最高支持 ${safeAllowed[safeAllowed.length - 1]!.inlineLabel}` : `Max ${safeAllowed[safeAllowed.length - 1]!.inlineLabel}`))
                  : spec.inlineLabel}
                onClick={() => {
                  if (!supported) return;
                  if (spec.key !== resolvedEffort) {
                    onChange(spec.key);
                  }
                  animateSpringTo(spec.pos, 0);
                }}
              >
                <span>{spec.headerLabel}</span>
              </button>
            );
          })}
        </div>
      </div>
      <ThinkingCharacterPreview
        key={character}
        character={character}
        effortForm={previewForm}
        locale={locale}
        supportedForms={locked ? [] : supportedEfforts}
        onSelect={managed ? undefined : form => {
          if (locked || form === "default" || form === resolvedEffort || !supportedEfforts.includes(form)) return;
          onChange(form);
          animateSpringTo(getTierSpec(form).pos, 0);
        }}
      />
    </div>
  );
}
