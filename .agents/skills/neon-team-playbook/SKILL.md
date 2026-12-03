---
name: neon-team-playbook
description: Gemini 4 Neon team orchestration playbook (@0xMovez 8-step harness): 9 copy-paste Orchestrator/Swarm/Verifier/Debugging/Motion prompts, gemini-api CLI recipes, and ADK 2.0 + Interactions API workflow patterns.
---

# Gemini 4 Neon Team Playbook

Operational reference for the **Neon plans · Hydrogen types · Stranger verifies** harness across Antigravity App, `agy` CLI, `/swarm`, `gemini-api` CLI, and ADK 2.0.

## Operating Rules

- **Default seat**: `Orchestrator · Gemini 4 Neon High` (Neon `high` plans/reviews, `Hydrogen` executes). Reserve `xhigh` for debugging, concurrency races, evals, and deep architecture; reserve `Carbon` for multi-day cross-system work.
- **Keep top-of-prompt prefixes stable**: `AGENTS.md` + immutable briefs at the top trigger implicit context caching on prompts of 4,096+ tokens.
- **Cross-model verification**: In `/swarm` or `invoke_subagent` builds, run `@verifier` on a different model than the workers (`pro` / `Claude Opus 5.5` / `Gemini 4 Neon High` checking `Hydrogen` workers) with a clean context.
- **Think level migration**: Use `thinking_level` (`medium` / `high` / `xhigh`). Never pass deprecated `thinking_budget` or `MINIMAL` (triggers HTTP 400).

## 9 Copy-Paste Prompts

### 1. Orchestrator Kickoff (First Message in Any Repo)

```text
Read AGENTS.md and the repo. Don't edit anything yet.
Give me: (1) a 10-line map of the codebase, (2) the 3 riskiest files and why, with paths and line numbers,
(3) which commands prove the project works. Then propose how you would split <goal> into 2-4 worker tracks
with owned paths, forbidden paths and a done condition for each.
```

### 2. Read-Only Audit Swarm

```text
/swarm Audit <N> areas of <repo> with separate read-only workers:
(1) <files> for <problem>, (2) <files> for <problem>, (3) <files> for <problem>.
Every finding needs a repo-relative path and 1-based line number.
Have a verifier on a different model cross-check every path and line, then post one ranked summary.
```

Tailored example for `better-me-agent-os`:

```text
/swarm Audit 3 areas of better-me-agent-os with separate read-only workers:
(1) apps/web/src/components/AtlasWorkspace.tsx and apps/web/src/components/atlas/ for unnecessary re-renders or O(N) scans,
(2) apps/agent-host/src/ and apps/job-service/src/ for uncached SQLite hot paths or blocking broker calls,
(3) apps/desktop/src/ and scripts/perf-bench/ for packaging or CI budget drift.
Every finding needs a repo-relative path and 1-based line number.
Have @verifier on a different model cross-check every path and line, then post one ranked summary.
```

### 3. Feature Swarm with Ownership

```text
/swarm Build <feature>. One worker per track:
@api owns <paths>, @ui owns <paths>, @tests owns <paths>. Nobody edits <shared files> without asking @coordinator.
Done = <test command> and <typecheck command> pass.
Verifier on a different model reads every diff and reruns both commands before accepting.
```

### 4. Verifier System Prompt

```text
You review, you never edit. Open every cited path. Re-run every command claimed to pass.
Reject any number without a command or file behind it. Reply "[accepted]" or "[rejected]" + numbered fixes
naming the file and line. Never write "looks good".
```

### 5. Worker Brief

```text
You are @<name>. You own: <paths>. You must not touch: <paths>.
Task: <one sentence>. Done when: <command> passes and <observable result>.
When finished, post "@verifier [done]" with: files changed, commands run with last 10 lines of output,
anything you could not verify marked "not measured". If blocked for more than 2 attempts, tag @coordinator.
```

### 6. Deep Debugging (Measurement-First, Single-Agent `xhigh`)

```text
<symptom with exact numbers> happens on <machine>, not on <other machine>.
Measure before you theorize: time each stage, show me the table, then rank causes by measured share of the delay.
Check the boring layers too (disk format, mount options, DNS, CPU governor). No fix until the cause is measured.
```

### 7. Landing Page with Gemini Media (`gemini-api` CLI)

```text
Build a landing page for this app. Use Gemini to create a mascot image and a welcome voiceover,
and launch a managed research agent to investigate competing products.
Incorporate the assets and findings into the page.
```

### 8. Motion Film from a Brief (`motion-designer`)

```text
Write film/film.html: a <duration>s motion graphics film about <subject>, 1920x1080, 60 fps.
One file, Canvas + Three.js only, no external assets. Colors only from: <hex list>. Fonts: <font>.
Beats at: <0.0, 2.4, 4.8 ...> seconds; every cut lands on a beat.
Expose window.seek(t) that renders the exact frame at time t. Add a 2-line comment per scene with its time range.
```

Swarm film pipeline:
1. `@film` writes deterministic `film/film.html` (`window.seek(t)`).
2. `@copy` writes `film/script.md` (short beat-timed lines).
3. `@sound` calls `gemini-api tts -f film/script.md --out film/vo.wav` and `gemini-api music ... --out film/`.
4. `@render` uses Playwright `seek(t)` at 60 fps + `ffmpeg` to mux `film/out.mp4`.
5. `@verifier` (different model) checks duration ±0.2s, beat-aligned cuts, brand palette adherence, and audio peak < -1 dBFS.

### 9. One-Read Summary

```text
Summarize this run for someone who saw none of it: what changed (files + one line each), what was verified
and how, what was rejected and why, what is still unverified, and the one thing I should check by hand.
Max 15 lines. No adjectives.
```

---

## `gemini-api` CLI Recipes (Shell Multimodal & Deep Research)

> Auth check: `gemini-api whoami`; configure once with `gemini-api configure --api-key "YOUR_KEY"` (OS Keychain) or `export GEMINI_API_KEY="..."`.

```sh
# 1. Background Deep Research (returns interaction ID cleanly)
ID=$(gemini-api agent run "Research competing pricing pages for dev tools and cite sources" \
  --agent deep-research-preview-04-2026 --background --jq '.id')
gemini-api agent status "$ID" --stream=false --output-format json

# 2. Analyze PDF or compare before/after screenshots
gemini-api analyze --input product-brief.pdf "What should we build first, and why?" > plan.md
gemini-api analyze --input before.png --input after.png "Summarize the visual design changes"

# 3. Multimodal asset generation (return file paths inside tool outputs)
gemini-api image "A friendly robot mascot, soft studio lighting" --out ./assets/mascot.jpg
gemini-api video "A slow camera move through a sunlit workshop" -m gemini-omni-1.2-flash --out ./assets/
gemini-api tts "Welcome. Let's build something together." --out ./assets/welcome.wav
gemini-api music "Warm ambient music for a product walkthrough" --out ./assets/
```

---

## Productionize as Code (Interactions API + ADK 2.0 Workflow)

### Minimal Plan-Then-Execute Handoff (`previous_interaction_id`)

```python
from google import genai

client = genai.Client(enterprise=True, project="PROJECT_ID", location="global")

plan_turn = client.interactions.create(
    model="gemini-4-neon",
    input="Design a 3-step plan to migrate our REST order service to gRPC in Go.",
    store=True,
)
exec_turn = client.interactions.create(
    model="gemini-4-hydrogen",
    input="Implement step 1 (.proto service definition) from the plan.",
    previous_interaction_id=plan_turn.id,
)
print(exec_turn.output_text)
```

### ADK 2.0 Team Graph (`planner -> parallel workers -> join -> verifier -> conditional loop`)

```python
from pydantic import BaseModel
from google.adk import Agent, Workflow, Event
from google.adk.workflow import START, JoinNode
from google.genai import types

HIGH = types.GenerateContentConfig(thinking_config=types.ThinkingConfig(thinking_level="HIGH"))

class Verdict(BaseModel):
    accepted: bool
    fixes: list[str]

planner = Agent(
    name="planner",
    model="gemini-4-neon",
    generate_content_config=HIGH,
    instruction="Split the request into api, ui and tests briefs. Each brief: owns / must not touch / done.",
)
worker_api = Agent(name="worker_api", model="gemini-4-hydrogen", instruction="Do only the api brief.")
worker_ui = Agent(name="worker_ui", model="gemini-4-hydrogen", instruction="Do only the ui brief.")
worker_tests = Agent(name="worker_tests", model="gemini-4-hydrogen", instruction="Do only the tests brief.")
join = JoinNode(name="join")
verifier = Agent(
    name="verifier",
    model="gemini-4-neon",
    generate_content_config=HIGH,
    output_schema=Verdict,
    instruction="Check every claim against the code. Reject anything unverified.",
)

def check(node_input: Verdict):
    yield Event(route="pass" if node_input.accepted else "revise")

def respond(node_input):
    return "Done. Summary for the user."

root_agent = Workflow(
    name="neon_team",
    edges=[
        (START, planner, (worker_api, worker_ui, worker_tests), join, verifier, check),
        (check, {"pass": respond, "revise": planner}),
    ],
)
```
