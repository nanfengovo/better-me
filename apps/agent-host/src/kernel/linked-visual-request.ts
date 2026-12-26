export type LinkedVisualRequest = {
  minimumInputs: number;
  sliders: boolean;
  comparison: boolean;
  plot: boolean;
};

// Count the controls, never the data points, dimensions or comparison cases.
// Plurals and open quantifiers establish a lower bound, not an exact count.
const quantities: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const inputNoun = /参数|输入值?|数值|变量|滑[杆块条]|\b(?:parameters?|variables?|inputs?|sliders?)\b/iu;
function minimumInputs(text: string) {
  let count = 1;
  const counted = /(?<![\d.])([一二两三四五六七八九十多几数]|\d{1,4})\s*(?:个|项|根|条)?\s*(?:独立的?|可调节?的?)?(?:参数|输入值?|数值|变量|滑[杆块条])|\b(one|two|three|four|five|six|seven|eight|nine|ten|multiple|several|\d{1,4})[\s-]+(?:(?:independent|adjustable|numeric)\s+)?(?:parameters?|variables?|inputs?|sliders?)\b/giu;
  for (const match of text.matchAll(counted)) {
    const token = (match[1] ?? match[2]!).toLowerCase();
    count = Math.max(count, quantities[token] ?? (Number(token) || 2));
  }
  return count === 1 && /\b(?:parameters|variables|inputs|sliders)\b/iu.test(text) ? 2 : count;
}

const quoted = /`{3}[\s\S]*?(?:`{3}|$)|~{3}[\s\S]*?(?:~{3}|$)|`[^`\n]*`|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"|(?<!\w)'[^'\n]*'(?!\w)|^\s*>.*$/gmu;
const otherMedium = /(?:只用|仅用|只要|纯)(?:纯)?(?:文字|文本)|(?:不要|无需|不需要|不做|不用|不必)(?:做|提供|使用)?(?:任何)?(?:交互|界面)|(?:写|实现|生成|提供|示例|示范)[^。！？\n]{0,42}(?:源码|代码)|\b(?:text only|plain text|no (?:ui|interaction)|(?:write|implement|generate|provide|show)\b[^.!?\n]{0,40}\b(?:code|javascript|typescript|python|jsx|html|react))\b/iu;
const discussion = /^(?:请|帮我|能否|能不能)?(?:告诉我|解释|说明|介绍|分析|为什么|假如|如果|如何|怎么|怎样|翻译)|^(?:(?:can|could|would) you |please )?(?:explain|describe|translate|why|what|how|if|when would|will|does|tell me)\b/iu;
const negated = /^(?:请|我|先|也|并|且|再|暂时)*(?:不希望|不想|不要|无需|不必|不用|不需要|禁止|不能|不支持)|^(?:please |i )?(?:do not|don['’]t|no need to|without|never)\b/iu;
const dragAction = /拖[动拽]|滑[块杆条动]/u;
const slider = /\b(?:drag|sliders?|slide)\b/iu;
const adjustable = /(?:让我|我想|可以|可|能|支持|允许我|用户可以|我来|由我|供我)[^。！？,;\n]{0,12}(?:调节|调控|调整|改变|修改|输入|控制|设置)|^(?:请)?(?:调节|调整|改变|修改|输入|控制|设置)|\b(?:adjustable|variable inputs?|(?:let me|allow me to|i (?:can|want to)|as i)\s+(?:adjust|change|set|modify|enter|vary|control)|(?:adjust|vary|change|modify|enter)\b)/iu;
const motion = /\b(?:move|drag|slide|use|give|show|add|create|build|make|provide|with|using|control|include|sliders?\s+(?:to|that|should))\b/iu;
const graphic = /曲线|图[形像象表]|可视化|轨迹|形状|场景|画面|预览|折线图|柱状图|散点图|示意图|走势图|趋势图|\b(?:plots?|charts?|graphs?|curves?|shapes?|diagrams?|paths?|trajector(?:y|ies)|preview|visuali[sz]ation)\b/iu;
const result = /结果|数值|总额|指标|输出|计算值|\b(?:results?|values?|metrics?|outputs?|totals?)\b/iu;
const response = /控制|变化|联动|更新|实时|同步|随之|跟着|随动|观察|查看|看(?:到)?|\b(?:live|real[- ]time|see|watch|observe|updat(?:e[ds]?|ing)|chang(?:e[ds]?|ing)|responds?|moves?|redraw)\b/iu;
const comparison = /(?:对比|比较)[^。！？;\n]{0,18}(?:方案|配置|设置|参数|组合|情景|场景|基线|初始值)|(?:配置|方案|参数|基线)[^。！？;\n]{0,8}(?:比较|对比)|\bcompare\b[^.!?;\n]{0,55}\b(?:settings?|configurations?|scenarios?|sets?|parameters?|baseline|presets?|variants?)\b/iu;

/** An explicit manipulation plus a dependent visible output is an interaction
 * contract. Neither a subject nor a noun like "parameters" establishes one. */
function actionableClauses(request:string) {
  if (!request || request.length > 24_000) return;
  const text = request.normalize("NFKC").replace(quoted, " ");
  if (otherMedium.test(text)) return;
  const clauses = text.split(/[。!?;,\n]|\.(?=\s|$)|但(?:是)?|而是|\bbut\b/iu).map(s => s.trim())
    .filter(s => s && !negated.test(s) && !discussion.test(s) && !/(?:什么意思|如何实现|怎么实现)/u.test(s));
  if (!clauses.some(s => inputNoun.test(s) && (dragAction.test(s) || adjustable.test(s) || (slider.test(s) && motion.test(s))))) return;
  const affirmative = clauses.join("。");
  return affirmative;
}

export function linkedPlotType(request:string) {
  const clauses=actionableClauses(request);
  if(!clauses)return;
  if(/曲线|折线|\b(?:curves?|line (?:charts?|graphs?|plots?))\b/iu.test(clauses))return "line";
  if(/柱状|条形|\bbar (?:charts?|graphs?)\b/iu.test(clauses))return "bar";
}

export function linkedVisualRequest(request: string): LinkedVisualRequest | undefined {
  const affirmative=actionableClauses(request);
  if(!affirmative)return;
  const plot = graphic.test(affirmative);
  const compare = comparison.test(affirmative);
  if ((!plot && !result.test(affirmative)) || (!compare && !response.test(affirmative))) return;
  return { minimumInputs: minimumInputs(affirmative), sliders: dragAction.test(affirmative) || slider.test(affirmative), comparison: compare, plot };
}
