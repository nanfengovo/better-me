/** @jsxRuntime automatic */
import type { ReactNode } from "react";
import type { PersonalStatement, ProjectedResume } from "@better-me/core";
import type { JdIntakeTask } from "@better-me/agent-contracts";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  Compass,
  Copy,
  FileText,
  Loader2,
  MessageSquare,
  PanelRightOpen,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";
import { isJdLinkOnly } from "../../lib/jd-import";
import { extractJobLink } from "../../lib/job-link";
import { toSafeHttpUrl } from "./safe-url";
import type { DrawerJobContext } from "../JdMatchDrawer";
import type { AgentTaskView } from "../AgentTaskNavigation";
import type { SampleJobPreset } from "./useAdvisorJobIntake";
import { Button, PageHeader } from "../../design-system";

export interface AdvisorJobSetupPaneProps {
  isDark: boolean;
  t: UiTranslator;
  isEditingJob: boolean;
  currentJob: DrawerJobContext | null;
  resume: ProjectedResume | null;
  personalStatements?: readonly PersonalStatement[];
  hasMessagesOrRefs: boolean;
  inputTitle: string;
  inputCompany: string;
  inputSalary: string;
  inputLocation: string;
  inputDescription: string;
  sourcePlatform?: string;
  sourceUrl?: string;
  linkInputValue: string;
  isLinkInputOpen: boolean;
  isExtractingLink: boolean;
  extractingStepMessage: string | null;
  intakeTask?: JdIntakeTask;
  intakeResumeConsent: boolean;
  taskRuntimeLabel: string;
  linkError: string | null;
  linkSuccessNotice: string | null;
  browserReadingAvailable: boolean;
  setupSummaryOpen: boolean;
  loading: boolean;
  evidencePanel: ReactNode;
  jdTextarea: ReactNode;
  linkTextarea: ReactNode;
  onEnterGlobalAdvisor: () => void;
  onCancelJobEdit: () => void;
  onSelectTask: (view: AgentTaskView) => void;
  onLoadQuickSample: () => void;
  onChangeTitle: (value: string) => void;
  onChangeCompany: (value: string) => void;
  onChangeSalary: (value: string) => void;
  onChangeLocation: (value: string) => void;
  onAutoExtractFromDescription: () => void;
  onToggleSetupSummary: () => void;
  onPasteClipboard: () => void;
  onExtractLink: (overrideInput?: string, forceMode?: "static" | "browser" | "auto-browser", authorizeModel?: boolean) => void;
  onToggleIntakeResumeConsent: (checked: boolean) => void;
  onResumeMetadata: () => void;
  onPauseMetadataTask: () => void;
  onPasteClipboardAndExtract: () => void;
  onSubmitJobSetup: () => void;
}

export function AdvisorJobSetupPane({
  isDark,
  t,
  isEditingJob,
  currentJob,
  resume,
  personalStatements,
  hasMessagesOrRefs,
  inputTitle,
  inputCompany,
  inputSalary,
  inputLocation,
  inputDescription,
  sourcePlatform,
  sourceUrl,
  linkInputValue,
  isLinkInputOpen,
  isExtractingLink,
  extractingStepMessage,
  intakeTask,
  intakeResumeConsent,
  taskRuntimeLabel,
  linkError,
  linkSuccessNotice,
  browserReadingAvailable,
  setupSummaryOpen,
  loading,
  evidencePanel,
  jdTextarea,
  linkTextarea,
  onEnterGlobalAdvisor,
  onCancelJobEdit,
  onSelectTask,
  onLoadQuickSample,
  onChangeTitle,
  onChangeCompany,
  onChangeSalary,
  onChangeLocation,
  onAutoExtractFromDescription,
  onToggleSetupSummary,
  onPasteClipboard,
  onExtractLink,
  onToggleIntakeResumeConsent,
  onResumeMetadata,
  onPauseMetadataTask,
  onPasteClipboardAndExtract,
  onSubmitJobSetup,
}: AdvisorJobSetupPaneProps) {
  const safeExtractedLinkUrl = toSafeHttpUrl(extractJobLink(linkInputValue));

  return (
    <div className="advisor-setup flex-1 flex flex-col min-h-0 overflow-hidden">
      <PageHeader
        compact
        headingLevel={3}
        icon={<Bot size={15} />}
        title={isEditingJob ? t("编辑目标岗位", "Edit target role") : t("目标岗位", "Target role")}
        description={t("粘贴招聘链接或 JD 原文，或先进入全局求职策略对话", "Paste a job link or JD, or start a global strategy chat")}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {!currentJob?.description && (
              <Button variant="secondary" size="xs" data-testid="enter-global-advisor-btn" onClick={onEnterGlobalAdvisor}>
                <Compass size={12} aria-hidden="true" />
                {t("全局策略对话", "Global advisor chat")}
              </Button>
            )}
            {isEditingJob && (currentJob?.description || hasMessagesOrRefs) && (
              <Button variant="secondary" size="xs" onClick={onCancelJobEdit}>
                {t("取消修改", "Cancel")}
              </Button>
            )}
          </div>
        }
      />

      <div className="advisor-setup-body flex-1 min-h-0 overflow-y-auto agent-custom-scrollbar">
        <div className="advisor-setup-editor">
          <div className="advisor-jd-section">
            <div className="advisor-field-head">
              <label className="advisor-field-label">
                <span>{t("岗位完整 JD 文本", "Job Description")}</span>
                <span className="advisor-field-badge">{t("必填", "Required")}</span>
              </label>
              <div className="flex items-center gap-2">
                {inputDescription.trim().length > 0 && (
                  <span className="advisor-char-pill">
                    {inputDescription.trim().length} {t("字符", "chars")}
                  </span>
                )}
                {sourcePlatform && (
                  <span className="advisor-source-pill">
                    {sourcePlatform} {sourceUrl ? "· 已关联链接" : ""}
                  </span>
                )}
              </div>
            </div>

            {isJdLinkOnly(inputDescription) && (
              <div className="advisor-link-detect-banner">
                <span className="flex items-center gap-2">
                  <Sparkles size={14} className="shrink-0" style={{ color: "var(--ui-accent)" }} aria-hidden="true" />
                  <span className="font-medium">{t("检测到您粘贴了招聘链接，是否一键解析所有字段？", "Detected a job link. Extract all fields?")}</span>
                </span>
                <button
                  type="button"
                  onClick={onAutoExtractFromDescription}
                  disabled={isExtractingLink}
                  data-tone="primary"
                  className="req-evidence-btn"
                >
                  <span>{isExtractingLink ? t("解析中...", "Extracting...") : t("一键解析填入", "Auto-Extract Now")}</span>
                </button>
              </div>
            )}

            {jdTextarea}
          </div>

          {evidencePanel}
        </div>

        {!isEditingJob && !inputDescription.trim() && (
          <div className="advisor-factbase-banner">
            <div className="advisor-factbase-head">
              <span className="advisor-factbase-status">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>{t("职业事实库上下文已就绪", "FactBase Context Ready")}</span>
              </span>
              <span className="advisor-factbase-meta">
                {t(
                  `已载入 ${resume?.experiences.length ?? 0} 段经历 · ${resume?.experiences.reduce((sum, exp) => sum + exp.claims.length, 0) ?? 0} 条核验要点`,
                  `${resume?.experiences.length ?? 0} experiences · ${resume?.experiences.reduce((sum, exp) => sum + exp.claims.length, 0) ?? 0} claims loaded`,
                )}
              </span>
            </div>
            <div className="advisor-factbase-actions">
              <button type="button" data-primary="true" onClick={onEnterGlobalAdvisor} className="advisor-quick-chip">
                <Compass size={12} aria-hidden="true" />
                <span>{t("先不填 JD，直接全局策略对话", "Start global strategy chat (no JD)")}</span>
              </button>
              <button type="button" onClick={onLoadQuickSample} className="advisor-quick-chip">
                <Sparkles size={12} aria-hidden="true" />
                <span>{t("载入示例 JD 快速体验", "Load sample JD")}</span>
              </button>
              <button type="button" onClick={() => onSelectTask("resume")} className="advisor-quick-chip">
                <FileText size={12} aria-hidden="true" />
                <span>{t("先打磨当前简历亮点", "Polish active resume first")}</span>
              </button>
              <button type="button" onClick={() => onSelectTask("practice")} className="advisor-quick-chip">
                <MessageSquare size={12} aria-hidden="true" />
                <span>{t("直接进入模拟面试", "Jump to mock interview")}</span>
              </button>
            </div>
          </div>
        )}

        <details open={isExtractingLink || Boolean(linkError) || undefined} className="advisor-job-options">
          <summary>
            <span className="req-disclosure-lead">
              <span className="req-disclosure-icon" aria-hidden="true"><SlidersHorizontal size={14} /></span>
              <span className="req-disclosure-title-group">
                <span className="req-disclosure-title">{t("岗位字段与来源导入", "Job fields and source import")}</span>
                {(inputTitle.trim() || inputCompany.trim()) && (
                  <span className="req-disclosure-subtitle" aria-hidden="true">
                    {[inputCompany.trim(), inputTitle.trim()].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
            </span>
            <span className="req-disclosure-trail" aria-hidden="true">
              <span className="req-disclosure-pill">
                {t(
                  `已填 ${[inputTitle, inputCompany, inputSalary, inputLocation].filter((v) => v.trim()).length}/4`,
                  `${[inputTitle, inputCompany, inputSalary, inputLocation].filter((v) => v.trim()).length}/4 filled`,
                )}
              </span>
              <span className="req-disclosure-chevron"><ChevronDown size={15} /></span>
            </span>
          </summary>

          <div className="advisor-job-options-body">
            <div className="advisor-job-options-toolbar">
              <p className="advisor-job-options-hint">
                {t("粘贴招聘页链接自动提取，或手动补充岗位结构化信息。", "Paste a job URL to auto-extract, or fill structured role metadata manually.")}
              </p>
              <button
                type="button"
                className="req-evidence-btn"
                data-tone={setupSummaryOpen ? "primary" : undefined}
                aria-expanded={setupSummaryOpen}
                onClick={onToggleSetupSummary}
              >
                <PanelRightOpen size={13} aria-hidden="true" />
                <span>{t("岗位摘要与范例", "Job summary and examples")}</span>
              </button>
            </div>

            {isLinkInputOpen && (
              <div className="advisor-link-import-card">
                <div className="advisor-field-head">
                  <label className="advisor-field-label">
                    <span>{t("岗位链接或分享文字", "Job link or share text")}</span>
                  </label>
                  <button type="button" onClick={onPasteClipboard} className="advisor-paste-btn">
                    <Copy size={11} aria-hidden="true" />
                    <span>{t("粘贴", "Paste")}</span>
                  </button>
                </div>
                {linkTextarea}
                <div className="req-evidence-actions">
                  <button type="button" disabled={isExtractingLink || !linkInputValue.trim()} onClick={() => onExtractLink()} data-tone="primary" className="req-evidence-btn">
                    {isExtractingLink ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
                    <span>
                      {isExtractingLink
                        ? extractingStepMessage ? t("读取中...", "Reading...") : t("解析中...", "Extracting...")
                        : t("读取并自动填入", "Extract & Fill")}
                    </span>
                  </button>
                  <button type="button" disabled={isExtractingLink || !linkInputValue.trim()} onClick={() => onExtractLink(undefined, undefined, true)} className="req-evidence-btn">
                    <span>{t("授权模型提取并填入", "Authorize model extraction & fill")}</span>
                  </button>
                  {browserReadingAvailable && (
                    <button type="button" disabled={isExtractingLink || !linkInputValue.trim()} onClick={() => onExtractLink(undefined, "auto-browser")} className="req-evidence-btn" style={{ borderStyle: "dashed" }}>
                      <span>{t("用浏览器读取（验证码）", "Use browser (captcha)")}</span>
                    </button>
                  )}
                </div>

                {intakeTask && (
                  <section aria-label={t("岗位字段提取任务", "Job field extraction task")} className="space-y-2 rounded-lg border border-[var(--ui-border)] p-3 text-xs">
                    <p>{intakeTask.id} · {intakeTask.status} · {taskRuntimeLabel} · {t("根累计模型调用", "Root model calls")} {intakeTask.rootLedger?.usage.modelCalls ?? intakeTask.usage.modelCalls}</p>
                    <details>
                      <summary>{t("完整来源、字段坐标与已有输出", "Complete source, field coordinates and output")}</summary>
                      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify({ request: intakeTask.request, result: intakeTask.result, partialOutput: intakeTask.partialOutput, outputArtifacts: intakeTask.outputArtifacts }, null, 2)}</pre>
                    </details>
                    {["paused", "interrupted", "budget_exhausted", "failed"].includes(intakeTask.status) && (
                      <>
                        <label className="flex items-start gap-2">
                          <input type="checkbox" checked={intakeResumeConsent} disabled={isExtractingLink} onChange={(event) => onToggleIntakeResumeConsent(event.target.checked)} />
                          {t("我已核对完整来源和当前底座，授权恢复原提取任务", "I reviewed the complete source and runtime and authorize resuming the original task")}
                        </label>
                        <button type="button" disabled={isExtractingLink || !intakeResumeConsent} onClick={onResumeMetadata} className="req-evidence-btn">
                          <span>{t("恢复原字段提取任务", "Resume original extraction task")}</span>
                        </button>
                      </>
                    )}
                    {intakeTask.status === "running" && (
                      <button type="button" onClick={onPauseMetadataTask} className="req-evidence-btn">
                        <span>{t("停止字段提取", "Pause field extraction")}</span>
                      </button>
                    )}
                  </section>
                )}

                {isExtractingLink && extractingStepMessage && (
                  <p className="text-[11.5px] flex items-center gap-1.5" style={{ color: "var(--ui-accent)" }}>
                    <Loader2 size={12} className="animate-spin shrink-0" aria-hidden="true" />
                    <span>{extractingStepMessage}</span>
                  </p>
                )}

                {linkError && (
                  <div className="req-evidence-error space-y-2">
                    <p className="leading-relaxed m-0">{linkError}</p>
                    <div className="req-evidence-actions">
                      {browserReadingAvailable && (
                        <button type="button" disabled={isExtractingLink} onClick={() => onExtractLink(undefined, "auto-browser")} data-tone="primary" className="req-evidence-btn">
                          <span>{t("重试（浏览器）", "Retry in browser")}</span>
                        </button>
                      )}
                      {safeExtractedLinkUrl && (
                        <a href={safeExtractedLinkUrl} target="_blank" rel="noopener noreferrer" className="req-evidence-btn" style={{ textDecoration: "none" }}>
                          <span>{t("打开原页", "Open page")}</span>
                        </a>
                      )}
                      <button type="button" disabled={isExtractingLink} onClick={onPasteClipboardAndExtract} className="req-evidence-btn">
                        <span>{t("读取剪贴板文字并提取", "Extract from clipboard")}</span>
                      </button>
                    </div>
                  </div>
                )}

                {linkSuccessNotice && (
                  <p className="text-[11.5px] flex items-center gap-1.5 m-0" style={{ color: "var(--bm-emerald, #10b981)" }}>
                    <CheckCircle2 size={13} className="shrink-0" aria-hidden="true" />
                    <span>{linkSuccessNotice}</span>
                  </p>
                )}
              </div>
            )}

            <div className="advisor-meta-grid">
              <div className="req-evidence-field">
                <label className="advisor-field-label"><span>{t("职位名称", "Job Title")}</span></label>
                <input type="text" value={inputTitle} onChange={(e) => onChangeTitle(e.target.value)} placeholder={t("例如：资深前端工程师 / 架构师", "e.g. Senior Frontend Engineer")} className="advisor-meta-input" />
              </div>
              <div className="req-evidence-field">
                <label className="advisor-field-label"><span>{t("目标公司", "Company")}</span></label>
                <input type="text" value={inputCompany} onChange={(e) => onChangeCompany(e.target.value)} placeholder={t("例如：字节跳动 / 腾讯 / 创新企业", "e.g. Acme Inc.")} className="advisor-meta-input" />
              </div>
              <div className="req-evidence-field">
                <label className="advisor-field-label"><span>{t("薪资范围", "Salary")}</span><span className="advisor-field-badge" data-muted="true">{t("选填", "Optional")}</span></label>
                <input type="text" value={inputSalary} onChange={(e) => onChangeSalary(e.target.value)} placeholder={t("例如：35k-50k · 16薪", "e.g. 35k-50k")} className="advisor-meta-input" />
              </div>
              <div className="req-evidence-field">
                <label className="advisor-field-label"><span>{t("工作地点", "Location")}</span><span className="advisor-field-badge" data-muted="true">{t("选填", "Optional")}</span></label>
                <input type="text" value={inputLocation} onChange={(e) => onChangeLocation(e.target.value)} placeholder={t("例如：上海 / 远程", "e.g. Shanghai / Remote")} className="advisor-meta-input" />
              </div>
            </div>
          </div>
        </details>
      </div>

      <div className="advisor-setup-footer shrink-0">
        <div className="advisor-shortcut-hint">
          <Sparkles size={13} aria-hidden="true" />
          <span>{t("按", "Press")}</span>
          <kbd className="advisor-kbd">⌘</kbd>
          <span>+</span>
          <kbd className="advisor-kbd">Enter</kbd>
          <span>{t("快速提交分析", "to submit")}</span>
        </div>

        <div className="flex items-center gap-2">
          {isEditingJob && (
            <button type="button" onClick={onCancelJobEdit} className="req-evidence-btn">
              <span>{t("取消修改", "Cancel")}</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading || !inputDescription.trim()}
            onClick={onSubmitJobSetup}
            className={`agent-btn-press inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-semibold disabled:cursor-not-allowed cursor-pointer ${
              loading || !inputDescription.trim()
                ? isDark
                  ? "bg-[var(--ui-surface-soft,#232936)] border border-[var(--ui-border,#262f3d)] text-[var(--ui-text-muted,#94a3b8)] disabled:opacity-100"
                  : "bg-[var(--ui-surface-soft,#e5ecf6)] border border-[var(--ui-border,#d5dfec)] text-[var(--ui-text-muted,#52627a)] disabled:opacity-100"
                : "bm-pill-cta"
            }`}
          >
            {loading ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                <span>{t("拆解中…", "Analyzing…")}</span>
              </>
            ) : (
              <>
                <Sparkles size={14} />
                <span>
                  {personalStatements?.length && !isJdLinkOnly(inputDescription)
                    ? t("授权简历和已确认陈述并分析", "Share resume and reviewed statements for analysis")
                    : isEditingJob
                      ? t("授权当前简历并重新分析", "Share current resume & re-analyze")
                      : isJdLinkOnly(inputDescription)
                        ? t("读取岗位链接", "Read job link")
                        : t("授权当前简历并开始拆解", "Share current resume & analyze")}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface AdvisorSetupRightPaneProps {
  isDark: boolean;
  t: UiTranslator;
  isEditingJob: boolean;
  hasCurrentJobDescription: boolean;
  inputTitle: string;
  inputCompany: string;
  inputSalary: string;
  inputLocation: string;
  inputDescription: string;
  sampleJobs: SampleJobPreset[];
  onCancelJobEdit: () => void;
  onLoadSampleJob: (preset: SampleJobPreset) => void;
}

export function AdvisorSetupRightPane({
  isDark,
  t,
  isEditingJob,
  hasCurrentJobDescription,
  inputTitle,
  inputCompany,
  inputSalary,
  inputLocation,
  inputDescription,
  sampleJobs,
  onCancelJobEdit,
  onLoadSampleJob,
}: AdvisorSetupRightPaneProps) {
  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <div className={`px-4 py-3 border-b shrink-0 flex items-center justify-between gap-3 ${isDark ? "bg-[var(--ui-surface-raised,#2e3038)] border-[var(--ui-border,#484b58)]" : "bg-slate-50/70 border-slate-200"}`}>
        <div>
          <h3 className={`text-xs font-semibold ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
            {inputDescription.trim() ? t("岗位摘要", "Job summary") : t("从一份真实岗位开始", "Start with a real opportunity")}
          </h3>
          <p className={`text-[11px] mt-0.5 ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
            {inputDescription.trim() ? t("确认左侧字段后开始拆解", "Confirm fields on the left, then start") : t("保留完整正文，分析更有依据", "Keep the full description for grounded analysis")}
          </p>
        </div>
        {isEditingJob && hasCurrentJobDescription && (
          <button
            type="button"
            onClick={onCancelJobEdit}
            className={`agent-btn-press text-[11px] font-medium px-2.5 py-1.5 rounded-lg border transition cursor-pointer shrink-0 ${
              isDark
                ? "text-[var(--ui-text-muted,#a7adbd)] hover:text-white border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)]"
                : "text-slate-700 hover:text-slate-900 border-slate-200 bg-white"
            }`}
          >
            {t("放弃修改", "Discard")}
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto agent-custom-scrollbar p-4 space-y-5">
        {!inputDescription.trim() && (
          <div className="advisor-import-guide">
            <FileText size={22} aria-hidden="true" />
            <h4>{t("添加岗位原文", "Add a job description")}</h4>
            <p>{t("粘贴招聘链接或 JD 文本后，这里会显示岗位摘要。", "Paste a job link or description to see its summary here.")}</p>
          </div>
        )}
        <div hidden={!inputDescription.trim()} className="space-y-3 text-xs">
          {(
            [
              { label: t("职位", "Title"), value: inputTitle.trim() },
              { label: t("公司", "Company"), value: inputCompany.trim() },
              { label: t("薪资", "Salary"), value: inputSalary.trim() },
              { label: t("地点", "Location"), value: inputLocation.trim() },
            ] as const
          ).map((row) => (
            <div key={row.label} className="flex items-baseline gap-3">
              <span className={`w-10 shrink-0 text-[11px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-400"}`}>{row.label}</span>
              <span className={`min-w-0 truncate font-medium ${row.value ? (isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900") : isDark ? "text-[var(--ui-text-muted,#a7adbd)] font-normal" : "text-slate-400 font-normal"}`}>
                {row.value || "—"}
              </span>
            </div>
          ))}
          <div className="flex items-baseline gap-3">
            <span className={`w-10 shrink-0 text-[11px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-400"}`}>JD</span>
            <span className={`text-[11px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
              {inputDescription.trim().length > 0 ? t(`${inputDescription.trim().length} 字`, `${inputDescription.trim().length} chars`) : t("尚未粘贴", "Not pasted yet")}
            </span>
          </div>

          {inputDescription.trim().length > 0 ? (
            <p className={`flex items-center gap-1.5 text-[11px] pt-1 ${isDark ? "text-emerald-400" : "text-emerald-700"}`}>
              <CheckCircle2 size={13} className="shrink-0" />
              {t("可开始拆解", "Ready to match")}
            </p>
          ) : (
            <p className={`text-[11px] pt-1 ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
              {t("粘贴招聘链接或 JD，或点选下方范例", "Paste a job link / JD, or pick a sample")}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <p className={`text-[11px] font-medium ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>{t("范例岗位", "Sample roles")}</p>
          <div className="flex flex-wrap gap-2">
            {sampleJobs.map((preset) => {
              const active = inputTitle === preset.title;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onLoadSampleJob(preset)}
                  className={`agent-btn-press text-[11px] px-2.5 py-1.5 rounded-lg border transition cursor-pointer ${
                    active
                      ? isDark ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-200" : "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-[var(--ui-border-strong,#656877)]" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"
                  }`}
                >
                  {preset.chip}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
