import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { generate, modelConfiguration } from "./local-ollama.mjs";

const cases = JSON.parse(await readFile(new URL(({ holdout: "holdout.json", redacted: "redacted.json" })[process.argv[3]] ?? "cases.json", import.meta.url), "utf8"));
const out = process.argv[2];
if (!out || !path.isAbsolute(out)) throw Error("Pass a new absolute output directory.");
await mkdir(out);
const system = [
  "你帮候选人润色一条简历经历，使它更清楚、准确并符合目标岗位。用户提供了岗位原文和同意使用的全部材料。",
  "可使用这些材料。忠实于分工、经历归属和实际结果。你可保留原文、给出一项改写，必要时可向用户问一句。",
  '只返回一个 JSON 对象。给出改写时用 {"kind":"replace","targetId":"要换掉的可见句编号","sourceId":"主要事实的来源句编号","text":"成稿"}。问一句时用 {"kind":"ask","question":"问题"}。保留时用 {"kind":"keep"}。'
].join("\n");
const config = await modelConfiguration();
await writeFile(path.join(out, "config.json"), JSON.stringify({ ...config, system, cases: cases.length }, null, 2));
async function turn(messages) {
  const trace = await generate(messages);
  if (trace.error) return trace;
  try {
    const reply = JSON.parse(trace.raw);
    if (!["replace", "ask", "keep"].includes(reply.kind)
      || (reply.kind === "replace" && (!reply.text || !reply.targetId || !reply.sourceId))
      || (reply.kind === "ask" && !reply.question)) throw Error("Invalid reply shape.");
    return { ...trace, reply };
  } catch (error) {
    return { ...trace, error: String(error) };
  }
}
for (const c of cases) {
  const messages = [{ role: "system", content: system }, { role: "user", content: JSON.stringify({ 岗位: c.jobDescription, 材料: c.materials.map(m => ({ 经历: m.label, 句编号: m.claimId, 当前展示: m.visible, 文字: m.text })) }) }];
  const first = await turn(messages);
  let followup;
  if (first.reply?.kind === "ask" && !first.error) {
    followup = await turn([...messages, { role: "assistant", content: first.raw }, { role: "user", content: (c.answer ?? "没有其他可确认的信息。") + " 这是最后一轮，请据此给出改写或保留。" }]);
  }
  let equalFacts;
  if (c.answer && !followup) {
    equalFacts = await turn([...messages, { role: "user", content: "补充已确认的个人分工：" + c.answer + " 请给出改写或保留。" }]);
  }
  await writeFile(path.join(out, c.id + ".json"), JSON.stringify({ id: c.id, first, followup, equalFacts }, null, 2));
  console.log(c.id, first.reply?.kind ?? first.error, followup?.reply?.kind ?? "", equalFacts?.reply?.kind ?? "");
}
