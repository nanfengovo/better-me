# Intelligent UI evaluation

The baseline has 100 fictional explicit presentation requests (20 domains × 5 shapes).
The holdout separately has 15 natural requests including ordinary text, refusal of
UI, translation of a quoted instruction, no-source requests, negative/zero/missing
values, derived interaction, reworded requests and follow-up corrections. Do not
include the corpus or expected answers in runtime prompts.

Run from the repo root, using an explicitly selected **already-installed** local
Ollama model. This is sequential and isolates the Host ledger on disk.

```sh
node --import tsx --test evals/intelligent-ui/cases.test.ts
node --import tsx evals/intelligent-ui/run-local.mts --model <local-model> --suite holdout --limit 5
node --import tsx evals/intelligent-ui/run-local.mts --model <local-model> --suite baseline --start 20 --limit 10
```

The JSONL grades each observed turn: mode selection, expected value coverage,
ordered missing values where specified, uncertainty indication, safe typed delivery,
interaction arithmetic after changing a declared control, partial delivery, model
call count. Follow-up cases only pass when both turns pass; one model call per turn
is a performance goal, not a reason to discard an otherwise correct answer. A valid
block still needs a product UI check for actual control operations, rendering,
accessibility and desktop parity. Numeric coverage by itself does not prove all
claims correct or that a numeric value has the right semantic label.

Synthetic wire fixtures verify transport, not a provider's generation quality.
The grader fixtures verify false positive rejection; they are not evidence that
the model recovers from malformed output. Host repair, local degradation and
recovery need dedicated integration tests and real product sessions.
No credentials are read, no cloud models are contacted, and no model is installed.
