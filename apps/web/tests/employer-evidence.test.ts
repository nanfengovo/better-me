import assert from "node:assert/strict";
import test from "node:test";
import { EmployerGoalSchema, groupEmployers, rankEmployerLeads, verifyEmployer, type EmployerSource } from "../src/lib/employer-evidence";

const priorities = ["本地自主决策", "工作日固定工时", "体系化导师", "初创快节奏"];
const text = "Río Lab 由本地自主决策。";
const source: EmployerSource = { id: "S1", kind: "search", title: "技术通讯", text,
  url: "https://example.org/story", observedAt: "2026-12-15T10:00:00Z" };
const item = { sourceId: "S1", name: "Río Lab", quote: text, preference: 1, preferenceQuote: priorities[0]!, question: "谁负责定优先级？" };

test("require a name and exact quote on one observed source, never trust guessed IDs or stitched excerpts", () => {
  assert.equal(verifyEmployer(item, [source], priorities)?.hint?.rank, 1);
  for (const change of [{ name: "Río La" }, { name: "Río Labs" }, { quote: "技术通讯" + text },
    { quote: "Río Lab 决策。" }, { sourceId: "S9" }, { quote: "本地自主决策" }]) {
    assert.equal(verifyEmployer({ ...item, ...change }, [source], priorities), undefined);
  }
  for (const change of [{ preference: 5 }, { preferenceQuote: "从不加班" }, { preferenceQuote: item.name }])
    assert.equal(verifyEmployer({ ...item, ...change }, [source], ["一个全无依据的偏好"])?.hint, undefined);
  assert.equal(verifyEmployer({ ...item, preference: 2, preferenceQuote: "工作日固定工时" }, [source], priorities)?.hint?.rank, 1);
  assert.equal(verifyEmployer({ ...item, question: "前往 https://example.org/ 领取？" }, [source], priorities)?.question, undefined);
});

test("rank by user supplied priorities, retain uncertainty and group same names without losing sources", () => {
  const rows = [4, 2, 0, 1, 3].map((p, i) => {
    const name = "Example " + (p || 9), basis = priorities[p - 1] ?? "";
    const quote = name + " 宣布" + basis;
    const s = { ...source, id: "S" + (i + 1), text: quote };
    return verifyEmployer({ ...item, name, sourceId: s.id, preference: p, preferenceQuote: basis, quote }, [s], priorities)!;
  });
  const grouped = groupEmployers([...rows, rows[1]!]);
  assert.deepEqual(grouped.map(r => r.hint?.rank), [1, 2, 3, 4, undefined]);
  assert.equal(grouped[1]?.evidence.length, 1);
  const conflict = groupEmployers([rows[1]!, { ...rows[0]!, name: "EXAMPLE  2" }]);
  assert.equal(conflict.length, 1); assert.equal(conflict[0]?.evidence.length, 2);
  assert.equal(conflict[0]?.hint, undefined);
});

test("public input excludes common contact data, private URLs, unused URLs and oversized prompts", () => {
  for (const field of [{ goal: "开发".repeat(160) }, { priorities: ["招聘 13@some.test"] }, { goal: "开发 １３２１２００００００" },
    { excerpt: "token", url: "https://localhost/demo" }, { url: "https://example.org/" }, { excerpt: "https://example.org" },
    { excerpt: "公司材料", url: "https://example.org/?token=foo" }]) {
    assert.equal(EmployerGoalSchema.safeParse({ goal: "海洋研究", priorities, ...field }).success, false);
  }
  assert.ok(EmployerGoalSchema.safeParse({ goal: "Desarrolladores .NET de Lima", priorities: [], excerpt: "2026-12-15 新团队" }).success);
});

test("an old announcement or an unrelated verbatim quote does not support a current preference", () => {
  const historic = { ...source, publishedAt: "2015-03-01T00:00:00Z" };
  const old = verifyEmployer(item, [historic], priorities);
  assert.equal(old?.name, item.name);
  assert.equal(old?.hint, undefined);
  assert.equal(verifyEmployer(item, [source], ["工作日固定工时"])?.hint, undefined);
  assert.equal(verifyEmployer(item, [source], ["小团队，本地自主决策"])?.hint?.rank, 1);
});

test("same signals are neutral by default and reorder independently for different goals", () => {
  const records = [["Vega Optics", "基础研究"], ["Orchid Computing", "短期派驻"], ["Wave Design", "新开办公室"]];
  function order(labels: string[]) {
    const rows = records.map(([name, theme], i) => {
      const quote = name + " 团队提供" + theme + "。";
      const s = { ...source, id: "S" + (i + 1), text: quote };
      // A stale model can keep returning the previous user's order. Only the current labels count.
      return verifyEmployer({ ...item, name: name!, sourceId: s.id, preference: i + 1, preferenceQuote: theme!, quote }, [s], labels)!;
    });
    return groupEmployers(rows).map(lead => [lead.name, lead.hint?.rank]);
  }
  assert.deepEqual(order([]), records.map(([name]) => [name, undefined]));
  assert.deepEqual(order(["短期派驻", "基础研究"]), [["Orchid Computing", 1], ["Vega Optics", 2], ["Wave Design", undefined]]);
  assert.deepEqual(order(["基础研究", "短期派驻"]), [["Vega Optics", 1], ["Orchid Computing", 2], ["Wave Design", undefined]]);
  assert.deepEqual(order(["新开办公室"]), [["Wave Design", 1], ["Vega Optics", undefined], ["Orchid Computing", undefined]]);
});

test("a model cannot cut a company out of a longer word or quote a synthetic excerpt label", () => {
  const report = { ...source, text: "NovaLabs announced a new research centre." };
  assert.equal(verifyEmployer({ ...item, name: "Nova", quote: "Nova" }, [report], []), undefined);
  assert.equal(verifyEmployer({ ...item, name: "Labs", quote: "Labs announced" }, [report], []), undefined);
  const excerpt = { ...report, kind: "excerpt" as const, title: "用户摘录" };
  assert.equal(verifyEmployer({ ...item, name: "用户摘录", quote: "用户摘录" }, [excerpt], []), undefined);
});

test("local ranking ignores model choices, avoids word fragments and treats competing priorities as uncertain", () => {
  const match = (quote: string, labels: string[]) => verifyEmployer(
    { ...item, quote, preference: 0, preferenceQuote: "" }, [{ ...source, text: quote }], labels)?.hint;
  assert.equal(match("Río Lab supports remote work.", ["hybrid, remote"])?.basis, "remote");
  assert.equal(match("Río Lab supports remote work.", ["remote", "remote work"]), undefined);
  assert.equal(match("Río Lab supports remote work.", ["rem", "mote"]), undefined);
  assert.equal(match("Río Lab supports remote work.", ["hybrid, remote", "remote, flexible"]), undefined);
  assert.equal(match("Río Lab does not support remote work.", ["hybrid, remote"]), undefined);
  assert.equal(match("Río Lab promotes training.", ["AI"]), undefined);
  assert.equal(match("Río Lab 支持弹性办公。", ["培养体系，弹性办公"])?.rank, 1);
});

test("use the first independent preference for a single subject and verify the complete source at both boundaries", () => {
  const match = (raw: string, name: string, labels: string[], quote = raw) =>
    verifyEmployer({ ...item, name, quote }, [{ ...source, text: raw }], labels);
  const quote = "星海科技支持远程办公和双休。";
  assert.equal(match(quote, "星海科技", ["双休", "远程办公"])?.hint?.basis, "双休");
  assert.equal(match(quote, "星海科技", ["远程办公", "双休"])?.hint?.basis, "远程办公");
  const shared = "星海科技宣布合作，北辰科技实行双休。";
  assert.equal(match(shared, "星海科技", ["双休"])?.hint, undefined);
  assert.equal(match(shared, "北辰科技", ["双休"])?.hint?.rank, 1);
  assert.equal(match("Río Lab develops AIware.", "Río Lab", ["AI"], "Río Lab develops AI")?.hint, undefined);
  assert.equal(match("OpenAI announced Río Lab.", "Río Lab", ["AI"], "AI announced Río Lab.")?.hint, undefined);
  assert.equal(match("Río Lab builds AI tools.", "Río Lab", ["ai"])?.hint?.basis, "AI");
});

test("reordering a single snapshot recognizes descriptions after a comma without assigning another company's conditions", () => {
  const texts = ["南岸软件是跨国公司，工程培养体系完善。", "白桥科技宣布合作，山谷软件实行常规工时。",
    "岭云设计介绍了本地团队，分工明确，能独立交付。", "蓝海技术是成熟企业，常规工时，双休。"];
  const raw = texts.map((quote, i) => {
    const doc = { ...source, id: "S" + (i + 1), text: quote };
    return verifyEmployer({ ...item, name: quote.slice(0, 4), sourceId: doc.id, quote }, [doc], [])!;
  });
  const original = groupEmployers(raw);
  const snapshot = JSON.stringify(original);
  const order = (labels: string[]) => rankEmployerLeads(original, labels).map(l => [l.name, l.hint?.rank]);
  assert.deepEqual(order(["常规工时", "工程培养体系", "能独立交付"]),
    [["蓝海技术", 1], ["南岸软件", 2], ["岭云设计", 3], ["白桥科技", undefined]]);
  assert.deepEqual(order(["能独立交付", "工程培养体系", "常规工时"]),
    [["岭云设计", 1], ["南岸软件", 2], ["蓝海技术", 3], ["白桥科技", undefined]]);
  assert.deepEqual(order([]), raw.map(e => [e.name, undefined]));
  assert.equal(JSON.stringify(original), snapshot);
});

test("a quotation mentioning a company official is not a company name", () => {
  for (const [name, company] of [["星河工业数字化转型负责人某某", "星河工业"], ["Vega Optics CEO Sam Example", "Vega Optics"]] as const) {
    const quote = name + " 介绍了新成立的工程中心。";
    const materials = [{ ...source, text: quote }];
    assert.equal(verifyEmployer({ ...item, name, quote }, materials, []), undefined);
    assert.equal(verifyEmployer({ ...item, name: company, quote }, materials, [])?.name, company);
  }
});

test("geographic uses are checked in context without a list of cities or brands", () => {
  const company = "Windhill";
  const article = { ...source, text: "The city of Windhill launched an investment fund." };
  assert.equal(verifyEmployer({ ...item, name: company, quote: "Windhill launched an investment fund." }, [article], []), undefined);
  const quote = "Windhill develops software.";
  assert.ok(verifyEmployer({ ...item, name: company, quote }, [{ ...source, text: quote }], []));
});

test("negations, ambiguous ownership and omitted qualifiers must never promote a lead", () => {
  for (const [raw, quoted, pref] of [
    ["星海科技不支持远程办公。", "星海科技不支持远程办公", "远程办公"],
    ["星海科技非外企。", "星海科技非外企", "外企"],
    ["星海科技与另一家公司提供远程办公。", "星海科技与另一家公司提供远程办公", "远程办公"],
    ["星海科技的远程办公已经取消。", "星海科技的远程办公", "远程办公"],
    ["星海科技的远程办公？", "星海科技的远程办公", "远程办公"],
  ] as const) {
    const role = verifyEmployer({ ...item, quote: quoted, preferenceQuote: pref, name: "星海科技" },
      [{ ...source, text: raw }], [pref]);
    assert.ok(role); assert.equal(role.hint, undefined, quoted);
  }
});

test("secret-shaped values with mixed separators are blocked in all input fields", () => {
  const token = "隐藏 " + "sk-" + "X".repeat(8) + "_" + "a".repeat(12) + " 示例";
  for (const field of [{ goal: token }, { priorities: [token] }, { excerpt: token }])
    assert.ok(!EmployerGoalSchema.safeParse({ goal: "城市设计", priorities: [], ...field }).success);
});
