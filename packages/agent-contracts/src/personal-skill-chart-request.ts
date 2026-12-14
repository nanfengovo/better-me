const resume = /简[历歷]|履[历歷]|我的(?:工作|项目|个人)?经历|\b(?:resume|résumé|CV)\b/iu;
const skillChart = /(?:技能|能力)\s*(?:雷达(?:图)?|柱状图|分布图|地图|图)|\b(?:skills?|competenc(?:y|ies))\s+(?:radar|chart|map)\b/iu;
const personalChart = /(?:个人|我的|本人(?:的)?)\s*(?:技能|能力)\s*(?:雷达(?:图)?|柱状图|分布图|地图|图)|\b(?:my|personal)\s+(?:skills?|competenc(?:y|ies))\s+(?:radar|chart|map)\b/iu;
const creation = /生成|绘制|制作|画|做(?:一|个)|展示|打开|看(?:一|下)|\b(?:create|generate|draw|build|render|show|open|make)\b/iu;
const advice = /(?:怎么|如何)[^，。！？；,!?;\n]{0,16}?(?:生成|绘制|制作|画|做)|(?:雷达图).{0,6}(?:教程|原理|示例)|\bhow\s+(?:do I|to)\s+(?:create|draw|build|make|generate)\b/iu;
const negative = /(?:别|不要|先不|不用|不需要|禁止)[^，。！？；,!?;\n]{0,20}?(?:生成|绘制|制作|画|做|展示|打开)|\b(?:do not|don['’]t)\s+(?:create|generate|draw|build|render|show|open|make)\b/iu;

/** Recognize requests for the app's résumé evidence chart without granting access. */
export function isPersonalSkillChartRequest(text: string): boolean {
  const prompt = text.normalize("NFKC").trim();
  return creation.test(prompt) && (personalChart.test(prompt) || (resume.test(prompt) && skillChart.test(prompt)))
    && !advice.test(prompt) && !negative.test(prompt);
}
