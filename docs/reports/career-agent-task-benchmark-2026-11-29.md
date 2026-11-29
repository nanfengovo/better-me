# Career Copilot vs. Gemini Task Mode Benchmark & Optimization Report (2026-11-29)

## 1. Benchmark Scope & Reproducibility
- **Fixture & Gold Reference**: `apps/agent-host/scripts/career-strategy-benchmark/fixture.ts` (PII-scrubbed 3-page English software engineer resume + 2-turn separation & Shanghai no-travel MNC transition scenario).
- **100-Point Quantitative Rubric**: `apps/agent-host/scripts/career-strategy-benchmark/rubric.ts` (6 dimensions D1–D6, 27 objective criteria + hard zero-fabrication and protocol gates).
- **Runner & Subagent Scorer**: `apps/agent-host/scripts/career-strategy-benchmark/run-benchmark.ts` and `score-subagents.ts`.
- **Full Raw Results**: `apps/agent-host/scripts/career-strategy-benchmark/results/full-experiment-summary.json`.

## 2. Summary Leaderboard (Score / 100)

| Model / Runtime | Arm B0 (Default Unshared) | Arm B1 (Pre-Opt BetterMe) | Arm A (Raw Resume Control) | Arm C (Optimized BetterMe) | Harness Gain (C - B1) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Gemini Web Task Gold Reference | — | — | 99.5 | — | — |
| `gemini-4-pro` (`tiered-xhigh`) | — | 70.0 (raw parse failed: 49.0) | 81.0 | **100.0** | **+30.0 (+51.0)** |
| `gemini-4-flash` (`tiered-high`) | — | 63.5 | 84.0 | **98.0** | **+34.5** |
| `claude-opus-5-5` (Claude CLI) | — | 53.5 | 81.0 | **93.0** | **+39.5** |
| `claude-sonnet-5-5` (Claude CLI) | 29.5 | 57.5 | 73.5 | **86.5** | **+29.0 (+57.0 vs B0)** |
| `claude-haiku-5-5` (Claude CLI) | — | 14.0 | 72.0 | **74.0** | **+60.0** |
| `gemma4:e2b-it-qat` (Local Ollama) | — | 20.5 | 44.0 | **52.5** | **+32.0** |

## 3. Root Causes Fixed
1. **Context Projection Blindness**: Added PII-free `CareerDiagnosticSnapshot` (`start`/`end` dates, `tenureMonths`, short-stint flags, photo/demographic/salary header anti-patterns, `on-site` stigma tokens, `Vocation Education` phrasing warning, and 3-page overflow detection) to `createResumeAgentContext`.
2. **JSON String Escape Crashes on Markdown Tables**: Added `repairFreeChatJsonEnvelope` in `apps/agent-host/src/kernel/free-chat.ts` to repair illegal backslash escapes (`\|`) and control characters inside JSON string literals without weakening non-JSON repair accounting.
3. **2-Stage Executive Career Strategy Protocol**: Upgraded `AGENT_CHAT_INSTRUCTIONS` and injected `referenceDate` into `freeChatPrompt`.
4. **Dual-Pane `StrategyBriefingCanvas`**: Added `strategy_briefing` action card schema and `StrategyBriefingCanvas.tsx` with local Markdown export, bilingual script copy buttons, and direct handoffs to Atlas Job Search and Resume Studio.
