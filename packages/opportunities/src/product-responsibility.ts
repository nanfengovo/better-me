/** Only quote actions described in a posting. They cannot establish team culture or time allocation. */
export type ProductResponsibilityEvidence = { lifecycle?: string; engineering?: string };

const ownership = /\b(?:own(?:s|ing)?|lead(?:s|ing)?|responsible for|take ownership of)\b.{0,60}\b(?:end.to.end|(?:full|entire) (?:software |product |development )?(?:life ?cycle|process)|from (?:idea|concept|design|requirements?)\b.{0,48}\bto (?:launch|release|production|maintenance))\b|(?:负责|主导|承担).{0,40}(?:全生命周期|全流程|端到端|从.{0,18}(?:需求|设计).{0,12}(?:到|至).{0,10}(?:上线|运维|迭代))/iu;
const iteration = /\b(?:design\w*|build\w*|develop\w*|deliver\w*|ship(?:ping)?|deploy\w*|releas\w*|evolv\w*)\b.{1,86}\b(?:maintain(?:s|ing)?|maintenance|iterat\w*|evolv\w*|operat(?:e|ing)|support in production|post.launch)\b.{0,45}\b(?:products?|features?|services?|systems?|platforms?|software|applications?|modules?|code)\b|\b(?:own(?:ing)?|maintain(?:ing)?|evolv(?:e|ing)|iterat(?:e|ing) on)\b.{1,55}\b(?:products?|features?|services?|platforms?|applications?|modules?)\b.{0,55}\b(?:over time|in production|continuously|user feedback|after launch)\b|(?:长期负责|持续迭代|持续维护|不断改进|长期维护).{0,20}(?:产品|功能|模块|平台|应用|服务)|(?:产品|功能|模块|平台|应用|系统|服务).{0,35}(?:持续迭代|上线后.{0,14}(?:维护|优化|迭代)|长期维护)|(?:设计|开发).{1,30}(?:上线|发布).{0,20}(?:维护|迭代|演进)/iu;
const improvement = /\b(?:drive|driving|propose|improv\w*|reduc\w*|address\w*|refactor\w*|optimi[zs]\w*|evolv\w*|redesign\w*|own(?:ing)?|shap\w*|defin\w*|lead(?:ing)?|invest\w* in|influence)\b.{0,54}\b(?:architectur\w*|technical debt|tech debt|reliability|test coverage|observability|code quality|performance|scalability|maintainability|existing code|codebase|technical decisions?)\b|(?:主导|负责|推动|参与|治理|优化|演进|改进|偿还|重构|提升|改造|设计|降低|完善).{0,20}(?:技术债|技术选型|架构|代码质量|自动化测试|测试覆盖|稳定性|性能瓶颈|可观测性|可维护性)|(?:架构|性能|代码质量|可观测性|技术债).{0,12}(?:重构|演进|治理|持续改进|专项优化)/iu;
const disclaimer = /\b(?:not (?:expected|required|responsible)|no (?:responsibility|ownership)|will not|won't|do not|does not|not involved|not own|without responsibility)\b|(?:无需|不(?:会|再|用|必)?负责|不涉及|不参与|无权|不承担|不要求|无需承担|不包括)/iu;

const softwareObject = /\b(?:software|products?|services?|applications?|apps?|features?|platforms?|systems?|modules?|components?|code(?:base)?|APIs?|applications?|libraries|dev(?:elopment)? life ?cycle|SDLC)\b|产品|软件|应用|服务端|功能|模块|平台|系统|代码|组件|接口/iu;
const otherResponsibility = /\b(?:end.to.end (?:tests?|testing|test automation)|customer onboarding|sales performance|marketing performance|customer (?:service|support)|product sales|sales targets?|(?:another|different|other|customer) team (?:owns?|is responsible))\b|驻场实施|客户项目交付|(?:只|仅)(?:做|负责|提供)?(?:售后|运维|技术支持|测试)|(?:销售|业务)业绩|端到端测试|(?:其他团队|另一团队|客户方|甲方)(?:将|会|来)?(?:负责|主导)/iu;
const engineeringContext = /\b(?:architecture|technical debt|tech debt|code|codebase|test coverage|scalability|observability|maintainability|reliability|technical decisions?)\b|技术债|技术选型|架构|代码|自动化测试|测试覆盖|可观测性|可维护性/iu;

// Require a concrete practice. An adjective like “high-quality” alone is not evidence.
const qualityPractice = /\bmaintain(?:ing)? (?:high[- ]quality code|code quality) (?:through|by|via|with) (?:regular |rigorous )?(?:(?:peer|code) reviews?|automated test(?:s|ing)|static analysis)\b|通过(?:代码评审|代码审查|自动化测试|静态分析).{0,12}(?:保障|保持|保证|确保)代码质量/iu;

// Require both an operational duty and the candidate's own service. Monitoring
// alone may be a support rotation for a product maintained by a different team.
const serviceOperations = /\b(?:production monitoring|incident response|production support|on[- ]call)\b.{0,75}\b(?:services?|applications?|APIs?|platforms?|systems?) (?:that )?you (?:own|build|built|develop(?:ed)?|ship(?:ped)?)\b|(?:自己|本人)(?:负责|开发|维护)的.{0,12}(?:服务|平台|系统|应用|接口).{0,18}(?:上线监控|生产运维|故障响应)/iu;
const regressionPractice = /\b(?:build|design|develop|implement|extend|maintain|create)\b.{0,48}\b(?:regression (?:test )?suites?|automated regression tests?)\b|(?:建设|建立|开发|维护|编写|完善).{0,18}自动化回归测试/iu;
const commercialProcess = /\b(?:sales|contract signing|commercial negotiation) (?:cycle|process|pipeline)\b|(?:销售|签约|商务谈判|售前)(?:的|工作)?(?:全流程|全过程|端到端|全周期|全生命周期)/iu;

// Split only at a new subject. Keep verb lists ("design, build and maintain")
// intact so an action keeps its object, even when it is last in the list.
const dutyBoundary = /[\r\n]+|(?<=[。！？；;!?])|(?<=\.)\s+|\b(?:while|whereas|and|but)\s+(?=you\b|(?:(?:the|our|a)\s+)?[\w-]+\s+teams?\b)|[,，]\s*(?=你|我|本岗位|(?:由)?[\u4e00-\u9fff]{1,5}(?:部门|团队))/iu;
const otherTeamSubject = /\b(?:another|other|different|separate|partner|QA|testing|research|engineering|development|sales|operations|support) teams?\s+(?:will\s+)?(?:build|design|develop|implement|extend|maintain|create|manage|handle|operate|run|own|is responsible)|\b(?:by|to) (?:another|a different) team\b/iu;
const otherTeamSubjectZh = /(?:其他|另一个?|别的|平台|研究|研发|开发|测试|运营|销售|客服)(?:团队|部门)(?:将|会|来)?(?:负责|主导|建设|开发|维护|处理|承担)/u;

export function candidateDutyClauses(description: string): string[] {
  return description.split(dutyBoundary).map(line => line.trim())
    .filter(line => line && !disclaimer.test(line) && !otherTeamSubject.test(line) && !otherTeamSubjectZh.test(line));
}

function quote(text: string, at: number) {
  const start = Math.max(0, at - 40), end = Math.min(text.length, at + 192);
  return (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
}

export function productResponsibilityEvidence(description: string): ProductResponsibilityEvidence {
  const evidence: ProductResponsibilityEvidence = {};
  let explicit = false;
  for (const line of candidateDutyClauses(description)) {
    if (otherResponsibility.test(line) || commercialProcess.test(line)) continue;
    const software = softwareObject.test(line);
    if (!explicit) {
      const scope = software ? line.search(ownership) : -1;
      const at = scope >= 0 ? scope : line.search(serviceOperations);
      if (at >= 0) { evidence.lifecycle = quote(line, at); explicit = true; }
      else if (software && !evidence.lifecycle) {
        const iterationAt = line.search(iteration);
        if (iterationAt >= 0) evidence.lifecycle = quote(line, iterationAt);
      }
    }
    if (!evidence.engineering) {
      const improved = software || engineeringContext.test(line) ? line.search(improvement) : -1;
      const practice = improved >= 0 ? improved : line.search(qualityPractice);
      const at = practice >= 0 ? practice : line.search(regressionPractice);
      if (at >= 0) evidence.engineering = quote(line, at);
    }
    if (explicit && evidence.engineering) break;
  }
  return evidence;
}

/** A tie-break within verified opportunities, never a qualification or an alert on its own. */
export function productResponsibilityWeight(evidence: ProductResponsibilityEvidence): number {
  return (evidence.lifecycle ? 2 : 0) + (evidence.engineering ? 1 : 0);
}
