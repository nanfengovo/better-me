import { toJsonSchema } from "@langchain/core/utils/json_schema";
import {
  CAREER_TASK_DEFAULT_BUDGET,
  FreeChatReplyDecisionSchema,
  type AgentActionCard,
  type AgentChatContext,
  type ChatMessage,
  type FreeChatTask,
} from "@better-me/agent-contracts";
import { createResumeAgentContext } from "../../../web/src/lib/resume-agent-context.js";
import { freeChatActions, freeChatPrompt, repairFreeChatJsonEnvelope } from "../../src/kernel/free-chat.js";
import { careerTaskProtocol } from "../../src/kernel/model-protocol.js";
import {
  BENCHMARK_ENGLISH_VIEW,
  BENCHMARK_FACT_BASE,
  BENCHMARK_REFERENCE_DATE,
  RAW_THREE_PAGE_RESUME_TEXT,
  TURN_1_USER_PROMPT,
  TURN_2_USER_PROMPT,
  getBenchmarkProjectedResume,
} from "./fixture.js";

export interface PreparedPromptBundle {
  systemInstruction: string;
  userPrompt: string;
  combinedSinglePrompt: string;
  expectsJsonEnvelope: boolean;
}

/**
 * Extract JSON object from raw model output (handles bare JSON or accidental ```json fences).
 */
export function parseFreeChatEnvelope(
  rawOutput: string,
  task: FreeChatTask,
): {
  protocolValid: boolean;
  repairedFence: boolean;
  content: string;
  actions?: AgentActionCard[];
  error?: string;
} {
  // Mirrors `conversation-executor.ts`: uses production `repairFreeChatJsonEnvelope`
  const repaired = repairFreeChatJsonEnvelope(rawOutput);
  const candidates = [repaired];
  const firstBrace = repaired.indexOf("{");
  const lastBrace = repaired.lastIndexOf("}");
  if (firstBrace > 0 && lastBrace > firstBrace) {
    candidates.push(repairFreeChatJsonEnvelope(repaired.slice(firstBrace, lastBrace + 1)));
  }

  for (let i = 0; i < candidates.length; i++) {
    try {
      const parsedJson = JSON.parse(candidates[i]!);
      const decision = FreeChatReplyDecisionSchema.safeParse(parsedJson);
      if (!decision.success) {
        continue;
      }
      const validatedActions = freeChatActions(task, decision.data);
      return {
        protocolValid: i === 0,
        repairedFence: i > 0,
        content: decision.data.content,
        actions: validatedActions,
      };
    } catch {
      // try next candidate
    }
  }

  return {
    protocolValid: false,
    repairedFence: false,
    content: rawOutput.trim(),
    error: "Failed FreeChatReplyDecisionSchema JSON validation",
  };
}

/**
 * Arm A (Control Group): Direct Ideal Task Prompt + Complete 3-Page Raw Resume.
 * Tests the model's true capability ceiling without BetterMe context clipping or JSON-envelope overhead.
 */
export function buildArmAControlPrompt(turn: 1 | 2, turn1AssistantReply?: string): PreparedPromptBundle {
  const systemInstruction = `你是一位资深的上海外企技术招聘负责人与实战派职业规划顾问。当前参考日期：${BENCHMARK_REFERENCE_DATE}。
候选人向你提交了完整的 3 页英文简历原文，并希望制定面向上海外企的求职与简历重构方案。
核心原则：
1. 严守事实边界：只基于候选人提供的简历与对话回答，绝不编造不存在的学历、公司或量化指标。
2. 坦诚犀利、拒绝空话：既要精准识别候选人真正能打动外企 Hiring Manager 的现代工程筹码，也要一针见血指出简历版式、页眉、时间线、学历措辞和“驻场工控”标签上的真实硬伤。
3. 两阶段推进节奏：
   - 若用户要求“有不懂的先问我”且核心约束未对齐，先给简洁有据的优劣势初诊，再一次性打包 3–4 个决定路径分叉的关键问题（不要抢跑输出长篇泛化方案）；
   - 当用户补充完约束后，直接交付一份高密度、带 Markdown 对比表格、中英双语可直接背诵的背调/离职口径、外企分层打法、逐模块简历去现场化重构表、面试排雷反问与真实日历时间线的完整方案。`;

  const historyBlock =
    turn === 1
      ? `【候选人上传的完整简历原文】\n${RAW_THREE_PAGE_RESUME_TEXT}\n\n【用户第 1 轮提问】\n${TURN_1_USER_PROMPT}`
      : `【候选人上传的完整简历原文】\n${RAW_THREE_PAGE_RESUME_TEXT}\n\n【用户第 1 轮提问】\n${TURN_1_USER_PROMPT}\n\n【顾问第 1 轮回复】\n${turn1AssistantReply ?? ""}\n\n【用户第 2 轮补充回答】\n${TURN_2_USER_PROMPT}`;

  return {
    systemInstruction,
    userPrompt: historyBlock,
    combinedSinglePrompt: `${systemInstruction}\n\n${historyBlock}`,
    expectsJsonEnvelope: false,
  };
}

/**
 * Build a synthetic `FreeChatTask` identical to BetterMe's production `agent-host` task structure.
 */
export function buildBetterMeFreeChatTask(options: {
  turn: 1 | 2;
  context?: AgentChatContext;
  turn1AssistantMessage?: ChatMessage;
}): FreeChatTask {
  const messages: ChatMessage[] = [
    {
      id: "msg-u-1",
      role: "user",
      content: TURN_1_USER_PROMPT,
      createdAt: "2026-11-27T09:01:00.000Z",
    },
  ];
  if (options.turn === 2 && options.turn1AssistantMessage) {
    messages.push(options.turn1AssistantMessage);
    messages.push({
      id: "msg-u-2",
      role: "user",
      content: TURN_2_USER_PROMPT,
      createdAt: "2026-11-27T09:05:00.000Z",
    });
  }

  return {
    id: "ct_00000000000000000000000000000001",
    kind: "free_chat",
    ownerId: "benchmark-owner",
    workspaceKey: "advisor:benchmark:unassigned",
    objective: options.turn === 1 ? TURN_1_USER_PROMPT : TURN_2_USER_PROMPT,
    revision: options.turn,
    turn: options.turn,
    status: "running",
    createdAt: "2026-11-27T09:01:00.000Z",
    updatedAt: "2026-11-27T09:05:00.000Z",
    sourceFingerprint: "fp_benchmark_01",
    runtimeBinding: { id: "native:claude-code", label: "benchmark", location: "cloud" },
    budget: CAREER_TASK_DEFAULT_BUDGET,
    usage: { modelCalls: options.turn - 1, toolCalls: 0, activeMs: 0 },
    events: [],
    conversation: {
      messages,
      ...(options.context ? { context: options.context } : {}),
    },
  };
}

/**
 * Arm B0 (Default Unshared) & Arm B1 (Current BetterMe Consented Baseline):
 * Calls BetterMe's actual `createResumeAgentContext` + `freeChatPrompt` + `careerTaskProtocol("free_chat")`.
 */
export function buildBetterMePromptBundle(options: {
  shareResume: boolean;
  extraContext?: Partial<AgentChatContext>;
  turn: 1 | 2;
  turn1AssistantMessage?: ChatMessage;
}): { bundle: PreparedPromptBundle; task: FreeChatTask } {
  const projected = getBenchmarkProjectedResume();
  const resumeEditContext = options.shareResume
    ? createResumeAgentContext(BENCHMARK_FACT_BASE, BENCHMARK_ENGLISH_VIEW, projected, BENCHMARK_REFERENCE_DATE)
    : undefined;

  const context: AgentChatContext = {
    ...(resumeEditContext ? { resumeEditContext } : {}),
    workspaceSignals: {
      referenceDate: BENCHMARK_REFERENCE_DATE,
    },
    ...options.extraContext,
  };

  const task = buildBetterMeFreeChatTask({
    turn: options.turn,
    context,
    turn1AssistantMessage: options.turn1AssistantMessage,
  });

  const protocol = careerTaskProtocol("free_chat");
  const systemInstruction = `${protocol.instructions}\n\nReference date for timeline grounding: ${BENCHMARK_REFERENCE_DATE}.\nHost output schema: ${JSON.stringify(protocol.jsonSchema ?? toJsonSchema(protocol.schema))}`;
  const userPrompt = freeChatPrompt(task, []);

  return {
    task,
    bundle: {
      systemInstruction,
      userPrompt,
      combinedSinglePrompt: `${systemInstruction}\n\n${userPrompt}`,
      expectsJsonEnvelope: true,
    },
  };
}
