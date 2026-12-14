import { compactToolReceipt } from "../memory/working-context.js";
import { digest } from "../tasks/evidence.js";
import type { ProjectStore } from "./project-understanding.js";

export type ProjectContextBudget = Readonly<{ maxTextBytes: number; maxEstimatedInputTokens: number; maxJournalReceipts: number;
  /** Expanded is a trusted evaluation/control option, never a model decision. */
  directoryReceipts?: "compact" | "expanded" }>;
export const DEFAULT_PROJECT_CONTEXT_BUDGET: ProjectContextBudget = { maxTextBytes: 256_000, maxEstimatedInputTokens: 64_000, maxJournalReceipts: 24 };
/** Explicit Host startup settings, not capabilities a model may expand. */
export function projectContextBudgetFromEnvironment(env:Record<string,string|undefined>):ProjectContextBudget {
  const read=(name:string,fallback:number,max:number)=>{
    const raw=env[name];if(raw===undefined)return fallback;
    if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<1||Number(raw)>max)throw Error("invalid_project_context_budget_configuration");
    return Number(raw);
  };
  return {maxTextBytes:read("BETTERME_PROJECT_CONTEXT_MAX_BYTES",DEFAULT_PROJECT_CONTEXT_BUDGET.maxTextBytes,1_000_000),
    maxEstimatedInputTokens:read("BETTERME_PROJECT_CONTEXT_ESTIMATED_TOKENS",DEFAULT_PROJECT_CONTEXT_BUDGET.maxEstimatedInputTokens,500_000),
    maxJournalReceipts:read("BETTERME_PROJECT_CONTEXT_RECEIPTS",DEFAULT_PROJECT_CONTEXT_BUDGET.maxJournalReceipts,100)};
}
export type JournalProjection = Readonly<{ includedReceipts: number; omittedReceipts: number; priorTurnReceipts: number; archivedModelOutputs: number; directoryReceiptsCompacted?: number }>;
type JournalRow = Record<string, unknown>;
const record = (value: unknown): JournalRow | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as JournalRow : undefined;

/** Full provider results remain in the audit journal, never a second source of
 * truth in a later request. Keep real tool receipts and typed repair failures. */
function isReceipt(row: JournalRow | undefined) {
  return row && (["list", "search", "read", "read_evidence"].includes(String(row.operation)) && row.request !== undefined && row.result !== undefined
    || row.kind === "project_observation_reuse" || row.kind === "project_understanding_rejected");
}

export function contextJournal(store: ProjectStore) {
  const floor=store.projectState?.recentContextFloor??0;
  const start=Math.max(floor,store.projectState?.investigationStart??store.projectState?.quoteObservationStart??floor);
  const current=store.recent.slice(start).map(record), earlier=store.recent.slice(floor,start).map(record);
  const rows=current.filter(isReceipt).map(row=>row!.kind==="project_understanding_rejected"?{kind:row!.kind,turn:row!.turn,code:row!.code}:row!);
  return { rows, priorTurnReceipts: earlier.filter(isReceipt).length, archivedModelOutputs:[...earlier,...current].filter(row=>row?.kind==="project_understanding_output").length };
}

/** A list result and the current directory observation often contain the same
 * inventory twice. Reference it only if its active grant, request path, exact
 * entries and completeness agree. Do not compact changed/failed observations,
 * and never change grants, evidence, the source manifest or the stored journal. */
export function compactDirectoryReceipts(store: ProjectStore, rows: JournalRow[]) {
  const grants = new Set(store.task?.project.grants.filter(grant => !grant.revokedAt).map(grant => grant.id));
  const directories = store.projectState?.directories ?? [];
  const dirIndex = new Map<string, (typeof directories)[number] | null>();
  for (const item of directories) {
    const key = `${item.grantId}\0${item.path}`;
    dirIndex.set(key, dirIndex.has(key) ? null : item);
  }
  const dirSerialized = new Map<object, { digest: string; json: string }>();
  let count = 0;
  const projected = rows.map(row => {
    const request = record(row.request), result = record(row.result);
    if (row.operation !== "list" || request?.operation !== "list" || typeof request.grantId !== "string" || !grants.has(request.grantId)
      || request.grantId === "conversation" || typeof request.path !== "string" || !result || result.error !== undefined
      || !Array.isArray(result.entries) || typeof result.truncated !== "boolean" || result.directoryObservation !== undefined) return row;
    const directory = dirIndex.get(`${request.grantId}\0${request.path}`);
    if (!directory) return row;
    const expected = digest(result.entries);
    if (directory.version !== expected || directory.truncated !== result.truncated) return row;
    let cached = dirSerialized.get(directory);
    if (!cached) {
      cached = { digest: digest(directory.entries), json: JSON.stringify(directory.entries) };
      dirSerialized.set(directory, cached);
    }
    if (cached.digest !== expected || cached.json !== JSON.stringify(result.entries)) return row;
    const { entries: _entries, ...other } = result;
    const projected = { ...row, result: { ...other, directoryObservation: { grantId: directory.grantId, path: directory.path, version: directory.version } } };
    if (Buffer.byteLength(JSON.stringify(projected)) >= Buffer.byteLength(JSON.stringify(row))) return row;
    count++;
    return projected;
  });
  return { rows: projected, count };
}

/** Offline planning estimate only. Learn a conservative token/byte density
 * from this task's own reported provider usage. Never publish it as actual
 * tokens or a provider context-window guarantee. */
function tokenDensity(store: ProjectStore) {
  const floor=store.projectState?.recentContextFloor??0, rows=store.recent.slice(floor).map(record);
  const receipts=new Map(rows.filter(row=>row?.kind==="project_context_receipt" && row.planned===true).map(row=>[row!.modelCall,row!]));
  const ratios=rows.flatMap(row=>{
    if(row?.kind!=="project_understanding_output")return [];
    const input=record(row.providerObservation)?.inputTokens, textBytes=receipts.get(row.providerCallOrdinal)?.textBytes;
    return typeof input==="number"&&Number.isSafeInteger(input)&&input>0&&typeof textBytes==="number"&&textBytes>0?[input/textBytes]:[];
  }).slice(-5);
  return { ratio:Math.max(.5,...ratios), method:ratios.length?"provider-calibrated-estimate" as const:"offline-byte-estimate" as const };
}

/** Compare the Host-authored input only. Provider-injected content and token
 * rendering are outside this byte measurement. */
export function sharedProjectInputPrefixBytes(previous: Buffer | undefined, current: Buffer) {
  if (!previous) return undefined;
  const limit = Math.min(previous.byteLength, current.byteLength);
  let index = 0;
  while (index < limit && previous[index] === current[index]) index++;
  return index;
}

export function compileProjectContext(store: ProjectStore, render: (rows: JournalRow[], metadata: JournalProjection)=>string, overhead: string,
  policy: ProjectContextBudget=DEFAULT_PROJECT_CONTEXT_BUDGET, standalone?:string) {
  if(!Number.isSafeInteger(policy.maxTextBytes)||policy.maxTextBytes<1||!Number.isSafeInteger(policy.maxEstimatedInputTokens)||policy.maxEstimatedInputTokens<1||!Number.isSafeInteger(policy.maxJournalReceipts)||policy.maxJournalReceipts<0||policy.directoryReceipts!==undefined&&!['compact','expanded'].includes(policy.directoryReceipts))throw Error("invalid_project_context_budget");
  const history=contextJournal(store),density=tokenDensity(store);
  const cap = policy.maxJournalReceipts;
  const batch = Math.max(1, Math.floor(cap / 4));
  const length = history.rows.length;
  const first = length > cap ? Math.min(length, batch * Math.ceil((length - cap) / batch)) : 0;
  const rows = standalone === undefined && cap > 0 ? history.rows.slice(first).map(row => row.operation === "list" ? row : compactToolReceipt(row)) : [];
  const metadata=():JournalProjection=>({includedReceipts:rows.length,omittedReceipts:history.rows.length-rows.length,priorTurnReceipts:history.priorTurnReceipts,archivedModelOutputs:history.archivedModelOutputs});
  const overheadBytes=Buffer.byteLength(overhead);
  for(;;){
    let journal=metadata();
    const expanded=standalone??render(rows,journal), expandedTextBytes=Buffer.byteLength(expanded)+overheadBytes;
    let prompt=expanded, textBytes=expandedTextBytes;
    if(standalone===undefined&&policy.directoryReceipts!=="expanded"){
      const compacted=compactDirectoryReceipts(store,rows);
      if(compacted.count){
        const compactJournal={...journal,directoryReceiptsCompacted:compacted.count};
        const candidate=render(compacted.rows,compactJournal),candidateBytes=Buffer.byteLength(candidate)+overheadBytes;
        // Count the entire render, including explanatory metadata. Never grow
        // the prompt just to claim that a receipt was compressed.
        if(candidateBytes<textBytes){prompt=candidate;textBytes=candidateBytes;journal=compactJournal;}
      }
    }
    const estimatedInputTokens=Math.ceil(textBytes*density.ratio+256);
    const fits=textBytes<=policy.maxTextBytes&&estimatedInputTokens<=policy.maxEstimatedInputTokens;
    const receipt={version:"host-context-v2",mode:standalone===undefined?"investigation":"quote",textBytes,expandedTextBytes,savedTextBytes:expandedTextBytes-textBytes,estimatedInputTokens,estimateMethod:density.method,
      maxTextBytes:policy.maxTextBytes,maxEstimatedInputTokens:policy.maxEstimatedInputTokens,promptHash:digest(prompt),...(standalone===undefined?{journal}:{}),fits};
    if(fits||!rows.length)return {prompt:fits?prompt:undefined,receipt};
    // Whole optional receipts only. No clipping or generated summary of user
    // messages, source evidence, manifest, output schema or prior understanding.
    rows.splice(0, Math.min(batch, rows.length === 1 ? 1 : rows.length - 1));
  }
}
