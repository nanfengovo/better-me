import type { AgentTask, CareerTaskEvent, ConversationActivityData } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";

type Translation = [string, string];

const titles: Record<CareerTaskEvent["kind"], Translation> = {
  created: ["建立任务", "Task created"],
  started: ["开始执行", "Run started"],
  model: ["调用模型", "Model request"],
  tool_call: ["调用工具", "Tool call"],
  tool_result: ["工具回执", "Tool result"],
  decision: ["执行决策", "Decision"],
  question: ["等待确认与补充", "Input requested"],
  answer: ["已确认输入", "Input confirmed"],
  draft: ["草稿更新", "Draft updated"],
  stopped: ["执行停止", "Run stopped"],
  budget: ["检查执行额度", "Budget check"],
  receipt: ["保存回执", "Save receipt"],
  fact: ["更新事实确认", "Fact review"],
};

const operations = new Map<string, Translation>([
  ["resume_tailor", ["岗位简历定制", "Resume tailoring"]],
  ["free_chat", ["自由对话", "Conversation"]],
  ["experience_refine", ["经历润色", "Experience refinement"]],
  ["job_search_comparison", ["对比岗位", "Compare jobs"]],
  ["employer_discovery", ["发现雇主", "Discover employers"]],
  ["resume_replacement", ["改写简历", "Rewrite resume"]],
  ["resume_candidate", ["生成简历候选", "Generate resume proposal"]],
  ["resume_candidate_bound", ["生成定向改写", "Generate targeted proposal"]],
  ["project_understanding", ["理解项目", "Analyze project"]],
  ["jd_match", ["岗位匹配", "Job matching"]],
  ["mock_interview", ["模拟面试", "Mock interview"]],
  ["career_coach", ["职业辅导", "Career coaching"]],
  ["jd_intake", ["提取岗位要求", "Extract job requirements"]],
  ["jd_ocr", ["识别岗位图片", "Read job image"]],
  ["studio_analysis", ["工作室分析", "Studio analysis"]],
  ["studio_committee", ["多角色评审", "Committee review"]],
  ["career_inventory", ["职业盘点", "Career inventory"]],
  ["growth_practice", ["成长练习", "Growth practice"]],
  ["resume_text_plan", ["分析岗位与选材", "Plan resume content"]],
  ["resume_text_draft", ["生成简历草稿", "Generate resume draft"]],
  ["resume_sentence_target", ["定位改写原句", "Identify source sentence"]],
  ["resume_sentence_polish", ["改写候选句", "Rewrite sentence"]],
  ["decision", ["规划下一步", "Plan next step"]],
  ["tool_source", ["生成工具代码", "Generate tool source"]],
  ["verify", ["核验改写依据", "Verify evidence"]],
  ["read_job", ["读取岗位原文", "Read job description"]],
  ["decompose_job", ["解析岗位要求", "Analyze job requirements"]],
  ["review_evidence", ["核对证据", "Review evidence"]],
  ["list_evidence", ["列出证据", "List evidence"]],
  ["read_evidence", ["读取证据", "Read evidence"]],
  ["read_resume", ["读取简历", "Read resume"]],
  ["read_material", ["读取材料", "Read material"]],
  ["search_materials", ["搜索材料", "Search materials"]],
  ["read_file", ["读取文件", "Read file"]],
  ["search_directory", ["搜索目录", "Search directory"]],
  ["list_directory", ["列出目录", "List directory"]],
  ["discover_tools", ["检查可用工具", "Discover tools"]],
  ["build_tool", ["创建工具", "Build tool"]],
  ["use_tool", ["运行工具", "Run tool"]],
]);

export function taskTitle(task: AgentTask, t: UiTranslator) {
  const label = operations.get(task.kind ?? "resume_tailor");
  return label ? t(...label) : t("执行任务", "Task execution");
}

function activityTitle(activity: ConversationActivityData, t: UiTranslator) {
  switch (activity.stage) {
    case "accepted": return t("接收请求", "Request accepted");
    case "resumed": return t("继续原任务", "Task resumed");
    case "validating": return t("检查回复格式与权限", "Check reply format and permissions");
    case "skills": return t("加载技能", "Load skills");
    case "retry": return t("重新生成回复", "Retry response");
    case "stopped": return t("停止执行", "Execution stopped");
    case "generating":
      if (activity.delivery === "plan") return t("识别需求与验收条件", "Identify requirements");
      if (activity.delivery === "draft") return t("生成正文", "Generate draft");
      if (activity.delivery === "review") return t("复核正文", "Review draft");
      return t("生成回复", "Generate response");
  }
}

/** Older entries can contain personal material in detail. Only allowlisted codes become labels. */
export function eventTitle(event: CareerTaskEvent, t: UiTranslator): string {
  // The Host names a step by what it did (e.g. "读取简历"), which beats a lifecycle word.
  return event.trace?.digest?.title || eventCodeTitle(event, t);
}

/** Explicitly exclude host-provided titles and body text from embedded views. */
export function eventCodeTitle(event: CareerTaskEvent, t: UiTranslator): string {
  const { kind, trace } = event;
  if ((kind === "decision" || kind === "receipt") && trace?.resultOf !== undefined) {
    if (trace.outcome === "failed") return t("模型请求失败", "Model request failed");
    if (trace.outcome === "incomplete") return t("模型输出不完整", "Incomplete model output");
    return t("收到模型回复", "Model response");
  }
  if (event.chatActivity) return activityTitle(event.chatActivity, t);
  if (kind === "tool_call" || kind === "model" || kind === "tool_result") {
    const code = kind === "model" ? /^Text (\w+)[.,]/.exec(event.detail)?.[1] : event.detail.split(":", 1)[0];
    const label = operations.get(code ?? "") ?? operations.get(trace?.phase ?? "");
    if (label) return kind === "tool_result" ? t(`${label[0]}回执`, `${label[1]} result`) : t(...label);
    if (kind === "tool_result" && event.detail.startsWith("Local semantic check did not run")) return t("语义核验未运行，请人工核对", "Semantic review unavailable. Check manually");
    if (kind === "tool_result" && event.detail.startsWith("Local semantic")) return t("本地语义核验回执", "Local semantic review");
  }
  return t(...titles[kind]);
}

export function runStatus(task: Pick<AgentTask, "kind" | "status">, t: UiTranslator) {
  switch (task.status) {
    case "ready": return t("待启动", "Ready");
    case "running": return t("执行中", "Running");
    case "awaiting_review": return t("待审阅", "Review");
    case "awaiting_answer": return task.kind === "free_chat" ? t("可继续对话", "Ready to continue") : t("待补充", "Input needed");
    case "revoked": return t("已撤权", "Revoked");
    case "interrupted": return t("已中断", "Interrupted");
    case "budget_exhausted": return t("额度用尽", "Budget exhausted");
    case "failed": return t("失败", "Failed");
    case "paused": return t("已暂停", "Paused");
    case "completed": return t("已完成", "Completed");
  }
}
