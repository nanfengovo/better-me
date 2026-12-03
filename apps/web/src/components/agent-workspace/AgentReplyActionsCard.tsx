import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  Compass,
  Copy,
  Crosshair,
  Edit3,
  ExternalLink,
  ImagePlus,
  Lightbulb,
  PanelRightOpen,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { triggerAgentGuide } from "../../lib/agent-guide";
import { safeHref, safeImageSrc } from "../../lib/safe-href";
import type { ChatMessage } from "../../services/agent-client";
import { ClarificationBundleCard } from "./ClarificationBundleCard";
import type { ResumeRefactorPlanViewData } from "./ResumeRefactorCanvas";
import { formatStrategyBriefingMarkdown, type StrategyBriefingData } from "./StrategyBriefingCanvas";

export type TranslateFn = (zh: string, en: string) => string;

export type ResumeProposalDecisionState = {
  status: "saving" | "approved" | "rejected" | "conflict" | "error";
  message?: string;
};

export interface AgentReplyActionsCardProps {
  msgId: string;
  actions: NonNullable<ChatMessage["actions"]>;
  isDark: boolean;
  t: TranslateFn;
  copiedId: string | null;
  onCopy: (text: string, id: string) => void;
  resumeProposalStates: Record<string, ResumeProposalDecisionState>;
  onDecideResumeProposal: (
    key: string,
    action: NonNullable<ChatMessage["actions"]>[number],
    approve: boolean,
  ) => void;
  chatBusy?: boolean;
  submittedClarifications?: Record<string, string>;
  onSubmitClarification?: (key: string, formattedAnswer: string) => Promise<boolean> | boolean | void;
  onSelectNextStep?: (prompt: string) => Promise<void> | void;
  onOpenStrategyBriefing?: (briefing: StrategyBriefingData) => void;
  onOpenRefactorPlan?: (plan: ResumeRefactorPlanViewData) => void;
}

export function AgentReplyActionsCard({
  msgId,
  actions,
  isDark,
  t,
  copiedId,
  onCopy,
  resumeProposalStates,
  onDecideResumeProposal,
  chatBusy = false,
  submittedClarifications,
  onSubmitClarification,
  onSelectNextStep,
  onOpenStrategyBriefing,
  onOpenRefactorPlan,
}: AgentReplyActionsCardProps) {
  if (actions.length === 0) return null;

  return (
    <div className="w-full max-w-[95%] space-y-2.5 pl-2">
      {actions.map((action, aIdx) => (
        <div
          key={aIdx}
          className={`rounded-2xl border p-3.5 shadow-md space-y-2.5 ${
            isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)]" : "border-slate-200 bg-white"
          }`}
        >
          {/* Company Card */}
          {action.type === "company_card" && (
            <>
              <div className="flex items-center justify-between">
                <div className={`flex items-center gap-1.5 font-bold text-xs ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
                  <Building2 size={14} className={isDark ? "text-emerald-400" : "text-emerald-600"} />
                  <span>{action.companyName}</span>
                </div>
                <span
                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                    isDark
                      ? "bg-[var(--ui-surface-raised,#2e3038)] text-emerald-300 border-emerald-500/30"
                      : "bg-emerald-50 text-emerald-700 border-emerald-200"
                  }`}
                >
                  {action.ownership || "实控人核查"}
                </span>
              </div>
              <p className={`text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-600"}`}>
                {action.summary}
              </p>
              {(() => {
                const safeOfficialUrl = safeHref(action.officialUrl);
                return safeOfficialUrl ? (
                  <a
                    href={safeOfficialUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={`inline-flex items-center gap-1 text-[11px] hover:underline ${
                      isDark ? "text-emerald-400" : "text-emerald-700 font-semibold"
                    }`}
                  >
                    <span>{t("访问招聘官网 / 工商链接", "Visit careers website")}</span>
                    <ExternalLink size={11} />
                  </a>
                ) : null;
              })()}
            </>
          )}

          {/* Resume Proposal Card */}
          {action.type === "resume_proposal" && (
            <>
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className={`font-bold flex min-w-0 items-center gap-1.5 ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
                  <Edit3 size={13} className={isDark ? "text-teal-400" : "text-teal-600"} />
                  <span className="truncate">{t("简历修改提案", "Resume edit proposal")} · {action.targetSection}</span>
                </span>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-semibold ${
                    action.sourceVerified
                      ? isDark
                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                        : "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : isDark
                        ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                        : "border-amber-200 bg-amber-50 text-amber-800"
                  }`}
                >
                  {action.sourceVerified ? t("已绑定简历原文", "Source verified") : t("只读 · 未绑定原文", "Read-only · unlinked")}
                </span>
              </div>
              {action.sourceVerified && action.originalText && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className={`min-w-0 rounded-xl border p-3 ${isDark ? "border-[var(--ui-border,#484b58)] bg-black/15" : "border-slate-200 bg-slate-50"}`}>
                    <div className={`mb-1.5 text-[10px] font-semibold ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                      {t("当前原文", "Current text")}
                    </div>
                    <p className={`whitespace-pre-wrap break-words text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-700"}`}>
                      {action.originalText}
                    </p>
                  </div>
                  <div className={`min-w-0 rounded-xl border p-3 ${isDark ? "border-teal-500/30 bg-teal-500/5" : "border-teal-200 bg-teal-50/60"}`}>
                    <div className={`mb-1.5 text-[10px] font-semibold ${isDark ? "text-teal-300" : "text-teal-800"}`}>
                      {t("建议替换为", "Suggested replacement")}
                    </div>
                    <p className={`whitespace-pre-wrap break-words text-xs leading-relaxed ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-800"}`}>
                      {action.proposedText}
                    </p>
                  </div>
                </div>
              )}
              {!action.sourceVerified && (
                <div className={`rounded-xl border p-3 text-xs leading-relaxed ${isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-input,#22232a)] text-[var(--ui-text,#edeef4)]" : "border-slate-200 bg-slate-50 text-slate-800"}`}>
                  <p>{action.proposedText}</p>
                  {action.sourceIssue === "original_mismatch" && (
                    <p className="mt-2 flex items-start gap-1.5 text-[11px] text-amber-600 dark:text-amber-300">
                      <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                      {t(
                        "模型返回的原文与当前简历字段不一致；为避免错写，已禁用批准。请重新生成建议。",
                        "The model’s source text does not exactly match the current resume field. Approval is disabled to prevent an incorrect write; regenerate the proposal.",
                      )}
                    </p>
                  )}
                  {action.sourceIssue === "not_shared" && (
                    <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-300">
                      {t("该目标不在本次授权的简历字段中，不能写回。", "This target was not included in the fields you shared, so it cannot be written back.")}
                    </p>
                  )}
                </div>
              )}
              <p className={`text-[11px] leading-relaxed flex items-center gap-1.5 ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                <Lightbulb size={13} className="text-amber-500 shrink-0" />
                <span>{action.rationale}</span>
              </p>
              {(action.claimOwnership || action.companionInterviewNote) && (
                <div className="space-y-1.5">
                  {action.claimOwnership && (
                    <span className="inline-block rounded-full border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 text-[10px] font-semibold text-teal-700 dark:text-teal-300">
                      {action.claimOwnership === "hand-coded"
                        ? t("归属度：独立手写 · hand-coded", "Ownership: hand-coded")
                        : action.claimOwnership === "team-slice"
                          ? t("归属度：团队切片 · team-slice", "Ownership: team-slice")
                          : t("归属度：Spec-Driven AI 架构主导", "Ownership: ai-assisted-spec")}
                    </span>
                  )}
                  {action.companionInterviewNote && (
                    <div className={`rounded-xl border p-2.5 text-[11px] leading-relaxed ${isDark ? "border-amber-500/30 bg-amber-500/10 text-amber-100" : "border-amber-200 bg-amber-50/70 text-slate-800"}`}>
                      <div className="font-bold text-amber-600 dark:text-amber-300 mb-0.5">
                        {t("🔒 伴生面试防守口径（批准后自动存为隐藏 interview 要点）", "🔒 Companion Interview Note (saved privately on approve)")}
                      </div>
                      <p>{action.companionInterviewNote.zh}</p>
                    </div>
                  )}
                </div>
              )}
              {(() => {
                const proposalKey = `${msgId}:${aIdx}`;
                const decision = resumeProposalStates[proposalKey];
                return (
                  <div className="space-y-2 pt-1">
                    {decision?.message && (
                      <p
                        role="status"
                        className={`text-[11px] ${
                          decision.status === "conflict" || decision.status === "error"
                            ? "text-rose-500"
                            : decision.status === "approved"
                              ? "text-emerald-500"
                              : isDark
                                ? "text-[var(--ui-text-muted,#a7adbd)]"
                                : "text-slate-500"
                        }`}
                      >
                        {decision.message}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          triggerAgentGuide({
                            section: action.targetRef?.kind === "profile_headline" ? "headline" : "experience",
                            text: action.proposedText,
                            label: t("定位简历中的建议目标", "Locate the proposed resume field"),
                            actionType: "suggest",
                          })
                        }
                        className={`agent-btn-press inline-flex h-8 items-center gap-1 rounded-xl border px-3 text-xs transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                          isDark
                            ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-teal-500/40"
                            : "border-slate-200 bg-white text-slate-700 hover:border-teal-300"
                        }`}
                      >
                        <Crosshair size={12} />
                        <span>{t("定位目标", "Locate target")}</span>
                      </button>
                      {action.sourceVerified && !decision && (
                        <>
                          <button
                            type="button"
                            onClick={() => void onDecideResumeProposal(proposalKey, action, false)}
                            className={`agent-btn-press inline-flex h-8 items-center rounded-xl border px-3 text-xs font-semibold transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                              isDark ? "border-rose-500/30 text-rose-200 hover:bg-rose-500/10" : "border-rose-200 text-rose-700 hover:bg-rose-50"
                            }`}
                          >
                            {t("拒绝", "Reject")}
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDecideResumeProposal(proposalKey, action, true)}
                            className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-teal-600 px-3 text-xs font-bold text-white shadow-xs transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-teal-500"
                          >
                            <Check size={12} />
                            <span>{t("批准并写回简历", "Approve & write to resume")}</span>
                          </button>
                        </>
                      )}
                      {decision?.status === "saving" && (
                        <span className="text-[11px] text-slate-400">{t("正在核对原文并保存…", "Checking source and saving…")}</span>
                      )}
                    </div>
                  </div>
                );
              })()}
            </>
          )}

          {/* Interview Defense Card */}
          {action.type === "interview_defense" && (
            <>
              <div className={`flex items-center gap-1.5 font-bold text-xs ${isDark ? "text-amber-300" : "text-amber-800"}`}>
                <ShieldCheck size={14} className="text-amber-500" />
                <span>{t("面试答辩攻防点", "Interview defense")}：{action.gapItem}</span>
              </div>
              <div className={`text-xs space-y-1.5 ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-700"}`}>
                <p className={`font-semibold text-xs ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
                  【{t("防守策略", "Strategy")}】：{action.strategy}
                </p>
                <div
                  className={`p-2.5 rounded-xl text-xs leading-relaxed border ${
                    isDark
                      ? "bg-[var(--ui-input,#22232a)] border-amber-500/30 text-amber-100"
                      : "bg-amber-50/70 border-amber-200 text-slate-800"
                  }`}
                >
                  “{action.sampleAnswer}”
                </div>
              </div>
              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => onCopy(action.sampleAnswer || "", `card-${aIdx}`)}
                  className={`agent-btn-press inline-flex h-8 items-center gap-1.5 text-xs border px-3 rounded-xl transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer ${
                    isDark
                      ? "text-[var(--ui-text-secondary,#c7cad4)] hover:text-white border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)] hover:bg-[var(--ui-hover,#41434e)]"
                      : "text-slate-700 hover:text-slate-900 border-slate-200 bg-slate-50"
                  }`}
                >
                  {copiedId === `card-${aIdx}` ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  <span>{copiedId === `card-${aIdx}` ? t("已复制话术", "Copied") : t("复制答辩话术", "Copy script")}</span>
                </button>
              </div>
            </>
          )}

          {/* vork 3D Physical Raytraced Badge Card */}
          {action.type === "badge_3d" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className={`font-bold flex min-w-0 items-center gap-1.5 ${isDark ? "text-purple-300" : "text-purple-900"}`}>
                  <Sparkles size={14} className="text-purple-400 shrink-0" />
                  <span className="truncate">{action.title}</span>
                </span>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-semibold ${
                    isDark ? "border-purple-500/40 bg-purple-500/10 text-purple-200" : "border-purple-200 bg-purple-50 text-purple-800"
                  }`}
                >
                  ⚡️ vork Metal 物理光追 {action.renderDurationMs ? `· ${(action.renderDurationMs / 1000).toFixed(1)}s` : ""}
                </span>
              </div>

              <p className={`text-xs leading-relaxed font-medium ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-800"}`}>
                {action.highlight}
              </p>

              {(() => {
                const safeBadgeImg = safeImageSrc(action.imageUrl);
                return (
                  <>
                    {safeBadgeImg && (
                      <div className="relative overflow-hidden rounded-xl border border-purple-500/30 bg-black/40 shadow-inner group">
                        <img
                          src={safeBadgeImg}
                          alt={action.title}
                          className="w-full h-44 object-cover object-center transition-transform duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:transform-none"
                        />
                        <div className="absolute bottom-2 right-2 flex items-center gap-1.5 bg-black/75 backdrop-blur-md px-2 py-1 rounded-md text-[10px] text-purple-200 border border-purple-500/30">
                          <span>OpenPBR 物理着色 · Metal 硬件加速</span>
                        </div>
                      </div>
                    )}

                    {action.rationale && (
                      <p className={`text-[11px] leading-relaxed flex items-center gap-1.5 ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                        <Lightbulb size={13} className="text-amber-500 shrink-0" />
                        <span>{action.rationale}</span>
                      </p>
                    )}

                    <div className="pt-1 flex flex-wrap items-center justify-end gap-2">
                      {safeBadgeImg && (
                        <button
                          type="button"
                          onClick={() => {
                            const validated = safeImageSrc(action.imageUrl);
                            if (!validated) return;
                            const a = document.createElement("a");
                            a.href = validated;
                            a.download = `${action.title || "3d-architecture-badge"}.png`;
                            a.click();
                          }}
                          className={`agent-btn-press inline-flex h-8 items-center gap-1 rounded-xl border px-3 text-xs transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                            isDark
                              ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text-secondary,#c7cad4)] hover:border-purple-500/40"
                              : "border-slate-200 bg-white text-slate-700 hover:border-purple-300"
                          }`}
                        >
                          <ImagePlus size={12} />
                          <span>{t("下载 3D 徽章高清图", "Download 3D Badge")}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onCopy(`![${action.title}](${safeBadgeImg || ""})\n> **${action.title}**\n> ${action.highlight}`, `badge-${aIdx}`)}
                        className={`agent-btn-press inline-flex h-8 items-center gap-1.5 text-xs border px-3 rounded-xl transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer ${
                          isDark
                            ? "text-[var(--ui-text-secondary,#c7cad4)] hover:text-white border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)] hover:bg-[var(--ui-hover,#41434e)]"
                            : "text-slate-700 hover:text-slate-900 border-slate-200 bg-slate-50"
                        }`}
                      >
                        {copiedId === `badge-${aIdx}` ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                        <span>{copiedId === `badge-${aIdx}` ? t("已复制引用代码", "Copied markdown") : t("复制作品集引用", "Copy markdown")}</span>
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {/* Clarification Bundle Card */}
          {action.type === "clarification_bundle" && action.questions && action.questions.length > 0 && (
            <ClarificationBundleCard
              cardKey={`${msgId}:clarify:${aIdx}`}
              title={action.title || t("先确认几个关键问题", "A few quick clarifications")}
              summary={action.summary}
              questions={action.questions}
              submitLabel={action.submitLabel}
              isDark={isDark}
              t={t}
              disabled={chatBusy}
              submittedSummary={submittedClarifications?.[`${msgId}:clarify:${aIdx}`]}
              onSubmit={onSubmitClarification}
            />
          )}

          {/* Strategy Briefing Summary Card (Dual-Surface Canvas Trigger) */}
          {action.type === "strategy_briefing" && action.title && action.executiveSummary && action.anchors && action.anchors.length > 0 && (
            <div className="space-y-3" data-testid="strategy-briefing-card">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className={`flex items-center gap-1.5 font-bold text-xs ${isDark ? "text-emerald-300" : "text-emerald-800"}`}>
                    <Sparkles size={14} className="shrink-0" />
                    <span className="truncate">{action.title}</span>
                  </div>
                  {action.subtitle && (
                    <p className={`text-[11px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                      {action.subtitle}
                    </p>
                  )}
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-semibold ${
                    isDark ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200" : "border-emerald-200 bg-emerald-50 text-emerald-800"
                  }`}
                >
                  {t("Task 策略画布", "Task Canvas")}
                </span>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                {action.anchors.slice(0, 3).map((anchor, idx) => (
                  <div
                    key={`${anchor.label}-${idx}`}
                    className={`rounded-xl border px-2.5 py-2 ${
                      isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)]" : "border-slate-200/90 bg-slate-50"
                    }`}
                  >
                    <div className={`text-[10px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>{anchor.label}</div>
                    <div className={`text-sm font-extrabold ${isDark ? "text-white" : "text-slate-900"}`}>{anchor.value}</div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() =>
                    onCopy(
                      formatStrategyBriefingMarkdown({
                        title: action.title!,
                        subtitle: action.subtitle,
                        executiveSummary: action.executiveSummary!,
                        anchors: action.anchors!,
                        riskChecklist: action.riskChecklist,
                        bilingualScripts: action.bilingualScripts,
                        pathMatrix: action.pathMatrix,
                        resumeRefactor: action.resumeRefactor,
                        phases: action.phases,
                      }),
                      `briefing-md-${aIdx}`,
                    )
                  }
                  className={`agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs transition cursor-pointer ${
                    isDark
                      ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:text-slate-900"
                  }`}
                >
                  {copiedId === `briefing-md-${aIdx}` ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  <span>{copiedId === `briefing-md-${aIdx}` ? t("已复制方案", "Copied") : t("复制 Markdown", "Copy Markdown")}</span>
                </button>
                {onOpenStrategyBriefing && (
                  <button
                    type="button"
                    data-testid="open-strategy-canvas-btn"
                    onClick={() =>
                      onOpenStrategyBriefing({
                        title: action.title!,
                        subtitle: action.subtitle,
                        executiveSummary: action.executiveSummary!,
                        anchors: action.anchors!,
                        riskChecklist: action.riskChecklist,
                        bilingualScripts: action.bilingualScripts,
                        pathMatrix: action.pathMatrix,
                        resumeRefactor: action.resumeRefactor,
                        phases: action.phases,
                      })
                    }
                    className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white shadow-xs transition hover:bg-emerald-500 cursor-pointer"
                  >
                    <PanelRightOpen size={13} />
                    <span>{t("在右侧展开策略画布", "Open Strategy Canvas")}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Full Bilingual Resume Refactor Plan Card */}
          {action.type === "resume_refactor_plan" && action.title && action.modules && action.modules.length > 0 && (
            <div className="space-y-2.5" data-testid="resume-refactor-plan-card">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className={`font-bold flex min-w-0 items-center gap-1.5 ${isDark ? "text-teal-300" : "text-teal-900"}`}>
                  <Edit3 size={14} className="text-teal-500 shrink-0" />
                  <span className="truncate">{action.title}</span>
                </span>
                <span className="shrink-0 rounded-full border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 text-[10px] font-semibold text-teal-700 dark:text-teal-300">
                  {t(`≤ ${action.targetPageBudget ?? 2} 页预算`, `≤ ${action.targetPageBudget ?? 2}p budget`)}
                </span>
              </div>
              {action.subtitle && (
                <p className={`text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-600"}`}>
                  {action.subtitle}
                </p>
              )}
              <div className="flex flex-wrap gap-2 text-[11px]">
                <span className={`rounded-lg border px-2 py-1 ${isDark ? "border-white/10 bg-white/5" : "border-slate-200 bg-slate-50"}`}>
                  {t(`${action.modules.length} 个改写模块`, `${action.modules.length} module(s)`)}
                </span>
                <span className={`rounded-lg border px-2 py-1 ${isDark ? "border-white/10 bg-white/5" : "border-slate-200 bg-slate-50"}`}>
                  {t(
                    `${action.modules.filter((m) => m.companionInterviewNote).length} 条伴生面试口径`,
                    `${action.modules.filter((m) => m.companionInterviewNote).length} defense script(s)`,
                  )}
                </span>
              </div>
              {onOpenRefactorPlan && (
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    data-testid="open-refactor-canvas-btn"
                    onClick={() =>
                      onOpenRefactorPlan({
                        title: action.title!,
                        subtitle: action.subtitle,
                        targetPageBudget: action.targetPageBudget ?? 2,
                        headlineProposal: action.headlineProposal,
                        modules: action.modules!,
                      })
                    }
                    className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-teal-600 px-3 text-xs font-bold text-white shadow-xs transition hover:bg-teal-500 cursor-pointer"
                  >
                    <PanelRightOpen size={13} />
                    <span>{t("打开整份双语重构 Diff 审阅台", "Open Bilingual Refactor Diff")}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Next Steps Quick Chips Card */}
          {action.type === "next_steps" && action.items && action.items.length > 0 && (
            <div className="space-y-2.5" data-testid="next-steps-card">
              <div className={`flex items-center gap-1.5 font-bold text-xs ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
                <Compass size={14} className={isDark ? "text-emerald-400 shrink-0" : "text-emerald-600 shrink-0"} />
                <span>{action.title || t("建议下一步", "Suggested next steps")}</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {action.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={chatBusy || !onSelectNextStep}
                    onClick={() => void onSelectNextStep?.(item.prompt)}
                    className={`agent-btn-press group flex items-start justify-between gap-2 rounded-xl border p-2.5 text-left transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                      isDark
                        ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] hover:border-emerald-400/50 hover:bg-[var(--ui-hover,#41434e)]"
                        : "border-slate-200 bg-slate-50/70 hover:border-emerald-400 hover:bg-emerald-50/50"
                    }`}
                  >
                    <span className="min-w-0 space-y-0.5">
                      <span className={`block text-xs font-semibold leading-snug ${isDark ? "text-[var(--ui-text,#edeef4)]" : "text-slate-900"}`}>
                        {item.label}
                      </span>
                      {item.description && (
                        <span className={`block text-[11px] leading-relaxed ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                          {item.description}
                        </span>
                      )}
                    </span>
                    <ArrowRight
                      size={13}
                      className={`mt-0.5 shrink-0 transition-transform [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:transform-none ${
                        isDark ? "text-emerald-400" : "text-emerald-600"
                      }`}
                    />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
