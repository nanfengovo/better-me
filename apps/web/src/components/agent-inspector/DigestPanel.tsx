import type { CareerTaskEvent, CareerTaskEventTrace, CareerTraceCompaction, CareerTraceDigest, CareerTraceMemoryRecall } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import { emitShellEvent } from "../../lib/shell-bus";

/** One-line preview of what a step did, shown under the node name. */
export function digestPreview(event: Pick<CareerTaskEvent, "trace">): string | undefined {
  const digest = event.trace?.digest;
  if (!digest) return undefined;
  if (digest.change) return `${digest.change.before} → ${digest.change.after}`;
  return digest.output ?? digest.input ?? digest.intent;
}

/** Character diff of one sentence: shared prefix and suffix stay, the middle shows what changed. */
export function sentenceDiff(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) { endBefore--; endAfter--; }
  return {
    head: before.slice(0, start), removed: before.slice(start, endBefore),
    added: after.slice(start, endAfter), tail: before.slice(endBefore),
  };
}

function ChangeDiff({ change, t }: { change: NonNullable<CareerTraceDigest["change"]>; t: UiTranslator }) {
  const diff = sentenceDiff(change.before, change.after);
  return <div className="ai-change">
    {change.field && <small>{change.field}</small>}
    <p className="ai-change-before"><span>{t("原句", "Original")}</span>
      <span className="ai-change-text">{diff.head}<del>{diff.removed}</del>{diff.tail}</span></p>
    <p className="ai-change-after"><span>{t("建议", "Proposed")}</span>
      <span className="ai-change-text">{diff.head}<ins>{diff.added}</ins>{diff.tail}</span></p>
  </div>;
}

export function DigestPanel({ digest, t }: { digest: CareerTraceDigest | undefined; t: UiTranslator }) {
  if (!digest || !(digest.intent || digest.input || digest.output || digest.change || digest.facts?.length)) return null;
  return <section className="ai-digest" aria-label={t("执行内容", "What happened")}>
    {digest.intent && <p><span>{t("目的", "Why")}</span>{digest.intent}</p>}
    {digest.input && <p><span>{t("输入", "In")}</span>{digest.input}</p>}
    {digest.output && <p><span>{t("结果", "Out")}</span>{digest.output}</p>}
    {digest.change && <ChangeDiff change={digest.change} t={t}/>}
    {digest.facts && digest.facts.length > 0 && <dl className="ai-digest-facts">
      {digest.facts.map((fact, index) => <div key={index}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
    </dl>}
  </section>;
}

const memoryKind = (t: UiTranslator) => ({
  correction: t("更正约束", "Correction"), preference: t("偏好", "Preference"), skill: t("写作技能", "Skill"),
  project: t("项目线索", "Project"), practice: t("练习线索", "Practice"),
});
const memoryUse = (t: UiTranslator) => ({
  constraint: t("作为约束", "constraint"), guidance: t("作为指导", "guidance"), relevance: t("仅影响相关性", "relevance only"),
});

export function MemoryRecallCard({ memory, t }: { memory: CareerTraceMemoryRecall | undefined; t: UiTranslator }) {
  if (!memory) return null;
  const kinds = memoryKind(t);
  const uses = memoryUse(t);
  return <section className="ai-recall" aria-label={t("记忆唤起", "Memory recall")}>
    <header>
      <b>{t("◎ 唤起记忆", "◎ Memory recalled")}</b>
      <span>{t(`${memory.recalled} 条 · 直接 ${memory.direct} · 关联 ${memory.related}`, `${memory.recalled} · direct ${memory.direct} · related ${memory.related}`)}</span>
    </header>
    <div className="ai-meter" role="img" aria-label={`${memory.prefixBytes}/${memory.budgetBytes} B`}>
      <i style={{ width: `${Math.min(100, memory.budgetBytes ? 100 * memory.prefixBytes / memory.budgetBytes : 0)}%` }}/>
    </div>
    <button type="button" className="ai-action ai-recall-open" onClick={() => emitShellEvent("betterme:open-memory-network")}>{t("打开记忆星云 · 连回原文", "Open Memory Nebula")}</button>
    <small>{t(`常驻前缀 ${memory.prefixBytes.toLocaleString()} / ${memory.budgetBytes.toLocaleString()} B`, `Prefix ${memory.prefixBytes.toLocaleString()} / ${memory.budgetBytes.toLocaleString()} B`)}
      {memory.omitted > 0 && <em> · {t(`溢出 ${memory.omitted} 条未装入`, `${memory.omitted} omitted`)}</em>}</small>
    <ul>
      {memory.items.map((item, index) => <li key={index} data-included={item.included} data-match={item.match}>
        <span className="ai-recall-kind">{kinds[item.kind]}</span>
        <span className="ai-recall-label">{item.label}</span>
        <small>{item.match === "direct" ? t("直接匹配", "direct") : t("关联", "related")} · {item.included ? uses[item.use] : t("未装入", "not loaded")}</small>
      </li>)}
    </ul>
  </section>;
}

const droppedReason = (t: UiTranslator) => ({
  history_window: t("历史窗口折叠", "history folded"), ranked_passages: t("按相关度截取", "ranked passages"),
  budget_overflow: t("预算溢出", "budget overflow"), rewind: t("回退丢弃", "rewind"), other: t("其他", "other"),
});

export function CompactionCard({ compaction, t }: { compaction: CareerTraceCompaction | undefined; t: UiTranslator }) {
  if (!compaction) return null;
  const reasons = droppedReason(t);
  const saved = compaction.beforeBytes - compaction.afterBytes;
  return <section className="ai-compaction" aria-label={t("上下文压缩", "Context compaction")}>
    <header>
      <b>{t("⊟ 上下文压缩", "⊟ Context compacted")}</b>
      <span>{compaction.beforeTokens !== undefined && compaction.afterTokens !== undefined
        ? `${compaction.beforeTokens.toLocaleString()} → ${compaction.afterTokens.toLocaleString()} tok`
        : saved !== 0 ? `${compaction.beforeBytes.toLocaleString()} → ${compaction.afterBytes.toLocaleString()} B` : null}
        {saved > 0 && <em> · {t(`释放 ${saved.toLocaleString()} B`, `freed ${saved.toLocaleString()} B`)}</em>}</span>
    </header>
    {compaction.summary && <p>{compaction.summary}</p>}
    <ul>
      {compaction.dropped.map((item, index) => <li key={index}>
        <span className="ai-recall-label">{item.label}</span>
        <small>{item.bytes > 0 ? `${item.bytes.toLocaleString()} B · ` : ""}{reasons[item.reason]}</small>
      </li>)}
    </ul>
  </section>;
}

export type TraceExtras = Pick<CareerTaskEventTrace, "digest" | "memory" | "compaction">;
