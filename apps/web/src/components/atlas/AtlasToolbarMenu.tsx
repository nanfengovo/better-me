import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useReducedMotion } from "../../lib/ui-preferences";
import { shouldSkipExitAnimation, useAnimatedPresence } from "../../lib/useAnimatedPresence";

const EXIT_DURATION_MS = 140;

/** A disclosure, not an ARIA menu: its content can contain ordinary form fields. */
export function AtlasToolbarMenu({ label, className = "", children }: {
  label: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  const skipExit = shouldSkipExitAnimation(reduceMotion);
  const { mounted, phase, onAnimationEnd } = useAnimatedPresence(open, EXIT_DURATION_MS);

  useEffect(() => {
    if (!open && !mounted && details.current?.open) {
      details.current.open = false;
    }
  }, [open, mounted]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !details.current?.contains(event.target)) {
        if (skipExit && details.current) {
          details.current.open = false;
        }
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open, skipExit]);

  const close = useCallback((restoreFocus: boolean) => {
    if (!details.current) return;
    if (restoreFocus) details.current.querySelector("summary")?.focus();
    if (skipExit) {
      details.current.open = false;
    }
    setOpen(false);
  }, [skipExit]);

  const visualState = mounted ? phase : open ? "open" : "closed";

  return (
    <details
      ref={details}
      className={`atlas-toolbar-menu ${className}`.trim()}
      data-state={visualState}
      onToggle={(event) => {
        const domOpen = event.currentTarget.open;
        if (domOpen) {
          setOpen(true);
        } else if (open) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && details.current?.open && open) {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}
    >
      <summary
        onClick={(event) => {
          const el = details.current;
          if (!el || !el.open) return;
          if (!open && mounted) {
            event.preventDefault();
            setOpen(true);
            return;
          }
          if (!skipExit) {
            event.preventDefault();
            close(false);
          }
        }}
      >
        {label}
        <ChevronDown size={13} className="atlas-toolbar-chevron" aria-hidden="true" />
      </summary>
      <div
        className="atlas-toolbar-popover"
        data-state={visualState}
        aria-hidden={phase === "closing" && mounted ? "true" : undefined}
        onAnimationEnd={onAnimationEnd}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button[data-close-menu]")) {
            close(true);
          }
        }}
      >
        {children}
      </div>
    </details>
  );
}
