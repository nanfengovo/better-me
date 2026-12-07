import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GEMINI_GOLD_REFERENCE } from "./fixture.js";
import { buildBetterMePromptBundle, parseFreeChatEnvelope } from "./harness.js";
import { evaluateBenchmarkRun, type BenchmarkRunEvaluation } from "./rubric.js";
import type { FullExperimentRecord } from "./run-benchmark.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.join(__dirname, "results");
const BRAIN_ROOT = process.env["BETTERME_BENCHMARK_TRANSCRIPTS_DIR"] ?? path.join(os.tmpdir(), "betterme-benchmark-transcripts");

interface SubagentSpec {
  conversationId: string;
  armId: BenchmarkRunEvaluation["armId"];
  shareResume?: boolean;
}

const BASELINE_SUBAGENTS: SubagentSpec[] = [
  { conversationId: "00000000-0000-4000-8000-000000000001", armId: "arm_a_control" },
  { conversationId: "00000000-0000-4000-8000-000000000002", armId: "arm_a_control" },
  { conversationId: "00000000-0000-4000-8000-000000000003", armId: "arm_b1_betterme_baseline", shareResume: true },
  { conversationId: "00000000-0000-4000-8000-000000000004", armId: "arm_b1_betterme_baseline", shareResume: true },
];

const OPTIMIZED_SUBAGENTS: SubagentSpec[] = [
  { conversationId: "00000000-0000-4000-8000-000000000005", armId: "arm_c_betterme_optimized", shareResume: true },
  { conversationId: "00000000-0000-4000-8000-000000000006", armId: "arm_c_betterme_optimized", shareResume: true },
];

export async function scoreSubagentList(specs: SubagentSpec[], outFile: string) {
  const records: FullExperimentRecord[] = [];

  for (const spec of specs) {
    const fullPath = path.join(BRAIN_ROOT, spec.conversationId, ".system_generated/logs/transcript_full.jsonl");
    const rawLines = (await fs.readFile(fullPath, "utf8"))
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as {
        step_index: number;
        source: string;
        model?: string;
        content?: string;
        created_at?: string;
      });

    const modelResponses = rawLines.filter((r) => r.source === "MODEL" && typeof r.content === "string");
    if (modelResponses.length < 2) {
      throw new Error(`Subagent ${spec.conversationId} has only ${modelResponses.length} model turns`);
    }
    const r1 = modelResponses[0]!;
    const r2 = modelResponses[1]!;
    const modelId = r1.model ?? "gemini-subagent";

    if (spec.armId === "arm_a_control") {
      const evaluation = evaluateBenchmarkRun({
        modelId,
        armId: spec.armId,
        turn1Text: r1.content!,
        turn1ProtocolValid: true,
        turn2Text: r2.content!,
        turn2ProtocolValid: true,
      });
      records.push({
        modelId,
        armId: spec.armId,
        turn1WallMs: 0,
        turn2WallMs: 0,
        turn1RawPreview: r1.content!.slice(0, 600),
        turn2RawPreview: r2.content!.slice(0, 600),
        turn1ParsedContent: r1.content!,
        turn2ParsedContent: r2.content!,
        turn1RepairedFence: false,
        turn2RepairedFence: false,
        evaluation,
      });
    } else {
      const p1 = buildBetterMePromptBundle({ shareResume: spec.shareResume ?? true, turn: 1 });
      const env1 = parseFreeChatEnvelope(r1.content!, p1.task);
      const p2 = buildBetterMePromptBundle({
        shareResume: spec.shareResume ?? true,
        turn: 2,
        turn1AssistantMessage: {
          id: "msg-a-1",
          role: "assistant",
          content: env1.content || "(empty)",
          ...(env1.actions ? { actions: env1.actions } : {}),
        },
      });
      const env2 = parseFreeChatEnvelope(r2.content!, p2.task);
      const evaluation = evaluateBenchmarkRun({
        modelId,
        armId: spec.armId,
        turn1Text: env1.content,
        turn1Actions: env1.actions,
        turn1ProtocolValid: env1.protocolValid || env1.repairedFence,
        turn2Text: env2.content,
        turn2Actions: env2.actions,
        turn2ProtocolValid: env2.protocolValid || env2.repairedFence,
      });
      records.push({
        modelId,
        armId: spec.armId,
        turn1WallMs: 0,
        turn2WallMs: 0,
        turn1RawPreview: r1.content!.slice(0, 600),
        turn2RawPreview: r2.content!.slice(0, 600),
        turn1ParsedContent: env1.content,
        turn2ParsedContent: env2.content,
        turn1RepairedFence: env1.repairedFence,
        turn2RepairedFence: env2.repairedFence,
        evaluation,
      });
    }
  }

  await fs.mkdir(RESULTS_DIR, { recursive: true });
  await fs.writeFile(path.join(RESULTS_DIR, outFile), JSON.stringify({ records }, null, 2));
  for (const rec of records) {
    const e = rec.evaluation;
    console.log(
      `${e.modelId.padEnd(32)} | ${e.armId.padEnd(25)} | Total=${String(e.totalScore).padStart(5)}/100 | ` +
        e.dimensions.map((d) => `${d.id}=${d.earnedPoints}/${d.maxPoints}`).join(" ") +
        ` | valid=(${e.protocolValidTurn1},${e.protocolValidTurn2}) cards=(C=${e.hasClarificationCardTurn1},N=${e.hasNextStepsCardTurn2})`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  (async () => {
    await scoreSubagentList(BASELINE_SUBAGENTS, "baseline-gemini-subagents.json");
    await scoreSubagentList(OPTIMIZED_SUBAGENTS, "optimized-gemini-subagents.json");

    const baseCli = JSON.parse(await fs.readFile(path.join(RESULTS_DIR, "baseline-cli-and-local.json"), "utf8"));
    const baseGem = JSON.parse(await fs.readFile(path.join(RESULTS_DIR, "baseline-gemini-subagents.json"), "utf8"));
    const optCli = JSON.parse(await fs.readFile(path.join(RESULTS_DIR, "optimized-cli-and-local.json"), "utf8"));
    const optGem = JSON.parse(await fs.readFile(path.join(RESULTS_DIR, "optimized-gemini-subagents.json"), "utf8"));

    const goldEval = evaluateBenchmarkRun({
      modelId: "gemini-web-task-gold",
      armId: "gold_reference",
      turn1Text: GEMINI_GOLD_REFERENCE.turn1Text,
      turn1ProtocolValid: true,
      turn2Text: GEMINI_GOLD_REFERENCE.turn2Text,
      turn2ProtocolValid: true,
    });

    const records = [
      ...baseCli.records,
      ...baseGem.records,
      ...optCli.records,
      ...optGem.records,
    ];

    const fullExperiment = {
      generatedAt: new Date().toISOString(),
      goldReference: goldEval,
      records,
    };
    await fs.writeFile(path.join(RESULTS_DIR, "full-experiment-summary.json"), JSON.stringify(fullExperiment, null, 2));

    console.log("\n=== UNIFORMLY SCORED 19-RUN BENCHMARK LEADERBOARD ===");
    console.log(`GOLD REFERENCE (Gemini Web Task + Canvas): ${goldEval.totalScore}/100`);
    for (const r of records) {
      const e = r.evaluation;
      console.log(
        `${e.modelId.padEnd(32)} | ${e.armId.padEnd(25)} | Total=${String(e.totalScore).padStart(5)}/100 | ` +
          e.dimensions.map((d: { id: string; earnedPoints: number; maxPoints: number }) => `${d.id}=${d.earnedPoints}/${d.maxPoints}`).join(" ") +
          ` | valid=(${e.protocolValidTurn1},${e.protocolValidTurn2}) cards=(C=${e.hasClarificationCardTurn1},S=${e.hasStrategyBriefingCardTurn2},N=${e.hasNextStepsCardTurn2})`,
      );
    }
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
