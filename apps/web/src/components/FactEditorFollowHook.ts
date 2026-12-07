import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
  type SyntheticEvent,
} from "react";
import type { FactBase } from "@better-me/core";
import { selectEditorFollowTarget } from "../lib/editor-follow";
import type { IssueNavigationRequest } from "../lib/issue-navigation";
import type { PreviewFollowTarget } from "../lib/preview-follow";
import { focusWritingField } from "../lib/resume-writing-observer";
import type { ViewMode } from "./FactEditorClaimItem";

export interface UseFactEditorFollowOptions {
  factBase: FactBase;
  factBaseRef: RefObject<FactBase>;
  activeTab: "experiences" | "profile";
  setActiveTab: Dispatch<SetStateAction<"experiences" | "profile">>;
  viewMode: ViewMode;
  setViewMode: Dispatch<SetStateAction<ViewMode>>;
  collapsedExps: Record<string, boolean>;
  setCollapsedExps: Dispatch<SetStateAction<Record<string, boolean>>>;
  scrollerRef: RefObject<HTMLDivElement | null>;
  languageToggleRef: RefObject<HTMLDivElement | null>;
  onPreviewTargetChange?: (target: PreviewFollowTarget) => void;
  issueNavigation?: IssueNavigationRequest | null;
  writingFocus?: { key: string; experienceId?: string; locale: "zh" | "en"; requestId: number } | null;
  focusAnchor?: { anchor: string; requestId: number } | null;
  translationSync?: { requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null;
}

export function useFactEditorNavigationAndFollow({
  factBase,
  factBaseRef,
  activeTab,
  setActiveTab,
  viewMode,
  setViewMode,
  collapsedExps,
  setCollapsedExps,
  scrollerRef,
  languageToggleRef,
  onPreviewTargetChange,
  issueNavigation,
  writingFocus,
  focusAnchor,
  translationSync,
}: UseFactEditorFollowOptions) {
  const followCallbackRef = useRef(onPreviewTargetChange);
  const pendingFollowFrameRef = useRef<number | undefined>(undefined);
  const pendingHoverFrameRef = useRef<number | undefined>(undefined);
  const lastHoverAnchorRef = useRef<string | undefined>(undefined);
  const scrollingRef = useRef(false);
  const scrollSettleTimerRef = useRef<number | undefined>(undefined);
  const scrollThrottleTimerRef = useRef<number | undefined>(undefined);
  const lastScrollMeasureRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const lastScrollAtRef = useRef(0);
  const focusedIssueRequestRef = useRef<IssueNavigationRequest | null>(null);

  useEffect(() => {
    followCallbackRef.current = onPreviewTargetChange;
  }, [onPreviewTargetChange]);

  useEffect(() => {
    if (!issueNavigation) {
      focusedIssueRequestRef.current = null;
      return;
    }
    setActiveTab("experiences");
    setCollapsedExps((previous) => ({ ...previous, [issueNavigation.issue.experienceId]: false }));
    if (issueNavigation.field === "text-zh") setViewMode((previous) => (previous === "en" ? "zh" : previous));
    if (issueNavigation.field === "text-en") setViewMode((previous) => (previous === "zh" ? "en" : previous));
  }, [issueNavigation, setActiveTab, setCollapsedExps, setViewMode]);

  useEffect(() => {
    if (!writingFocus) return;
    const preExisting = [...(scrollerRef.current?.querySelectorAll<HTMLTextAreaElement>("textarea[data-writing-key]") ?? [])].find(
      (el) => el.dataset.writingKey === writingFocus.key,
    );
    const wasCollapsed = Boolean(preExisting?.closest('.bm-exp-collapse[data-collapsed="true"]'));
    setActiveTab(writingFocus.experienceId ? "experiences" : "profile");
    if (writingFocus.experienceId) {
      setCollapsedExps((previous) => ({ ...previous, [writingFocus.experienceId!]: false }));
    }
    setViewMode((previous) => (previous === "bilingual" ? previous : writingFocus.locale));

    let frame = 0;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let collapseCleanup: (() => void) | undefined;
    let disposed = false;

    const settleAfterExpand = (input: HTMLTextAreaElement) => {
      if (!wasCollapsed) return;
      const collapseEl = input.closest<HTMLElement>(".bm-exp-collapse");
      const finish = () => {
        collapseCleanup?.();
        collapseCleanup = undefined;
        if (settleTimer !== undefined) {
          clearTimeout(settleTimer);
          settleTimer = undefined;
        }
        if (!disposed && input.isConnected) focusWritingField(input);
      };
      if (collapseEl) {
        const onEnd = (event: TransitionEvent) => {
          if (event.target === collapseEl && event.propertyName === "grid-template-rows") finish();
        };
        collapseEl.addEventListener("transitionend", onEnd);
        collapseCleanup = () => collapseEl.removeEventListener("transitionend", onEnd);
      }
      settleTimer = setTimeout(finish, 240);
      (settleTimer as { unref?: () => void }).unref?.();
    };

    const attemptFocus = (remainingFrames: number) => {
      frame = requestAnimationFrame(() => {
        if (disposed) return;
        const input = [...(scrollerRef.current?.querySelectorAll<HTMLTextAreaElement>("textarea[data-writing-key]") ?? [])].find(
          (el) => el.dataset.writingKey === writingFocus.key,
        );
        if (input && !input.closest('[hidden], [data-collapsed="true"], [inert]')) {
          focusWritingField(input);
          settleAfterExpand(input);
          return;
        }
        if (remainingFrames > 0) {
          attemptFocus(remainingFrames - 1);
          return;
        }
        if (input) focusWritingField(input);
      });
    };

    attemptFocus(3);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      if (settleTimer !== undefined) clearTimeout(settleTimer);
      collapseCleanup?.();
    };
  }, [scrollerRef, setActiveTab, setCollapsedExps, setViewMode, writingFocus]);

  useEffect(() => {
    if (!focusAnchor) return;
    const { anchor } = focusAnchor;
    if (anchor.startsWith("profile:") || anchor === "skills" || anchor === "targetRoles") {
      setActiveTab("profile");
    } else if (anchor.startsWith("experience:")) {
      const expId = anchor.slice("experience:".length);
      setActiveTab("experiences");
      setCollapsedExps((previous) => ({ ...previous, [expId]: false }));
    } else if (anchor.startsWith("claim:")) {
      const claimId = anchor.slice("claim:".length);
      const ownerExp = factBase.experiences.find((exp) => exp.claims.some((c) => c.id === claimId));
      setActiveTab("experiences");
      if (ownerExp) setCollapsedExps((previous) => ({ ...previous, [ownerExp.id]: false }));
    }
    const frame = requestAnimationFrame(() => {
      const target = [...(scrollerRef.current?.querySelectorAll<HTMLElement>("[data-editor-anchor]") ?? [])].find(
        (el) => el.dataset.editorAnchor === anchor,
      );
      if (!target) return;
      target.scrollIntoView({ block: "center", behavior: "smooth" });
      const field = target.querySelector<HTMLElement>("textarea, input");
      field?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [factBase.experiences, focusAnchor, scrollerRef, setActiveTab, setCollapsedExps]);

  useEffect(() => {
    if (!translationSync) return;
    setViewMode((previous) => (previous === "zh" ? translationSync.mode : previous));
    const anchor = translationSync.anchors[0];
    if (anchor?.startsWith("profile:")) setActiveTab("profile");
    if (anchor?.startsWith("experience:") || anchor?.startsWith("claim:")) {
      setActiveTab("experiences");
      const experience = factBaseRef.current.experiences.find(
        (exp) => anchor === `experience:${exp.id}` || exp.claims.some((claim) => anchor === `claim:${claim.id}`),
      );
      if (experience) setCollapsedExps((previous) => ({ ...previous, [experience.id]: false }));
    }

    const toggle = languageToggleRef.current;
    const highlighted: HTMLElement[] = toggle ? [toggle] : [];
    const frame = requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      if (scroller) {
        const targets = [...scroller.querySelectorAll<HTMLElement>("[data-editor-anchor]")];
        const first = targets.find((element) => element.dataset.editorAnchor === anchor);
        if (first) {
          const top = first.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
          scroller.scrollTo({ top: scroller.scrollTop + top, behavior: "instant" });
        }
        highlighted.push(...targets.filter((element) => translationSync.anchors.includes(element.dataset.editorAnchor!)));
      }
      for (const element of highlighted) element.dataset.translationWritten = "true";
    });
    const clearHighlights = () => {
      for (const element of highlighted) delete element.dataset.translationWritten;
    };
    const timer = window.setTimeout(clearHighlights, 1800);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      clearHighlights();
    };
  }, [factBaseRef, languageToggleRef, scrollerRef, setActiveTab, setCollapsedExps, setViewMode, translationSync]);

  const emitPreviewTarget = useCallback((target: PreviewFollowTarget) => {
    const progress = target.progress === undefined ? undefined : Math.round(target.progress * 50) / 50;
    const normalized = { ...target, ...(progress === undefined ? {} : { progress }) };
    followCallbackRef.current?.(normalized);
  }, []);

  const targetForElement = useCallback(
    (element: Element) => {
      const scroller = scrollerRef.current;
      const block = element.closest<HTMLElement>("[data-editor-anchor]");
      if (!scroller || !block || !scroller.contains(block) || block.closest('[data-collapsed="true"]')) return;
      const anchor = block.dataset.editorAnchor;
      if (!anchor) return;
      const fallbacks: string[] = [];
      let current: HTMLElement | null = block;
      while (current && scroller.contains(current)) {
        const parentAnchor = current.dataset.editorAnchor;
        if (parentAnchor && parentAnchor !== anchor) fallbacks.push(parentAnchor);
        current = current.parentElement;
      }
      return { anchor, fallbackAnchors: [...new Set(fallbacks)] };
    },
    [scrollerRef],
  );

  const followEditingTarget = useCallback(
    (event: SyntheticEvent) => {
      if (!(event.target instanceof Element)) return;
      const target = targetForElement(event.target);
      if (!target) return;
      lastHoverAnchorRef.current = target.anchor;
      if (pendingFollowFrameRef.current !== undefined) {
        cancelAnimationFrame(pendingFollowFrameRef.current);
        pendingFollowFrameRef.current = undefined;
      }
      emitPreviewTarget({ ...target, source: "focus" });
    },
    [emitPreviewTarget, targetForElement],
  );

  const followHoverTarget = useCallback(
    (event: ReactPointerEvent) => {
      if (scrollingRef.current || !(event.target instanceof Element)) return;
      const target = targetForElement(event.target);
      if (!target || target.anchor === lastHoverAnchorRef.current) return;
      if (pendingHoverFrameRef.current !== undefined) cancelAnimationFrame(pendingHoverFrameRef.current);
      pendingHoverFrameRef.current = requestAnimationFrame(() => {
        pendingHoverFrameRef.current = undefined;
        if (scrollingRef.current) return;
        lastHoverAnchorRef.current = target.anchor;
        emitPreviewTarget({ ...target, source: "focus" });
      });
    },
    [emitPreviewTarget, targetForElement],
  );

  const scheduleScrollMeasure = useCallback(() => {
    if (!followCallbackRef.current || pendingFollowFrameRef.current !== undefined) return;
    pendingFollowFrameRef.current = requestAnimationFrame(() => {
      pendingFollowFrameRef.current = undefined;
      const scroller = scrollerRef.current;
      if (!scroller || !scroller.isConnected || scroller.clientWidth === 0 || scroller.clientHeight === 0) return;
      const visibleAnchors = Array.from(scroller.querySelectorAll<HTMLElement>("[data-editor-anchor]")).filter(
        (element) => !element.closest('[data-collapsed="true"]'),
      );
      if (visibleAnchors.length === 0) return;
      const bounds = scroller.getBoundingClientRect();
      const candidates = visibleAnchors
        .map((element) => {
          const target = targetForElement(element);
          if (!target) return undefined;
          const rect = element.getBoundingClientRect();
          let depth = 0;
          let parent: HTMLElement | null = element;
          while (parent && parent !== scroller) {
            depth += 1;
            parent = parent.parentElement;
          }
          return { ...target, top: rect.top, bottom: rect.bottom, depth };
        })
        .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== undefined);
      const target = selectEditorFollowTarget({ top: bounds.top + scroller.clientTop, height: scroller.clientHeight }, candidates);
      if (target) emitPreviewTarget(target);
    });
  }, [emitPreviewTarget, scrollerRef, targetForElement]);

  const followEditorScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    const now = performance.now();
    const currentScrollTop = scroller?.scrollTop ?? 0;
    const wasScrolling = scrollingRef.current;
    const delta = Math.abs(currentScrollTop - lastScrollTopRef.current);
    const dt = now - lastScrollAtRef.current;
    lastScrollTopRef.current = currentScrollTop;
    lastScrollAtRef.current = now;
    scrollingRef.current = true;

    if (pendingHoverFrameRef.current !== undefined) {
      cancelAnimationFrame(pendingHoverFrameRef.current);
      pendingHoverFrameRef.current = undefined;
    }
    if (scrollSettleTimerRef.current !== undefined) window.clearTimeout(scrollSettleTimerRef.current);
    scrollSettleTimerRef.current = window.setTimeout(() => {
      scrollSettleTimerRef.current = undefined;
      scrollingRef.current = false;
      if (scrollThrottleTimerRef.current !== undefined) {
        window.clearTimeout(scrollThrottleTimerRef.current);
        scrollThrottleTimerRef.current = undefined;
      }
      lastScrollTopRef.current = scrollerRef.current?.scrollTop ?? 0;
      lastScrollMeasureRef.current = performance.now();
      scheduleScrollMeasure();
    }, 140);

    if (!followCallbackRef.current) return;
    const isFastScroll = delta > 36 || (wasScrolling && dt < 80);
    if (isFastScroll) {
      if (scrollThrottleTimerRef.current !== undefined) {
        window.clearTimeout(scrollThrottleTimerRef.current);
        scrollThrottleTimerRef.current = undefined;
      }
      if (pendingFollowFrameRef.current !== undefined) {
        cancelAnimationFrame(pendingFollowFrameRef.current);
        pendingFollowFrameRef.current = undefined;
      }
      return;
    }

    const elapsed = now - lastScrollMeasureRef.current;
    const delayMs = elapsed >= 220 ? 18 : 220 - elapsed;
    if (scrollThrottleTimerRef.current === undefined) {
      scrollThrottleTimerRef.current = window.setTimeout(() => {
        scrollThrottleTimerRef.current = undefined;
        if (!scrollingRef.current) return;
        lastScrollMeasureRef.current = performance.now();
        scheduleScrollMeasure();
      }, delayMs);
    }
  }, [scheduleScrollMeasure, scrollerRef]);

  useLayoutEffect(() => {
    if (!issueNavigation || focusedIssueRequestRef.current === issueNavigation || activeTab !== "experiences") return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const experience = Array.from(scroller.querySelectorAll<HTMLElement>("[data-editor-anchor]")).find(
      (element) => element.dataset.editorAnchor === `experience:${issueNavigation.issue.experienceId}`,
    );
    const claim =
      experience &&
      Array.from(experience.querySelectorAll<HTMLElement>("[data-editor-anchor]")).find(
        (element) => element.dataset.editorAnchor === `claim:${issueNavigation.issue.claimId}`,
      );
    const field = claim?.querySelector<HTMLElement>(`[data-issue-field="${issueNavigation.field}"]`);
    const control = field?.matches("input, textarea") ? field : field?.querySelector<HTMLElement>("textarea, input");
    if (!control || control.matches(":disabled") || control.closest('[data-collapsed="true"], [inert]')) return;
    focusedIssueRequestRef.current = issueNavigation;
    if (pendingFollowFrameRef.current !== undefined) {
      cancelAnimationFrame(pendingFollowFrameRef.current);
      pendingFollowFrameRef.current = undefined;
    }
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" });
    emitPreviewTarget({
      anchor: `claim:${issueNavigation.issue.claimId}`,
      fallbackAnchors: [`experience:${issueNavigation.issue.experienceId}`],
      source: "focus",
    });
  }, [activeTab, collapsedExps, emitPreviewTarget, factBase, issueNavigation, scrollerRef, viewMode]);

  useEffect(
    () => () => {
      if (pendingFollowFrameRef.current !== undefined) cancelAnimationFrame(pendingFollowFrameRef.current);
      if (pendingHoverFrameRef.current !== undefined) cancelAnimationFrame(pendingHoverFrameRef.current);
      if (scrollSettleTimerRef.current !== undefined) window.clearTimeout(scrollSettleTimerRef.current);
      if (scrollThrottleTimerRef.current !== undefined) window.clearTimeout(scrollThrottleTimerRef.current);
    },
    [],
  );

  return {
    emitPreviewTarget,
    followEditingTarget,
    followHoverTarget,
    followEditorScroll,
  };
}
