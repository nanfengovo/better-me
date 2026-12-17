/**
 * Narrow evidence floors, not an entailment judge. A cited policy, forecast
 * or test expectation is not a receipt of observed behaviour.
 */
const sourceWord = /源码|代码|仓库|目录|文件|原文|日志|记录|测试报告|实现|架构|调用链|流程|资料|\b(?:source(?:\s+code)?|code|repo(?:sitory)?|files?|logs?|records?|implementation|evidence|materials?|documents?)\b/iu;
const inspection = /核对|核实|检查|查阅|阅读|读(?:取|项目|文件|代码|源码)|审阅|审查|排查|对照|分析|查证|验证|查看|梳理|盘点|追查|调研|比较|看看|\b(?:inspect|audit|review|read|check|verify|investigate|compare|trace|analyse|analyze|examine|look\s+(?:at|through))\b/iu;
const providedOnly = /(?:只|仅)(?:根据|使用|处理|翻译|把)(?:我|这段|这句|以下|下文|已粘贴)|(?:无需|不用|不要)(?:查|看|读|访问)(?:目录|仓库|文件|源码)|\b(?:using\s+only\s+(?:the\s+)?(?:text|passage|excerpt|title)\s+(?:below|provided)|without\s+(?:reading|opening|accessing)\s+(?:the\s+)?(?:files|repo|sources))\b/iu;

export function expectsSourceEvidence(request: string) {
  // Evaluate only the request, not strings discovered inside source files.
  return !providedOnly.test(request) && sourceWord.test(request) && inspection.test(request);
}

const operationClaim = /(?:我|我们)?(?:已经|已)(?:阅读|审阅|核对|检查|验证|运行|执行|复现|测试|检查过|读过)|\b(?:i|we)\s+(?:have\s+)?(?:read|checked|reviewed|verified|ran|executed|reproduced|tested|inspected)\b/iu;
const scopeLimit = /没有(?:可供|读到|找到|取得|获取)|无法(?:对照|核验|验证|确认|判断)|证据不足|尚无法|无法完成|\b(?:not enough evidence|(?:could|can)not (?:verify|confirm|find)|no (?:verifiable|matching|accessible) (?:source|record|evidence))\b/iu;

export function claimsInspection(text: string) {
  return operationClaim.test(text);
}

export function acknowledgesEvidenceLimit(text: string) {
  return !claimsInspection(text) && scopeLimit.test(text);
}

const unsettled = /(?:未|没有|没能)(?:实际|曾经|完成|进行|做过)?(?:实测|测试|验证|运行|执行|签收|送达|部署|上线|确认|交付)|暂无(?:实测|验证|运行|测试|执行|交付|上线)|(?:尚待|等待|待|计划|拟|应当|预期|预计|预估|目标|要求|验收标准|通过条件|示例|假设|若|如果|假如|有望|可能|未证实|无法核实|无法确认|未知|只是|仅为|是否|能否|能不能|有没有|请(?:提供|确认|核对|补充))|\b(?:untested|unverified|not\s+(?:yet\s+)?(?:tested|measured|delivered|deployed|verified)|no\s+(?:test|measurement|record)|target|goal|expect(?:ed|ation)?|projected|planned|prediction|requirement|criterion|example|hypothetical|might|if|whether|could you|can you)\b/iu;
const demonstrableStates = [
  { name: "实测或执行结果", pattern: /实测|现场(?:测量|验收|试跑)|实际(?:运行结果|耗时|吞吐|发生|测量)|测得|测量结果|实跑|复测结果|测试结果|跑出|\b(?:observed|measured|benchmarked|measurement results?|actual\s+(?:run|latency|throughput|result)|test results?)\b/iu },
  { name: "通过状态", pattern: /(?:测试|验收|校验)(?:均|已|全部)?通过|已(?:经)?达标|通过验收|\b(?:passed (?:the )?(?:test|benchmark|validation|acceptance)|(?:tests?|benchmarks?) passed)\b/iu },
  { name: "失败状态", pattern: /(?:测试|验收|运行)(?:已|已经)?失败|\b(?:tests?|run|validation)\s+failed\b/iu },
  { name: "完成状态", pattern: /已(?:经)?(?:完成|签收|送达|交付|关闭)|(?:签收|完成|送达)记录|\b(?:has been|was|is|status[:=])\s*(?:completed|delivered|closed)\b/iu },
  { name: "部署状态", pattern: /已(?:经)?(?:上线|部署|投产)|\b(?:has been|was|is|status[:=])\s*(?:deployed|published|released)\b/iu },
] as const;

// Match identifiers, not citation labels or inline decimal numbers. Searching
// for an unknown ID with the same stem (e.g. ASSET-98 after reading ASSET-29)
// is allowed; claiming its measured/terminal state is not.
const entityIds = (text: string) => Array.from(text.matchAll(/\b([A-Za-z][A-Za-z_-]{1,36}?)[-_]?(\d{1,16})\b/gu),
  m => ({ full: m[0].toLowerCase(), stem: m[1]!.replace(/[-_]+$/u, "").toLowerCase() }));
const facts = (text: string) => text.replace(/，/gu, ", ").normalize("NFKC").replace(/\[(?:S|R|M)\d+\]/gu, "")
  .split(/[。！？!?；;\r\n]+|\.(?=\s|$)/u).flatMap(sentence => {
    let subjects: string[] = [];
    return sentence.split(/,\s+/u).map(value => value.trim()).filter(Boolean).map(clause => {
      const ids = entityIds(clause);
      if (ids.length) subjects = ids.map(id => id.full);
      // A later clause may omit the repeated subject, but a new sentence or
      // an explicit different ID never inherits the previous subject.
      return ids.length || !subjects.length ? clause : subjects.join(" ") + " " + clause;
    });
  });
const quantities = (text: string) => Array.from(
  text.replace(/\b[A-Za-z][A-Za-z0-9_-]*\d[A-Za-z0-9_-]*\b/gu, "").matchAll(/[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*%?/gu),
  m => m[0].replace(/[\s,]/gu, "").replace(/^\+/u, ""),
);

export function investigationClaimGap(text: string, excerpts: readonly string[]) {
  const sourceFacts = excerpts.flatMap(facts);
  const sourceIds = sourceFacts.flatMap(entityIds);
  for (const claim of facts(text)) {
    if (unsettled.test(claim)) continue;
    const states = demonstrableStates.filter(state => state.pattern.test(claim));
    if (!states.length) continue;
    const ids = entityIds(claim);
    const foreign = ids.find(id => sourceIds.some(other => other.stem === id.stem) && !sourceIds.some(other => other.full === id.full));
    if (foreign) return "本项引用不支持所指对象 " + foreign.full + "。请找该对象的记录，或标注未核实。";

    // If the claim names a subject that is present in the excerpts, require
    // its receipt rather than combining one subject's plan with another's result.
    const known = ids.filter(id => sourceIds.some(other => other.full === id.full));
    const amounts = quantities(claim);
    const affirmative = sourceFacts.filter(row => !unsettled.test(row));
    const scoped = known.length ? affirmative.filter(row => {
      const rowIds = entityIds(row);
      return known.every(id => rowIds.some(other => other.full === id.full));
    }) : affirmative;

    for (const state of states) {
      const matching = scoped.filter(row => state.pattern.test(row));
      if (!matching.length) return "本项引用没有支持" + state.name + "的实际记录。请区分预期、计划、实现与实绩，或说明未核实。";
      if (amounts.some(amount => !matching.some(row => quantities(row).includes(amount)))) {
        return "本项实绩数字与引用的实际记录不符。请补充对应实测来源，或保留未知。";
      }
    }
  }
}
