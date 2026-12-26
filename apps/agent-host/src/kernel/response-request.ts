import type {ResponseControl} from "./response-controls.js";

const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const cardinal = "(?:(?:" + tens.join("|") + ")(?:[ -](?:" + small.slice(1,10).join("|") + "))?|" + small.join("|") + "|[0-9]+)";
const optionModifier = new RegExp("\\b" + cardinal + "(?:[-‐‑–—]|\\s+)(?:answer[ -])?(?:options?|alternatives?|choices?)\\b", "giu");

// A fence only closes on the same marker with at least the opening length.
// An unfinished example stays inert through the end of the user's message.
function withoutFencedExamples(request: string): string {
  let fence = "";
  return request.replace(/\r\n?/gu,"\n").split("\n").map(line => {
    const run = /^[ \t]*(\x60{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (run && run[1]!.startsWith(fence) && !run[2]!.trim()) fence = "";
      return "";
    }
    if (!run || (run[1]![0] === "\x60" && run[2]!.includes("\x60"))) return line;
    fence = run[1]!;
    return "";
  }).join("\n");
}

// Apply the same scope to control negotiation and quantity verification. An
// example, code sample or quoted passage cannot request its own answer sheet.
function instructionText(request: string): string {
  return withoutFencedExamples(request.normalize("NFKC"))
    .replace(/`{3}[\s\S]*?`{3}|`[^`]*`|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"|(?<!\w)'[^'\n]*'(?!\w)|^[ \t]*>[^\n]*/gmu, " ")
    // Option arity belongs to the control, not the number of controls.
    .replace(optionModifier, " ")
    .replace(/(?<![\d零一二两三四五六七八九十百千万])[\d零一二两三四五六七八九十百千万]+\s*选\s*([\d零一二两三四五六七八九十百千万]+)/gu,
      (_, selected: string) => quantity(selected) === 1 ? "单选" : "多选");
}

function asksForChoices(text: string, editable: boolean): boolean {
  const answer = /(?:能够?|可以|可|让我|供我)(?:先|直接|在线|独立|自己|在这里)?(?:作答|答题|点选答案|选(?:择)?答案|(?:点选|回答)(?=的?[小问试练习]*题))/u;
  const afterSubmit = /(?:答完|选完|作答后|提交后)[^。!?.]{0,16}(?:给|看|解释|显示|讲解|揭晓)(?:出)?(?:答案|结果|反馈|原因|依据|原文)/u;
  const select = /\b(?:let me|I can|allow me to) (?:pick|choose|select) (?:an? |the )?answers?\b|\bquestions? (?:which |that )?I can answer\b/iu;
  const exercise = /(?:给我|出|做|来|设计|生成|创建|提供|制作)[^。!?\n]{0,32}(?:(?:互动|交互)(?:式|的)?(?:小?测验|小?题)|单选的?小?题|选择题|可选答案)(?!的?(?:答案|解析|解答|设计|原理))/u;
  const quiz = /(?:^|\b(?:give|ask|show|prepare|create|design|build|make|write|generate|I need|I want|provide|use)\b[^.!?\n]{0,80})\b(?:(?:interactive|multiple[ -]choice|single[ -]choice)\s+(?:[a-z-]+\s+){0,3}(?:quiz|questions?|items?)|question quiz)\b/iu;
  // Submitting text for review is not by itself a request for choice fields.
  return [answer, select, exercise, quiz].some(intent => intent.test(text)) || (!editable && afterSubmit.test(text));
}

function refusesEnglishControl(text: string): boolean {
  // Resolve the first object in the same clause. "Don't ask questions I can
  // answer" and "Don't give answers to the questions" mean opposite things.
  const negative = /\b(?:(?:do not|don['’]t|never)\s+(?:add|use|make|create|give|generate|ask|build|prepare|design|write|show|provide|want|need|include|offer|present)|(?:prefer|want)\s+not to\s+(?:receive|have|see|use|answer)|no)\b/giu;
  const object = /\b(questions?|quiz(?:zes)?|ui|controls?|widgets?|editor|form|interactive (?:elements?|features?|components?)|answers?|keys?|solutions?|explanations?|hints?|feedback)\b/iu;
  for (const match of text.matchAll(negative)) {
    const start = match.index + match[0].length;
    const clause = text.slice(start, start + 80).split(/[,;.!?\n]|\b(?:but|instead|then)\b/iu, 1)[0]!;
    const first = object.exec(clause);
    if (!first || /^(?:answers?|keys?|solutions?|explanations?|hints?|feedback)$/iu.test(first[0])) continue;
    if (match[0].toLowerCase() === "no" && !/^\s*(?:(?:interactive|multiple[ -]choice|single[ -]choice)\s+)*$/iu.test(clause.slice(0, first.index))) continue;
    return true;
  }
  return false;
}

function skipNegatedStyle(text: string): string {
  return text
    .replace(/(?:不要|不必|无需|不用|别|不能|不想|拒绝)\s*(?:再\s*)?(?:只是|仅仅|仅仅是)?\s*(?:只用|仅用|只要|仅需|只需|用)?\s*(?:纯)?(?:文字|文本)/gu, " ")
    .replace(/\b(?:(?:do not|don['’]t|never|not)\s+(?:(?:just|simply|only)\s+)?(?:(?:use|give|want|send|respond|reply|answer)(?:\s+(?:with|in))?\s+)?|avoid\s+)(?:(?:plain[ -])?text[ -]only|plain[ -]text)\b/giu, " ");
}

function textDirective(text: string): boolean {
  return /(?:只用|仅用|只要|仅需|只需)\s*(?:纯)?(?:文字|文本)|(?:^|[。!?,;，\n])\s*(?:请)?(?:用|以)?纯(?:文字|文本)(?:回答|回复|说明|讲解|输出|给|[。!?,;\n]|$)|\b(?:(?:plain[ -])?text[ -]only(?=[.!?,;:\n]|$)|(?:respond|answer|reply|write|explain)(?:\s+\w+){0,2}\s+(?:in|with)\s+plain text)\b/iu.test(text);
}

// This is a formatting hint only. Never promote quoted material, language
// detected in the source, or other client text into Host instructions.
const languageNames:Record<string,string>={
  中文:"Chinese",汉语:"Chinese",英文:"English",英语:"English",日文:"Japanese",日语:"Japanese",
  法文:"French",法语:"French",德文:"German",德语:"German",西班牙语:"Spanish",韩语:"Korean",韩文:"Korean",
  chinese:"Chinese",english:"English",japanese:"Japanese",french:"French",german:"German",spanish:"Spanish",korean:"Korean",
};
export function parallelLanguageHint(request:string):{text:string;short:boolean}|undefined{
  if(!request||request.length>24_000)return;
  const text=instructionText(request);
  const pair=/(?:用|以|输出|写出|提供)\s*(?:([一二两三123])句)?([中英日法德韩]文|[汉英日法德韩]语|西班牙语)\s*(?:和|与|及|、)\s*(?:([一二两三123])句)?([中英日法德韩]文|[汉英日法德韩]语|西班牙语)/u.exec(text)
    ?? /\bin\s+(?:both\s+)?(?:(one|two|three)\s+sentences?\s+in\s+)?([a-z]+)\s+and\s+(?:(one|two|three)\s+(?:sentences?\s+)?)?(?:in\s+)?([a-z]+)\b/iu.exec(text);
  if(!pair)return;
  const lead=text.slice(Math.max(0,pair.index-100),pair.index).split(/[.!?。！？;\n]/u).at(-1)!.trim();
  if(/(?:不|不要|别|无需|不必|不用|禁止|不想|原文|材料|文章|通知)\s*(?:使)?$/u.test(lead))return;
  if(/^in\b/iu.test(pair[0])&&lead
    && (!/\b(?:answer|respond|write|explain|reply|summarize|give|describe|translate|provide|present|say|output|version|sentence|sentences|lines?)\b/iu.test(lead)
      || /\b(?:not|don't|don’t|never|avoid|without)\b/iu.test(lead)))return;
  const names=[pair[2]!,pair[4]!].map(name=>Object.hasOwn(languageNames,name.toLowerCase())?languageNames[name.toLowerCase()]:undefined);
  if(!names[0]||!names[1]||names[0]===names[1])return;
  const counts=[pair[1],pair[3]].map(n=>n?quantity(n.toLowerCase()):undefined);
  const counted=counts.every(n=>n!==undefined&&n>0&&n<=3);
  const units=counted?counts.map((n,i)=>n+" sentence"+(n===1?"":"s")+" in "+names[i]).join(", "):"Match the requested sentence count";
  const mixed=/(?:可编辑|写作区|练习|交互|图表|表格|作答|答题|选择题|滑[块杆]|时间[线轴]|可视化|附上|另外|再给)|\b(?:quiz|chart|graph|table|editor|interactive|exercise|slider|diagram|also|additionally)\b/iu.test(text);
  const limit=names.includes("Chinese")&&/\b(?:cannot|can['’]t|not|never)\b[^.!?\n]{0,100}\buntil\b/iu.test(request)
    ? " Time check: where 'cannot … until T' expresses the earliest allowed time, say ‘最早在 T 才能…’ in Chinese. Before T is excluded, T itself is allowed. Keep the actual time from the source." : "";
  return {short:counted&&!mixed,text:"Parallel output: "+names.join(" then ")+". "+units+". Give the complete answer on the first line. Translate that meaning faithfully on the second line. Join independent facts with 'and', without adding a causal link. Preserve negation, time limits and uncertainty."+limit+" No preamble or repetition."};
}

/** The latest user's own instruction can narrow the composer preference.
 * An example in a quotation or a code block is not such an instruction. */
export function requestsTextOnly(request: string): boolean {
  if (!request || request.length > 24_000) return false;
  return textDirective(skipNegatedStyle(instructionText(request)).trim());
}

function wantsEditableExercise(text: string): boolean {
  const request = /(?:^|[.!?;\n])\s*(?:please\s+)?(?:give me|make|create|provide|prepare|I want|I need)\b([^.!?;\n]{0,80}?)\beditable\s+(?:writing exercise|practice (?:response|answer|draft)|(?:response|answer) field)\b/giu;
  for (const match of text.matchAll(request)) {
    const prefix = match[1]!;
    if (/\b(?:no|not|never|without|avoid|don['’]t)\b/iu.test(prefix)) continue;
    // The object after "and" or "with" can be an additional deliverable.
    // Else "an explanation of an editable field" asks for the explanation.
    const object = prefix.split(/\b(?:and|plus|with|alongside|including|include|then)\b/iu).at(-1)!;
    if (/\b(?:of|about|concerning|on|for|how|why|whether|when|what|to|explaining|describing|discussing|showing|using|means?)\b/iu.test(object)) continue;
    return true;
  }
  return false;
}

function responseIntent(request: string) {
  if (!request || request.length > 24_000) return;
  const text = skipNegatedStyle(instructionText(request)).trim();
  // Requests to withhold hints/solutions until submission regulate feedback,
  // not whether the user can answer. Only cancel an actual UI deliverable.
  const excludesUi = /(?:只用|仅用|只要|纯)(?:纯)?(?:文字|文本)|(?:不要|不用|无需|不必|不需要)(?![^。!?;,\n]{0,18}(?:提前|提示|揭晓|公布|剧透|提交前|作答前))[^。!?;,\n]{0,18}(?:交互|界面|选项|选择题|单选题|出题|答题|作答|编辑|输入|反馈)|\b(?:text only|plain text)\b/iu;
  const codeOrChat = /(?:如何|怎么)(?:才能|去)?(?:设计|实现|写|制作|开发)|(?:编写|示例|生成|实现|一段)[^。!?]{0,18}代码|(?:逐轮|逐句|角色扮演|等我回复)|\b(?:role[ -]?play|how (?:do|can|to)|(?:write|implement|show)[^.!?\n]{0,24}code)\b/iu;
  if (textDirective(text) || excludesUi.test(text) || refusesEnglishControl(text) || codeOrChat.test(text)) return;
  const editable = /(?:可(?:以)?(?:直接)?编辑|写作区|文本框|草稿区|(?:让我|允许我|我可以|支持)[^。!?]{0,12}(?:输入|填写|写下|写出|先写|撰写|编辑))[^。!?]{0,36}(?:练习|写作|回答|答案|草稿|回复|点评|反馈|批改|内容|文字)|\b(?:let me|I can|allow me to) (?:type|enter|edit|write) (?:my |an? |the )?(?:answer|draft|text|response)\b/iu.test(text);
  // A request for a writing exercise can name the editor directly without
  // also saying "edit my draft". Keep examples, refusals and discussions out.
  const exercise = wantsEditableExercise(text);
  return {text, editable:editable||exercise, exercise, answerable: asksForChoices(text, editable||exercise)};
}

/** Choice delivery applies even if an additional requirement routes the
 * author to the general catalog instead of the compact data-only form. */
export function requiresChoiceDelivery(request: string): boolean {
  return responseIntent(request)?.answerable === true;
}

function needsCatalog(text: string): boolean {
  const rich = /(?:分别保留|各自保存|独立草稿|多选题|插入|追加|词块|自检|核对要点|滑块|滑杆|折线图|柱状图|联动|手风琴)|\b(?:independent drafts?|insert|append|self-check|sliders?|charts?|multiple select)\b/giu;
  const subject = /(?:关于|围绕|针对)|(?:材料|原文|文章|报告|说明书|文中|资料|示例)[^。!?;,\n]{0,10}(?:提及|提到|描述|介绍|含|有|显示|讲述|出现)|\b(?:about|questions? on|(?:passage|text|document|report|example|article) (?:mentions?|describes?|includes?|contains?|shows?|has))\b/iu;
  // Only the preceding context of this feature can mark it as subject
  // matter. A later request for another control still needs the catalog.
  for (const clause of text.split(/[。.!?;,\n]/u)) {
    for (const feature of clause.matchAll(rich)) {
      const prefix = clause.slice(Math.max(0, feature.index-60), feature.index);
      if (!subject.test(prefix) || /(?:绘制|添加|附上|加上|配上|制作|带有?)\s*(?:一[个幅张])?\s*$|\b(?:with|add|include|draw|build|create)\s+(?:an? )?$/iu.test(prefix)) return true;
    }
  }
  return false;
}

export function requestedResponseControl(request: string): ResponseControl | undefined {
  const intent = responseIntent(request);
  if (!intent || needsCatalog(intent.text)) return;
  const {text, answerable, editable} = intent;
  if (answerable === editable) return;
  if (answerable) return "choice";
  if (intent.exercise) return "draft";
  if (/(?:反馈|点评|写作区|评阅|批改|草稿|润色|编辑[^。!?]{0,10}练习)|\b(?:review|feedback|critique|draft)\b/iu.test(text))return "draft";
}

const english = new RegExp(
  "\\b(" + cardinal + ")(?:\\s*(?:to|through|and|[-–—])\\s*(" + cardinal + "))?[ -]+" +
  "(?:(?!(?:and|or|from|with|of|on|for|to|in|then|per|options?|examples?)\\b)[a-z-]+\\s+){0,6}?(?:questions?|items?)\\b", "giu",
);
const chinese = /(?<![第\d零一二两三四五六七八九十百千万])([\d零一二两三四五六七八九十百千万]+)(?:\s*[到至~～–—-]\s*([\d零一二两三四五六七八九十百千万]+))?\s*(?:(?:道|个|组|则)\s*([^\d零一二两三四五六七八九十百千万。!?;,:\n]{0,24}?)|(?:互动|交互|单选|选择|小|问)?)(?:(?<![主标话议])题|例子)/gu;

function quantity(raw: string): number {
  if (/^\d+$/u.test(raw)) return Number(raw);
  if (/^[a-z]/iu.test(raw)) {
    const [first = "", last] = raw.toLowerCase().split(/[ -]/u);
    const ten = tens.indexOf(first);
    return ten < 0 ? small.indexOf(first) : (ten+2)*10 + (last ? small.indexOf(last) : 0);
  }
  let value = 0, digit = 0;
  const units: Record<string,number> = {十:10,百:100,千:1000,万:10000};
  for (const c of raw.replaceAll("两","二")) {
    const scale = units[c];
    if (scale) { value += (digit || 1) * scale; digit = 0; }
    else digit = digit*10 + "零一二三四五六七八九".indexOf(c);
  }
  return value + digit;
}

// Extract bounds from the noun phrase, never from an isolated number. Keep
// counts beyond the form's capacity so a truncated result cannot pass.
function choiceBounds(request: string) {
  // A nested option count is a property of each question.
  const text = instructionText(request)
    .replace(/(?<![\d零一二两三四五六七八九十百千万])[\d零一二两三四五六七八九十百千万]+(?:\s*个)?\s*(?:选项|(?:备|候|可)选(?:项|答案))/gu, "选项");
  let min = 0, max = Infinity;
  const matches = [...text.matchAll(chinese), ...text.matchAll(english)].sort((a,b) => a.index-b.index);
  for (const match of matches) {
    const before = text.slice(Math.max(0,match.index-80), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 32);
    if (/(?:第|已有|[做答写练]了|(?:原文|资料|材料|文中|示例|例子)(?:里|中)?(?:有|包含|包括)?|\b(?:listed|had|contained|answered|included|example))\s*$/iu.test(before)) continue;
    if (!match[2] && /\bfrom\s*$/iu.test(before)) continue;
    if (/^\s*as\s+(?:an? |the )?(?:references?|examples?|samples?)\b/iu.test(after)) continue;
    if (match[0].endsWith("例子") && !/答|交互|互动/u.test(match[3] ?? "")) continue;
    const n = quantity(match[1]!);
    const upper = /(?:最多|不超过|至多|\b(?:at most|(?:no|not) more than|up to))\s*$/iu.test(before);
    const lower = /(?:至少|不少于|不低于|\b(?:at least|(?:no|not) (?:fewer|less) than))\s*$/iu.test(before);
    const from = upper ? 0 : n;
    const to = match[2] ? quantity(match[2]) : lower ? Infinity : n;
    // Add clearly separate batches. Repeated constraints must all hold, so
    // incompatible totals cannot silently fall back to one question.
    const additive = /(?:再出|另出|另外|外加|加上|以及|和|\b(?:plus|and)(?: another)?)\s*$/iu.test(before);
    if (additive && (min > 0 || max < Infinity) && !upper && !lower) {
      min += from;
      max += to;
    } else {
      min = Math.max(min, from);
      max = Math.min(max, to);
    }
  }
  return {min, max};
}

export function requestedChoiceCount(request:string):number|undefined {
  const {min,max} = choiceBounds(request);
  return min === max ? min : undefined;
}

export function satisfiesChoiceCount(request:string, actual:number):boolean {
  const {min,max} = choiceBounds(request);
  return Number.isInteger(actual) && actual > 0 && actual >= min && actual <= max;
}
