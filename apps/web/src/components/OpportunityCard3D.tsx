import { memo, useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { useReducedMotion } from "../lib/ui-preferences";
import { ArrowUpRight, BookmarkX, Building2, CalendarClock, MapPin, RotateCcw } from "lucide-react";
import type { Opportunity } from "../lib/opportunities";
import { SourcePublicationBadges } from "./atlas/JobSourceBadges";

type Props = {
  compact?: boolean;
  featured?: boolean;
  job: Opportunity;
  location: string;
  modeLabel: string;
  statusLabel: string;
  stageLabel: string;
  salaryFallback: string;
  nextActionFallback: string;
  detailsLabel: string;
  frontLabel: string;
  backLabel: string;
  deadlineLabel: string;
  removeLabel?: string;
  disabled: boolean;
  stageOptions: Array<[Opportunity["application"]["stage"], string]>;
  onOpen: () => void;
  onStageChange: (stage: Opportunity["application"]["stage"]) => void;
  onRemove?: () => void;
};

const TILT_LERP = 0.22;
const TILT_EPSILON = 0.05;

export const OpportunityCard3D = memo(function OpportunityCard3D({
  compact = false,
  featured = false,
  job,
  location,
  modeLabel,
  statusLabel,
  stageLabel,
  salaryFallback,
  nextActionFallback,
  detailsLabel,
  frontLabel,
  backLabel,
  deadlineLabel,
  removeLabel = "取消收藏",
  disabled,
  stageOptions,
  onOpen,
  onStageChange,
  onRemove,
}: Props) {
  const [backVisible, setFlipped] = useState(false);
  const flipped = !compact && backVisible;
  const reducedMotion = useReducedMotion();
  const sceneRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const objectRef = useRef<HTMLDivElement>(null);
  const frontFaceRef = useRef<HTMLElement>(null);
  const frontTrigger = useRef<HTMLButtonElement>(null);
  const backAction = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  const tiltRef = useRef({
    rafId: 0,
    currentRx: 0,
    currentRy: 0,
    targetRx: 0,
    targetRy: 0,
    lightX: 50,
    lightY: 12,
    spotX: 0,
    spotY: 0,
    pointerX: 0,
    pointerY: 0,
    pointerDirty: false,
    hasSpot: false,
  });

  const clearTiltVars = useCallback(() => {
    const state = tiltRef.current;
    if (state.rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(state.rafId);
    }
    state.rafId = 0;
    state.currentRx = 0;
    state.currentRy = 0;
    state.targetRx = 0;
    state.targetRy = 0;
    state.pointerDirty = false;
    state.hasSpot = false;
    const object = objectRef.current;
    if (object) {
      object.removeAttribute("data-tilting");
      object.style.removeProperty("--card-rotate-x");
      object.style.removeProperty("--card-rotate-y");
      object.style.removeProperty("--card-light-x");
      object.style.removeProperty("--card-light-y");
    }
  }, []);

  const flip = (value: boolean) => { moveFocus.current = true; setFlipped(value); };

  useEffect(() => {
    if (flipped || compact || reducedMotion) {
      clearTiltVars();
    }
  }, [flipped, compact, reducedMotion, clearTiltVars]);

  useEffect(() => {
    if (moveFocus.current) (flipped ? backAction : frontTrigger).current?.focus();
    moveFocus.current = false;
  }, [flipped]);

  useEffect(() => clearTiltVars, [clearTiltVars]);

  const stepTilt = useCallback(() => {
    const state = tiltRef.current;
    state.rafId = 0;
    const object = objectRef.current;
    const stage = stageRef.current;
    if (!object || !stage) return;

    if (state.pointerDirty) {
      state.pointerDirty = false;
      const rect = stage.getBoundingClientRect();
      const px = state.pointerX - rect.left;
      const py = state.pointerY - rect.top;
      const x = Math.max(0, Math.min(1, px / Math.max(1, rect.width)));
      const y = Math.max(0, Math.min(1, py / Math.max(1, rect.height)));
      state.targetRx = (0.5 - y) * 14;
      state.targetRy = (x - 0.5) * 14;
      state.lightX = x * 100;
      state.lightY = y * 100;
      state.spotX = Math.round(px);
      state.spotY = Math.round(py);
      state.hasSpot = true;
    }

    state.currentRx += (state.targetRx - state.currentRx) * TILT_LERP;
    state.currentRy += (state.targetRy - state.currentRy) * TILT_LERP;
    const dx = Math.abs(state.targetRx - state.currentRx);
    const dy = Math.abs(state.targetRy - state.currentRy);
    if (dx < TILT_EPSILON && dy < TILT_EPSILON) {
      state.currentRx = state.targetRx;
      state.currentRy = state.targetRy;
    }

    object.setAttribute("data-tilting", "true");
    object.style.setProperty("--card-rotate-x", `${state.currentRx.toFixed(2)}deg`);
    object.style.setProperty("--card-rotate-y", `${state.currentRy.toFixed(2)}deg`);
    object.style.setProperty("--card-light-x", `${state.lightX.toFixed(1)}%`);
    object.style.setProperty("--card-light-y", `${state.lightY.toFixed(1)}%`);
    if (state.hasSpot && frontFaceRef.current) {
      frontFaceRef.current.style.setProperty("--spot-x", `${state.spotX}px`);
      frontFaceRef.current.style.setProperty("--spot-y", `${state.spotY}px`);
    }

    if ((dx >= TILT_EPSILON || dy >= TILT_EPSILON) && typeof requestAnimationFrame === "function") {
      state.rafId = requestAnimationFrame(stepTilt);
    }
  }, []);

  const updatePerspective = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (compact || flipped || event.pointerType === "touch" || reducedMotion) {
        clearTiltVars();
        return;
      }
      const state = tiltRef.current;
      state.pointerX = event.clientX;
      state.pointerY = event.clientY;
      state.pointerDirty = true;
      if (!state.rafId) {
        if (typeof requestAnimationFrame === "function") {
          state.rafId = requestAnimationFrame(stepTilt);
        } else {
          stepTilt();
        }
      }
    },
    [compact, flipped, reducedMotion, clearTiltVars, stepTilt],
  );

  const resetPerspective = useCallback(() => {
    clearTiltVars();
  }, [clearTiltVars]);

  const description = job.description.trim().replace(/\s+/g, " ");
  const cardSurfaceClasses = !compact
    ? ` bm-spotlight-card bm-card-pattern-dots bm-card-elevated${featured ? " bm-gradient-border" : ""}`
    : "";

  return (
    <article
      ref={sceneRef}
      data-opportunity-card="true"
      data-reduce-motion={reducedMotion}
      data-featured={featured && !compact ? "true" : undefined}
      className={`opportunity-row opportunity-3d-card stage-${job.application.stage}${flipped ? " is-flipped" : ""}`}
    >
      <div ref={stageRef} className="opportunity-card-scene" onPointerMove={updatePerspective} onPointerLeave={resetPerspective}>
        <div ref={objectRef} className="opportunity-card-object">
          <section ref={frontFaceRef} className={`opportunity-card-face opportunity-card-front${cardSurfaceClasses}`} aria-hidden={flipped} inert={flipped}>
            <span className="opportunity-card-sheen" aria-hidden="true" />
            <span className="opportunity-card-rim" aria-hidden="true" />
            <div className="opportunity-card-body">
              <button type="button" className="opportunity-row-main" onClick={onOpen} tabIndex={flipped ? -1 : 0}>
                <span className="opportunity-card-top-bar">
                  <span className="company-crest-wrap" aria-hidden="true">
                    <span className="bm-icon-well company-initial">
                      {job.company.trim() ? job.company.trim().slice(0, 2).toUpperCase() : <Building2 size={18} />}
                    </span>
                  </span>
                  <span className="opportunity-company-row">
                    <small className="opportunity-company">{job.company}</small>
                    <SourcePublicationBadges sourceLabel={job.sourcePlatform} publishedAt={job.sourcePublishedAt} publishedRaw={job.sourcePublishedText} />
                  </span>
                </span>
                <span className="opportunity-card-heading">
                  <strong className="opportunity-title-text">{job.title}</strong>
                  <span className="opportunity-row-meta">
                    <span className="opportunity-meta-item"><MapPin size={12} />{location}</span>
                    <span className={`opportunity-meta-item opportunity-salary${job.salaryText ? " is-known" : ""}`}>{job.salaryText || salaryFallback}</span>
                    {job.workMode !== "unknown" && <span className="opportunity-meta-item">{modeLabel}</span>}
                  </span>
                </span>
              </button>
              <p className={`opportunity-card-next${job.application.nextAction ? " has-action" : " is-empty"}`}>
                <CalendarClock size={13} aria-hidden="true" />
                <span>{job.application.nextAction || nextActionFallback}</span>
              </p>
            </div>
            <hr className="bm-glow-divider opportunity-card-divider" aria-hidden="true" />
            <div className="opportunity-card-footer">
              <div className="opportunity-row-side">
                <span className={`job-status ${job.status}`}>{statusLabel}</span>
                <select aria-label={`${job.company} ${job.title} ${stageLabel}`} value={job.application.stage} disabled={disabled} onChange={(event) => {
                  if (event.target.value === "__unsave__") {
                    event.currentTarget.value = job.application.stage;
                    onRemove?.();
                    return;
                  }
                  onStageChange(event.target.value as Opportunity["application"]["stage"]);
                }}>
                  {stageOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  {onRemove && <option value="__unsave__">{removeLabel}</option>}
                </select>
                {job.applicationDeadlineDate && <small className="application-deadline-list"><CalendarClock size={12} /> {deadlineLabel} {job.applicationDeadlineDate}</small>}
              </div>
              <div className="opportunity-card-actions">
                {onRemove && (
                  <button type="button" className="opportunity-card-remove opportunity-card-remove-front" onClick={onRemove} disabled={disabled} tabIndex={flipped ? -1 : 0} aria-label={`${removeLabel}：${job.title}`}>
                    <BookmarkX size={13} />{removeLabel}
                  </button>
                )}
                <button type="button" className="opportunity-card-flip" aria-label={`${compact ? detailsLabel : backLabel}：${job.title}`} aria-pressed={flipped} ref={frontTrigger} onClick={() => compact ? onOpen() : flip(true)} tabIndex={flipped ? -1 : 0}>
                  {compact ? <>{detailsLabel}<ArrowUpRight size={14} /></> : <><RotateCcw size={14} />{backLabel}</>}
                </button>
              </div>
            </div>
          </section>

          <section className={`opportunity-card-face opportunity-card-back${cardSurfaceClasses}`} aria-hidden={!flipped} inert={!flipped}>
            <span className="opportunity-card-sheen" aria-hidden="true" />
            <span className="opportunity-card-rim" aria-hidden="true" />
            <header>
              <span className="opportunity-card-stage">{stageLabel} · {job.application.stage}</span>
              <strong>{job.title}</strong>
              <small>{job.company}</small>
            </header>
            <hr className="bm-glow-divider opportunity-card-divider" aria-hidden="true" />
            <div className="opportunity-card-note">
              <span>{job.application.nextAction || nextActionFallback}</span>
              <p>{description || nextActionFallback}</p>
            </div>
            <footer>
              <button type="button" className="opportunity-card-detail" ref={backAction} onClick={onOpen} tabIndex={flipped ? 0 : -1}>{detailsLabel}<ArrowUpRight /></button>
              {onRemove && <button type="button" className="opportunity-card-remove" onClick={onRemove} disabled={disabled} tabIndex={flipped ? 0 : -1} aria-label={`${removeLabel}：${job.title}`}><BookmarkX size={13} />{removeLabel}</button>}
              <button type="button" className="opportunity-card-flip" aria-label={`${frontLabel}：${job.title}`} onClick={() => flip(false)} tabIndex={flipped ? 0 : -1}><RotateCcw />{frontLabel}</button>
            </footer>
          </section>
        </div>
      </div>
    </article>
  );
});
