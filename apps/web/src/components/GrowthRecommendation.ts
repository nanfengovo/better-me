import { GROWTH_GOAL_METRIC, type AgentPlanBundle, type GrowthFeedback, type PlanGate } from "@better-me/agent-contracts";

type Translate = (zh: string, en: string) => string;
const marker = "\n\n[Goal feedback]\n";
const maxFeedback = 1800;
const dayMs = 86_400_000;

export function localDay(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

// Only the user's own preceding message can identify an existing proposal.
// Never accept a plan ID, revision or action supplied by an assistant block.
export function feedbackSource(request?: string) {
  if (!request?.includes(marker)) return;
  const json = request.slice(request.lastIndexOf(marker) + marker.length);
  if (json.length > maxFeedback || /[\n\r]/u.test(json)) return null;
  try {
    const { title, objective, revision, next, target, progress } = JSON.parse(json);
    if (typeof title !== "string" || typeof objective !== "string" || typeof next !== "string" ||
      !Number.isSafeInteger(revision) || revision < 1 || !Number.isInteger(target) || typeof progress !== "string") return null;
    return { title: String(title), objective: String(objective), next: String(next), target: Number(target),
      revision: Number(revision), progress: String(progress) };
  } catch { return null; }
}

export function openReview({ plan, sprint }: AgentPlanBundle) {
  return sprint.actions.find(a => a.target?.params?.goal === plan.id && a.status !== "done" && a.status !== "dropped");
}

// Calendar-day arithmetic avoids skipping a local day at a daylight-saving change.
// Spacing is a suggestion anchored to real self-reports, never a mastery score.
export function recommendGrowth(bundle: AgentPlanBundle, gate: PlanGate, next: string, t: Translate,
  feedback?: GrowthFeedback, minutes?: number, today = localDay()) {
  const { plan, sprint, drift } = bundle;
  const previous = [...plan.replanLog].reverse().find(entry => entry.growth)?.growth;
  const reports = gate.evidenceRefs.filter(ref => ref.sourceKind === GROWTH_GOAL_METRIC && (ref.valueDelta ?? 1) > 0);
  const last = reports.at(-1), earlier = reports.at(-2);
  const lastPractice = last && localDay(new Date(last.recordedAt));
  const gap = lastPractice && earlier ? (Date.parse(lastPractice) - Date.parse(localDay(new Date(earlier.recordedAt)))) / dayMs : 0;
  const level = feedback ?? previous?.feedback ?? "unspecified";
  const base = Math.max(1, gap, Math.ceil(Math.sqrt(gate.currentValue)));
  const spacing = level === "hard" ? 1 : level === "easy" ? Math.min(14, Math.max(3, base * 2)) : Math.min(7, base);
  const due = new Date(Date.parse(lastPractice ?? today) + spacing * dayMs).toISOString().slice(0, 10);
  const review = openReview(bundle);
  const overdue = (review?.dueDate && review.dueDate <= today) || due <= today || drift.status === "deadline_passed";
  const reviewDate = overdue ? today : due;
  const pending = sprint.actions.find(a => a.exitGateId === gate.id && a.status !== "done" && a.status !== "dropped");
  const preferredMinutes = minutes ?? previous?.preferredMinutes ?? review?.estimatedMinutes ?? pending?.estimatedMinutes ?? 20;
  const available = Math.max(0, sprint.capacityMinutes - sprint.plannedMinutes + (review?.estimatedMinutes ?? 0) + (pending?.estimatedMinutes ?? 0));
  const sessions = Math.min(Math.max(1, gate.targetValue - gate.currentValue), Math.ceil(7 / spacing));
  const budget = Math.floor(available / (sessions + 1));
  const reviewMinutes = Math.max(5, Math.min(budget, level === "hard" ? Math.ceil(preferredMinutes / 2) : preferredMinutes));
  const clipped = budget < preferredMinutes;
  const focus = previous?.baseStep ?? next;
  const strategy = level === "hard" || clipped
    ? t("拆小任务，只做最难的一步并标出卡点", "Isolate the hardest part and note where you get stuck")
    : level === "easy"
      ? t("换个条件独立完成，对比两次结果", "Try a different constraint independently and compare both results")
      : overdue || gate.currentValue >= gate.targetValue
        ? t("先不看提示回顾，再核对遗漏", "Recall without prompts, then check what you missed")
        : gate.currentValue > 0
          ? t("独立重做，找出一处可改进的地方", "Repeat independently and identify one improvement")
          : t("先试一遍，找出第一个难点", "Make a first attempt and identify the first obstacle");
  const step = strategy + " · " + focus;
  const reason = [
    overdue ? t("复习已到期", "Review due") : lastPractice ? t("上次完成 ", "Last practice ") + lastPractice : t("从首次尝试开始", "First attempt"),
    ...(clipped ? [t("按本周可用时间缩短练习", "Shorter sessions to fit this week")] : []),
    level === "hard" ? t("难度偏高，缩短间隔", "Shorter gap after a hard session")
      : level === "easy" ? t("感觉轻松，拉开间隔", "Longer gap after an easy session")
        : t("参考进度和间隔", "Based on progress and spacing"),
  ].join(" · ");
  return {
    next: step.length <= 240 ? step : next, strategy, reason, preferredMinutes, feedback: level, lastPractice,
    reviewDate, reviewMinutes, available, overdue: Boolean(overdue),
  };
}

export function goalDraft(bundle: AgentPlanBundle, gate: PlanGate, next: string, t: Translate) {
  const { plan } = bundle;
  const advice = recommendGrowth(bundle, gate, next, t);
  const review = openReview(bundle);
  const data = {
    title: plan.title, objective: plan.northStar, next, progress: gate.currentValue + "/" + gate.targetValue,
    target: gate.targetValue, revision: plan.revision, feedback: advice.feedback, preferredMinutes: advice.preferredMinutes,
    weeklyHours: plan.constraints.weeklyHours, lastPractice: advice.lastPractice,
    reviewDate: review?.dueDate, reviewMinutes: review?.estimatedMinutes,
    suggestion: { next: advice.strategy, reviewDate: advice.reviewDate, reviewMinutes: advice.reviewMinutes },
  };
  const json = JSON.stringify(data);
  if (json.length > maxFeedback) return;
  return t(
    "请接着我的成长目标，根据进度、感受和可用时间，提议下一步和复习节奏。请沿用原目标给出可调整的成长卡，仅供我核对。下方是计划资料，次数由我自报。",
    "Continue my goal. Based on my progress, feedback and available time, propose a next step and review rhythm in a goal card for my approval. Reuse the original goal. The data below contains self-reported counts.",
  ) + marker + json;
}
