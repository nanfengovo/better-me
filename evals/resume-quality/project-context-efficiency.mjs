import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

/** Compare the exact same retained rows with and without the directory reference
 * projection. These are Host-planned UTF-8 bytes, not wire bytes or tokens. */
export function summarizeProjectContextEfficiency(task, recent) {
  const denominator = task.usage.modelCalls;
  if (!Number.isSafeInteger(denominator) || denominator < 0) throw Error("project_context_invalid_denominator");
  const byCall = new Map();
  for (const row of recent) {
    if (row?.kind !== "project_context_receipt" || row.planned !== true || !Number.isSafeInteger(row.modelCall) || row.modelCall < 1 || row.modelCall > denominator) continue;
    const valid = row.version === "host-context-v2" && row.fits === true && /^[a-f0-9]{64}$/.test(row.promptHash ?? "")
      && [row.textBytes, row.expandedTextBytes, row.savedTextBytes].every(n => Number.isSafeInteger(n) && n >= 0)
      && row.textBytes > 0 && row.expandedTextBytes === row.textBytes + row.savedTextBytes;
    const measured = valid ? { textBytes: row.textBytes, expandedTextBytes: row.expandedTextBytes, savedTextBytes: row.savedTextBytes } : null;
    // One planner receipt per reservation. Conflicting or duplicate rows cannot
    // establish a second result or inflate savings; older formats are unknown.
    byCall.set(row.modelCall, byCall.has(row.modelCall) ? null : measured);
  }
  const observed = [...byCall.values()].filter(Boolean);
  const subtotal = key => observed.length ? observed.reduce((sum, row) => sum + row[key], 0) : null;
  const expanded = subtotal("expandedTextBytes"), saved = subtotal("savedTextBytes");
  return {
    method: "host-planned-same-retained-rows-utf8-bytes",
    modelCharges: denominator, measuredCalls: observed.length, missingCalls: denominator - observed.length,
    callsWithSavings: observed.filter(row => row.savedTextBytes > 0).length,
    promptTextBytes: subtotal("textBytes"), expandedSameRowsTextBytes: expanded, savedTextBytes: saved,
    reductionPercent: expanded > 0 ? 100 * saved / expanded : null,
  };
}
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const equal = (a,b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

/** Compare two separately executed archives, never a planner's counterfactual
 * bytes as if it were another run. Failed/partial runs keep their grade but
 * cannot establish an efficiency win. */
export function compareProjectContextRuns(expanded, compact) {
  const a=expanded.plan,b=compact.plan,x=expanded.result,y=compact.result;
  const differences=[];
  for(const key of ["protocol","caseId","goldSha256","model","revision","endpoint","question","budget","scenario","distractorCount","sources"])
    if(a?.[key]===undefined||b?.[key]===undefined||!equal(a[key],b[key]))differences.push(key);
  if(a?.protocol!=="live-project-evidence-v3"||a?.scenario!=="investigation"||a?.contextMode!=="expanded"||b?.contextMode!=="compact")differences.push("scenario_or_mode");
  const {directoryReceipts:am,...ac}=a?.projectContextBudget??{}, {directoryReceipts:bm,...bc}=b?.projectContextBudget??{};
  if(am!=="expanded"||bm!=="compact"||!equal(ac,bc)||!nonnegative(ac.maxTextBytes)||!nonnegative(ac.maxEstimatedInputTokens)||!nonnegative(ac.maxJournalReceipts))differences.push("context_budget");
  const hash=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
  if(!hash(a?.revision)||!hash(a?.goldSha256)||!Object.keys(a?.sources??{}).length||!Object.values(a.sources).every(hash)||!x?.taskId||!y?.taskId||x.taskId===y.taskId)differences.push("independent_runs");
  for(const [plan,result] of [[a,x],[b,y]]){
    if(!result||result.contextMode!==plan?.contextMode||result.caseId!==plan?.caseId||result.model!==plan?.model||result.scenario!==plan?.scenario||result.revision!==plan?.revision||result.endRevision!==plan?.revision)differences.push("runtime_or_result_binding");
  }
  if (a?.revisionBasis || b?.revisionBasis) {
    if (a?.revisionBasis !== "requested_api_configuration" || a.revisionBasis !== b?.revisionBasis ||
      a.revisionBasis !== x?.revisionBasis || b.revisionBasis !== y?.revisionBasis ||
      typeof x?.servedModel !== "string" || x.servedModel !== y?.servedModel) differences.push("served_api_model");
  }
  const gradePassed=x?.passed===true&&y?.passed===true&&x.grade?.passed===true&&y.grade?.passed===true;
  const measured=result=>{
    const usage=result?.usage,provider=result?.telemetry?.provider,context=result?.telemetry?.context,tools=result?.telemetry?.tools;
    const calls=usage?.modelCalls, full=coverage=>coverage?.numerator===calls&&coverage?.denominator===calls;
    return nonnegative(calls)&&calls>0&&nonnegative(usage?.toolCalls)&&nonnegative(usage?.activeMs)&&tools?.coverageComplete===true&&tools.charged===usage.toolCalls&&tools.failed===0&&tools.succeeded===usage.toolCalls
      && full(provider?.tokenCoverage)&&full(provider?.timingCoverage)&&[provider.inputTokens,provider.outputTokens,provider.hostWaitMs?.observedSum].every(nonnegative)
      && context?.measuredCalls===calls&&context.modelCharges===calls&&context.missingCalls===0&&nonnegative(context.promptTextBytes)
      && nonnegative(context.expandedSameRowsTextBytes)&&nonnegative(context.savedTextBytes)&&context.expandedSameRowsTextBytes===context.promptTextBytes+context.savedTextBytes;
  };
  const comparable=differences.length===0&&gradePassed&&measured(x)&&measured(y)&&x.telemetry.context.savedTextBytes===0;
  if(!comparable)return {comparable:false,differences,gradePassed,expandedStatus:x?.status??null,compactStatus:y?.status??null,metrics:null};
  const delta=(oldValue,newValue)=>({expanded:oldValue,compact:newValue,change:newValue-oldValue,reductionPercent:oldValue>0?100*(oldValue-newValue)/oldValue:null});
  const cache=result=>{
    const p=result.telemetry.provider,calls=result.usage.modelCalls;
    return p.cachedInputTokenCoverage?.numerator===calls&&p.cachedInputTokenCoverage?.denominator===calls&&p.cacheCoveredInputTokens===p.inputTokens&&nonnegative(p.cachedInputTokens)&&p.cachedInputTokens<=p.inputTokens?p.cachedInputTokens:null;
  };
  const xc=cache(x),yc=cache(y);
  return {comparable:true,differences:[],gradePassed,metrics:{
    modelCalls:delta(x.usage.modelCalls,y.usage.modelCalls),toolCalls:delta(x.usage.toolCalls,y.usage.toolCalls),activeMs:delta(x.usage.activeMs,y.usage.activeMs),
    inputTokens:delta(x.telemetry.provider.inputTokens,y.telemetry.provider.inputTokens),outputTokens:delta(x.telemetry.provider.outputTokens,y.telemetry.provider.outputTokens),
    providerWaitMs:delta(x.telemetry.provider.hostWaitMs.observedSum,y.telemetry.provider.hostWaitMs.observedSum),
    plannedTextBytes:delta(x.telemetry.context.promptTextBytes,y.telemetry.context.promptTextBytes),cachedInputTokens:xc!==null&&yc!==null?delta(xc,yc):null,
  },interpretation:"single matched pair; no statistical latency, cache attribution or billing claim"};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const {values}=parseArgs({options:{expanded:{type:"string"},compact:{type:"string"}}});
  if(!values.expanded||!values.compact)throw Error("required: --expanded EXPANDED_DIRECTORY --compact COMPACT_DIRECTORY");
  const load=async directory=>({plan:JSON.parse(await readFile(path.join(directory,"plan.json"),"utf8")),result:JSON.parse(await readFile(path.join(directory,"result.json"),"utf8"))});
  const comparison=compareProjectContextRuns(await load(values.expanded),await load(values.compact));
  console.log(JSON.stringify(comparison,null,2));if(!comparison.comparable)process.exitCode=1;
}
