import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ChatMessage } from "@better-me/agent-contracts";
import { GEMINI_GOLD_REFERENCE } from "./fixture.js";
import {
  buildArmAControlPrompt,
  buildBetterMePromptBundle,
  parseFreeChatEnvelope,
  type PreparedPromptBundle,
} from "./harness.js";
import { evaluateBenchmarkRun, type BenchmarkRunEvaluation } from "./rubric.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.join(__dirname, "results");

export interface RawModelCallResult {
  text: string;
  wallMs: number;
  actualModel: string;
  inputTokens?: number;
  outputTokens?: number;
}

async function callClaudeCli(
  alias: "opus" | "sonnet" | "haiku",
  bundle: PreparedPromptBundle,
  timeoutMs = 240_000,
): Promise<RawModelCallResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const args = [
      "-p",
      "--model",
      alias,
      "--output-format",
      "json",
      "--tools",
      "",
      "--disallowedTools",
      "*",
      "--no-session-persistence",
      "--system-prompt",
      bundle.systemInstruction,
    ];
    const claudeBin = process.env["CLAUDE_BIN"] ?? "claude";
    const child = spawn(claudeBin, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`claude-${alias} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.stderr.on("data", (d) => {
      err += d.toString();
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const wallMs = Date.now() - started;
      try {
        const parsed = JSON.parse(out) as {
          is_error?: boolean;
          result?: string;
          modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number }>;
        };
        if (code !== 0 || parsed.is_error || typeof parsed.result !== "string") {
          reject(new Error(`claude-${alias} failed (code=${code}): ${err || out.slice(-400)}`));
          return;
        }
        const modelKey = Object.keys(parsed.modelUsage ?? {})[0] ?? `claude-${alias}`;
        const usage = parsed.modelUsage?.[modelKey];
        resolve({
          text: parsed.result,
          wallMs,
          actualModel: modelKey,
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
        });
      } catch (parseErr) {
        reject(new Error(`claude-${alias} JSON parse failed: ${String(parseErr)} | stderr=${err.slice(-300)}`));
      }
    });

    child.stdin.write(bundle.userPrompt);
    child.stdin.end();
  });
}

async function callOllamaLocal(
  modelName: string,
  bundle: PreparedPromptBundle,
  timeoutMs = 240_000,
): Promise<RawModelCallResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch("http://127.0.0.1:11434/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: modelName,
        stream: false,
        ...(bundle.expectsJsonEnvelope ? { format: "json" } : {}),
        options: { temperature: 0.2, num_ctx: 16384, num_predict: 4096 },
        messages: [
          { role: "system", content: bundle.systemInstruction },
          { role: "user", content: bundle.userPrompt },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      model?: string;
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    return {
      text: data.message?.content ?? "",
      wallMs: Date.now() - started,
      actualModel: data.model ?? modelName,
      inputTokens: data.prompt_eval_count,
      outputTokens: data.eval_count,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface FullExperimentRecord {
  modelId: string;
  armId: BenchmarkRunEvaluation["armId"];
  turn1WallMs: number;
  turn2WallMs: number;
  turn1RawPreview: string;
  turn2RawPreview: string;
  turn1ParsedContent: string;
  turn2ParsedContent: string;
  turn1RepairedFence: boolean;
  turn2RepairedFence: boolean;
  evaluation: BenchmarkRunEvaluation;
}

async function runTwoTurnExperiment(options: {
  modelId: string;
  armId: BenchmarkRunEvaluation["armId"];
  invoke: (bundle: PreparedPromptBundle) => Promise<RawModelCallResult>;
}): Promise<FullExperimentRecord> {
  const { modelId, armId, invoke } = options;
  console.log(`[START] ${modelId} × ${armId} (Turn 1)...`);

  if (armId === "arm_a_control") {
    const b1 = buildArmAControlPrompt(1);
    const r1 = await invoke(b1);
    console.log(`[TURN1 DONE] ${modelId} × ${armId} in ${r1.wallMs}ms (${r1.text.length} chars)`);
    const b2 = buildArmAControlPrompt(2, r1.text);
    const r2 = await invoke(b2);
    console.log(`[TURN2 DONE] ${modelId} × ${armId} in ${r2.wallMs}ms (${r2.text.length} chars)`);

    const evaluation = evaluateBenchmarkRun({
      modelId: r1.actualModel || modelId,
      armId,
      turn1Text: r1.text,
      turn1ProtocolValid: r1.text.trim().length > 20,
      turn2Text: r2.text,
      turn2ProtocolValid: r2.text.trim().length > 50,
    });

    return {
      modelId: r1.actualModel || modelId,
      armId,
      turn1WallMs: r1.wallMs,
      turn2WallMs: r2.wallMs,
      turn1RawPreview: r1.text.slice(0, 600),
      turn2RawPreview: r2.text.slice(0, 600),
      turn1ParsedContent: r1.text,
      turn2ParsedContent: r2.text,
      turn1RepairedFence: false,
      turn2RepairedFence: false,
      evaluation,
    };
  }

  const shareResume = armId !== "arm_b0_default_unshared";
  const p1 = buildBetterMePromptBundle({ shareResume, turn: 1 });
  const r1 = await invoke(p1.bundle);
  const env1 = parseFreeChatEnvelope(r1.text, p1.task);
  console.log(
    `[TURN1 DONE] ${modelId} × ${armId} in ${r1.wallMs}ms | valid=${env1.protocolValid} repaired=${env1.repairedFence} cards=${env1.actions?.length ?? 0}`,
  );

  const assistantMsg1: ChatMessage = {
    id: "msg-a-1",
    role: "assistant",
    content: env1.content || "(empty)",
    ...(env1.actions ? { actions: env1.actions } : {}),
    createdAt: "2026-11-27T09:02:00.000Z",
  };

  const p2 = buildBetterMePromptBundle({
    shareResume,
    turn: 2,
    turn1AssistantMessage: assistantMsg1,
  });
  const r2 = await invoke(p2.bundle);
  const env2 = parseFreeChatEnvelope(r2.text, p2.task);
  console.log(
    `[TURN2 DONE] ${modelId} × ${armId} in ${r2.wallMs}ms | valid=${env2.protocolValid} repaired=${env2.repairedFence} cards=${env2.actions?.length ?? 0}`,
  );

  const evaluation = evaluateBenchmarkRun({
    modelId: r1.actualModel || modelId,
    armId,
    turn1Text: env1.content,
    turn1Actions: env1.actions,
    turn1ProtocolValid: env1.protocolValid || env1.repairedFence,
    turn2Text: env2.content,
    turn2Actions: env2.actions,
    turn2ProtocolValid: env2.protocolValid || env2.repairedFence,
  });

  return {
    modelId: r1.actualModel || modelId,
    armId,
    turn1WallMs: r1.wallMs,
    turn2WallMs: r2.wallMs,
    turn1RawPreview: r1.text.slice(0, 600),
    turn2RawPreview: r2.text.slice(0, 600),
    turn1ParsedContent: env1.content,
    turn2ParsedContent: env2.content,
    turn1RepairedFence: env1.repairedFence,
    turn2RepairedFence: env2.repairedFence,
    evaluation,
  };
}

async function main() {
  const mode = process.argv[2] ?? "baseline";
  await fs.mkdir(RESULTS_DIR, { recursive: true });

  // 1. Score the Gemini Task-Mode Gold Reference itself first
  const goldEval = evaluateBenchmarkRun({
    modelId: "gemini-web-task-gold",
    armId: "gold_reference",
    turn1Text: GEMINI_GOLD_REFERENCE.turn1Text,
    turn1ProtocolValid: true,
    turn2Text: GEMINI_GOLD_REFERENCE.turn2Text,
    turn2ProtocolValid: true,
  });
  console.log(`=== GOLD REFERENCE SCORE: ${goldEval.totalScore}/100 ===`);

  if (mode === "dump-prompts") {
    const armAT1 = buildArmAControlPrompt(1);
    const armCT1 = buildBetterMePromptBundle({ shareResume: true, turn: 1 });
    await fs.writeFile(
      path.join(RESULTS_DIR, "subagent-arm-c-turn1.json"),
      JSON.stringify({ armAT1, armCT1: armCT1.bundle }, null, 2),
    );
    console.log("Wrote subagent-arm-c-turn1.json");
    return;
  }

  if (mode === "optimized") {
    const claudeOptPromise = Promise.all([
      runTwoTurnExperiment({ modelId: "claude-opus-5-5", armId: "arm_c_betterme_optimized", invoke: (b) => callClaudeCli("opus", b) }),
      runTwoTurnExperiment({ modelId: "claude-sonnet-5-5", armId: "arm_c_betterme_optimized", invoke: (b) => callClaudeCli("sonnet", b) }),
      runTwoTurnExperiment({ modelId: "claude-haiku-5-5", armId: "arm_c_betterme_optimized", invoke: (b) => callClaudeCli("haiku", b) }),
    ]);
    const ollamaOptPromise = runTwoTurnExperiment({
      modelId: "gemma4:e2b-it-qat",
      armId: "arm_c_betterme_optimized",
      invoke: (b) => callOllamaLocal("gemma4:e2b-it-qat", b),
    });
    const [claudeOpt, ollamaOpt] = await Promise.all([claudeOptPromise, ollamaOptPromise]);
    const records = [...claudeOpt, ollamaOpt];
    await fs.writeFile(
      path.join(RESULTS_DIR, "optimized-cli-and-local.json"),
      JSON.stringify({ generatedAt: new Date().toISOString(), goldReference: goldEval, records }, null, 2),
    );
    console.log("\n=== OPTIMIZED (ARM C) SUMMARY TABLE ===");
    for (const rec of records) {
      const e = rec.evaluation;
      console.log(
        `${e.modelId.padEnd(22)} | ${e.armId.padEnd(25)} | Total=${String(e.totalScore).padStart(5)}/100 | ` +
          e.dimensions.map((d) => `${d.id}=${d.earnedPoints}/${d.maxPoints}`).join(" ") +
          ` | T1=${rec.turn1WallMs}ms T2=${rec.turn2WallMs}ms | cards(C=${e.hasClarificationCardTurn1},S=${e.hasStrategyBriefingCardTurn2},N=${e.hasNextStepsCardTurn2})`,
      );
    }
    return;
  }

  // Run Control (Arm A) and BetterMe Current Baseline (Arm B1 + B0 ablation) across models
  // Group by provider concurrency limits: Claude CLI (max 3 parallel) + Ollama (sequential on local GPU)
  const claudeJobs = [
    // Arm A: Control Group across Opus 5.5, Sonnet 5.5, Haiku 5.5
    () => runTwoTurnExperiment({ modelId: "claude-opus-5-5", armId: "arm_a_control", invoke: (b) => callClaudeCli("opus", b) }),
    () => runTwoTurnExperiment({ modelId: "claude-sonnet-5-5", armId: "arm_a_control", invoke: (b) => callClaudeCli("sonnet", b) }),
    () => runTwoTurnExperiment({ modelId: "claude-haiku-5-5", armId: "arm_a_control", invoke: (b) => callClaudeCli("haiku", b) }),
    // Arm B1: BetterMe Current Consented Baseline across Opus 5.5, Sonnet 5.5, Haiku 5.5
    () => runTwoTurnExperiment({ modelId: "claude-opus-5-5", armId: "arm_b1_betterme_baseline", invoke: (b) => callClaudeCli("opus", b) }),
    () => runTwoTurnExperiment({ modelId: "claude-sonnet-5-5", armId: "arm_b1_betterme_baseline", invoke: (b) => callClaudeCli("sonnet", b) }),
    () => runTwoTurnExperiment({ modelId: "claude-haiku-5-5", armId: "arm_b1_betterme_baseline", invoke: (b) => callClaudeCli("haiku", b) }),
    // Arm B0 Ablation: BetterMe Default UI State (`shareResumeForEditing = false`) on Sonnet 5.5
    () => runTwoTurnExperiment({ modelId: "claude-sonnet-5-5", armId: "arm_b0_default_unshared", invoke: (b) => callClaudeCli("sonnet", b) }),
  ];

  const ollamaTask = (async () => {
    const a = await runTwoTurnExperiment({
      modelId: "gemma4:e2b-it-qat",
      armId: "arm_a_control",
      invoke: (b) => callOllamaLocal("gemma4:e2b-it-qat", b),
    });
    const b1 = await runTwoTurnExperiment({
      modelId: "gemma4:e2b-it-qat",
      armId: "arm_b1_betterme_baseline",
      invoke: (b) => callOllamaLocal("gemma4:e2b-it-qat", b),
    });
    return [a, b1];
  })();

  // Run Claude jobs in batches of 3 in parallel alongside local Ollama
  const claudeBatch1Promise = Promise.all(claudeJobs.slice(0, 3).map((fn) => fn()));
  const claudeBatch1 = await claudeBatch1Promise;
  const claudeBatch2 = await Promise.all(claudeJobs.slice(3, 6).map((fn) => fn()));
  const claudeBatch3 = await Promise.all(claudeJobs.slice(6).map((fn) => fn()));
  const ollamaRecords = await ollamaTask;

  const records = [...claudeBatch1, ...claudeBatch2, ...claudeBatch3, ...ollamaRecords];
  const outputPath = path.join(RESULTS_DIR, "baseline-cli-and-local.json");
  await fs.writeFile(
    outputPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        goldReference: goldEval,
        records,
      },
      null,
      2,
    ),
  );

  console.log("\n=== BASELINE SUMMARY TABLE ===");
  console.log(
    `Gold Reference (Gemini Web Task): ${goldEval.totalScore}/100 | ` +
      goldEval.dimensions.map((d) => `${d.id}=${d.earnedPoints}/${d.maxPoints}`).join(" "),
  );
  for (const rec of records) {
    const e = rec.evaluation;
    console.log(
      `${e.modelId.padEnd(22)} | ${e.armId.padEnd(25)} | Total=${String(e.totalScore).padStart(5)}/100 | ` +
        e.dimensions.map((d) => `${d.id}=${d.earnedPoints}/${d.maxPoints}`).join(" ") +
        ` | T1=${rec.turn1WallMs}ms T2=${rec.turn2WallMs}ms | cards(C=${e.hasClarificationCardTurn1},N=${e.hasNextStepsCardTurn2})`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
