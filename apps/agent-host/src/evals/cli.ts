import fs from "node:fs";
import path from "node:path";
import {
  EVAL_SUITE_IDS,
  EvalNativeRuntimeIdSchema,
  EvalRunDetailSchema,
  type EvalRunDetail,
  type EvalSuiteId,
  type EvalTargetSpec,
} from "@better-me/agent-contracts";
import { diffEvalRuns, formatDiffText, formatMarkdownReport, formatRunsTable } from "./reporter.js";
import { InvestigationRequestSchema, investigationPreflight, runInvestigationMatrix } from "./investigation-matrix.js";
import { runEvalMatrix } from "./runner.js";
import { SqliteEvalStore } from "./store.js";
import { semanticVerifierFromEnvironment } from "../verification/semantic-verifier.js";

function parseTargetSpec(raw: string): EvalTargetSpec {
  const value = raw.trim();
  if (value === "replay" || value === "replay:meta") {
    return { kind: "replay", mode: "meta_verify" };
  }
  if (value === "replay:pass") {
    return { kind: "replay", mode: "golden_pass" };
  }
  if (value.startsWith("ollama:")) {
    const model = value.slice("ollama:".length).trim();
    if (!model) throw new Error(`Invalid ollama target: ${raw}`);
    return {
      kind: "api",
      provider: "ollama",
      baseUrl: process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434/v1",
      apiKey: "ollama-key",
      model,
    };
  }
  if (value.startsWith("deepseek:")) {
    const model = value.slice("deepseek:".length).trim();
    return {
      kind: "api",
      provider: "openai-compatible",
      baseUrl: process.env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com/v1",
      apiKey: process.env.DEEPSEEK_API_KEY?.trim() || process.env.EVAL_API_KEY?.trim() || "",
      model,
    };
  }
  if (value.startsWith("openai:")) {
    const model = value.slice("openai:".length).trim();
    return {
      kind: "api",
      provider: "openai-compatible",
      ...(process.env.OPENAI_BASE_URL?.trim() ? { baseUrl: process.env.OPENAI_BASE_URL.trim() } : {}),
      apiKey: process.env.OPENAI_API_KEY?.trim() || process.env.EVAL_API_KEY?.trim() || "",
      model,
    };
  }
  if (value.startsWith("gemini:")) {
    const model = value.slice("gemini:".length).trim();
    return {
      kind: "api",
      provider: "gemini",
      baseUrl: process.env.GEMINI_BASE_URL?.trim() || "https://generativelanguage.googleapis.com/v1beta/openai/",
      apiKey: process.env.GEMINI_API_KEY?.trim() || process.env.EVAL_API_KEY?.trim() || "",
      model,
    };
  }
  if (value.startsWith("api:")) {
    const model = value.slice("api:".length).trim();
    return {
      kind: "api",
      provider: "openai-compatible",
      ...(process.env.EVAL_BASE_URL?.trim() ? { baseUrl: process.env.EVAL_BASE_URL.trim() } : {}),
      apiKey: process.env.EVAL_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || "",
      model,
    };
  }
  if (value.startsWith("chatgpt:")) {
    const rest = value.slice("chatgpt:".length);
    const firstColon = rest.indexOf(":");
    if (firstColon <= 0) {
      throw new Error(`ChatGPT target must be chatgpt:<profileId>:<model>, got: ${raw}`);
    }
    return {
      kind: "chatgpt",
      profileId: rest.slice(0, firstColon).trim(),
      model: rest.slice(firstColon + 1).trim(),
    };
  }
  if (value.startsWith("native:")) {
    const rest = value.slice("native:".length).trim();
    const [runtimePart, modelPart] = rest.split(":");
    const runtimeId = EvalNativeRuntimeIdSchema.parse(runtimePart);
    return {
      kind: "native",
      runtimeId,
      ...(modelPart ? { model: modelPart.trim() } : {}),
    };
  }
  throw new Error(
    `Unsupported target "${raw}". Expected replay | ollama:<model> | deepseek:<model> | openai:<model> | gemini:<model> | api:<model> | chatgpt:<profileId>:<model> | native:<codex|claude-code|gemini-cli|opencode>.`,
  );
}

function parseSuites(values: string[]): EvalSuiteId[] | undefined {
  if (!values.length) return undefined;
  const result: EvalSuiteId[] = [];
  for (const raw of values.flatMap(v => v.split(","))) {
    const id = raw.trim() as EvalSuiteId;
    if (!id) continue;
    if (!EVAL_SUITE_IDS.includes(id)) {
      throw new Error(`Unknown suite "${id}". Valid suites: ${EVAL_SUITE_IDS.join(", ")}`);
    }
    if (!result.includes(id)) result.push(id);
  }
  return result.length ? result : undefined;
}

function parseFlags(argv: string[]) {
  const positionals: string[] = [];
  const multi = new Map<string, string[]>();
  const single = new Map<string, string>();
  const bools = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (["no-save", "json", "help", "semantic", "allow-live", "accept-costs"].includes(key)) {
      bools.add(key);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      bools.add(key);
      continue;
    }
    i++;
    if (["target", "suite", "tag", "case"].includes(key)) {
      const list = multi.get(key) ?? [];
      list.push(next);
      multi.set(key, list);
    } else {
      single.set(key, next);
    }
  }
  return { positionals, multi, single, bools };
}

async function investigate({ positionals, multi, single, bools }: ReturnType<typeof parseFlags>) {
  if (positionals.length !== 1 || [...multi.keys()].some(k => k !== "target")
    || [...single.keys()].some(k => !["max-calls", "timeout-ms", "host"].includes(k))
    || [...bools].some(k => !["json", "allow-live", "accept-costs"].includes(k))) {
    throw new Error("investigation accepts only the built-in synthetic benchmark and its documented options.");
  }
  const targets = (multi.get("target") ?? []).map(parseTargetSpec);
  const live = targets.some(t => t.kind !== "replay");
  const request = InvestigationRequestSchema.parse({
    targets,
    maxCalls: Number(single.get("max-calls") ?? (live ? 0 : 60)),
    timeoutMs: single.has("timeout-ms") ? Number(single.get("timeout-ms")) : undefined,
    consentToSend: bools.has("allow-live"),
    consentToCost: bools.has("accept-costs"),
  });
  const rejected = investigationPreflight(request);
  if (rejected) throw new Error(rejected);
  if (!live) return runInvestigationMatrix(request);

  // Live comparisons always use the authenticated Host. Never forward tokens on redirects.
  const host = new URL(single.get("host") ?? "http://127.0.0.1:5179");
  if (!["127.0.0.1", "[::1]"].includes(host.hostname) || host.protocol !== "http:"
    || host.username || host.password || host.pathname !== "/" || host.search || host.hash) {
    throw new Error("investigation requires a loopback Agent Host.");
  }
  const token = process.env.BETTERME_AGENT_TOKEN?.trim();
  const cookie = process.env.BETTERME_AGENT_COOKIE?.trim();
  const owner = process.env.BETTERME_AGENT_OWNER?.trim();
  if (!token || !cookie || !owner) {
    throw new Error("BETTERME_AGENT_TOKEN, BETTERME_AGENT_COOKIE and BETTERME_AGENT_OWNER required for a live comparison.");
  }
  const response = await fetch(host.origin + "/api/v1/agent/evals/investigation", {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json", authorization: "Bearer " + token, cookie, "x-betterme-owner": owner },
    body: JSON.stringify(request),
  });
  const payload = await response.json() as { report?: unknown; error?: string };
  if (!response.ok || !payload.report) throw new Error(payload.error ?? "investigation_failed");
  return payload.report;
}

async function delegateToHost(
  hostUrl: string,
  token: string,
  body: Record<string, unknown>,
): Promise<EvalRunDetail[]> {
  const origin = hostUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${token}`,
  };
  const identityCookie = process.env.BETTERME_AGENT_COOKIE?.trim();
  if (identityCookie) headers.cookie = identityCookie;

  const response = await fetch(`${origin}/api/v1/agent/evals/run`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, consentToSend: true }),
  });
  const payload = (await response.json().catch(() => ({}))) as { runs?: unknown[]; error?: string };
  if (!response.ok) {
    throw new Error(`Agent Host eval error (${response.status}): ${payload.error ?? response.statusText}`);
  }
  return (payload.runs ?? []).map(item => EvalRunDetailSchema.parse(item));
}

function printHelp() {
  console.log(`BetterMe Domain Eval CLI

Commands:
  investigation --target replay [--target <spec> ...] [--max-calls 10] [--timeout-ms 300000]
      Fixed synthetic comparison. JSON to stdout, no SQLite. Reserve 10 calls per target.
      Live targets require --allow-live --accept-costs --max-calls N and Host authentication
      (BETTERME_AGENT_TOKEN, BETTERME_AGENT_COOKIE, BETTERME_AGENT_OWNER).
      Optional --host http://127.0.0.1:5179. Native targets measure isolated CLI reasoning only.

  meta [--suite <id>] [--tag <tag>] [--out <file.md>] [--no-save]
      Run 0-cost offline Meta-Eval validating all golden passes and fail fixtures.

  run --target <spec> [--target <spec2> ...] [--suite <id>] [--tag <tag>] [--case <id>]
      [--judge <spec>] [--label <text>] [--concurrency 1..4] [--out <file.md>]
      [--host http://127.0.0.1:4312] [--token <bearer>] [--no-save] [--semantic]
      --semantic grades experience rewrites with the local semantic verifier
        (BETTERME_SEMANTIC_VERIFIER / _MODEL / _DIGEST; default pinned gemma4:e2b-it-qat).
      Target specs:
        replay | replay:meta | replay:pass
        ollama:<model>          (uses OLLAMA_BASE_URL or http://127.0.0.1:11434/v1)
        deepseek:<model>        (uses DEEPSEEK_API_KEY)
        openai:<model>          (uses OPENAI_API_KEY)
        gemini:<model>          (uses GEMINI_API_KEY)
        api:<model>             (uses EVAL_BASE_URL + EVAL_API_KEY)
        chatgpt:<profile>:<mod> (delegates to running Agent Host via --host)
        native:<runtimeId>      (codex|claude-code|gemini-cli|opencode via --host)

  list [--limit 20]
      List recent eval runs stored in eval-runs.sqlite.

  diff <baseRunId> <candidateRunId> [--out <file.md>]
      Compare two persisted eval runs and highlight regressions/improvements.
`);
}

async function main() {
  const { positionals, multi, single, bools } = parseFlags(process.argv.slice(2));
  const command = positionals[0] ?? "meta";
  if (bools.has("help") || command === "help") {
    printHelp();
    return;
  }

  if (command === "investigation") {
    console.log(JSON.stringify(await investigate({ positionals, multi, single, bools }), null, 2));
    return;
  }
  const dbPath = single.get("db");
  const store = bools.has("no-save") ? undefined : new SqliteEvalStore(dbPath);
  const outPath = single.get("out");

  try {
    if (command === "list") {
      const readStore = store ?? new SqliteEvalStore(dbPath);
      try {
        const limit = Number(single.get("limit") ?? 20);
        const runs = readStore.listRuns(Number.isFinite(limit) ? limit : 20);
        if (bools.has("json")) {
          console.log(JSON.stringify(runs, null, 2));
        } else {
          console.log(formatRunsTable(runs));
        }
      } finally {
        if (!store) readStore.close();
      }
      return;
    }

    if (command === "diff") {
      const baseId = positionals[1];
      const candidateId = positionals[2];
      if (!baseId || !candidateId) {
        throw new Error("Usage: diff <baseRunId> <candidateRunId>");
      }
      const readStore = store ?? new SqliteEvalStore(dbPath);
      try {
        const base = readStore.getRun(baseId);
        const candidate = readStore.getRun(candidateId);
        if (!base) throw new Error(`Base run not found: ${baseId}`);
        if (!candidate) throw new Error(`Candidate run not found: ${candidateId}`);
        const diff = diffEvalRuns(base, candidate);
        if (outPath) {
          fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
          fs.writeFileSync(path.resolve(outPath), formatMarkdownReport([base, candidate], diff), "utf8");
        }
        if (bools.has("json")) {
          console.log(JSON.stringify(diff, null, 2));
        } else {
          console.log(formatDiffText(diff));
        }
      } finally {
        if (!store) readStore.close();
      }
      return;
    }

    const suites = parseSuites(multi.get("suite") ?? []);
    const tags = (multi.get("tag") ?? []).flatMap(t => t.split(",")).map(s => s.trim()).filter(Boolean);
    const caseIds = (multi.get("case") ?? []).flatMap(c => c.split(",")).map(s => s.trim()).filter(Boolean);
    const label = single.get("label");
    const concurrencyRaw = single.get("concurrency");
    const maxConcurrency = concurrencyRaw ? Number(concurrencyRaw) : undefined;

    if (command === "meta") {
      const runs = await runEvalMatrix(
        {
          targets: [{ kind: "replay", mode: "meta_verify" }],
          ...(suites ? { suites } : {}),
          ...(tags.length ? { tags } : {}),
          ...(caseIds.length ? { caseIds } : {}),
          ...(label ? { label } : {}),
        },
        { store },
      );
      const run = runs[0]!;
      if (outPath) {
        fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
        fs.writeFileSync(path.resolve(outPath), formatMarkdownReport(runs), "utf8");
      }
      if (bools.has("json")) {
        console.log(JSON.stringify(run, null, 2));
      } else {
        console.log(formatRunsTable(runs));
        if (run.metaVerification) {
          console.log(
            `\nMeta-Eval Fail Fixtures Caught: ${run.metaVerification.exactGateMatches}/${run.metaVerification.totalFailFixtures} (${(run.metaVerification.catchRate * 100).toFixed(1)}%)`,
          );
        }
        const failures = run.cases.filter(c => c.status !== "passed");
        if (failures.length) {
          console.error("\nMeta-Eval Failures:");
          for (const item of failures) {
            console.error(`  - ${item.caseId} (${item.title}): ${item.failureSummary ?? item.status}`);
          }
        }
      }
      if (run.passedCases !== run.totalCases || (run.metaVerification && run.metaVerification.catchRate < 1)) {
        process.exitCode = 1;
      }
      return;
    }

    if (command === "run") {
      const rawTargets = multi.get("target") ?? [];
      if (!rawTargets.length) {
        throw new Error("Missing --target <spec>. Use --help for examples.");
      }
      const targets = rawTargets.map(parseTargetSpec);
      const judge = single.get("judge") ? parseTargetSpec(single.get("judge")!) : undefined;
      const needsHost = targets.some(t => t.kind === "chatgpt" || t.kind === "native")
        || judge?.kind === "chatgpt"
        || judge?.kind === "native";

      const requestPayload = {
        targets,
        ...(suites ? { suites } : {}),
        ...(tags.length ? { tags } : {}),
        ...(caseIds.length ? { caseIds } : {}),
        ...(judge ? { judge } : {}),
        ...(label ? { label } : {}),
        ...(maxConcurrency ? { maxConcurrency } : {}),
      };

      let runs: EvalRunDetail[];
      if (needsHost || single.has("host")) {
        const hostUrl = single.get("host") || process.env.BETTERME_AGENT_HOST || "http://127.0.0.1:4312";
        const token = single.get("token") || process.env.BETTERME_AGENT_TOKEN || "better-me-agent-token";
        runs = await delegateToHost(hostUrl, token, requestPayload);
      } else {
        const semanticVerifier = bools.has("semantic") ? semanticVerifierFromEnvironment({ ...process.env, BETTERME_SEMANTIC_VERIFIER: process.env.BETTERME_SEMANTIC_VERIFIER ?? "instruct" }) : undefined;
        runs = await runEvalMatrix(requestPayload, {
          store,
          deps: {
            ...(semanticVerifier ? { semanticVerifier } : {}),
            onCaseComplete: (result, index, total) => {
              if (!bools.has("json")) {
                const icon = result.status === "passed" ? "PASS" : result.status === "failed" ? "FAIL" : "ERR ";
                process.stderr.write(`[${index}/${total}] ${icon} ${result.caseId} (${result.latencyMs}ms, score=${result.domainScore})\n`);
              }
            },
          },
        });
      }

      const diff = runs.length >= 2 ? diffEvalRuns(runs[0]!, runs[1]!) : undefined;
      if (outPath) {
        fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
        fs.writeFileSync(path.resolve(outPath), formatMarkdownReport(runs, diff), "utf8");
      }
      if (bools.has("json")) {
        console.log(JSON.stringify({ runs, ...(diff ? { diff } : {}) }, null, 2));
      } else {
        console.log(`\n${formatRunsTable(runs)}`);
        if (diff) console.log(`\n${formatDiffText(diff)}`);
      }
      return;
    }

    throw new Error(`Unknown command "${command}". Run with --help for usage.`);
  } finally {
    store?.close();
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
