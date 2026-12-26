import { feedbackMessage } from "./adaptive-continuation.js";
import { z } from "zod";
import type { FreeChatTask, ReplyUiBlock } from "@better-me/agent-contracts";


const needsOperation = /(?:上传|\bupload(?:ing)?\b|(?:读|查阅|查看|访问|获取|参考|使用)(?:指定的?|实际的?|外部|本地|远端|我的|当前的?){0,2}(?:简历|履历|(?:个人)?资料|文件|文档|网页|官网|链接)|(?:读取|读|访问|使用|参考|查阅|查看|回忆|召回)(?:我的|本人的?|当前)?(?:个人记忆|长期记忆|记忆库|用户画像|个人画像|用户记忆|记忆)|查询|搜索|检索|联网|网上|官网|抓取|采集|读取|打开|实际调查|投递|付款|发送邮件|访问链接|实时价格|实时行情|最新数据|我的(?:本地|远端|个人)?(?:简历|档案|文件)|检查(?:本机|线上|远端|实际|服务)|(?:调用|探测|部署|重启|删除|移除|发送|写入|执行命令|运行脚本)|改写(?:我的|当前|本地|远端|真实|原|这份|该)?(?:简历|履历|档案|文件|文档|配置|数据库|记录|仓库|代码库)|请求(?:外部|远端|线上|本地|接口|API|服务|网址|链接|数据)|连接(?:外部|远端|线上|本地|数据库|服务器|服务|接口|网络|主机)|(?:GitHub|HTTPS?)\s*(?:API|服务)|https?:\/\/|\b(?:fetch|check|inspect|invoke|execute|delete|deploy|restart|call (?:the )?(?:service|api)|search online|browse|access\s+(?:the\s+)?web|latest prices?|my (?:files?|resume)|send (?:an? |the |my |this |that )?(?:e-?mail|message|notification)|(?:book|schedule|cancel) (?:an? |the |my )?(?:appointment|reservation|meeting|flight)|pay)\b|\b(?:read|access|use|consult|recall)\s+(?:(?:my|the|user\x27s|personal|long-term)\s+)*(?:memory|user profile)\b)/iu;
const viewTypes = {bar:"柱状图|bar charts?",line:"折线图|趋势图|走势图|line charts?",donut:"环形图|donut charts?",chart:"图表|charts?",comparison:"对比表|比较表|对比矩阵|comparison tables?",composition:"面板|工作台|dashboards?|workbenches?",simulation:"交互式?模拟|simulations?",calculator:"计算器|calculators?",timeline:"时间轴|timelines?"};
const countWords:Record<string,number>={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,one:1,two:2,three:3,four:4,five:5,six:6};
function viewCountMatch(text:string,type:string):number|undefined {
  const m=new RegExp("(?:^|[^第\\d])([1-9]\\d?|[一二两三四五六七八九十]|one|two|three|four|five|six)\\s*(?:张|个|幅|份|套)?\\s*(?:独立的?|不同的?|单独的?|independent\\s+|different\\s+|separate\\s+)?(?:交互式?\\s*)?(?:"+type+")","iu").exec(text);
  if(!m)return undefined;return countWords[m[1]!.toLowerCase()]??Number(m[1]);
}
export function requestedViewCount(text:string,kind:string,chartType?:string):number|undefined {
 const type=viewTypes[(chartType??kind) as keyof typeof viewTypes];
 return type ? viewCountMatch(text,type)??(kind==="chart"?viewCountMatch(text,viewTypes.chart):undefined):undefined;
}
// Only suppress complete, explicit no-source/no-tool clauses. A positive request
// elsewhere (including a contrast joined by “but/但”) still requires planning.
// Negation scopes complete coordinated noun/verb phrases, including common
// ellipsis (“do not read my résumé or external tools”). It is never consent
// to read the named source. Contrast clauses are evaluated independently.
const zhSource=String.raw`(?:(?:读取|读|访问|共享|分享|使用|参考|查看|查阅|打开|看)?(?:当前|我的|本人的?|真实(?:的)?)?(?:简历|履历|个人资料|本地文件)|(?:读取|读|访问|共享|分享|使用|参考|查看|查阅|打开|看)(?:任何|指定的?|本地的?|外部的?)?(?:文件|文档|资料)|(?:读取|读|访问|使用|参考|查阅|查看|回忆|召回)(?:我的|本人的?|当前)?(?:个人记忆|长期记忆|记忆库|用户画像|个人画像|用户记忆|记忆)|(?:调用|使用|访问|获取|读取|参考|查询|查阅)?(?:任何)?(?:外部|联网)(?:工具|API|资料|数据|资源)|调用(?:任何)?(?:工具|API)|(?:自动)?发送(?:下一轮|消息|邮件|内容)?|(?:自动|实际|代我|替我|替人)?投递(?:简历|申请|岗位申请)?|联网|访问(?:外部)?网络)`;
const enSource=String.raw`(?:(?:read(?:ing)?|access(?:ing)?|share|sharing|use|using|consult(?:ing)?)(?:\s+(?:my|the|current|personal))*\s+(?:resume|résumé|cv|files?)|(?:read(?:ing)?|access(?:ing)?|use|using|consult(?:ing)?|recall(?:ing)?)\s+(?:(?:my|the|personal|long-term)\s+)*(?:memory|user profile)|(?:use|using|call(?:ing)?|invoke|invoking|read(?:ing)?|access(?:ing)?)?\s*(?:any\s+)?external\s+(?:tools?|apis?|sources?|data|resources?)|(?:use|call|invoke)\s+(?:any\s+)?(?:tools?|apis?)|browse(?:\s+the\s+web)?|access\s+(?:the\s+)?web)`;
const zhNeg=String.raw`(?:无需|无须|不需要|不要求|无必要|不必|不用|不要|禁止|不能|不得|不)`;
const enNeg=String.raw`(?:do not|don't|no need to|never|without)`;
const negativeSourceOnly=new RegExp(String.raw`^(?:(?:请\s*)?(?:本轮|本次)?\s*(?:也)?${zhNeg}\s*${zhSource}(?:\s*(?:(?:或|和|及|以及|、)\s*(?:也?${zhNeg})?|(?:且|并|并且)\s*也?${zhNeg}|也${zhNeg})\s*${zhSource})*|(?:please\s+)?${enNeg}\s+${enSource}(?:\s+(?:or|and|nor)\s+(?:${enNeg}\s+)?${enSource})*)$`,"iu");
// Chinese frequently shares one explicit negated read verb across a bounded
// list of source nouns (e.g. 不读取简历或个人记忆). Admit only complete noun
// operands from the existing source categories, never propagate negation to
// an arbitrary phrase or a second positive operation. A later operation must
// carry its own explicit negation or be handled by the original grammar.
const zhSharedReadVerb=String.raw`(?:读取|读|访问|使用|参考|查看|查阅)`;
const zhSharedSourceNoun=String.raw`(?:(?:当前|我的|本人的?|真实(?:的)?)?(?:简历|履历|个人资料|本地文件)|(?:任何|指定的?|本地的?|外部的?)?(?:文件|文档|资料)|(?:我的|本人的?|当前)?(?:个人记忆|长期记忆|记忆库|用户画像|个人画像|用户记忆|记忆)|(?:任何)?(?:外部|联网)(?:工具|API|资料|数据|资源))`;
const zhSharedReadNegativeOnly=new RegExp(String.raw`^(?:请\s*)?(?:本轮|本次)?\s*(?:也)?${zhNeg}\s*${zhSharedReadVerb}\s*${zhSharedSourceNoun}(?:\s*(?:或|和|及|以及|、)\s*${zhSharedSourceNoun}){1,5}(?:\s*(?:(?:或|和|及|以及|、|且|并且|并)\s*也?|也)${zhNeg}\s*${zhSource}){0,5}$`,"iu");
const isNegativeSourceOnly=(clause:string)=>negativeSourceOnly.test(clause)||zhSharedReadNegativeOnly.test(clause);

// A punctuation-separated fresh directive with its own verb is a new clause,
// unlike a coordinated noun list or “or” under the same explicit negation.
const sourceClauses=(text:string)=>text.split(/[。！？；;!?，\n]|\.(?=\s|$)|但(?:是)?|不过|而是|、(?=\s*(?:请|也不|无需|无须|不|读取|读|调用|访问|使用|查看|查阅|查询|获取|打开|参考))|(?:且|并)(?=\s*(?:请|读取|读|调用|访问|使用|查看|查阅|查询|获取|打开|参考))|\b(?:but|however)\b/iu).flatMap(clause=>{
 // Preserve the scope of an explicitly closed English or/nor coordination.
 // Only normalize when every operand is already in the narrow negative
 // grammar. A lone comma, positive contrast, or unknown operand must retain
 // independent source planning; this never creates access permission.
 if(clause.includes(",")&&/\b(?:or|nor)\s+[^,]+$/iu.test(clause)){
   const coordinated=clause.replace(/,\s*(?:(?:or|nor)\s+)?/giu," or ").trim();
   if(negativeSourceOnly.test(coordinated))return [coordinated];
 }
 return clause.split(",");
}).map(c=>c.trim()).filter(Boolean);

/** Recognize the local medium and control, rather than named lesson/industry.
 * These are routing hints only; actual external source signals still veto. */
export const localSurfaceLocation=/(?:在(?:当前|本次|本轮|这次|这|此)(?:自由)?对话(?:中|里|内|上)?|(?:当前|本次|本轮|这次)(?:自由)?对话(?:中|里|内)|在(?:这|此)界面(?:中|上)?|在(?:当前|本次|本轮|这次|这个|该|此)?回答(?:中|里|内|上)|(?:here\s+)?in (?:this|the current) (?:chat|conversation|answer|response)|here in the interface)/iu;
export const localSurfaceAffordance=/(?:可操作|可(?:以)?直接(?:操作|玩)|交互(?:式|的)?|点击|选择|调整|改变|一键|拖动|滑块|重置|播放|暂停|单步|playable|interactive|click|select|adjust|drag|slider|reset|play|pause|step)/iu;
export const localTextEditorAffordance=/(?:文本编辑器|文本输入框|多行输入框|草稿编辑区|编辑框|练习输入框|可编辑(?:的)?输入框|实际文本编辑|可编辑(?:的)?文本|可直接(?:输入|编辑)(?:文字|文本|草稿)|(?:输入框|编辑器|编辑区)[^。！？]{0,20}(?:文字|文本|草稿|原稿)|(?:文字|文本|草稿|原稿)[^。！？]{0,20}(?:输入框|编辑器|编辑区)|\b(?:text editor|draft editor|editable text|text input area|textarea)\b)/iu;

// A refusal can be embedded in a longer request. Match only the negated
// operands here, never use a partial match to authorise source-free routing.
const zhOperand = String.raw`(?:(?:${zhSharedReadVerb}|用|回忆|召回|共享|分享|打开|看)\s*)?${zhSharedSourceNoun}`;
const deniedZhSources = new RegExp(
  String.raw`${zhNeg}\s*${zhOperand}(?:\s*(?:或|和|及|以及|、)\s*${zhOperand}){0,5}`, "gu",
);
const enRead = String.raw`(?:read(?:ing)?|access(?:ing)?|use|using|consult(?:ing)?|recall(?:ing)?|share|sharing)`;
const enOperand = String.raw`(?:${enRead}\s+)?(?:(?:my|the|current|personal|long-term)\s+){0,3}(?:resume|résumé|cv|memor(?:y|ies)|user profile)(?![\p{L}\p{N}_])`;
const deniedEnSources = new RegExp(
  String.raw`\b${enNeg}\s+${enOperand}(?:\s+(?:or|and|nor)\s+${enOperand}){0,5}`, "giu",
);

function excludedPrivateSources(text: string) {
  let resume = false, memory = false;
  const mark = (operand: string) => {
    if (/(?:简历|履历|个人资料|\b(?:resume|résumé|cv)(?![\p{L}\p{N}_]))/iu.test(operand)) resume = true;
    if (/(?:记忆|用户画像|个人画像|\b(?:memor(?:y|ies)|user profile)\b)/iu.test(operand)) memory = true;
  };
  for (const clause of sourceClauses(text.replaceAll("’", "'"))) {
    if (isNegativeSourceOnly(clause)) mark(clause);
    else {
      for (const [operand] of clause.matchAll(deniedZhSources)) mark(operand);
      for (const [operand] of clause.matchAll(deniedEnSources)) mark(operand);
    }
  }
  return { resume, memory };
}

export function turnSourceExclusions(task: FreeChatTask) {
  const last = task.conversation.messages.at(-1);
  return !task.responseContract && last?.role === "user"
    ? excludedPrivateSources(last.content)
    : { resume: false, memory: false };
}

export function excludesResumeSource(text:string):boolean {
  return excludedPrivateSources(text).resume;
}
export function excludesExternalSource(text:string):boolean {
 return sourceClauses(text).some(c=>isNegativeSourceOnly(c)&&/(?:外部|联网|访问(?:外部)?网络|任何(?:文件|文档|资料)|(?:调用|使用)(?:任何)?(?:工具|API)|\bexternal\s+(?:tools?|apis?|sources?|data|resources?)|\b(?:use|call|invoke)\s+(?:any\s+)?(?:tools?|apis?)\b|\b(?:browse(?:\s+the\s+web)?|access\s+(?:the\s+)?web)\b)/iu.test(c));
}
const explicitResumeSource=/(?:用|根据|基于|按|结合|引用)(?:当前|我的|本人(?:的)?)?\s*(?:简历|履历)|\b(?:using|from|based on) (?:my |the |current )?(?:resume|résumé|cv)\b/iu;
// An ordinary chat continuation expressly gated by a manual user click is
// not an external action request. This does not cover emails, uploads, tools
// or business writes, even if the user requests a confirmation first.
// A first-person click on this same conversation is a user action.
// Match the whole clause so another recipient, a file or an automatic
// action still goes through the ordinary evidence/authorization planner.
const userSendsDraft=/^(?:再|最后|然后)?(?:由|让)?(?:我|本人|用户)(?:(?:写完|修改|编辑|完成)(?:后|以后)?再?)?(?:自己|自行|手动|来|会)?(?:把(?:这段|这份)?(?:草稿|内容|文字|回复))?(?:点击|确认后|点击确认后)?发(?:送)?(?:给你(?:点评|批改|评阅|看看|修改|检查)?|下一条消息|(?:回到?|到)(?:当前|本次|本轮|这次)(?:对话|聊天))$/u;
const userSendsDraftEn=/^i(?:\s+will|['’]ll)\s+(?:manually\s+)?send\s+(?:it|(?:my|the|this)\s+(?:draft|reply|message))\s+(?:back\s+)?(?:to\s+you\s+)?in\s+(?:this|the current)\s+(?:chat|conversation)$/iu;
// Distinguish delivery from the noun in "draft an email to …". These
// signals only route to the planner, never authorize a send. Keep local
// exceptions clause-bound so a subsequent operation is still checked.
const zhDelivery=/(?:(?<![出研开触启])发|寄)\s*(?:给|到|至|往|(?:(?:一|这|那|几|\d+)?(?:封|条|份|个)[\p{L}]{0,6}\s*)?(?:(?:电子)?邮件|短信|私信|消息|通知))/iu;
const enDelivery=/\b(?:send|forward)\s+(?:(?:\S+\s+){0,16}to\s+\S|(?:\S+\s+){0,4}(?:my|this|that|the)\s+(?:draft|reply|e-?mail|message|file)\b|it$)|(?:^|\b(?:please|kindly|then|also|you|and)\s+)e-?mail\s+(?:(?:my|the|our|this|that)\s+\S|(?:\S+\s+){0,8}to\s+\S|\S+@\S)/iu;
const noEnglishDelivery=/^(?:please\s+)?(?:do not|don['’]t|never|no need to)\s+(?:actually\s+)?(?:send|forward)\s+(?:it|(?:(?:an?|the|my|this|that)\s+)?(?:e-?mail|draft|reply|message|notification))(?:\s+to\s+(?:(?:the|my|our)\s+)?[\p{L}-]+)?$/iu;
// Remove just the first negated verb and object. Never strip the recipient,
// another verb in the same clause, or any file/tool access from the checks.
const noChineseDelivery=/^(?:请)?(?:不|不要|不用|无需|禁止)(?:实际|自动)?(?:发|寄)(?:给|到|电子邮件|邮件|消息|短信|私信|通知)/u;
const mailWritingPractice=/^(?:我)?(?:正在|想要?|要)?(?:练习|学习)(?:如何|怎么)?(?:用(?:英文|英语|中文))?(?:(?:向|给)(?:(?!发|寄|再|并|请|帮我|代我|替我)[\p{L}\d]){1,12})?发(?:一封)?(?:电子)?邮件$/iu;
const explicitManualContinuation=/^(?:仅|只有|必须等)(?:用户|我|本人)(?:明确|主动|手动)?(?:点击|确认|提交|发送)(?:后|时)?才(?:发送|触发|开启|开始)(?:下一轮|后续对话|反馈|模型调用)$/iu;
// An explicit referent and supplied measurement (某查询耗时从800ms...)
// describe an existing operation; they do not command a new search. Only
// mask that noun phrase, not any actual operation elsewhere in the clause.
const suppliedOperationMeasurement=/(?:某|该|此|上述|这条|本次|已有)(?:查询|搜索|检索)(?:的)?(?:耗时|延迟|时延|次数|响应时间|用时)(?=\s*(?:从|为|是|[:：=]|升至|降至|超过)\s*\d)/giu;
// "After the route check at noon" and "before the quality check" describe
// an event noun, not an instruction to check a real source. Mask only the
// noun token in a bounded temporal noun phrase. Keep other verbs (including
// a second check in a contrast or an instruction after the phrase) visible.
const suppliedCheckEvent=/\b((?:after|before|during|following)\s+(?:the|a|an|this|that)\s+(?:[a-z][a-z-]*\s+){0,3})check(?=\s+(?:at|on|by|from)\b|[.!?;,]|$)/giu;
// Language feedback can be answered from the chat. Only strip the verb
// for a complete local object, preserving any other operation in the clause.
const languageCheck=/\bcheck(?=\s+(?:(?:my|the|its)\s+)?(?:grammar|spelling|tone|wording|punctuation|style|clarity)(?:\s+and\s+(?:grammar|spelling|tone|wording|punctuation|style|clarity))?(?:\s+(?:of|in)\s+(?:this|my|the above|the following)\s+(?:question|answer|draft|response|sentence|paragraph|text|message))?\s*$)/iu;
// A date or time being explained is a noun phrase. Require the language
// task and a complete object, so "部署日期服务" and any other operations
// in the same request remain visible to the ordinary planner.
const describedDeploymentTime=/((?:解释|说明|概括|复述|翻译|总结)\s*(?:(?:文中|原文|通知中|材料中)的?)?)部署(?=的?(?:日期|时间)(?:$|[\s、和及与]))/gu;
export function asksForExternalEvidence(text:string){
 return sourceClauses(text).some(clause=>{
  if(isNegativeSourceOnly(clause)||explicitManualContinuation.test(clause)||userSendsDraft.test(clause)||userSendsDraftEn.test(clause))return false;
  const directive=noEnglishDelivery.test(clause)?clause.replace(/\b(?:send|forward)\b/iu,""):clause;
  const operations=directive.replace(suppliedOperationMeasurement,"").replace(suppliedCheckEvent,"$1").replace(languageCheck,"").replace(describedDeploymentTime,"$1");
  return needsOperation.test(operations)||explicitResumeSource.test(clause)||enDelivery.test(directive)
    || (zhDelivery.test(clause.replace(noChineseDelivery,""))&&!mailWritingPractice.test(clause));
 });
}
/** Strict reviewed text delivery is a product workflow, not a numeric range,
 * in-surface task count or lesson topic. Admit no generic fast path for a
 * separately requested fixed-size text deliverable or literal output format. */
const strictTextDelivery=/(?:逐字|每行一|严格按.{0,16}格式|\bverbatim\b|\bone per line\b)|(?:写|生成|提供|列出|输出|分别交付|给我)\s*(?:\d+|[一二两三四五六七八九十百]+)\s*(?:(?:条|点|段|句|篇|项|份|个)\s*)?(?:(?:独立|不同)(?:的)?\s*)?(?:建议|要点|段落|文章|句子|文件|文档|报告|回答|提纲)|\b(?:write|deliver|generate|provide|give(?: me)?|list)\s+(?:exactly\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:separate|independent|distinct)\s+)?(?:reports?|documents?|files?|essays?|paragraphs?|suggestions?|lines?|sentences?|items?)\b/iu;
export function requiresReviewedTextDelivery(text:string):boolean{return strictTextDelivery.test(text);}

// Strictly parsed control labels are observations, not requests to act.
// Keep the original source, attachment and tool checks on the entire task.
function userIntent(content:string){
  const feedback=feedbackMessage(content);
  return feedback?.interaction ? feedback.intent : content;
}
/** Only the original conversation metadata establishes the strictly local
 * source-free scope. A projected copy that removed résumé data is not a new
 * authorization, and a prior attachment/action might still influence history. */
export function hasSourceFreeReplyMetadata(task:FreeChatTask):boolean{
  const latest=task.conversation.messages.at(-1);
  return Boolean(!task.responseContract && !task.candidateSource && !task.readingPreview && !task.lastVisualArtifact
    && !task.outputArtifacts?.length && !task.handoffHistoryCount && !(task.usage?.toolCalls > 0)
    && latest?.role === "user"
    && !task.conversation.messages.some(message=>message.references?.length||message.attachments?.length||message.actions?.some(action=>action.type!=="next_steps")||message.a2ui||message.requestedAction||message.interviewBriefing||message.meta?.localInvestigation
      || (message!==latest && message.role==="user" && asksForExternalEvidence(userIntent(message.content))))
    && !(task.conversation.context && Object.values(task.conversation.context).some(value=>
      value!==undefined && value!==null && (Array.isArray(value)?value.length>0:typeof value==="object"?Object.keys(value).length>0:true))));
}
/** Candidate for a read-free reply, not an assertion that all facts are
 * supplied or that the user grants any access. The reply-only protocol
 * cannot perform actions; if information is missing it can clarify in prose.
 * Call against original task metadata, never a redacted projection. */
export function isSourceFreeReplyCandidate(task:FreeChatTask):boolean{
  const request=userIntent(task.conversation.messages.at(-1)?.content??"");
  return Boolean(request.trim()) && hasSourceFreeReplyMetadata(task) && !asksForExternalEvidence(request) && !requiresReviewedTextDelivery(request);
}

/** Preserve the stricter experimental/native scope statement for callers that
 * require an explicit no-source directive; ordinary chat need not write it. */
export function isExplicitSourceFreeReply(task:FreeChatTask):boolean{
  return isSourceFreeReplyCandidate(task) && excludesExternalSource(task.conversation.messages.at(-1)?.content??"");
}

export function requestsMultipleViews(text:string){
 return (viewCountMatch(text,Object.values(viewTypes).join("|"))??0)>1 || new RegExp("(?:多个|数(?:个|张)|multiple\\s+|several\\s+)(?:独立的?)?(?:"+Object.values(viewTypes).join("|")+")","iu").test(text);
}
const numberSource=String.raw`[-+]?\d+(?:,\d{3})*(?:\.\d+)?`;
/** Positive, deliberately conservative fast-path evidence. Unknown prose still gets the normal planner. */
export function acceptsSelfContainedPresentation(text:string,kind:string|undefined): boolean {
  if(!kind || asksForExternalEvidence(text) || requestsMultipleViews(text) || /(?:只用|仅用)\s*(?:文字|文本)|逐字|严格按.{0,8}格式|中英|双语|每行一|(?:生成|写|分别交付|输出)\s*(?:\d+|[一二两三四五六七八九十]+)\s*(?:个|份)?\s*(?:独立)?(?:文档|文件|报告)|\b(?:exactly|verbatim|bilingual|one per line)\b/iu.test(text))return false;
  const explicitInputs=/(?:初始|每轮|每步|可调|默认(?:值)?|initial(?:ly)?|per step|default)\s*(?:为|到|[:=：])?\s*[-+]?\d/i;
  if(kind==="simulation")return /(?:虚构|假设|模拟数据|合成数据|synthetic|fictional|assume)/i.test(text) && explicitInputs.test(text);
  if(kind==="canvas" || kind==="composition"||kind==="calculator"){
    // A genuine editing surface can be self-contained without numeric input.
    // It still requires a local delivery affordance and no positive source demand.
    if(kind==="canvas"&&localTextEditorAffordance.test(text)&&(localSurfaceLocation.test(text)||/可(?:以)?直接操作|交互(?:式|的)?(?:界面|工作台|训练台)/iu.test(text))&&/(?:设计|制作|生成|提供|创建|构建|做|build|create|design|show|provide)/iu.test(text))return true;
    if(explicitInputs.test(text)&&/(?:范围|至|到|小时|每|联动|range|per |shared |linked)/i.test(text))return true;
    // A self-contained local game/diagram can specify discrete states/rules
    // instead of a numeric slider range. The user expressly excludes private or external
    // sources, gives concrete facts, and asks for an on-screen local operation.
    return kind==="canvas"&&(excludesResumeSource(text)||excludesExternalSource(text))&&/\d/.test(text)&&localSurfaceLocation.test(text)&&localSurfaceAffordance.test(text);
  }
  // A count, year or port is not a metric. Require two delimiter-bounded named
  // data entries. Do not infer data from isolated numbers embedded in a question.
  const entries=text.split(/[。！？;；\n]/).flatMap(s=>s.split(/[,，、](?!\d{3}(?:\D|$))/)).map(s=>s.split(/[：:]/).at(-1)!.trim());
  const observation=new RegExp("^(?:[\\p{L}_][\\p{L}\\s_.-]{0,23})\\s*(?:[=:：]|为|实际|是)?\\s*"+numberSource+"(?:\\s*[%\\p{L}/]{0,8})?$","u");
  const observed=entries.filter(s=>observation.test(s));
  if(kind==="comparison")return sourceAlternatives(text).length>=2 || observed.length>=2;
  return (kind==="bar" || kind==="line" || kind==="donut") && observed.length>=2;
}
export const ComparisonDraftSchema=z.object({
 kind:z.literal("comparison"),title:z.string().min(1).max(120).optional(),
 columns:z.array(z.string().trim().min(1).max(64)).min(1).max(12),
 rows:z.array(z.object({label:z.string().min(1).max(80),cells:z.array(z.union([z.string().max(240),z.number().finite()])).min(1).max(12)}).strict()).min(1).max(48)
}).strict().refine(draft=>draft.rows.every(row=>row.cells.length===draft.columns.length),{message:"Exactly one cell per declared column"});
export function compileComparisonDraft(draft:z.infer<typeof ComparisonDraftSchema>) {
 const columns=draft.columns.map((label,i)=>({key:"c"+i,label,sortable:true}));
 return {kind:draft.kind,title:draft.title,columns,rows:draft.rows.map(row=>({label:row.label,values:Object.fromEntries(columns.map((col,i)=>[col.key,row.cells[i]]))}))};
}


type SourcePoint={ value:number; label:string; unit:string };
type Alternative={label:string;points:SourcePoint[]};
function sourceAlternatives(request:string): Alternative[] {
 for(const sentence of request.split(/[。！？!?\n]/)){
  if(!/[；;]/.test(sentence))continue;
  const rows=sentence.split(/[；;]/).map(s=>s.slice(s.lastIndexOf("：")+1).trim());
  if(rows.length<2||rows.length>12)continue;
  const alts:Alternative[]=rows.map(row=>{
    const ms=[...row.matchAll(new RegExp(numberSource,"g"))];
    const pieces=ms.map((m,i)=>{
      const left=i?ms[i-1]!.index!+ms[i-1]![0].length:0;
      const context=row.slice(left,m.index).split(/[、,，]/).at(-1)!.trim();
      const following=row.slice(m.index!+m[0].length,ms[i+1]?.index??undefined);
      const unit=following.split(/[、,，]/)[0]!.trim();
      return {value:Number(m[0].replaceAll(",","")),label:context,unit};
    });
    const combined=pieces[0]?.label??"";
    const named=/^(?:方案|候选|项目|选项|实验|组别|样本)?\s*([A-Z](?![a-zA-Z])|[甲乙丙丁戊己庚辛壬癸]|第[一二三四五六七八九十]+(?:项|组|个|种))\s*[:：]?\s*(.*)$/u.exec(combined);
    if(named&&pieces.length)pieces[0]!.label=named[2]!;
    return {label:named?.[1]??combined,points:pieces};
  });
  if(alts.every(a=>a.label&&a.points.length>=1)&&new Set(alts.map(a=>a.label)).size===alts.length){
    // Infer a shared first dimension for generic named alternatives only when
    // the common suffix explicitly appears in each row (no semantic guessing).
    if(alts.every(a=>a.points[0]!.label===a.label)){
      let suffix=alts[0]!.label;while(suffix && !alts.every(a=>a.label.endsWith(suffix)))suffix=suffix.slice(1);
      const shared=suffix.length>=2?suffix:"";for(const a of alts){a.label=shared?a.label.slice(0,-shared.length):a.label;a.points[0]!.label=shared;}
    }
    if(alts.every(a=>a.label.length>0))return alts;
  }
 }
 return [];
}
const clean=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[\s（）()[\]:：、]/g,"");
function matchesLabel(shown:string,source:string):boolean{
 if(!source)return false;
 if(/^[A-Za-z]$/.test(source))return new RegExp("(?<![A-Za-z])"+source+"(?![A-Za-z])","i").test(shown);
 const a=clean(shown),b=clean(source);return a===b||a.includes(b)||(a.length>=2&&b.includes(a));
}
function isExactCell(cell:unknown,n:number):boolean{
 if(typeof cell==="number")return cell===n;
 if(typeof cell!=="string")return false;
 const ns=cell.match(new RegExp(numberSource,"g"))??[];return ns.length===1&&Number(ns[0]!.replaceAll(",",""))===n;
}
/** Limited delivery checks for explicitly enumerated, labeled source samples.
 * Validate option + named dimension + literal value together, also when transposed.
 * Untitled dimensions use the original ordinal position or an explicit unit header. */
export function comparisonCoverageIssue(request:string,blocks:readonly ReplyUiBlock[]):boolean {
 const alternatives=sourceAlternatives(request);if(!alternatives.length)return false;
 const tables=blocks.filter(b=>b.kind==="comparison");if(!tables.length)return false;
 type Axis={name:string;cells:{dimension:string;value:unknown}[]};
 function fitsAxes(axes:Axis[]){
  return alternatives.every(alt=>axes.some(a=>matchesLabel(a.name,alt.label) && alt.points.every((p,i)=>{
    if(p.label)return a.cells.some(c=>matchesLabel(c.dimension,p.label)&&isExactCell(c.value,p.value));
    const byUnit=p.unit?a.cells.filter(c=>c.dimension.includes(p.unit)):[];return byUnit.length===1?isExactCell(byUnit[0]!.value,p.value):isExactCell(a.cells[i]?.value,p.value);
  })));
 }
 return !tables.some(t=>fitsAxes(t.rows.map(r=>({name:r.label,cells:t.columns.map(c=>({dimension:c.label,value:r.values[c.key]}))})))||
   fitsAxes(t.columns.map(c=>({name:c.label,cells:t.rows.map(r=>({dimension:r.label,value:r.values[c.key]}))}))));
}
export function repeatedSingleView(request:string,blocks:readonly ReplyUiBlock[]):boolean {
 if(requestsMultipleViews(request))return false;
 const seen=new Set<string>();
 for(const b of blocks){
  if(b.kind!=="chart")continue;
  const key=JSON.stringify([b.chartType,b.unit??"",b.series.map(s=>s.data.map(p=>[p.label,p.value,p.value===null?(p.status??"missing"):""]))]);
  if(seen.has(key))return true;seen.add(key);
 }
 return false;
}
