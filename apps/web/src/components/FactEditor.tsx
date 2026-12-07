import { memo, useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { scanClaim, type Experience, type FactBase, type FactClaim, type Profile, type TextStyleRange } from "@better-me/core";
import { Briefcase, MessageSquare, Plus, User } from "lucide-react";
import { Button, SelectMenu, useSortableList } from "../design-system";
import "../design-system/tokens.css";
import "../design-system/primitives.css";
import "./resume-design.css";
import { getIssueGuidance } from "../lib/issue-guidance";
import type { IssueNavigationRequest } from "../lib/issue-navigation";
import type { PreviewFollowTarget } from "../lib/preview-follow";
import { useUiPreferences } from "../lib/ui-preferences";
import { useConfirm } from "./ConfirmationDialog";
import type { ViewMode } from "./FactEditorClaimItem";
import { FactExperienceCard } from "./FactEditorExperienceCard";
import { useFactEditorNavigationAndFollow } from "./FactEditorFollowHook";
import { FactProfilePanel } from "./FactEditorProfilePanel";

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
  resumeLocale?: "zh" | "en";
  onViewModeChange?: (mode: "zh" | "en" | "bilingual") => void;
};

export const FactEditor = memo(function FactEditor({
  factBase,
  onChange,
  onAskAgentReference,
  textStyles,
  onTextStylesChange,
  onPreviewTargetChange,
  issueNavigation,
  onDismissIssue,
  writingFocus,
  focusAnchor,
  translationSync,
  resumeLocale,
  onViewModeChange,
}: Props) {
  const { t, locale } = useUiPreferences();
  const EXPERIENCE_TYPES = useMemo<{ value: Experience["type"]; label: string }[]>(
    () => [
      { value: "work", label: t("工作经历", "Work experience") },
      { value: "opensource", label: t("项目 / 开源经历", "Project / open-source") },
      { value: "education", label: t("教育经历", "Education") },
      { value: "other", label: t("其他经历", "Other experience") },
    ],
    [t],
  );
  const EXPERIENCE_BADGE_LABELS = useMemo<Record<Experience["type"], string>>(
    () => ({
      work: t("工作", "Work"),
      opensource: t("项目", "Project"),
      education: t("教育", "Education"),
      other: t("其他", "Other"),
    }),
    [t],
  );
  const sortableExperiences = useSortableList(factBase.experiences, (nextExperiences) => {
    onChange({ ...factBase, experiences: nextExperiences });
  });

  const confirm = useConfirm();
  const [activeTab, setActiveTab] = useState<"experiences" | "profile">("experiences");
  const languageToggleRef = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => resumeLocale ?? "zh");
  const lastSyncedResumeLocaleRef = useRef(resumeLocale);
  const onViewModeChangeRef = useRef(onViewModeChange);
  onViewModeChangeRef.current = onViewModeChange;
  const [collapsedExps, setCollapsedExps] = useState<Record<string, boolean>>({});
  const [animatingExps, setAnimatingExps] = useState<Record<string, boolean>>({});
  const [newExperienceType, setNewExperienceType] = useState<Experience["type"]>("work");
  const [deletedClaims, setDeletedClaims] = useState<Array<{ expId: string; claim: FactClaim; index: number }>>([]);
  const [selectedResumeText, setSelectedResumeText] = useState<{ text: string; sourceLabel: string } | null>(null);
  const factBaseRef = useRef(factBase);
  const onChangeRef = useRef(onChange);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const collapseTimersRef = useRef<Map<string, number>>(new Map());

  const captureResumeSelection = useCallback(
    (event: SyntheticEvent) => {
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
    },
    [onAskAgentReference, t],
  );

  const issueExperience = issueNavigation && factBase.experiences.find((item) => item.id === issueNavigation.issue.experienceId);
  const issueClaim = issueExperience?.claims.find((item) => item.id === issueNavigation?.issue.claimId);
  const issueGuidance = issueNavigation && getIssueGuidance(issueNavigation.issue.code, locale);
  const issueResolved =
    !!issueNavigation &&
    !!issueClaim &&
    (issueNavigation.issue.code === "missing_locale_en"
      ? !!issueClaim.text.en?.trim()
      : !scanClaim(issueClaim, issueNavigation.issue.experienceId).some((item) => item.code === issueNavigation.issue.code));

  const stylesChangeRef = useRef(onTextStylesChange);
  stylesChangeRef.current = onTextStylesChange;
  const askAgentRef = useRef(onAskAgentReference);
  askAgentRef.current = onAskAgentReference;

  const handleFieldStylesChange = useCallback((key: string, ranges: TextStyleRange[]) => {
    stylesChangeRef.current?.(key, ranges);
  }, []);

  const handleAskClaimAgent = useCallback((sourceLabel: string, text: string) => {
    askAgentRef.current?.({ type: "resume_text", sourceLabel, text });
  }, []);

  useEffect(() => {
    factBaseRef.current = factBase;
    onChangeRef.current = onChange;
  }, [factBase, onChange]);

  useEffect(() => {
    if (!resumeLocale || lastSyncedResumeLocaleRef.current === resumeLocale) return;
    lastSyncedResumeLocaleRef.current = resumeLocale;
    setViewMode((previous) => (previous === "bilingual" ? "bilingual" : resumeLocale));
  }, [resumeLocale]);

  useEffect(() => {
    onViewModeChangeRef.current?.(viewMode);
  }, [viewMode]);

  const { emitPreviewTarget, followEditingTarget, followHoverTarget, followEditorScroll } = useFactEditorNavigationAndFollow({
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
  });

  useEffect(
    () => () => {
      for (const timer of collapseTimersRef.current.values()) window.clearTimeout(timer);
      collapseTimersRef.current.clear();
    },
    [],
  );

  const toggleExpCollapse = useCallback(
    (id: string) => {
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
        [id]: !(prev[id] ?? factBaseRef.current.experiences.findIndex((item) => item.id === id) > 0),
      }));
      emitPreviewTarget({ anchor: `experience:${id}`, source: "focus" });
    },
    [emitPreviewTarget],
  );

  const updateProfile = useCallback((updater: (p: Profile) => Profile) => {
    const current = factBaseRef.current;
    const next = { ...current, profile: updater(current.profile) };
    factBaseRef.current = next;
    onChangeRef.current(next);
  }, []);

  const handleEnsureBilingualView = useCallback(() => {
    setViewMode((prev) => (prev === "en" ? "bilingual" : prev));
  }, []);

  const updateExperiences = useCallback((updater: (exps: Experience[]) => Experience[]) => {
    const current = factBaseRef.current;
    const next = { ...current, experiences: updater(current.experiences) };
    factBaseRef.current = next;
    onChangeRef.current(next);
  }, []);

  const updateExperienceById = useCallback(
    (expId: string, updater: (exp: Experience) => Experience) => {
      updateExperiences((exps) => exps.map((e) => (e.id === expId ? updater(e) : e)));
    },
    [updateExperiences],
  );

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

  const deleteExperience = useCallback(
    async (id: string) => {
      if (
        await confirm(t("确定要删除这条经历及其所有事实要点吗？", "Delete this experience and all its fact entries?"), {
          title: t("删除经历", "Delete experience"),
          confirmLabel: t("删除经历", "Delete experience"),
          danger: true,
        })
      ) {
        setDeletedClaims((previous) => previous.filter((item) => item.expId !== id));
        updateExperiences((exps) => exps.filter((e) => e.id !== id));
      }
    },
    [confirm, t, updateExperiences],
  );

  const addClaim = useCallback(
    (expId: string) => {
      const newClaim: FactClaim = {
        id: crypto.randomUUID(),
        kind: "action",
        text: { zh: "", en: "" },
        tags: [],
      };
      updateExperiences((exps) => exps.map((e) => (e.id === expId ? { ...e, claims: [...e.claims, newClaim] } : e)));
    },
    [updateExperiences],
  );

  const updateClaim = useCallback(
    (expId: string, claimId: string, updater: (c: FactClaim) => FactClaim) => {
      updateExperiences((exps) =>
        exps.map((e) => (e.id !== expId ? e : { ...e, claims: e.claims.map((c) => (c.id === claimId ? updater(c) : c)) })),
      );
    },
    [updateExperiences],
  );

  const deleteClaim = useCallback(
    (expId: string, claimId: string) => {
      const experience = factBaseRef.current.experiences.find((item) => item.id === expId);
      const index = experience?.claims.findIndex((item) => item.id === claimId) ?? -1;
      const claim = experience?.claims[index];
      if (!claim) return;
      setDeletedClaims((previous) => [...previous, { expId, claim, index }]);
      updateExperiences((exps) =>
        exps.map((e) => (e.id !== expId ? e : { ...e, claims: e.claims.filter((c) => c.id !== claimId) })),
      );
    },
    [updateExperiences],
  );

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
      {deletedClaims.length > 0 && (
        <div className="workspace-notice" role="status">
          <span>{t(`已删除 ${deletedClaims.length} 条要点。离开编辑器前可逐条撤销。`, `${deletedClaims.length} entries deleted. Undo is available until leaving the editor.`)}</span>
          <button
            type="button"
            disabled={!factBase.experiences.some((experience) => experience.id === deletedClaims[deletedClaims.length - 1]?.expId)}
            onClick={() => {
              const removed = deletedClaims[deletedClaims.length - 1];
              if (!removed) return;
              updateExperiences((experiences) =>
                experiences.map((experience) => {
                  if (experience.id !== removed.expId || experience.claims.some((claim) => claim.id === removed.claim.id)) return experience;
                  const claims = [...experience.claims];
                  claims.splice(Math.min(removed.index, claims.length), 0, removed.claim);
                  return { ...experience, claims };
                }),
              );
              setDeletedClaims((previous) => previous.slice(0, -1));
            }}
          >
            {t("撤销上次删除", "Undo last deletion")}
          </button>
          <button type="button" onClick={() => setDeletedClaims([])}>{t("关闭提示", "Dismiss")}</button>
        </div>
      )}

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
                if (first) emitPreviewTarget({ anchor: `experience:${first.id}`, source: "focus" });
              }}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "experiences" ? "bg-[var(--color-accent)] text-white shadow-xs" : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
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
              onClick={() => {
                setActiveTab("profile");
                emitPreviewTarget({ anchor: "profile", source: "focus" });
              }}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === "profile" ? "bg-[var(--color-accent)] text-white shadow-xs" : "text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
              }`}
            >
              <User className="h-3.5 w-3.5" />
              <span>{t("个人信息", "Personal information")}</span>
            </button>
          </div>
        </div>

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

      <div ref={scrollerRef} onScroll={followEditorScroll} className="fact-editor-scroller min-h-0 flex-1 overflow-y-auto p-5 space-y-5">
        {activeTab === "profile" ? (
          <FactProfilePanel
            profile={factBase.profile}
            viewMode={viewMode}
            textStyles={textStyles}
            hasStylesSupport={Boolean(onTextStylesChange)}
            scrollerRef={scrollerRef}
            t={t}
            onUpdateProfile={updateProfile}
            onEnsureBilingualView={handleEnsureBilingualView}
            onFieldStylesChange={handleFieldStylesChange}
          />
        ) : (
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

            {factBase.experiences.map((exp, index) => (
              <FactExperienceCard
                key={exp.id}
                exp={exp}
                index={index}
                isCollapsed={collapsedExps[exp.id] ?? index > 0}
                isAnimating={Boolean(animatingExps[exp.id])}
                viewMode={viewMode}
                experienceTypes={EXPERIENCE_TYPES}
                badgeLabels={EXPERIENCE_BADGE_LABELS}
                textStyles={textStyles}
                activeIssueClaimId={issueNavigation?.issue.experienceId === exp.id ? issueNavigation.issue.claimId : null}
                activeIssueField={issueNavigation?.issue.experienceId === exp.id ? issueNavigation.field : null}
                hasStylesSupport={Boolean(onTextStylesChange)}
                hasAgentSupport={Boolean(onAskAgentReference)}
                t={t}
                getItemProps={sortableExperiences.getItemProps}
                getHandleProps={sortableExperiences.getHandleProps}
                onToggleCollapse={toggleExpCollapse}
                onDeleteExperience={deleteExperience}
                onUpdateExperience={updateExperienceById}
                onAddClaim={addClaim}
                onUpdateClaim={updateClaim}
                onDeleteClaim={deleteClaim}
                onStylesChange={handleFieldStylesChange}
                onAskClaimAgent={handleAskClaimAgent}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
});
