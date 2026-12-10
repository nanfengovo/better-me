const resumeSubject = /简[历歷]|履[历歷]|我的(?:工作|项目|个人)?经历|\b(?:resume|résumé|CV)\b/iu;
const chartSubject = /(?:技能|能力)\s*雷达(?:图)?|\b(?:skills?|competenc(?:y|ies))\s+radar\b/iu;
const chartAction = /生成|绘制|制作|画|做(?:一|个)|展示|打开|看(?:一|下)|\b(?:create|generate|draw|build|render|show|open|make)\b/iu;
const adviceOnly = /(?:怎么|如何)(?:生成|绘制|制作|画|做)|(?:雷达图).{0,6}(?:教程|原理|示例)|\bhow\s+(?:do I|to)\s+(?:create|draw|build|make|generate)\b/iu;
const negativeAction = /(?:别|不要|先不|不用|不需要|禁止)[^，。！？；,!?;\n]{0,20}?(?:生成|绘制|制作|画|做|展示|打开)|\b(?:do not|don['’]t)\s+(?:create|generate|draw|build|render|show|open|make)\b/iu;

export function isResumeSkillRadarRequest(text: string): boolean {
  const prompt = text.normalize("NFKC").trim();
  return resumeSubject.test(prompt) && chartSubject.test(prompt) && chartAction.test(prompt) && !adviceOnly.test(prompt) && !negativeAction.test(prompt);
}
