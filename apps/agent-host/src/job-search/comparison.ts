import {
  JobSearchComparisonRequestSchema, JobSearchComparisonResponseSchema,
  type JobSearchInputRow, type JobSearchComparisonResponse,
} from "@better-me/agent-contracts";
import { executeTransform } from "../capabilities/sandbox.js";

export class JobComparisonError extends Error {}

function verifyOrder(input: JobSearchInputRow[], candidate: unknown): JobSearchComparisonResponse {
  const parsed = JobSearchComparisonResponseSchema.safeParse(candidate);
  if (!parsed.success || parsed.data.rows.length !== input.length) throw new JobComparisonError("job_comparison_invalid_coverage");
  const sources = new Map(input.map(row => [row.id, row]));
  for (const row of parsed.data.rows) {
    const source = sources.get(row.id);
    if (!source) throw new JobComparisonError("job_comparison_unknown_row");
    const grounded = row.evidence.every(quote => quote.trim().length > 0 && (source.title.includes(quote) || source.description.includes(quote)));
    if (!grounded) throw new JobComparisonError("job_comparison_invalid_evidence");
  }
  // Unsubstantiated positions have no rank. Keep them in their original order.
  const supported = parsed.data.rows.filter(row => row.evidence.length);
  const ranked = new Set(supported.map(row => row.id));
  return { rows: [...supported, ...input.filter(row => !ranked.has(row.id)).map(row => ({ id: row.id, evidence: [] }))] };
}

// Both the helper and model program run inside the guest. Generated code never receives a host callback.
const comparisonRunner = `function(packet) {
  const guestEval = eval, apply = Reflect.apply, describe = Function.prototype.toString;
  function rankByTerms(rows, terms, field = "both") {
    if (field !== "both" && field !== "title" && field !== "description") throw Error("invalid_comparison_field");
    if (!Array.isArray(terms) || terms.length > 96 || terms.some(term => typeof term !== "string" || !term.trim() || term.length > 80)) {
      throw Error("invalid_comparison_terms");
    }
    const vocab = [...new Set(terms.map(term => term.trim().toLowerCase()))];
    const ranked = rows.map(row => {
      const fields = field === "both" ? [row.title, row.description] : [row[field]];
      const search = fields.map(field => field.toLowerCase());
      const evidence = [];
      let score = 0;
      for (const term of vocab) {
        let quote;
        for (let field = 0; field < fields.length && !quote; field++) {
          let offset = 0;
          while (offset < search[field].length) {
            const index = search[field].indexOf(term, offset);
            if (index < 0) break;
            const end = index + term.length;
            const before = index > 0 ? search[field][index - 1] : "";
            const after = search[field][end] || "";
            if (!(/^[a-z0-9]/.test(term) && /[a-z0-9_]/.test(before)) &&
                !(/[a-z0-9+#]$/.test(term) && /[a-z0-9_+#]/.test(after))) {
              quote = fields[field].slice(index, end);
              break;
            }
            offset = index + 1;
          }
        }
        if (quote) {
          score++;
          if (evidence.length < 4) evidence.push(quote);
        }
      }
      return {id: row.id, evidence, score};
    });
    return {rows:ranked.sort((a,b)=>b.score-a.score).map(({id,evidence})=>({id,evidence}))};
  }
  const helpers = Object.freeze({rankByTerms});
  const source = packet.source.trim().replace(/;$/, "").trim();
  const fn = guestEval('"use strict";(' + source + String.fromCharCode(10) + ')');
  if (typeof fn !== "function") throw Error("invalid_comparison_source");
  const actual = apply(describe,fn,[]);
  if (source !== actual && source !== "(" + actual + ")") throw Error("invalid_comparison_source");
  return apply(fn,undefined,[packet.rows, helpers]);
}`;

// Qualify the generated function on independent synthetic input before exposing this batch of job text.
const exampleRows: JobSearchInputRow[] = [
  { id: "sample-a", title: "工程师", description: "开发和维护内部产品。" },
  { id: "sample-b", title: "Engineer", description: "" },
];

export async function compareJobSearchRows(body: unknown, signal?: AbortSignal): Promise<JobSearchComparisonResponse> {
  const { source, rows } = JobSearchComparisonRequestSchema.parse(body);
  async function run(inputs: JobSearchInputRow[]) {
    let output: unknown;
    try { output = await executeTransform(comparisonRunner, { source, rows: inputs }, signal); }
    catch { signal?.throwIfAborted(); throw new JobComparisonError("job_comparison_execution_failed"); }
    return verifyOrder(inputs, output);
  }
  await run(exampleRows);
  signal?.throwIfAborted();
  return run(rows);
}
