import { Building2, Compass, FileText, Languages, PenLine, ShieldCheck } from "lucide-react";
import { Button, EmptyState } from "../../design-system";
import { currentPrincipal } from "../../lib/identity";
import { AntigravityArchMark } from "../composer/ModelPickerPopover";

type Translate = (chinese: string, english: string) => string;

interface AgentEmptyPromptCardsProps {
  isDark: boolean;
  t: Translate;
  mode?: "job" | "global";
  company?: string;
  onSendMessage: (message: string) => Promise<boolean> | Promise<void> | void;
  onTriggerGuide: (guide: { section: "headline" | "experience"; label: string }) => void;
}

export function AgentEmptyPromptCards({
  t,
  mode = "job",
  company,
  onSendMessage,
  onTriggerGuide,
}: AgentEmptyPromptCardsProps) {
  const rawUser = currentPrincipal()?.displayName?.trim() ?? "";
  const cleanUser = rawUser && !/^(local user|本地用户|guest|访客)$/i.test(rawUser) ? rawUser : "";
  const greetingTitle = cleanUser
    ? t(`接下来做什么, ${cleanUser}?`, `What's next, ${cleanUser}?`)
    : t("接下来做什么？", "What's next?");

  if (mode === "global") {
    return (
      <EmptyState
        compact
        align="start"
        icon={<AntigravityArchMark size={16} />}
        title={greetingTitle}
        description={t(
          "全局职业顾问已就绪（无需先绑定 JD）· 可直接聊求职策略、转型应对、简历定位重构或英文面试。",
          "Global Career Advisor ready (no JD required) — discuss strategy, pivots, resume repositioning, or interview prep.",
        )}
        actions={
          <>
            <Button
              variant="secondary"
              size="xs"
              onClick={() =>
                void onSendMessage(
                  t(
                    "请先结合我已授权的简历概况做一次坦诚诊断，再用 1 张结构化澄清问题卡一次性向我确认目标岗位方向、薪资底线、办公方式/出差红线与时间窗口，最后给出分路径求职策略（用表格对比）。",
                    "Give me a candid initial diagnosis based on my shared context, then use one structured clarification card to confirm my target roles, salary floor, travel/work-mode boundaries, and timeline before building a multi-path strategy table.",
                  ),
                )
              }
            >
              <Compass size={12} aria-hidden="true" />
              {t("全局求职策略诊断", "Strategy diagnosis")}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                onTriggerGuide({
                  section: "headline",
                  label: t("Agent 正在诊断简历整体定位", "Diagnosing overall resume positioning"),
                });
                void onSendMessage(
                  t(
                    "请先找出我当前简历中最容易让 HR 误判的信号，若有目标方向不明确的地方先用澄清问题卡问我，再用表格给出各模块的重构对照方案。",
                    "Identify signals in my resume that could cause recruiter misreads, clarify my target positioning if needed via a clarification card, and present a section-by-section refactor comparison table.",
                  ),
                );
              }}
            >
              <FileText size={12} aria-hidden="true" />
              {t("简历定位重构", "Resume repositioning")}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() =>
                void onSendMessage(
                  t(
                    "帮我梳理离职原因、短期经历或空窗期的背调风险与中英双语面试标准口径；不清楚的背景请先用澄清问题卡问我。",
                    "Help me prepare background-check precautions and bilingual interview scripts for layoffs, short tenures, or career gaps. Ask missing context first via a clarification card.",
                  ),
                )
              }
            >
              <ShieldCheck size={12} aria-hidden="true" />
              {t("背调与敏感经历口径", "Tenure & layoff scripts")}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() =>
                void onSendMessage(
                  t(
                    "请先通过澄清问题卡了解我的英语听说读写现状和目标面试类型，再帮我制定可落地的英文面试准备计划与核心逐字稿。",
                    "First clarify my current spoken/written English level and target interview format via a clarification card, then create an actionable English interview prep plan and scripts.",
                  ),
                )
              }
            >
              <Languages size={12} aria-hidden="true" />
              {t("英文面试速成规划", "English interview prep")}
            </Button>
          </>
        }
      />
    );
  }

  return (
    <EmptyState
      compact
      align="start"
      icon={<AntigravityArchMark size={16} />}
      title={greetingTitle}
      description={t("专属求职顾问已就绪 · 可一起调研雇主、打磨项目经历，或准备面试追问。", "Career Copilot ready — research an employer, refine a project contribution, or prepare for interview questions.")}
      actions={
        <>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => void onSendMessage(`帮我深入调研 ${company || "这家公司"} 的企业背景、实控人与经营稳定性`)}
          >
            <Building2 size={12} aria-hidden="true" />
            {t("查公司", "Company")}
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              onTriggerGuide({
                section: "headline",
                label: t("Agent 正在针对岗位优化个人优势", "Refining headline for job"),
              });
              void onSendMessage(t("对照目标岗位，找一条最有依据的经历，写清交付对象和本人动作；缺少关键细节就先问我。", "Help me refine one supported contribution for the target role. Ask me for missing details before suggesting a rewrite."));
            }}
          >
            <PenLine size={12} aria-hidden="true" />
            {t("打磨一条经历", "Refine a bullet")}
          </Button>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              onTriggerGuide({
                section: "experience",
                label: t("Agent 正在结合缺口准备面试防守", "Analyzing gaps for defense"),
              });
              void onSendMessage("针对本岗位任职要求中我可能存在的经验缺口，提供高情商的面试应答防守策略");
            }}
          >
            <ShieldCheck size={12} aria-hidden="true" />
            {t("面试防守", "Defense")}
          </Button>
        </>
      }
    />
  );
}
