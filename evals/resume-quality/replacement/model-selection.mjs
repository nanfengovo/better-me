import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildReplacementSelectionPrompt, hasReplacementChoices } from "../../../packages/core/src/ai/resume-replacement.ts";
import { generate, modelConfiguration } from "./local-ollama.mjs";

const out = process.argv[2];
if (!out || !path.isAbsolute(out)) throw Error("Pass a new absolute output directory.");
await mkdir(out);
const config = await modelConfiguration();
const cases = JSON.parse(await readFile(new URL(({ holdout: "holdout.json", redacted: "redacted.json" })[process.argv[3]] ?? "cases.json", import.meta.url), "utf8"));
await writeFile(path.join(out, "config.json"), JSON.stringify({ ...config, cases: cases.length }, null, 2));
for (const c of cases) {
  const input = { jobDescription: c.jobDescription, materials: c.materials, locale: "zh" };
  if (!hasReplacementChoices(input)) {
    const trace = { skipped: "no_eligible_choice" };
    await writeFile(path.join(out, c.id + ".json"), JSON.stringify({ id: c.id, prompt: null, trace }, null, 2));
    console.log(c.id, trace.skipped);
    continue;
  }
  const prompt = buildReplacementSelectionPrompt(input);
  const trace = await generate([{ role: "user", content: prompt }]);
  await writeFile(path.join(out, c.id + ".json"), JSON.stringify({ id: c.id, prompt, trace }, null, 2));
  console.log(c.id, trace.error ?? trace.doneReason);
}
