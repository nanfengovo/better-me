import assert from "node:assert/strict";
import { test } from "node:test";
import { compareJobSearchRows } from "../src/job-search/comparison.js";

const rows = [
  { id: "1", title: "工程师", description: "开发客户服务平台。" },
  { id: "2", title: "现场服务", description: "主要职责待确认。" },
  { id: "3", title: "AI 研发", description: "使用 Python 和 Go。" },
];
test("a generated comparator orders the whole batch and can return only grounded excerpts", async () => {
  const source = `rows => {
    const languages = ["Python","Go"];
    const ranked = rows.map(row => ({id: row.id, evidence: languages.filter(lang => row.description.includes(lang))}));
    return {rows:ranked.sort((a,b)=>b.evidence.length-a.evidence.length)};
  }`;
  assert.deepEqual((await compareJobSearchRows({ rows, source })).rows,
    [{ id: "3", evidence: ["Python", "Go"] }, { id: "1", evidence: [] }, { id: "2", evidence: [] }]);
});

test("the comparator cannot omit, duplicate, invent, or attribute another posting's text to a candidate", async () => {
  const cases = [
    "rows => ({rows:[]})",
    "rows => ({rows:rows.map(() => ({id:rows[0].id,evidence:[]}))})",
    "rows => ({rows:rows.map(row=>({id:row.id,evidence:['invented']}))})",
    "rows => ({rows:rows.map((row,i)=>({id:row.id,evidence:[rows[(i+1)%rows.length].title]}))})",
    "rows => ({rows:rows.map(row=>({id:row.id,evidence:[],save:true}))})",
  ];
  for (const source of cases) await assert.rejects(compareJobSearchRows({ rows, source }), /job_comparison_/);
  const scoped = `rows => {
    if ([typeof fetch,typeof process,typeof require].some(value => value !== "undefined")) throw Error("unexpected host capability");
    return {rows:rows.map(row => ({id:row.id,evidence:[]}))};
  }`;
  assert.equal((await compareJobSearchRows({ rows, source: scoped })).rows.length, 3);
});

test("generated code may compose a sandbox-local distinct-term comparator without losing original spelling", async () => {
  const input = [
    { id: "empty", title: "CNC and Google", description: "English" },
    { id: "one", title: "R&D", description: "C++ / C++" },
    { id: "two", title: "工程师", description: "go 和 PYTHON，另有 Go。" },
  ];
  const source = '(rows, helpers) => helpers.rankByTerms(rows, ["C", "C++", "Go", "Python"])';
  assert.deepEqual((await compareJobSearchRows({ rows: input, source })).rows, [
    { id: "two", evidence: ["go", "PYTHON"] }, { id: "one", evidence: ["C++"] }, { id: "empty", evidence: [] },
  ]);
  const onlyTitle = "(rows, helpers) => helpers.rankByTerms(rows, ['C++', 'Go'], 'title')";
  assert.deepEqual((await compareJobSearchRows({ rows: input, source: onlyTitle })).rows, input.map(row => ({id: row.id, evidence: []})));
});
