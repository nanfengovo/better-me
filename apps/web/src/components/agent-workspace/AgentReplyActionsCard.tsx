import { lazy, memo, Suspense } from "react";
import { VisualArtifactCardSchema, type AgentActionCard as ContractCard } from "@better-me/agent-contracts";
import {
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
import { isEmptyInterviewDefense } from "../../lib/legacy-agent-card";
import { safeHref, safeImageSrc } from "../../lib/safe-href";
import { getResumeRefactorReviewPlan, isReviewableRefactorModule, strategyBriefingData, type ChatMessage, type ResumeRefactorPlanViewData } from "../../services/agent-client";
import { ClarificationBundleCard } from "./ClarificationBundleCard";
import { ProposalReviewCard, type ProposalReviewState } from "./ProposalReviewPrimitive";
import { formatStrategyBriefingMarkdown, type StrategyBriefingData } from "./StrategyBriefingCanvas";

const AgentA2ui = lazy(() => import("./AgentA2ui"));
const AgentVisualArtifact = lazy(() => import("./AgentVisualArtifact").then(module => ({ default: module.AgentVisualArtifact })));

export type TranslateFn = (zh: string, en: string) => string;

export type ResumeProposalDecisionState = ProposalReviewState;

export interface AgentReplyActionsCardProps {
  taskId?: string;
  msgId?: string;
  messageId?: string;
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
  clarificationActive?: boolean;
  submittedClarifications?: Record<string, string>;
  onRestoreA2ui?: (taskId: string, replyId: string) => void;
  onSubmitA2ui?: (submission: NonNullable<ChatMessage["a2ui"]>) => Promise<boolean>;
  onSubmitClarification?: (key: string, formattedAnswer: string) => Promise<boolean> | boolean | void;
  onSelectNextStep?: (prompt: string) => Promise<void> | void;
  onOpenStrategyBriefing?: (briefing: StrategyBriefingData) => void;
  onOpenRefactorPlan?: (plan: ResumeRefactorPlanViewData) => void;
  onNavigateToResume?: () => void;
  canShareResume?: boolean;
  shareResumeEnabled?: boolean;
  resumeShareRequestStates?: Record<string, "approved" | "dismissed">;
  onApproveResumeShareRequest?: (key: string, continuePrompt: string) => Promise<void> | void;
  onDismissResumeShareRequest?: (key: string) => void;
}

type Action = AgentReplyActionsCardProps["actions"][number];

// Older saved conversations can contain partial cards. Keep the supported
// discriminants checked against both the Host contract and the local view.
const canRender: Record<ContractCard["type"] | Action["type"], (card: Action) => boolean> = {
  company_card: card => Boolean(card.companyName || card.summary),
  resume_proposal: () => true,
  job_match: card => Boolean(card.title?.trim() && card.company?.trim() && card.highlight?.trim()),
  interview_defense: () => true,
  badge_3d: () => true,
  clarification_bundle: card => Boolean(card.questions?.length),
  next_steps: card => Boolean(card.items?.length),
  strategy_briefing: () => true,
  resume_refactor_plan: card => Boolean(card.title && card.modules?.length),
  resume_share_request: () => true,
  visual_artifact: () => true,
  a2ui: card => Boolean(card.messages?.length),
};

export const AgentReplyActionsCard = memo(function AgentReplyActionsCard({
  taskId,
  msgId,
  messageId,
  actions,
  isDark,
  t,
  copiedId,
  onCopy,
  resumeProposalStates,
  onDecideResumeProposal,
  chatBusy = false,
  clarificationActive = true,
  submittedClarifications,
  onRestoreA2ui,
  onSubmitA2ui,
  onSubmitClarification,
  onSelectNextStep,
  onOpenStrategyBriefing,
  onOpenRefactorPlan,
  onNavigateToResume,
  canShareResume = false,
  shareResumeEnabled = false,
  resumeShareRequestStates,
  onApproveResumeShareRequest,
  onDismissResumeShareRequest,
}: AgentReplyActionsCardProps) {
  if (actions.length === 0) return null;
  const scopedMessageId = (messageId ?? msgId)?.trim() || "reply";

  return (
    <div className="w-full space-y-2.5">
      {actions.map((action, aIdx) => {
        if (action.type === "a2ui" && !action.messages) {
          if (!taskId || !clarificationActive || !onRestoreA2ui ||
              aIdx !== actions.findIndex(item => item.type === "a2ui" && !item.messages)) return null;
          return <button key={aIdx} type="button" disabled={chatBusy} className="text-sm underline"
            onClick={() => onRestoreA2ui(taskId, scopedMessageId)}>{t("恢复交互界面", "Restore interactive form")}</button>;
        }
        if (isEmptyInterviewDefense(action)) return null;
        const briefing = strategyBriefingData(action, scopedMessageId, aIdx);
        if (!Object.hasOwn(canRender, action.type) || !canRender[action.type](action)
          || (action.type === "strategy_briefing" && !briefing)) {
          return <p key={aIdx} role="status">{t("这张卡片暂时无法显示，请重新生成。", "This card cannot be displayed. Generate it again.")}</p>;
        }
        if (action.type === "a2ui") {
          return <Suspense key={scopedMessageId + ":a2ui:" + aIdx} fallback={<p role="status">{t("正在加载交互界面…", "Loading interactive content…")}</p>}>
            <AgentA2ui taskId={taskId} messages={action.messages!} replyId={scopedMessageId} actionIndex={aIdx}
              active={clarificationActive && !chatBusy} submit={onSubmitA2ui} t={t} />
          </Suspense>;
        }
        if (action.type === "visual_artifact") {
          if (!canShareResume || !shareResumeEnabled) return null;
          const artifact = VisualArtifactCardSchema.safeParse(action);
          const resolvedIds = new Set(artifact.success ? artifact.data.evidence?.map(source => source.id) : []);
          if (!artifact.success || artifact.data.chart.axes.some(axis => axis.evidenceIds.some(id => !resolvedIds.has(id)))) {
            return <p key={aIdx} role="status">{t("图表未通过证据核对，请重新生成。", "Chart evidence could not be verified. Generate the chart again.")}</p>;
          }
          return <Suspense key={aIdx} fallback={<p role="status">{t("正在打开图表…", "Opening chart…")}</p>}>
            <AgentVisualArtifact activity={{
              type: "ACTIVITY_SNAPSHOT",
              messageId: `${scopedMessageId}:visual:${aIdx}`,
              activityType: "visual_artifact",
              content: artifact.data,
            }} />
          </Suspense>;
        }
        if (action.type === "clarification_bundle" && action.questions?.length && !clarificationActive
          && !submittedClarifications?.[`${scopedMessageId}:clarify:${aIdx}`]) {
          return <details key={aIdx} className="clarify-history">
            <summary>{action.title || t("本轮问题", "Questions from this turn")}</summary>
            <ol>{action.questions.map((question, index) => <li key={index}>{question.prompt}</li>)}</ol>
          </details>;
        }
        return action.type === "clarification_bundle" && action.questions && action.questions.length > 0 ? (
          <ClarificationBundleCard
            key={aIdx}
            cardKey={`${scopedMessageId}:clarify:${aIdx}`}
            title={action.title || t("先确认几个关键问题", "A few quick clarifications")}
            summary={action.summary}
            questions={action.questions}
            submitLabel={action.submitLabel}
            isDark={isDark}
            t={t}
            disabled={chatBusy}
            submittedSummary={submittedClarifications?.[`${scopedMessageId}:clarify:${aIdx}`]}
            onSubmit={onSubmitClarification}
          />
        ) : (
        <div
          key={aIdx}
          className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${
            isDark ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)]" : "border-slate-200 bg-white"
          }`}
        >
          {action.type === "job_match" && (
            <article aria-label={t("岗位匹配", "Job match")} className="space-y-1 text-sm">
              <h4 className="font-semibold">{action.title}</h4>
              <p>{[action.company, action.location, action.salary].filter(Boolean).join(" · ")}</p>
              <p className="whitespace-pre-wrap">{action.highlight}</p>
            </article>
          )}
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
                    rel="noopener noreferrer"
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

          {/* Resume Proposal Card (powered by shared domain-agnostic ProposalReviewCard) */}
          {action.type === "resume_proposal" && (() => {
            const proposalKey = `${scopedMessageId}:${aIdx}`;
            return (
              <ProposalReviewCard
                title={`${t("简历修改提案", "Resume edit proposal")} · ${action.targetSection ?? ""}`}
                verified={Boolean(action.sourceVerified)}
                verifiedLabel={t("已绑定简历原文", "Source verified")}
                unverifiedLabel={t("只读 · 未绑定原文", "Read-only · unlinked")}
                originalLabel={t("当前原文", "Current text")}
                proposedLabel={t("建议替换为", "Suggested replacement")}
                originalText={action.originalText}
                proposedText={action.proposedText || ""}
                unverifiedWarning={
                  action.sourceIssue === "original_mismatch"
                    ? t(
                        "模型返回的原文与当前简历字段不一致；为避免错写，已禁用批准。请重新生成建议。",
                        "The model’s source text does not exactly match the current resume field. Approval is disabled to prevent an incorrect write; regenerate the proposal.",
                      )
                    : undefined
                }
                unverifiedNotice={
                  action.sourceIssue === "not_shared"
                    ? t("该目标不在本次授权的简历字段中，不能写回。", "This target was not included in the fields you shared, so it cannot be written back.")
                    : undefined
                }
                rationale={action.rationale}
                extras={
                  (action.claimOwnership || action.companionInterviewNote) ? (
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
                  ) : undefined
                }
                decision={resumeProposalStates[proposalKey]}
                approveLabel={t("批准并写回简历", "Approve & write to resume")}
                rejectLabel={t("拒绝", "Reject")}
                savingLabel={t("正在核对原文并保存…", "Checking source and saving…")}
                isDark={isDark}
                secondaryActions={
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
                }
                onReject={() => void onDecideResumeProposal(proposalKey, action, false)}
                onApprove={() => void onDecideResumeProposal(proposalKey, action, true)}
              />
            );
          })()}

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
                  onClick={() => onCopy(action.sampleAnswer || "", `${scopedMessageId}:card-${aIdx}`)}
                  className={`agent-btn-press inline-flex h-8 items-center gap-1.5 text-xs border px-3 rounded-xl transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer ${
                    isDark
                      ? "text-[var(--ui-text-secondary,#c7cad4)] hover:text-white border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)] hover:bg-[var(--ui-hover,#41434e)]"
                      : "text-slate-700 hover:text-slate-900 border-slate-200 bg-slate-50"
                  }`}
                >
                  {copiedId === `${scopedMessageId}:card-${aIdx}` ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  <span>{copiedId === `${scopedMessageId}:card-${aIdx}` ? t("已复制话术", "Copied") : t("复制答辩话术", "Copy script")}</span>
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
                        onClick={() => onCopy(`![${action.title}](${safeBadgeImg || ""})\n> **${action.title}**\n> ${action.highlight}`, `${scopedMessageId}:badge-${aIdx}`)}
                        className={`agent-btn-press inline-flex h-8 items-center gap-1.5 text-xs border px-3 rounded-xl transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer ${
                          isDark
                            ? "text-[var(--ui-text-secondary,#c7cad4)] hover:text-white border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-soft,#363842)] hover:bg-[var(--ui-hover,#41434e)]"
                            : "text-slate-700 hover:text-slate-900 border-slate-200 bg-slate-50"
                        }`}
                      >
                        {copiedId === `${scopedMessageId}:badge-${aIdx}` ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                        <span>{copiedId === `${scopedMessageId}:badge-${aIdx}` ? t("已复制引用代码", "Copied markdown") : t("复制作品集引用", "Copy markdown")}</span>
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {/* Strategy Briefing Summary Card (Dual-Surface Canvas Trigger) */}
          {briefing && (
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
                {briefing.anchors.slice(0, 3).map((anchor, idx) => (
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
                      formatStrategyBriefingMarkdown(briefing),
                      `${scopedMessageId}:briefing-md-${aIdx}`,
                    )
                  }
                  className={`agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-xs transition cursor-pointer ${
                    isDark
                      ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white"
                      : "border-slate-200 bg-white text-slate-700 hover:text-slate-900"
                  }`}
                >
                  {copiedId === `${scopedMessageId}:briefing-md-${aIdx}` ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                  <span>{copiedId === `${scopedMessageId}:briefing-md-${aIdx}` ? t("已复制方案", "Copied") : t("复制 Markdown", "Copy Markdown")}</span>
                </button>
                {onOpenStrategyBriefing && (
                  <button
                    type="button"
                    data-testid="open-strategy-canvas-btn"
                    onClick={() => onOpenStrategyBriefing(briefing)}
                    className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white shadow-xs transition hover:bg-emerald-500 cursor-pointer"
                  >
                    <PanelRightOpen size={13} />
                    <span>{t("在右侧展开策略画布", "Open Strategy Canvas")}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {action.type === "resume_refactor_plan" && action.title && action.modules?.length ? (() => {
            const plan = getResumeRefactorReviewPlan(action);
            const headline = action.headlineProposal;
            const advice = action.modules.filter((module) => !isReviewableRefactorModule(module));
            const changes = (plan?.modules ?? []).map((module) => ({
              id: module.id, label: module.sectionLabel, original: module.originalText, draft: module.proposedZh,
            }));
            if (plan?.headlineProposal) {
              changes.unshift({
                id: "__headline__", label: t("简历抬头", "Headline"), original: plan.headlineProposal.originalText, draft: plan.headlineProposal.zh,
              });
            }
            return (
              <div className="space-y-3 text-xs leading-relaxed" data-testid="resume-refactor-plan-card">
                <div className="flex items-center gap-1.5 font-bold text-teal-800 dark:text-teal-300">
                  <Edit3 size={14} className="shrink-0 text-teal-500" />
                  <span>{plan ? plan.title : t("简历补充建议", "Résumé suggestions")}</span>
                </div>
                {changes.length > 0 && changes.length <= 2 && changes.map((change) => (
                  <div key={change.id} className="space-y-1.5">
                    <p className="font-semibold">{change.label}</p>
                    <dl className="grid gap-1.5 sm:grid-cols-2">
                      <div className="min-w-0 rounded-lg bg-slate-100 p-2 dark:bg-white/5">
                        <dt className="font-medium opacity-75">{t("原文", "Original")}</dt>
                        <dd className="whitespace-pre-wrap break-words">{change.original || t("此字段暂无原文", "This field is empty")}</dd>
                      </div>
                      <div className="min-w-0 rounded-lg bg-teal-50 p-2 dark:bg-teal-500/10">
                        <dt className="font-medium text-teal-800 dark:text-teal-300">{t("建议稿", "Suggested edit")}</dt>
                        <dd className="whitespace-pre-wrap break-words">{change.draft}</dd>
                      </div>
                    </dl>
                  </div>
                ))}
                {changes.length > 2 && <p>{t(`${changes.length} 处可审阅的改写`, `${changes.length} edits to review`)}</p>}
                {(advice.length > 0 || (headline && !plan?.headlineProposal)) && (
                  <div className="space-y-1.5">
                    {plan && <p className="font-semibold">{t("补充建议", "Additional suggestions")}</p>}
                    <ul className="space-y-1.5">
                      {headline && !plan?.headlineProposal && (
                        <li>
                          <span className="font-semibold">{t("简历抬头", "Headline")}</span>
                          <p className="whitespace-pre-wrap break-words">{t(headline.zh, headline.en || headline.zh)}</p>
                        </li>
                      )}
                      {advice.map((module) => (
                        <li key={module.id}>
                          <span className="font-semibold">{module.sectionLabel}</span>
                          <p className="whitespace-pre-wrap break-words">{t(module.proposedZh, module.proposedEn || module.proposedZh)}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {plan && onOpenRefactorPlan && (
                  <div className="flex justify-end">
                    <button type="button" data-testid="open-refactor-canvas-btn" onClick={() => onOpenRefactorPlan(plan)}
                      className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-teal-600 px-3 font-bold text-white shadow-xs transition hover:bg-teal-500 cursor-pointer">
                      <PanelRightOpen size={13} />
                      {t("审阅改写", "Review edits")}
                    </button>
                  </div>
                )}
                {!plan && onNavigateToResume && (
                  <button type="button" onClick={onNavigateToResume}
                    className="inline-flex items-center gap-1.5 font-semibold text-teal-800 hover:underline dark:text-teal-300">
                    {t("打开简历编辑器", "Open résumé editor")} <ArrowRight size={13} />
                  </button>
                )}
              </div>
            );
          })() : null}

          {/* Resume Share Request Consent Card */}
          {action.type === "resume_share_request" && (() => {
            const cardKey = `${scopedMessageId}:share:${aIdx}`;
            const state = resumeShareRequestStates?.[cardKey];
            const continuePrompt =
              action.continuePrompt ||
              t(
                "我已在本对话授权读取当前脱敏简历字段，请直接结合上文已确认的目标与偏好，继续完成刚才的请求。",
                "I have authorized reading my redacted resume fields in this conversation. Please continue fulfilling my previous request using the agreed goals and preferences.",
              );
            const fieldsSummary =
              action.fieldsSummary ||
              t(
                "仅读取当前视图的脱敏简介、技能与可见经历要点；绝不发送姓名、联系方式、头像或原文全文。",
                "Shares only redacted headline, skills, and visible highlights; never name, contact details, photo, or full document.",
              );
            return (
              <div className="space-y-2.5" data-testid="resume-share-request-card">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className={`font-bold flex min-w-0 items-center gap-1.5 ${isDark ? "text-emerald-300" : "text-emerald-900"}`}>
                    <ShieldCheck size={14} className="text-emerald-500 shrink-0" />
                    <span className="truncate">{action.title || t("申请读取当前脱敏简历", "Request to read redacted resume")}</span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      isDark ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200" : "border-emerald-200 bg-emerald-50 text-emerald-800"
                    }`}
                  >
                    {t("只读脱敏授权", "Read-only redacted")}
                  </span>
                </div>
                {action.reason && (
                  <p className={`text-xs leading-relaxed ${isDark ? "text-[var(--ui-text-secondary,#c7cad4)]" : "text-slate-600"}`}>
                    {action.reason}
                  </p>
                )}
                <div
                  className={`rounded-xl border px-2.5 py-2 text-[11px] leading-relaxed ${
                    isDark
                      ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-input,#22232a)] text-[var(--ui-text-muted,#a7adbd)]"
                      : "border-slate-200/80 bg-slate-50/80 text-slate-600"
                  }`}
                >
                  {fieldsSummary}
                </div>
                {state === "approved" ? (
                  <p className={`text-[11px] font-semibold ${isDark ? "text-emerald-300" : "text-emerald-700"}`}>
                    {t("✓ 已授权读取脱敏简历并继续当前对话", "✓ Redacted resume shared; continuing conversation")}
                  </p>
                ) : state === "dismissed" ? (
                  <p className={`text-[11px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                    {t("已暂不共享 · 可随时点击上方「简历未共享」开启", "Skipped for now · You can enable Resume sharing above anytime.")}
                  </p>
                ) : !canShareResume ? (
                  <p className={`text-[11px] ${isDark ? "text-[var(--ui-text-muted,#a7adbd)]" : "text-slate-500"}`}>
                    {t("当前尚未加载简历，可先导入或打开简历，或直接粘贴核心经历。", "No resume is loaded yet. Import or open a resume, or paste key highlights directly.")}
                  </p>
                ) : shareResumeEnabled ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className={`text-[11px] font-medium ${isDark ? "text-emerald-300" : "text-emerald-700"}`}>
                      {t("当前对话已授权读取脱敏简历", "Redacted resume already shared here")}
                    </span>
                    {onApproveResumeShareRequest && (
                      <button
                        type="button"
                        data-testid="approve-resume-share-request"
                        disabled={chatBusy}
                        onClick={() => void onApproveResumeShareRequest(cardKey, continuePrompt)}
                        className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white shadow-xs transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <ArrowRight size={12} />
                        <span>{t("立即继续生成", "Continue now")}</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                    {onDismissResumeShareRequest && (
                      <button
                        type="button"
                        data-testid="dismiss-resume-share-request"
                        disabled={chatBusy}
                        onClick={() => onDismissResumeShareRequest(cardKey)}
                        className={`agent-btn-press inline-flex h-8 items-center rounded-xl border px-3 text-xs transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] disabled:opacity-45 cursor-pointer ${
                          isDark
                            ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-surface-raised,#2e3038)] text-[var(--ui-text-secondary,#c7cad4)] hover:text-white"
                            : "border-slate-200 bg-white text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {t("暂不共享", "Not now")}
                      </button>
                    )}
                    {onApproveResumeShareRequest && (
                      <button
                        type="button"
                        data-testid="approve-resume-share-request"
                        disabled={chatBusy}
                        onClick={() => void onApproveResumeShareRequest(cardKey, continuePrompt)}
                        className="agent-btn-press inline-flex h-8 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-bold text-white shadow-xs transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <ShieldCheck size={12} />
                        <span>{t("授权共享脱敏简历并自动继续", "Share redacted resume & continue")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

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
        );
      })}
    </div>
  );
});
