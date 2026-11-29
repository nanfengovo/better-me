import { useUiPreferences } from "../lib/ui-preferences";
import { memo, useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, type SyntheticEvent } from "react";
import { scanClaim } from "@better-me/core";
import type {
  FactBase,
  Experience,
  FactClaim,
  FactClaimKind,
  Profile,
  TextStyleRange,
} from "@better-me/core";
import { TextFormattingField } from "./TextFormattingField";
import { TagListEditor } from "./TagListEditor";
import { ClaimKindSelector } from "./ClaimKindSelector";
import { Button, SelectMenu, useSortableList } from "../design-system";
import "../design-system/tokens.css";
import "../design-system/primitives.css";
import "./resume-design.css";
import { useConfirm } from "./ConfirmationDialog";
import { selectEditorFollowTarget } from "../lib/editor-follow";
import type { PreviewFollowTarget } from "../lib/preview-follow";
import { getIssueGuidance } from "../lib/issue-guidance";
import type { IssueNavigationRequest } from "../lib/issue-navigation";
import { updateResumeTraitSource } from "../lib/resume-translation";
import {
  Briefcase,
  User,
  Plus,
  Trash2,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Tag,
  Camera,
  MessageSquare,
} from "lucide-react";

type Props = {
  factBase: FactBase;
  onChange: (next: FactBase) => void;
  /** Open the Agent with an auditable quote from the resume editor. */
  onAskAgentReference?: (reference: { type: "resume_text"; text: string; sourceLabel: string }) => void;
  textStyles?: Record<string, TextStyleRange[]>;
  onTextStylesChange?: (key: string, ranges: TextStyleRange[]) => void;
  onPreviewTargetChange?: (target: PreviewFollowTarget) => void;
  issueNavigation?: IssueNavigationRequest | null;
  onDismissIssue?: () => void;
  writingFocus?: { key: string; experienceId?: string; locale: "zh" | "en"; requestId: number } | null;
  focusAnchor?: { anchor: string; requestId: number } | null;
  translationSync?: { requestId: number; mode: "bilingual" | "en"; anchors: string[] } | null;
};

type ViewMode = "bilingual" | "zh" | "en";

export const FactEditor = memo(function FactEditor({ factBase, onChange, onAskAgentReference, textStyles, onTextStylesChange, onPreviewTargetChange, issueNavigation, onDismissIssue, writingFocus, focusAnchor, translationSync }: Props) {
  const { t, locale } = useUiPreferences();
  const EXPERIENCE_TYPES = useMemo<{ value: Experience["type"]; label: string }[]>(() => [
    { value: "work", label: t("工作经历", "Work experience") },
    { value: "opensource", label: t("项目 / 开源经历", "Project / open-source") },
    { value: "education", label: t("教育经历", "Education") },
    { value: "other", label: t("其他经历", "Other experience") },
  ], [t]);
  const EXPERIENCE_BADGE_LABELS = useMemo<Record<Experience["type"], string>>(() => ({
    work: t("工作", "Work"),
    opensource: t("项目", "Project"),
    education: t("教育", "Education"),
    other: t("其他", "Other"),
  }), [t]);
  const sortableExperiences = useSortableList(factBase.experiences, (nextExperiences) => {
    onChange({ ...factBase, experiences: nextExperiences });
  });

  const confirm = useConfirm();
  const [activeTab, setActiveTab] = useState<"experiences" | "profile">("experiences");
  const languageToggleRef = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("zh");
  const [collapsedExps, setCollapsedExps] = useState<Record<string, boolean>>({});
  const [animatingExps, setAnimatingExps] = useState<Record<string, boolean>>({});
  const [newExperienceType, setNewExperienceType] = useState<Experience["type"]>("work");
  const [avatarError, setAvatarError] = useState("");
  const [deletedClaims, setDeletedClaims] = useState<Array<{ expId: string; claim: FactClaim; index: number }>>([]);
  const [selectedResumeText, setSelectedResumeText] = useState<{ text: string; sourceLabel: string } | null>(null);
  const factBaseRef = useRef(factBase);
  const onChangeRef = useRef(onChange);
  const avatarReadIdRef = useRef(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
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
  const collapseTimersRef = useRef<Map<string, number>>(new Map());
  const focusedIssueRequestRef = useRef<IssueNavigationRequest | null>(null);

  const captureResumeSelection = useCallback((event: SyntheticEvent) => {
    if (!onAskAgentReference) return;
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return;
    const start = target.selectionStart ?? 0;
    const end = target.selectionEnd ?? 0;
    if (end <= start) return;
    const text = target.value.slice(start, end).trim();
    if (!text) return;
    const fieldLabel = target.getAttribute("aria-label") || t("当前简历字段", "Current resume field");
    setSelectedResumeText({ text, sourceLabel: `简历 · ${fieldLabel}` });
  }, [onAskAgentReference, t]);

  const issueExperience = issueNavigation && factBase.experiences.find((item) => item.id === issueNavigation.issue.experienceId);
  const issueClaim = issueExperience?.claims.find((item) => item.id === issueNavigation?.issue.claimId);
  const issueGuidance = issueNavigation && getIssueGuidance(issueNavigation.issue.code, locale);
  const issueResolved = !!issueNavigation && !!issueClaim && (issueNavigation.issue.code === "missing_locale_en"
    ? !!issueClaim.text.en?.trim()
    : !scanClaim(issueClaim, issueNavigation.issue.experienceId).some((item) => item.code === issueNavigation.issue.code));
  const isIssueField = (expId: string, claimId: string, field: IssueNavigationRequest["field"]) =>
    issueNavigation?.issue.experienceId === expId && issueNavigation.issue.claimId === claimId && issueNavigation.field === field;

  useEffect(() => {
    if (!issueNavigation) { focusedIssueRequestRef.current = null; return; }
    setActiveTab("experiences");
    setCollapsedExps((previous) => ({ ...previous, [issueNavigation.issue.experienceId]: false }));
    if (issueNavigation.field === "text-zh") setViewMode((previous) => previous === "en" ? "zh" : previous);
    if (issueNavigation.field === "text-en") setViewMode((previous) => previous === "zh" ? "en" : previous);
  }, [issueNavigation]);

  useEffect(() => {
    factBaseRef.current = factBase;
    onChangeRef.current = onChange;
  }, [factBase, onChange]);

  useEffect(() => { followCallbackRef.current = onPreviewTargetChange; }, [onPreviewTargetChange]);

  useEffect(() => {
    if (!writingFocus) return;
    setActiveTab(writingFocus.experienceId ? "experiences" : "profile");
    if (writingFocus.experienceId) setCollapsedExps(previous => ({ ...previous, [writingFocus.experienceId!]: false }));
    setViewMode(previous => previous === "bilingual" ? previous : writingFocus.locale);
    const frame = requestAnimationFrame(() => {
      const input = [...(scrollerRef.current?.querySelectorAll<HTMLTextAreaElement>("textarea[data-writing-key]") ?? [])].find(el => el.dataset.writingKey === writingFocus.key);
      input?.focus({ preventScroll: true }); input?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [writingFocus]);

  useEffect(() => {
    if (!focusAnchor) return;
    const { anchor } = focusAnchor;
    if (anchor.startsWith("profile:") || anchor === "skills" || anchor === "targetRoles") {
      setActiveTab("profile");
    } else if (anchor.startsWith("experience:")) {
      const expId = anchor.slice("experience:".length);
      setActiveTab("experiences");
      setCollapsedExps(previous => ({ ...previous, [expId]: false }));
    } else if (anchor.startsWith("claim:")) {
      const claimId = anchor.slice("claim:".length);
      const ownerExp = factBase.experiences.find(exp => exp.claims.some(c => c.id === claimId));
      setActiveTab("experiences");
      if (ownerExp) setCollapsedExps(previous => ({ ...previous, [ownerExp.id]: false }));
    }
    const frame = requestAnimationFrame(() => {
      const target = [...(scrollerRef.current?.querySelectorAll<HTMLElement>("[data-editor-anchor]") ?? [])].find(el => el.dataset.editorAnchor === anchor);
      if (!target) return;
      target.scrollIntoView({ block: "center", behavior: "smooth" });
      const field = target.querySelector<HTMLElement>("textarea, input");
      field?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAnchor, factBase.experiences]);

  useEffect(() => {
    if (!translationSync) return;
    setViewMode(previous => previous === "zh" ? translationSync.mode : previous);
    const anchor = translationSync.anchors[0];
    if (anchor?.startsWith("profile:")) setActiveTab("profile");
    if (anchor?.startsWith("experience:") || anchor?.startsWith("claim:")) {
      setActiveTab("experiences");
      const experience = factBaseRef.current.experiences.find(exp =>
        anchor === `experience:${exp.id}` || exp.claims.some(claim => anchor === `claim:${claim.id}`));
      if (experience) setCollapsedExps(previous => ({ ...previous, [experience.id]: false }));
    }

    const toggle = languageToggleRef.current;
    const highlighted: HTMLElement[] = toggle ? [toggle] : [];
    const frame = requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      if (scroller) {
        const targets = [...scroller.querySelectorAll<HTMLElement>("[data-editor-anchor]")];
        const first = targets.find(element => element.dataset.editorAnchor === anchor);
        if (first) {
          const top = first.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
          scroller.scrollTo({ top: scroller.scrollTop + top, behavior: "instant" });
        }
        highlighted.push(...targets.filter(element => translationSync.anchors.includes(element.dataset.editorAnchor!)));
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
  }, [translationSync]);

  useEffect(() => () => {
    if (pendingFollowFrameRef.current !== undefined) cancelAnimationFrame(pendingFollowFrameRef.current);
  }, []);

  const emitPreviewTarget = useCallback((target: PreviewFollowTarget) => {
    const progress = target.progress === undefined ? undefined : Math.round(target.progress * 50) / 50;
    const normalized = { ...target, ...(progress === undefined ? {} : { progress }) };
    // A fresh object resumes following after independent preview browsing, even
    // when the same field or short scroll block is still the active target.
    followCallbackRef.current?.(normalized);
  }, []);

  const targetForElement = useCallback((element: Element) => {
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
  }, []);

  const followEditingTarget = useCallback((event: React.SyntheticEvent) => {
    if (!(event.target instanceof Element)) return;
    const target = targetForElement(event.target);
    if (!target) return;
    lastHoverAnchorRef.current = target.anchor;
    // Typing takes over from scroll even when the browser kept the same input focused.
    if (pendingFollowFrameRef.current !== undefined) {
      cancelAnimationFrame(pendingFollowFrameRef.current);
      pendingFollowFrameRef.current = undefined;
    }
    emitPreviewTarget({ ...target, source: "focus" });
  }, [emitPreviewTarget, targetForElement]);

  const followHoverTarget = useCallback((event: React.PointerEvent) => {
    if (scrollingRef.current) return;
    if (!(event.target instanceof Element)) return;
    const target = targetForElement(event.target);
    if (!target) return;
    if (target.anchor === lastHoverAnchorRef.current) return;
    if (pendingHoverFrameRef.current !== undefined) {
      cancelAnimationFrame(pendingHoverFrameRef.current);
    }
    pendingHoverFrameRef.current = requestAnimationFrame(() => {
      pendingHoverFrameRef.current = undefined;
      if (scrollingRef.current) return;
      lastHoverAnchorRef.current = target.anchor;
      emitPreviewTarget({ ...target, source: "focus" });
    });
  }, [emitPreviewTarget, targetForElement]);

  const scheduleScrollMeasure = useCallback(() => {
    if (!followCallbackRef.current || pendingFollowFrameRef.current !== undefined) return;
    pendingFollowFrameRef.current = requestAnimationFrame(() => {
      pendingFollowFrameRef.current = undefined;
      const scroller = scrollerRef.current;
      if (!scroller || !scroller.isConnected || scroller.clientWidth === 0 || scroller.clientHeight === 0) return;
      const visibleAnchors = Array.from(scroller.querySelectorAll<HTMLElement>("[data-editor-anchor]"))
        .filter((element) => !element.closest('[data-collapsed="true"]'));
      if (visibleAnchors.length === 0) return;
      const bounds = scroller.getBoundingClientRect();
      const candidates = visibleAnchors.map((element) => {
        const target = targetForElement(element);
        if (!target) return undefined;
        const rect = element.getBoundingClientRect();
        let depth = 0;
        let parent: HTMLElement | null = element;
        while (parent && parent !== scroller) { depth += 1; parent = parent.parentElement; }
        return { ...target, top: rect.top, bottom: rect.bottom, depth };
      }).filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== undefined);
      const target = selectEditorFollowTarget({ top: bounds.top + scroller.clientTop, height: scroller.clientHeight }, candidates);
      if (target) emitPreviewTarget(target);
    });
  }, [emitPreviewTarget, targetForElement]);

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
    if (scrollSettleTimerRef.current !== undefined) {
      window.clearTimeout(scrollSettleTimerRef.current);
    }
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
    const isFastScroll = delta > 48 || (wasScrolling && dt < 80);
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
    if (elapsed >= 220) {
      if (scrollThrottleTimerRef.current !== undefined) {
        window.clearTimeout(scrollThrottleTimerRef.current);
        scrollThrottleTimerRef.current = undefined;
      }
      lastScrollMeasureRef.current = now;
      scheduleScrollMeasure();
    } else if (scrollThrottleTimerRef.current === undefined) {
      scrollThrottleTimerRef.current = window.setTimeout(() => {
        scrollThrottleTimerRef.current = undefined;
        if (!scrollingRef.current) return;
        lastScrollMeasureRef.current = performance.now();
        scheduleScrollMeasure();
      }, 220 - elapsed);
    }
  }, [scheduleScrollMeasure]);

  const experienceTarget = (id: string): PreviewFollowTarget => ({ anchor: `experience:${id}`, source: "focus" });

  useLayoutEffect(() => {
    if (!issueNavigation || focusedIssueRequestRef.current === issueNavigation || activeTab !== "experiences") return;
    const scroller = scrollerRef.current;
    if (!scroller) return;
    // Compare imported IDs as attribute values, never interpolate them into selectors.
    const experience = Array.from(scroller.querySelectorAll<HTMLElement>("[data-editor-anchor]"))
      .find((element) => element.dataset.editorAnchor === `experience:${issueNavigation.issue.experienceId}`);
    const claim = experience && Array.from(experience.querySelectorAll<HTMLElement>("[data-editor-anchor]"))
      .find((element) => element.dataset.editorAnchor === `claim:${issueNavigation.issue.claimId}`);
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
    emitPreviewTarget({ anchor: `claim:${issueNavigation.issue.claimId}`, fallbackAnchors: [`experience:${issueNavigation.issue.experienceId}`], source: "focus" });
  }, [issueNavigation, activeTab, collapsedExps, viewMode, factBase, emitPreviewTarget]);

  useEffect(() => () => {
    avatarReadIdRef.current += 1;
    if (pendingHoverFrameRef.current !== undefined) {
      cancelAnimationFrame(pendingHoverFrameRef.current);
    }
    if (scrollSettleTimerRef.current !== undefined) {
      window.clearTimeout(scrollSettleTimerRef.current);
    }
    if (scrollThrottleTimerRef.current !== undefined) {
      window.clearTimeout(scrollThrottleTimerRef.current);
    }
    for (const timer of collapseTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    collapseTimersRef.current.clear();
  }, []);

  const toggleExpCollapse = (id: string) => {
    const existingTimer = collapseTimersRef.current.get(id);
    if (existingTimer !== undefined) window.clearTimeout(existingTimer);
    setAnimatingExps((prev) => ({ ...prev, [id]: true }));
    const timer = window.setTimeout(() => {
      collapseTimersRef.current.delete(id);
      setAnimatingExps((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }, 220);
    collapseTimersRef.current.set(id, timer);
    setCollapsedExps((prev) => ({
      ...prev,
      [id]: !(prev[id] ?? (factBaseRef.current.experiences.findIndex((item) => item.id === id) > 0)),
    }));
    emitPreviewTarget(experienceTarget(id));
  };

  // --- Profile Helpers ---
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const updateProfile = useCallback((updater: (p: Profile) => Profile) => {
    const current = factBaseRef.current;
    const next = { ...current, profile: updater(current.profile) };
    factBaseRef.current = next;
    onChangeRef.current(next);
  }, []);

  function updateTraitSource(index: number, value?: string) {
    updateProfile(profile => updateResumeTraitSource(profile, index, value));
  }

  function updateTraitEnglish(source: string, value: string) {
    if (!source.trim()) return;
    updateProfile(profile => {
      const translations = { ...profile.traitTranslations, [source]: value };
      if (!value.trim()) delete translations[source];
      return { ...profile, traitTranslations: translations };
    });
  }

  const readAvatar = useCallback((file: File) => {
    if (!file.type.startsWith("image/")) {
      setAvatarError(t("请选择图片文件。", "Choose an image file."));
      return;
    }
    const readId = ++avatarReadIdRef.current;
    setAvatarError("");
    const reader = new FileReader();
    reader.onload = () => {
      if (readId !== avatarReadIdRef.current) return;
      if (typeof reader.result !== "string") {
        setAvatarError(t("图片读取失败，请重新选择。", "The image could not be read. Choose it again."));
        return;
      }
      const dataUrl = reader.result;
      updateProfile((profile) => ({ ...profile, avatarUrl: dataUrl }));
    };
    reader.onerror = () => {
      if (readId === avatarReadIdRef.current) setAvatarError(t("图片读取失败，请重新选择。", "The image could not be read. Choose it again."));
    };
    reader.readAsDataURL(file);
  }, [updateProfile, t]);

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    readAvatar(file);
    e.target.value = "";
  };

  useEffect(() => {
    if (activeTab !== "profile") return;
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target;
      // Other pages stay mounted; their screenshots must never become an avatar.
      if (!(target instanceof HTMLElement) || !scrollerRef.current?.contains(target)
        || !scrollerRef.current.getClientRects().length
        || target.closest("input, textarea, select") || target.isContentEditable) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item) continue;
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            readAvatar(file);
            break;
          }
        }
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [activeTab, readAvatar]);

  // --- Experiences Helpers ---
  const updateExperiences = (updater: (exps: Experience[]) => Experience[]) => {
    const current = factBaseRef.current;
    const next = { ...current, experiences: updater(current.experiences) };
    factBaseRef.current = next;
    onChangeRef.current(next);
  };

  const addExperience = () => {
    const newExp: Experience = {
      id: crypto.randomUUID(),
      type: newExperienceType,
      org: { zh: "", en: "" },
      title: { zh: "", en: "" },
      start: "",
      end: "",
      techStack: [],
      claims: [],
    };
    updateExperiences((exps) => [newExp, ...exps]);
  };

  const deleteExperience = async (id: string) => {
    if (await confirm(t("确定要删除这条经历及其所有事实要点吗？", "Delete this experience and all its fact entries?"), { title: t("删除经历", "Delete experience"), confirmLabel: t("删除经历", "Delete experience"), danger: true })) {
      setDeletedClaims((previous) => previous.filter((item) => item.expId !== id));
      updateExperiences((exps) => exps.filter((e) => e.id !== id));
    }
  };

  const addClaim = (expId: string) => {
    const newClaim: FactClaim = {
      id: crypto.randomUUID(),
      kind: "action",
      text: { zh: "", en: "" },
      tags: [],
    };
    updateExperiences((exps) =>
      exps.map((e) =>
        e.id === expId ? { ...e, claims: [...e.claims, newClaim] } : e,
      ),
    );
  };

  const updateClaim = (
    expId: string,
    claimId: string,
    updater: (c: FactClaim) => FactClaim,
  ) => {
    updateExperiences((exps) =>
      exps.map((e) => {
        if (e.id !== expId) return e;
        return {
          ...e,
          claims: e.claims.map((c) => (c.id === claimId ? updater(c) : c)),
        };
      }),
    );
  };

  const deleteClaim = (expId: string, claimId: string) => {
    const experience = factBaseRef.current.experiences.find(item => item.id === expId);
    const index = experience?.claims.findIndex(item => item.id === claimId) ?? -1;
    const claim = experience?.claims[index];
    if (!claim) return;
    setDeletedClaims(previous => [...previous, { expId, claim, index }]);
    updateExperiences((exps) =>
      exps.map((e) => {
        if (e.id !== expId) return e;
        return {
          ...e,
          claims: e.claims.filter((c) => c.id !== claimId),
        };
      }),
    );
  };

  return (
    <section
      onPointerDownCapture={followEditingTarget}
      onFocusCapture={followEditingTarget}
      onPointerOverCapture={followHoverTarget}
      onSelectCapture={captureResumeSelection}
      onMouseUpCapture={captureResumeSelection}
      onKeyUpCapture={captureResumeSelection}
      className="fact-editor flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--color-line)] bg-[var(--color-panel)] shadow-sm"
    >
      {deletedClaims.length > 0 && <div className="workspace-notice" role="status">
        <span>{t(`已删除 ${deletedClaims.length} 条要点。离开编辑器前可逐条撤销。`, `${deletedClaims.length} entries deleted. Undo is available until leaving the editor.`)}</span>
        <button type="button" disabled={!factBase.experiences.some(experience => experience.id === deletedClaims[deletedClaims.length - 1]?.expId)} onClick={() => {
          const removed = deletedClaims[deletedClaims.length - 1];
          if (!removed) return;
          updateExperiences(experiences => experiences.map(experience => {
            if (experience.id !== removed.expId || experience.claims.some(claim => claim.id === removed.claim.id)) return experience;
            const claims = [...experience.claims]; claims.splice(Math.min(removed.index, claims.length), 0, removed.claim);
            return { ...experience, claims };
          }));
          setDeletedClaims(previous => previous.slice(0, -1));
        }}>{t("撤销上次删除", "Undo last deletion")}</button>
        <button type="button" onClick={() => setDeletedClaims([])}>{t("关闭提示", "Dismiss")}</button>
      </div>}
      {/* Editor Header */}
      <div className="flex flex-nowrap items-center justify-between gap-2 border-b border-[var(--color-line)] px-5 py-3.5 bg-slate-50/50">
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-x-auto">
          <div role="tablist" aria-label={t("编辑分区", "Editor sections")} className="flex shrink-0 flex-nowrap rounded-lg border border-[var(--color-line)] bg-white p-0.5 shadow-xs">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "experiences"}
              onClick={() => {
                setActiveTab("experiences");
                const first = factBase.experiences[0];
                if (first) emitPreviewTarget(experienceTarget(first.id));
              }}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "experiences"
                  ? "bg-[var(--color-accent)] text-white shadow-xs"
                  : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
              }`}
            >
              <Briefcase className="h-3.5 w-3.5" />
              <span>{t("经历与成果", "Experience & achievements")}</span>
              <span className={`ml-1 rounded-full px-1.5 py-0.2 text-[10px] ${activeTab === "experiences" ? "bg-white/20 text-white" : "bg-slate-200/70 text-slate-700"}`}>
                {factBase.experiences.length}
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "profile"}
              onClick={() => { setActiveTab("profile"); emitPreviewTarget({ anchor: "profile", source: "focus" }); }}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "profile"
                  ? "bg-[var(--color-accent)] text-white shadow-xs"
                  : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
              }`}
            >
              <User className="h-3.5 w-3.5" />
              <span>{t("个人信息", "Personal information")}</span>
            </button>
          </div>
        </div>

        {/* Bilingual / Locale Toggle */}
        <div ref={languageToggleRef} className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-ink-muted)]" aria-describedby="editor-fields-help">
          <SelectMenu
            appearance="ghost"
            align="right"
            triggerClassName="editor-language-select"
            ariaLabel={t("编辑语言", "Editing language")}
            value={viewMode}
            options={[
              { value: "zh", label: t("仅中文", "Chinese only") },
              { value: "en", label: t("仅英文", "English only") },
              { value: "bilingual", label: t("中英双语", "Chinese & English") },
            ]}
            onChange={(next) => setViewMode(next as ViewMode)}
          />
          <p id="editor-fields-help" className="sr-only">{t("仅切换编辑字段，不自动翻译；导出语言在顶部设置。", "Switches editing fields without translation. Set the export language above.")}</p>
        </div>
      </div>

      {onAskAgentReference && selectedResumeText && (
        <div className="fact-quote-banner no-print">
          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--ui-accent)]" />
          <span className="min-w-0 flex-1 truncate" title={selectedResumeText.text}>
            {t("已选中简历内容：", "Resume text selected: ")}{selectedResumeText.text}
          </span>
          <button
            type="button"
            className="fact-quote-banner-cta"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onAskAgentReference({ type: "resume_text", ...selectedResumeText })}
          >
            {t("在伴侣中提问", "Ask in Companion")}
          </button>
          <button type="button" className="fact-quote-banner-clear" onClick={() => setSelectedResumeText(null)} aria-label={t("清除引用", "Clear quote")}>×</button>
        </div>
      )}

      {issueNavigation && issueGuidance && (
        <aside className={`issue-guide no-print ${issueResolved ? "resolved" : ""}`} aria-label={t("内容检查修改指引", "Content review guidance")} id="content-issue-guidance">
          <div className="issue-guide-heading"><strong>{issueResolved ? t("此项已处理 · ", "Resolved · ") : t("修改指引 · ", "Editing guidance · ")}{issueGuidance.title}</strong><button type="button" aria-label={t("关闭修改指引", "Close editing guidance")} onClick={onDismissIssue}>×</button></div>
          {!issueClaim ? <p role="status">{t("这条要点已删除或不在当前文档中，请重新选择检查项。", "This entry was deleted or is unavailable in the current document. Select another review item.")}</p> : <>
            <p className="issue-guide-context">{issueExperience?.org.zh || issueExperience?.org.en || t("当前经历", "Current experience")}{t(` · 第 ${(issueExperience?.claims.findIndex((item) => item.id === issueClaim.id) ?? 0) + 1} 条要点`, ` · Entry ${(issueExperience?.claims.findIndex((item) => item.id === issueClaim.id) ?? 0) + 1}`)}</p>
            <p role="status" aria-live="polite">{issueResolved ? t("当前草稿已不再触发这项提醒。请核对真实内容，并按保存设置保存修改。", "The current draft no longer triggers this warning. Verify the facts and save using your selected settings.") : issueGuidance.description}</p>
            {!issueResolved && (issueNavigation.field === "value" || issueNavigation.field === "unit") && <p>{t("请先填写有效数值与单位，再核对并确认量化。", "Enter a valid value and unit, then verify the metric before confirming it.")}</p>}
            <details key={issueNavigation.requestId}><summary>{t("查看具体修改步骤", "View editing steps")}</summary><ol>{issueGuidance.steps.map((step) => <li key={step}>{step}</li>)}</ol>{issueGuidance.example && <p>{issueGuidance.example}</p>}</details>
          </>}
        </aside>
      )}
      {/* Editor Content Area */}
      <div ref={scrollerRef} onScroll={followEditorScroll} className="fact-editor-scroller min-h-0 flex-1 overflow-y-auto p-5 space-y-5">
        {activeTab === "profile" ? (
          /* ================= Profile Editor ================= */
          <div data-editor-anchor="profile" className="space-y-6 max-w-2xl mx-auto py-2">
            <div className="rounded-xl border border-[var(--color-line)] bg-white p-5 shadow-xs space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-3">
                <User className="h-4 w-4 text-[var(--color-accent)]" />
                {t("基本个人信息", "Basic information")}</h3>

              {/* Avatar Photo Section */}
              <div data-editor-anchor="profile:photo" className="flex items-center gap-4 border-b border-slate-100 pb-4">
                <div className="relative group shrink-0">
                  {factBase.profile.avatarUrl ? (
                    <img
                      src={factBase.profile.avatarUrl}
                      alt="Avatar"
                      className="h-20 w-16 rounded-lg border border-slate-300 object-cover shadow-xs"
                    />
                  ) : (
                    <div className="flex h-20 w-16 flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 text-slate-400">
                      <User className="h-6 w-6" />
                      <span className="text-[10px] mt-1 font-medium">{t("无头像", "No photo")}</span>
                    </div>
                  )}
                </div>
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center gap-2">
                    <input
                      type="file"
                      ref={avatarInputRef}
                      onChange={handleAvatarUpload}
                      accept="image/*"
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => avatarInputRef.current?.click()}
                      className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 transition"
                    >
                      <Camera className="h-3.5 w-3.5 text-slate-500" />
                      <span>{factBase.profile.avatarUrl ? t("更换照片", "Change photo") : t("上传个人头像", "Upload photo")}</span>
                    </button>
                    {factBase.profile.avatarUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          avatarReadIdRef.current += 1;
                          setAvatarError("");
                          updateProfile((p) => ({ ...p, avatarUrl: undefined }));
                        }}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 transition"
                      >
                        {t("移除", "Remove")}</button>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400">{t("上传或粘贴 JPG / PNG。在「设计」中控制显示，随简历保存。", "Upload or paste a JPG / PNG. Control visibility in Design; saved with your resume.")}</p>
                  {avatarError && <p role="alert" className="text-xs text-rose-700">{avatarError}</p>}
                </div>
              </div>

              <div data-editor-anchor="profile:displayName" className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(viewMode === "bilingual" || viewMode === "zh") && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {t("中文姓名", "Name in Chinese")}</label>
                    <TextFormattingField
                      label={t("中文姓名", "Name in Chinese")}
                      rows={1}
                      ranges={textStyles?.["profile:displayName:zh"]}
                      onStylesChange={onTextStylesChange ? (ranges) => onTextStylesChange("profile:displayName:zh", ranges) : undefined}
                      value={factBase.profile.displayName.zh}
                      onChange={(value) =>
                        updateProfile((p) => ({
                          ...p,
                          displayName: { ...p.displayName, zh: value },
                        }))
                      }
                    />
                  </div>
                )}

                {(viewMode === "bilingual" || viewMode === "en") && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {t("英文姓名 (English Name)", "Name in English")}</label>
                    <TextFormattingField
                      label={t("英文姓名", "Name in English")}
                      rows={1}
                      ranges={textStyles?.["profile:displayName:en"]}
                      onStylesChange={onTextStylesChange ? (ranges) => onTextStylesChange("profile:displayName:en", ranges) : undefined}
                      value={factBase.profile.displayName.en ?? ""}
                      onChange={(value) =>
                        updateProfile((p) => ({
                          ...p,
                          displayName: { ...p.displayName, en: value },
                        }))
                      }
                    />
                  </div>
                )}
              </div>

              {/* Headline */}
              <div data-editor-anchor="profile:headline" className="space-y-3 pt-1">
                {(viewMode === "bilingual" || viewMode === "zh") && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      {t("个人定位 / 一句话简介 (中文)", "Headline / short introduction (Chinese)")}</label>
                    <TextFormattingField
                      label={t("中文个人定位", "Headline in Chinese")}
                      writingKey={JSON.stringify(["profile_headline", "zh"])}
                      rows={1}
                      ranges={textStyles?.["profile:headline:zh"]}
                      onStylesChange={onTextStylesChange ? (ranges) => onTextStylesChange("profile:headline:zh", ranges) : undefined}
                      value={factBase.profile.headline?.zh ?? ""}
                      onChange={(value) =>
                        updateProfile((p) => ({
                          ...p,
                          headline: {
                            zh: value,
                            en: p.headline?.en ?? "",
                          },
                        }))
                      }
                      placeholder={t("例如：产品设计师 · 专注用户体验", "For example: Product Designer · Focused on user experience")}
                    />
                  </div>
                )}

                {(viewMode === "bilingual" || viewMode === "en") && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Professional Headline (English)
                    </label>
                    <TextFormattingField
                      label={t("英文个人定位", "Headline in English")}
                      writingKey={JSON.stringify(["profile_headline", "en"])}
                      rows={1}
                      ranges={textStyles?.["profile:headline:en"]}
                      onStylesChange={onTextStylesChange ? (ranges) => onTextStylesChange("profile:headline:en", ranges) : undefined}
                      value={factBase.profile.headline?.en ?? ""}
                      onChange={(value) =>
                        updateProfile((p) => ({
                          ...p,
                          headline: {
                            zh: p.headline?.zh ?? "",
                            en: value,
                          },
                        }))
                      }
                      placeholder="e.g. Industrial Software Engineer · Industrial AI Practitioner"
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                {([
                  { field: "education", zh: t("学历（中文）", "Education (Chinese)"), en: t("学历（英文）", "Education (English)") },
                  { field: "location", zh: t("所在城市（中文）", "Location (Chinese)"), en: t("所在城市（英文）", "Location (English)") },
                ] as const).map(({ field, zh, en }) => (
                  <div key={field} data-editor-anchor={`profile:${field}`} className="space-y-2">
                    {viewMode !== "en" && (
                      <label className="block text-xs font-semibold text-slate-700">
                        {zh}
                        <input
                          type="text"
                          value={factBase.profile[field]?.zh ?? ""}
                          onChange={event => {
                            const value = event.target.value;
                            updateProfile(profile => ({
                              ...profile,
                              [field]: { ...profile[field], zh: value },
                            }));
                          }}
                          className="mt-1 w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
                        />
                      </label>
                    )}
                    {viewMode !== "zh" && (
                      <label className="block text-xs font-semibold text-slate-700">
                        {en}
                        <input
                          type="text"
                          value={factBase.profile[field]?.en ?? ""}
                          onChange={event => {
                            const value = event.target.value;
                            updateProfile(profile => ({
                              ...profile,
                              [field]: { zh: profile[field]?.zh ?? "", en: value },
                            }));
                          }}
                          className="mt-1 w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
                        />
                      </label>
                    )}
                  </div>
                ))}
              </div>

              {/* Contact */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                <div data-editor-anchor="profile:email">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t("邮箱 (Email)", "Email")}</label>
                  <input
                    type="email"
                    value={factBase.profile.email ?? ""}
                    onChange={(e) =>
                      updateProfile((p) => ({ ...p, email: e.target.value.trim() || undefined }))
                    }
                    className="w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
                    placeholder="name@example.com"
                  />
                </div>
                <div data-editor-anchor="profile:phone">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t("电话 (Phone)", "Phone")}</label>
                  <input
                    type="text"
                    value={factBase.profile.phone ?? ""}
                    onChange={(e) =>
                      updateProfile((p) => ({ ...p, phone: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
                    placeholder="+86 138-0000-0000"
                  />
                </div>
              </div>
            </div>

            {/* Career Goals & Constraints */}
            <div className="rounded-xl border border-[var(--color-line)] bg-white p-5 shadow-xs space-y-4">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-3">
                <Tag className="h-4 w-4 text-[var(--color-accent)]" />
                {t("求职偏好与硬性红线 (SSOT)", "Job preferences & firm constraints (SSOT)")}</h3>

              <div data-editor-anchor="profile:targetRoles" className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-slate-700">{t("目标岗位", "Target roles")}</h4>
                  <button type="button" onClick={() => updateProfile((profile) => ({ ...profile, targetRoles: [...profile.targetRoles, { zh: "", en: "" }] }))} className="text-xs font-medium text-[var(--color-accent)]">{t("+ 添加目标岗位", "+ Add target role")}</button>
                </div>
                {factBase.profile.targetRoles.map((role, index) => (
                  <div key={index} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
                    <div className="grid flex-1 gap-2 sm:grid-cols-2">
                      {viewMode !== "en" && (
                        <div>
                          <label htmlFor={`target-role-zh-${index}`} className="mb-1 block text-[11px] text-slate-600">{t("目标岗位（中文）", "Target role (Chinese)")}</label>
                          <input id={`target-role-zh-${index}`} value={role.zh} placeholder={t("填写实际目标岗位", "Enter your actual target role")} onChange={(event) => updateProfile((profile) => ({ ...profile, targetRoles: profile.targetRoles.map((item, itemIndex) => itemIndex === index ? { ...item, zh: event.target.value } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                        </div>
                      )}
                      {viewMode !== "zh" && (
                        <div>
                          <label htmlFor={`target-role-en-${index}`} className="mb-1 block text-[11px] text-slate-600">Target role (English)</label>
                          <input id={`target-role-en-${index}`} value={role.en ?? ""} placeholder="Optional English role" onChange={(event) => updateProfile((profile) => ({ ...profile, targetRoles: profile.targetRoles.map((item, itemIndex) => itemIndex === index ? { ...item, en: event.target.value } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                        </div>
                      )}
                    </div>
                    <button type="button" aria-label={t(`删除第 ${index + 1} 个目标岗位`, `Delete target role ${index + 1}`)} onClick={() => updateProfile((profile) => ({ ...profile, targetRoles: profile.targetRoles.filter((_, itemIndex) => itemIndex !== index) }))} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
              </div>

              <div data-editor-anchor="profile:traits" className="space-y-2 border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-slate-700">{t("核心优势与专长", "Strengths & expertise")}</h4>
                  <button type="button" onClick={() => {
                    if (viewMode === "en") setViewMode("bilingual");
                    updateProfile(profile => ({ ...profile, traits: [...profile.traits, ""] }));
                  }} className="text-xs font-medium text-[var(--color-accent)]">{t("+ 添加优势", "+ Add strength")}</button>
                </div>
                {factBase.profile.traits.map((trait, index) => (
                  <div key={index} className="flex items-end gap-2">
                    <div className="grid min-w-0 flex-1 gap-2">
                      {viewMode !== "en" && (
                        <input aria-label={t(`第 ${index + 1} 条核心优势`, `Strength ${index + 1}`)} value={trait} placeholder={t("填写有经历或作品支持的优势", "Enter a strength supported by experience or work samples")} onChange={event => updateTraitSource(index, event.target.value)} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                      )}
                      {viewMode !== "zh" && (
                        <label className="block text-xs text-slate-600">
                          {t("核心优势（英文）", "Key competency (English)")}
                          <input value={Object.hasOwn(factBase.profile.traitTranslations ?? {}, trait) ? factBase.profile.traitTranslations?.[trait] ?? "" : ""} placeholder="Optional English competency" disabled={!trait.trim()} onChange={event => updateTraitEnglish(trait, event.target.value)} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                        </label>
                      )}
                    </div>
                    <button type="button" aria-label={t(`删除第 ${index + 1} 条核心优势`, `Delete strength ${index + 1}`)} onClick={() => updateTraitSource(index)} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
                <p className="text-[11px] text-slate-500">{t("支持中英文对照；可通过顶部「生成英文简历」自动生成英文表达，也可在此直接微调。", "Supports Chinese/English; generate drafts via “Generate English resume” or edit directly here.")}</p>
              </div>

              <div data-editor-anchor="profile:links" className="space-y-2 border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold text-slate-700">{t("作品与个人链接", "Portfolio & personal links")}</h4>
                  <button type="button" onClick={() => updateProfile((profile) => ({ ...profile, links: [...profile.links, { label: "", url: "" }] }))} className="text-xs font-medium text-[var(--color-accent)]">{t("+ 添加链接", "+ Add link")}</button>
                </div>
                {factBase.profile.links.map((link, index) => (
                  <div key={index} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
                    <div className="grid flex-1 gap-2">
                      <input aria-label={t(`第 ${index + 1} 个链接名称`, `Link ${index + 1} label`)} value={link.label} placeholder={t("链接名称，如 GitHub / 作品集", "Link label, such as GitHub / Portfolio")} onChange={(event) => updateProfile((profile) => ({ ...profile, links: profile.links.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                      <input type="url" aria-label={t(`第 ${index + 1} 个链接地址`, `Link ${index + 1} URL`)} value={link.url} placeholder="https://" onChange={(event) => updateProfile((profile) => ({ ...profile, links: profile.links.map((item, itemIndex) => itemIndex === index ? { ...item, url: event.target.value.trim() } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                    </div>
                    <button type="button" aria-label={t(`删除第 ${index + 1} 个链接`, `Delete link ${index + 1}`)} onClick={() => updateProfile((profile) => ({ ...profile, links: profile.links.filter((_, itemIndex) => itemIndex !== index) }))} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
              </div>

              {/* Salary Range */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {t("期望薪资范围 (K / 月)", "Expected salary (thousands / month)")}</label>
                <div className="flex items-center gap-2 max-w-xs">
                  <input
                    type="number"
                    aria-label={t("最低期望薪资 (K/月)", "Minimum expected salary (K/month)")}
                    value={factBase.profile.salaryRange?.minK ?? 20}
                    onChange={(e) =>
                      updateProfile((p) => ({
                        ...p,
                        salaryRange: {
                          minK: Number(e.target.value),
                          maxK: p.salaryRange?.maxK ?? 28,
                          currency: "CNY",
                        },
                      }))
                    }
                    className="w-24 rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]"
                  />
                  <span className="text-slate-400">{t("至", "to")}</span>
                  <input
                    type="number"
                    aria-label={t("最高期望薪资 (K/月)", "Maximum expected salary (K/month)")}
                    value={factBase.profile.salaryRange?.maxK ?? 28}
                    onChange={(e) =>
                      updateProfile((p) => ({
                        ...p,
                        salaryRange: {
                          minK: p.salaryRange?.minK ?? 20,
                          maxK: Number(e.target.value),
                          currency: "CNY",
                        },
                      }))
                    }
                    className="w-24 rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]"
                  />
                  <span className="text-xs text-slate-500 font-medium">K / CNY</span>
                </div>
              </div>

              {/* Constraints */}
              <div data-editor-anchor="profile:constraints">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  {t("求职红线约束（绝不妥协的原则）", "Firm job constraints")}</label>
                <TagListEditor
                  tags={factBase.profile.constraints}
                  onChange={(nextConstraints) =>
                    updateProfile((p) => ({ ...p, constraints: nextConstraints }))
                  }
                  variant="warning"
                  pillShape="pill"
                  addLabel={t("添加约束", "Add constraint")}
                  placeholder={t("输入约束规则 (例如：0出差、0Oncall)", "Enter constraint (e.g. no travel, no on-call)")}
                  ariaLabel={t("求职红线约束", "Job constraints")}
                  inputAriaLabel={t("约束规则名称", "Constraint rule name")}
                />
              </div>
            </div>
          </div>
        ) : (
          /* ================= Experiences Editor ================= */
          <div className="space-y-4">
            <div className="fact-section-header">
              <p className="sr-only">
                {t("新增内容保持空白，补齐必填字段后保存。未核实的量化不会投影到最终简历。", "New entries start blank. Complete required fields before saving. Unverified metrics stay out of the final resume.")}</p>
              <div className="fact-section-heading">
                <h3 className="fact-section-title">{t("工作与项目经历", "Experiences")}</h3>
                <span className="fact-section-count" aria-label={t(`共 ${factBase.experiences.length} 段经历`, `${factBase.experiences.length} experiences`)}>
                  {factBase.experiences.length}
                </span>
              </div>
              <div className="fact-section-actions">
                <SelectMenu
                  appearance="control"
                  triggerClassName="fact-type-select"
                  ariaLabel={t("新增经历类型", "New experience type")}
                  value={newExperienceType}
                  options={EXPERIENCE_TYPES}
                  onChange={(value) => setNewExperienceType(value as Experience["type"])}
                />
                <Button variant="tinted" size="sm" className="fact-add-experience-btn" onClick={addExperience}>
                  <Plus size={14} aria-hidden="true" />
                  {t("新增经历", "Add experience")}
                </Button>
              </div>
            </div>

            {factBase.experiences.map((exp, index) => {
              const isCollapsed = collapsedExps[exp.id] ?? (index > 0);
              const sortItemProps = sortableExperiences.getItemProps(exp.id, index);
              const sortHandleProps = sortableExperiences.getHandleProps(exp.id, index);
              const showFactCount = exp.type !== "education" || exp.claims.length > 0;

              return (
                <article
                  key={exp.id}
                  ref={sortItemProps.ref}
                  style={sortItemProps.style}
                  data-dragging={sortItemProps["data-dragging"]}
                  data-sorting={sortItemProps["data-sorting"]}
                  data-editor-anchor={`experience:${exp.id}`}
                  className="bm-sortable-item rounded-xl border border-[var(--color-line)] bg-white shadow-xs"
                >
                  {/* Experience Card Header */}
                  <div className="rounded-t-[11px] flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-3">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <button
                        type="button"
                        className="bm-drag-handle"
                        aria-label={t("拖动或按上下方向键调整顺序", "Drag or use arrow keys to reorder")}
                        title={t("拖动排序（支持方向键 ↑ ↓）", "Drag to reorder (or press ↑ ↓)")}
                        {...sortHandleProps}
                      >
                        <GripVertical size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-expanded={!isCollapsed}
                        onClick={() => toggleExpCollapse(exp.id)}
                        className="flex items-center gap-2 text-left min-w-0 flex-1"
                      >
                        <ChevronRight
                          data-expanded={isCollapsed ? "false" : "true"}
                          className="bm-exp-chevron h-4 w-4 shrink-0 text-slate-400"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-sm text-slate-900 truncate">
                              {(viewMode === "en" ? exp.org.en || exp.org.zh : exp.org.zh || exp.org.en) || t("机构 / 学校待填写", "Organization / school not entered")}
                            </span>
                            <span className="bm-exp-badge" data-type={exp.type}>
                              {EXPERIENCE_BADGE_LABELS[exp.type]}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 truncate">
                            {(viewMode === "en" ? exp.title.en || exp.title.zh : exp.title.zh || exp.title.en) || t("职位 / 学位待填写", "Role / degree not entered")}
                            {(viewMode === "en" ? exp.projectName?.en || exp.projectName?.zh : exp.projectName?.zh || exp.projectName?.en) ? ` · ${viewMode === "en" ? exp.projectName?.en || exp.projectName?.zh : exp.projectName?.zh || exp.projectName?.en}` : ""} (
                            {exp.start || t("起始月份待填", "Start month not entered")} ~ {exp.end === null ? t("至今", "Present") : exp.end || t("结束月份待填", "End month not entered")})
                          </p>
                        </div>
                      </button>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {showFactCount && (
                        <span className="text-xs text-slate-400 tabular-nums">
                          {exp.claims.length} {t("条事实", "facts")}
                        </span>
                      )}
                      <Button
                        variant="destructive"
                        size="xs"
                        iconOnly
                        onClick={() => deleteExperience(exp.id)}
                        aria-label={t("删除此经历", "Delete this experience")}
                        title={t("删除此经历", "Delete this experience")}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  {/* Experience Card Body */}
                  <div
                    className="bm-exp-collapse"
                    data-collapsed={isCollapsed ? "true" : "false"}
                    data-open={isCollapsed ? "false" : "true"}
                    data-animating={animatingExps[exp.id] ? "true" : undefined}
                    inert={isCollapsed || undefined}
                  >
                    <div className="bm-exp-collapse-inner">
                      <div className="bm-exp-collapse-body p-4 space-y-4">
                      {/* Basic Meta Inputs */}
                      <details className="experience-metadata" open={!exp.org.zh.trim() || !exp.title.zh.trim() || !exp.start ? true : undefined}>
                        <summary><span>{t("公司、职位与任职时间", "Organization, role & dates")}</span><span className="metadata-edit">{t("编辑", "Edit")} <Plus size={13} /></span></summary>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor={`experience-type-${exp.id}`} className="mb-1 block text-[11px] font-semibold text-slate-600">{t("经历类型", "Experience type")}</label>
                          <SelectMenu
                            id={`experience-type-${exp.id}`}
                            fullWidth
                            ariaLabel={t("经历类型", "Experience type")}
                            value={exp.type}
                            options={EXPERIENCE_TYPES.map((item) => ({ value: item.value, label: item.label }))}
                            onChange={(nextType) => updateExperiences((experiences) => experiences.map((item) => item.id === exp.id ? { ...item, type: nextType as Experience["type"] } : item))}
                          />
                        </div>
                        {viewMode !== "en" && (
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            {t("公司 / 机构 (中文)", "Company / organization (Chinese)")}</label>
                          <input
                            type="text"
                            value={exp.org.zh}
                            placeholder={t("填写实际机构 / 学校名称", "Enter the actual organization / school name")}
                            onChange={(e) =>
                              updateExperiences((exps) =>
                                exps.map((it) =>
                                  it.id === exp.id
                                    ? { ...it, org: { ...it.org, zh: e.target.value } }
                                    : it,
                                ),
                              )
                            }
                            className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]"
                          />
                        </div>
                        )}

                        {(viewMode === "bilingual" || viewMode === "en") && (
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Organization (English)
                            </label>
                            <input
                              type="text"
                              value={exp.org.en ?? ""}
                              placeholder="Optional English organization"
                              onChange={(e) =>
                                updateExperiences((exps) =>
                                  exps.map((it) =>
                                    it.id === exp.id
                                      ? { ...it, org: { ...it.org, en: e.target.value } }
                                      : it,
                                  ),
                                )
                              }
                              className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]"
                            />
                          </div>
                        )}

                        {viewMode !== "en" && (
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            {t("职位 / 角色 / 学位 (中文)", "Title / role / degree (Chinese)")}</label>
                          <input
                            type="text"
                            value={exp.title.zh}
                            placeholder={t("填写实际职位、角色或学位专业", "Enter your actual title, role or degree subject")}
                            onChange={(e) =>
                              updateExperiences((exps) =>
                                exps.map((it) =>
                                  it.id === exp.id
                                    ? { ...it, title: { ...it.title, zh: e.target.value } }
                                    : it,
                                ),
                              )
                            }
                            className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]"
                          />
                        </div>
                        )}

                        {viewMode !== "zh" && (
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-slate-600">Title / Role / Degree (English)</label>
                            <input type="text" value={exp.title.en ?? ""} placeholder="Optional English title / degree" onChange={(event) => updateExperiences((experiences) => experiences.map((item) => item.id === exp.id ? { ...item, title: { ...item.title, en: event.target.value } } : item))} className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                          </div>
                        )}

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            {t("起始月份 (YYYY-MM)", "Start month (YYYY-MM)")}</label>
                          <input
                            type="text"
                            value={exp.start}
                            onChange={(e) =>
                              updateExperiences((exps) =>
                                exps.map((it) =>
                                  it.id === exp.id
                                    ? { ...it, start: e.target.value }
                                    : it,
                                ),
                              )
                            }
                            className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]"
                            placeholder={t("YYYY-MM，按实际经历填写", "YYYY-MM, based on your actual experience")}
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            {t("结束月份 (YYYY-MM)", "End month (YYYY-MM)")}</label>
                          <input
                            type="text"
                            value={exp.end ?? ""}
                            disabled={exp.end === null}
                            onChange={(e) => {
                              const val = e.target.value.trim();
                              updateExperiences((exps) =>
                                exps.map((it) =>
                                  it.id === exp.id
                                    ? { ...it, end: val }
                                    : it,
                                ),
                              );
                            }}
                            className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]"
                            placeholder={t("填写结束月份，或勾选仍在进行", "Enter an end month or mark as ongoing")}
                          />
                          <label className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-600">
                            <input type="checkbox" checked={exp.end === null} onChange={(event) => updateExperiences((experiences) => experiences.map((item) => item.id === exp.id ? { ...item, end: event.target.checked ? null : "" } : item))} />
                            {t("仍在进行 / 就读至今", "Ongoing / currently enrolled")}</label>
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            {t("项目名称 (可选)", "Project name (optional)")}</label>
                          <div className="space-y-1.5">
                            {(viewMode === "bilingual" || viewMode === "zh") && (
                              <input
                                type="text"
                                aria-label={t("项目名称（中文）", "Project name (Chinese)")}
                                placeholder={viewMode === "bilingual" ? t("中文项目名称", "Chinese project name") : undefined}
                                value={exp.projectName?.zh ?? ""}
                                onChange={(e) =>
                                  updateExperiences((exps) =>
                                    exps.map((it) =>
                                      it.id === exp.id
                                        ? {
                                            ...it,
                                            projectName: {
                                              zh: e.target.value,
                                              en: it.projectName?.en ?? "",
                                            },
                                          }
                                        : it,
                                    ),
                                  )
                                }
                                className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]"
                              />
                            )}
                            {(viewMode === "bilingual" || viewMode === "en") && (
                              <input
                                type="text"
                                aria-label={t("项目名称（英文）", "Project name (English)")}
                                placeholder={t("English project name", "English project name")}
                                value={exp.projectName?.en ?? ""}
                                onChange={(e) =>
                                  updateExperiences((exps) =>
                                    exps.map((it) =>
                                      it.id === exp.id
                                        ? {
                                            ...it,
                                            projectName: {
                                              zh: it.projectName?.zh ?? "",
                                              en: e.target.value,
                                            },
                                          }
                                        : it,
                                    ),
                                  )
                                }
                                className="w-full rounded-md border border-[var(--color-line)] px-2.5 py-1 text-xs outline-none focus:border-[var(--color-accent)]"
                              />
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Tech Stack Tags */}
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1.5">
                          {t("技术栈标签 (Tech Stack)", "Technology tags")}</label>
                        <TagListEditor
                          tags={exp.techStack}
                          onChange={(nextTechStack) =>
                            updateExperiences((exps) =>
                              exps.map((it) =>
                                it.id === exp.id
                                  ? { ...it, techStack: nextTechStack }
                                  : it,
                              ),
                            )
                          }
                          variant="dopamine"
                          pillShape="rounded"
                          addLabel={t("标签", "Tag")}
                          placeholder={t("输入技术栈名称 (例如：C#, React, Redis)", "Enter a technology (for example: C#, React, Redis)")}
                          ariaLabel={t("技术栈标签", "Technology tags")}
                          inputAriaLabel={t("技术栈名称", "Technology name")}
                        />
                      </div>

                      </details>

                      {/* Claims / Bullets Section */}
                      <div className="border-t border-[var(--ui-border)] pt-3">
                        <div className="fact-claims-header">
                          <h4 className="text-xs font-bold text-[var(--ui-text)] uppercase tracking-wider">
                            {t("成果与职责", "Achievements & responsibilities")}</h4>
                          <Button variant="secondary" size="xs" className="fact-add-claim-btn" onClick={() => addClaim(exp.id)}>
                            <Plus size={12} aria-hidden="true" />
                            {t("添加要点", "Add entry")}
                          </Button>
                        </div>

                        <div className="space-y-3">
                          {exp.claims.map((claim, claimIndex) => (
                            <div
                              key={claim.id}
                              data-editor-anchor={`claim:${claim.id}`}
                              data-issue-active={issueNavigation?.issue.experienceId === exp.id && issueNavigation.issue.claimId === claim.id ? "true" : undefined}
                              className="rounded-lg border border-slate-200/90 bg-slate-50/40 p-3 space-y-2.5 hover:border-slate-300 transition-colors duration-150"
                            >
                              {/* Claim Header / Controls */}
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  {/* Kind Selector */}
                                  <ClaimKindSelector
                                    value={claim.kind}
                                    onChange={(nextKind) =>
                                      updateClaim(exp.id, claim.id, (c) => ({
                                        ...c,
                                        kind: nextKind as FactClaimKind,
                                        // Missing values stay invalid in the page draft until supplied.
                                        metric:
                                          nextKind === "metric" && !c.metric
                                            ? {
                                                value: Number.NaN,
                                                unit: "",
                                                confirmed: false,
                                              }
                                            : c.metric && Number.isFinite(c.metric.value) && c.metric.unit.trim()
                                              ? c.metric
                                              : undefined,
                                      }))
                                    }
                                    ariaLabel={t(
                                      `${exp.org.zh || exp.org.en || t("新经历", "New experience")} · 要点 ${claimIndex + 1} · 类型`,
                                      `${exp.org.zh || exp.org.en || t("新经历", "New experience")} · Entry ${claimIndex + 1} · Kind`
                                    )}
                                  />

                                  {/* Metric Confirmed Switch */}
                                  {claim.kind === "metric" || claim.metric ? (
                                    <label className="flex items-center gap-1 text-xs font-medium cursor-pointer ml-2">
                                      <input
                                        type="checkbox"
                                        data-issue-field="confirmation"
                                        className={`rounded text-[var(--color-accent)] cursor-pointer ${isIssueField(exp.id, claim.id, "confirmation") ? "issue-field-highlight" : ""}`}
                                        aria-label={t(`${exp.org.zh || exp.org.en || t("新经历", "New experience")} · 要点 ${claimIndex + 1} · 已核实量化`, `${exp.org.zh || exp.org.en || t("新经历", "New experience")} · Entry ${claimIndex + 1} · Verified metric`)}
                                        aria-describedby={isIssueField(exp.id, claim.id, "confirmation") ? "content-issue-guidance" : undefined}
                                        checked={claim.metric?.confirmed ?? false}
                                        disabled={!claim.metric || !Number.isFinite(claim.metric.value) || !claim.metric.unit.trim()}
                                        onChange={(e) =>
                                          updateClaim(exp.id, claim.id, (c) => c.metric && Number.isFinite(c.metric.value) && c.metric.unit.trim()
                                            ? { ...c, metric: { ...c.metric, confirmed: e.target.checked } }
                                            : c)
                                        }
                                      />
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                          claim.metric?.confirmed
                                            ? "bg-emerald-100 text-emerald-800"
                                            : "bg-amber-100 text-amber-800"
                                        }`}
                                      >
                                        {claim.metric?.confirmed
                                          ? t("✓ 已核实量化（将进入简历）", "✓ Metric verified (included in resume)")
                                          : t("⚠ 待核实（简历将过滤此条）", "⚠ Unverified (excluded from resume)")}
                                      </span>
                                    </label>
                                  ) : null}
                                </div>

                                <button
                                  type="button"
                                  onClick={() => deleteClaim(exp.id, claim.id)}
                                  className="text-slate-400 hover:text-rose-600 p-1 rounded transition-colors duration-150"
                                  aria-label={t("删除此要点", "Delete this entry")}
                                  title={t("删除此要点", "Delete this entry")}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>

                              {/* Claim Text Area (Zh) */}
                              {(viewMode === "bilingual" || viewMode === "zh") && (
                                <div data-issue-field="text-zh" className={isIssueField(exp.id, claim.id, "text-zh") ? "issue-field-highlight" : undefined}>
                                  <TextFormattingField
                                    label={t(`${exp.org.zh || t("新经历", "New experience")} · 中文要点 ${claimIndex + 1}`, `${exp.org.zh || t("新经历", "New experience")} · Chinese entry ${claimIndex + 1}`)}
                                    describedBy={isIssueField(exp.id, claim.id, "text-zh") ? "content-issue-guidance" : undefined}
                                    ranges={textStyles?.[`claim:${claim.id}:zh`]}
                                    writingKey={JSON.stringify(["claim_text", exp.id, claim.id, "zh"])}
                                    onStylesChange={onTextStylesChange ? (ranges) => onTextStylesChange(`claim:${claim.id}:zh`, ranges) : undefined}
                                    allowScaffolds
                                    fieldLocale="zh"
                                    onAskAgent={onAskAgentReference ? (text) => onAskAgentReference({ type: "resume_text", sourceLabel: `${exp.org.zh || t("经历", "Experience")} · ${t("要点", "Claim")} ${claimIndex + 1}`, text }) : undefined}
                                    value={claim.text.zh}
                                    onChange={(value) =>
                                      updateClaim(exp.id, claim.id, (c) => ({
                                        ...c,
                                        text: { ...c.text, zh: value },
                                        ...(c.metric ? { metric: { ...c.metric, confirmed: false } } : {}),
                                      }))
                                    }
                                    rows={2}
                                    placeholder={t("你做了什么？用了哪些方法？取得了哪些可核实的成果？", "What did you do, how did you do it, and what verifiable results did you achieve?")}
                                  />
                                </div>
                              )}

                              {/* Claim Text Area (En) */}
                              {(viewMode === "bilingual" || viewMode === "en") && (
                                <div data-issue-field="text-en" className={isIssueField(exp.id, claim.id, "text-en") ? "issue-field-highlight" : undefined}>
                                  <TextFormattingField
                                    label={t(`${exp.org.en || exp.org.zh || t("新经历", "New experience")} · 英文要点 ${claimIndex + 1}`, `${exp.org.en || exp.org.zh || t("新经历", "New experience")} · English entry ${claimIndex + 1}`)}
                                    describedBy={isIssueField(exp.id, claim.id, "text-en") ? "content-issue-guidance" : undefined}
                                    ranges={textStyles?.[`claim:${claim.id}:en`]}
                                    writingKey={JSON.stringify(["claim_text", exp.id, claim.id, "en"])}
                                    onStylesChange={onTextStylesChange ? (ranges) => onTextStylesChange(`claim:${claim.id}:en`, ranges) : undefined}
                                    allowScaffolds
                                    fieldLocale="en"
                                    onAskAgent={onAskAgentReference ? (text) => onAskAgentReference({ type: "resume_text", sourceLabel: `${exp.org.en || exp.org.zh || "Experience"} · Claim ${claimIndex + 1}`, text }) : undefined}
                                    value={claim.text.en ?? ""}
                                    onChange={(value) =>
                                      updateClaim(exp.id, claim.id, (c) => ({
                                        ...c,
                                        text: { ...c.text, en: value },
                                        ...(c.metric ? { metric: { ...c.metric, confirmed: false } } : {}),
                                      }))
                                    }
                                    rows={2}
                                    placeholder="English bullet point (Action verb + context + impact)..."
                                  />
                                </div>
                              )}

                              {/* Metric Sub-Form */}
                              {(claim.kind === "metric" || claim.metric) && (() => {
                                const hasVal = Boolean(claim.metric && Number.isFinite(claim.metric.value));
                                const valText = hasVal ? `${claim.metric!.value}${claim.metric!.unit || ""}` : "";
                                const hasProof = Boolean(claim.metric?.baseline?.trim() || claim.metric?.causal?.trim());
                                const isVerified = Boolean(claim.metric?.confirmed && hasVal && hasProof);
                                const summaryChips = [
                                  valText,
                                  claim.metric?.baseline?.trim() ? t("含基线", "Baseline") : "",
                                  claim.metric?.causal?.trim() ? t("含因果", "Cause") : "",
                                ].filter(Boolean);
                                return (
                                  <details
                                    className="workspace-metric-details bm-metric-panel"
                                    data-state={isVerified ? "verified" : "pending"}
                                    open={issueNavigation?.issue.claimId === claim.id || undefined}
                                  >
                                    <summary>
                                      <span className="bm-metric-dot" aria-hidden="true" />
                                      <span className="bm-metric-title">{t("量化数值、基线与因果说明", "Metric value, baseline and attribution")}</span>
                                      <span className="bm-metric-meta">
                                        {summaryChips.length > 0 ? (
                                          summaryChips.map((chip) => <span key={chip} className="bm-metric-chip">{chip}</span>)
                                        ) : (
                                          <span className="bm-metric-chip" data-empty="true">{t("待补齐", "Incomplete")}</span>
                                        )}
                                      </span>
                                      <ChevronDown size={13} className="bm-metric-chevron" aria-hidden="true" />
                                    </summary>
                                    <div className="bm-metric-body grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                                      <div>
                                        <label className="bm-metric-label">
                                          {t("数值 (Value)", "Value")}</label>
                                        <input
                                          type="number"
                                          data-issue-field="value"
                                          aria-label={t(`${exp.org.zh || exp.org.en || t("新经历", "New experience")} · 要点 ${claimIndex + 1} · 数值`, `${exp.org.zh || exp.org.en || t("新经历", "New experience")} · Entry ${claimIndex + 1} · Value`)}
                                          aria-describedby={isIssueField(exp.id, claim.id, "value") ? "content-issue-guidance" : undefined}
                                          step="any"
                                          value={claim.metric && Number.isFinite(claim.metric.value) ? claim.metric.value : ""}
                                          onChange={(e) =>
                                            updateClaim(exp.id, claim.id, (c) => ({
                                              ...c,
                                              metric: {
                                                value: e.target.value === "" ? Number.NaN : Number(e.target.value),
                                                unit: c.metric?.unit ?? "",
                                                baseline: c.metric?.baseline,
                                                causal: c.metric?.causal,
                                                confirmed: false,
                                              },
                                            }))
                                          }
                                          className={`bm-metric-input tabular-nums ${isIssueField(exp.id, claim.id, "value") ? "issue-field-highlight" : ""}`}
                                          placeholder={t("填写原始数值", "Enter value")}
                                        />
                                      </div>
                                      <div>
                                        <label className="bm-metric-label">
                                          {t("单位 (Unit)", "Unit")}</label>
                                        <input
                                          type="text"
                                          data-issue-field="unit"
                                          aria-label={t(`${exp.org.zh || exp.org.en || t("新经历", "New experience")} · 要点 ${claimIndex + 1} · 单位`, `${exp.org.zh || exp.org.en || t("新经历", "New experience")} · Entry ${claimIndex + 1} · Unit`)}
                                          aria-describedby={isIssueField(exp.id, claim.id, "unit") ? "content-issue-guidance" : undefined}
                                          value={claim.metric?.unit ?? ""}
                                          onChange={(e) =>
                                            updateClaim(exp.id, claim.id, (c) => ({
                                              ...c,
                                              metric: {
                                                value: c.metric?.value ?? Number.NaN,
                                                unit: e.target.value,
                                                baseline: c.metric?.baseline,
                                                causal: c.metric?.causal,
                                                confirmed: false,
                                              },
                                            }))
                                          }
                                          className={`bm-metric-input ${isIssueField(exp.id, claim.id, "unit") ? "issue-field-highlight" : ""}`}
                                          placeholder={t("%, 台, ms", "%, devices, ms")}
                                        />
                                      </div>
                                      <div className="col-span-2">
                                        <label className="bm-metric-label">
                                          {t("对比基线 (Baseline)", "Comparison baseline")}</label>
                                        <input
                                          type="text"
                                          data-issue-field="baseline"
                                          aria-label={t(`${exp.org.zh || exp.org.en || t("新经历", "New experience")} · 要点 ${claimIndex + 1} · 对比基线`, `${exp.org.zh || exp.org.en || t("新经历", "New experience")} · Entry ${claimIndex + 1} · Comparison baseline`)}
                                          aria-describedby={isIssueField(exp.id, claim.id, "baseline") ? "content-issue-guidance" : undefined}
                                          value={claim.metric?.baseline ?? ""}
                                          onChange={(e) =>
                                            updateClaim(exp.id, claim.id, (c) => ({
                                              ...c,
                                              metric: {
                                                value: c.metric?.value ?? Number.NaN,
                                                unit: c.metric?.unit ?? "",
                                                baseline: e.target.value,
                                                causal: c.metric?.causal,
                                                confirmed: false,
                                              },
                                            }))
                                          }
                                          className={`bm-metric-input ${isIssueField(exp.id, claim.id, "baseline") ? "issue-field-highlight" : ""}`}
                                          placeholder={t("写明真实原值、比较对象和统计口径", "Original value, comparison & method")}
                                        />
                                      </div>
                                      <div className="col-span-2 sm:col-span-4">
                                        <label className="bm-metric-label" htmlFor={`claim-causal-${claim.id}`}>{t("因果说明（与对比基线至少补充一项）", "Cause and action (provide this or a comparison baseline)")}</label>
                                        <textarea
                                          id={`claim-causal-${claim.id}`}
                                          aria-label={t(`${exp.org.zh || exp.org.en || t("新经历", "New experience")} · 要点 ${claimIndex + 1} · 因果说明`, `${exp.org.zh || exp.org.en || t("新经历", "New experience")} · Entry ${claimIndex + 1} · Cause and action`)}
                                          value={claim.metric?.causal ?? ""}
                                          rows={2}
                                          onChange={(event) => updateClaim(exp.id, claim.id, (current) => ({ ...current, metric: { value: current.metric?.value ?? Number.NaN, unit: current.metric?.unit ?? "", baseline: current.metric?.baseline, causal: event.target.value, confirmed: false } }))}
                                          className="bm-metric-input bm-metric-textarea"
                                          placeholder={t("写清实际采取的措施，以及它如何带来可核对的结果；不要推测因果关系", "Describe actions taken and how they produced a verifiable result")}
                                        />
                                      </div>
                                    </div>
                                  </details>
                                );
                              })()}
                            </div>
                          ))}
                        </div>
                      </div>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
});
