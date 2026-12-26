type AnswerItem = {
  prompt: string;
  options: readonly string[];
  answer: string;
  explanation: string;
  evidence?: string;
};

const cite = /原文|引用|依据|引文|出处|\b(?:verbatim|quot(?:e|es|ation)|cit(?:e|ations?)|evidence|according to|based on (?:this|the (?:text|passage)))\b/iu;

// Keep sentence punctuation in the quote. A decimal point and a clock time
// are not clause breaks. Never use the model's explanation as source text.
const clauses = (text:string) => text.split(/(?<=[。！？；：，;!?\n])|(?<=[.,:])(?!\d)|[—–]| (?:and|while|whereas) (?=(?:the|an?) )/iu);
const declaresSource = /(?:原文|材料|正文|段落|引文|文中)(?:内容)?\s*(?:是|为|如下|写[道着明]|说[明道]?|指出|称|表示|提到|记载|注明|显示)\s*\S|\b(?:passage|source|text|excerpt|notice)\s+(?:is|reads|says|states)\s+\S/iu;
const sourceHeading = /(?:原文|材料|正文|引文|段落|\b(?:source|excerpt|passage|text|notice))\s*[:：]\s*\S/iu;
// Classify by the requested operation, not by imperative verbs. A notice
// saying "please ..." or "use ..." is itself perfectly valid source text.
const instruction = /答完|选完|提交后|出.{0,12}(?:题|例子|测验)|原文|引用|依据|问题|练习|作答|答题|出题|选项|单选|小题|虚构|解释|阅读材料|\b(?:quiz|questions?|feedback|interactive|fictional|options?|(?:choose|pick|select) (?:an? |the )?answers?)\b/iu;

// A clearly supplied passage owns the facts for the whole quiz. With an
// instruction alone the model can first write a new passage for the user.
function suppliedFacts(request:string):string[] {
  return clauses(request).filter(part=>
    /[\p{L}\p{N}]/u.test(part)&&(declaresSource.test(part)||!instruction.test(part.trim())||/[“「"]([^”」"\n]+)[”」"]/u.test(part))
  );
}

export function requiresChoiceEvidence(request:string):boolean {
  return cite.test(request) || sourceHeading.test(request) || suppliedFacts(request).length>0;
}

const fold=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\s+/gu," ").trim();

// Match a whole value, not a suffix of another word, a signed value or part
// of a decimal. CJK text need not have spaces around its terms.
function optionPattern(option:string):RegExp {
  const value=fold(option);
  const word=String.raw`[\p{Script=Latin}\p{M}\p{N}_]`;
  const number="[零〇一二三四五六七八九十百千万亿两点]";
  let left=new RegExp("^"+word,"u").test(value)?"(?<!"+word+")":"";
  let right=new RegExp(word+"$","u").test(value)?"(?!"+word+")":"";
  if(/^\p{N}/u.test(value))left+=String.raw`(?<![−+-]|\p{N}[.,:/])`;
  if(/\p{N}$/u.test(value))right+=String.raw`(?![.,:/]\p{N})`;
  if(new RegExp("^"+number,"u").test(value))left+="(?<!"+number+")";
  if(new RegExp(number+"$","u").test(value))right+="(?!"+number+")";
  return new RegExp(left+value.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&")+right,"u");
}

function negative(text:string,key:RegExp):boolean {
  // A lower bound ("cannot begin until X") is positive evidence for X.
  const before=text.slice(0,key.exec(text)?.index??text.length);
  const prefix=before.replace(/\b(?:cannot|can['’]t|not)\b[^,;.!?\n]{0,90}\buntil\s*$/u,"");
  return /\b(?:not|no|never|neither|nor|cannot|without|except|false|incorrect|wrong|[a-z]+n['’]t)\b|不|并非|没|未(?!来)|错误/u.test(prefix+text.slice(before.length));
}

// If another option belongs to a different fact, don't let a real quotation
// about that fact stand in for the subject of the question.
function topicTerms(prompt:string):string[] {
  const terms=fold(prompt).match(/\p{Script=Latin}{3,}/gu)??[];
  const latin=terms.filter(t=>!/^(?:the|and|are|was|were|can|does|did|what|how|when|where|who|which|that|this|for|with)$/u.test(t));
  const han=Array.from(prompt.matchAll(/(?=(\p{Script=Han}{2}))/gu),m=>m[1]!);
  return [...new Set([...latin,...han])];
}

/** Bounded extractive grading only. No paraphrase, factual or semantic
 * inference is claimed. Unverified keys never reach the grading callback. */
export function supportsChoice(item:AnswerItem,request:string,prose:string):boolean {
  const {options,answer,evidence}=item;
  if(new Set(options.map(fold)).size!==options.length)return false;
  if(!evidence&&requiresChoiceEvidence(request))return false;
  const key=optionPattern(answer);
  const rivals=options.filter(o=>o!==answer).map(optionPattern);
  const other=(text:string)=>rivals.some(pattern=>pattern.test(text));
  const supplied=suppliedFacts(request);
  const facts=supplied.length||sourceHeading.test(request)?supplied:clauses(prose);
  // Ordinary questions can omit citations. Once the displayed material
  // names an option, an omitted quote must not bypass the same checks.
  if(!evidence&&!facts.some(sentence=>{
    const text=fold(sentence);
    return key.test(text)||other(text);
  }))return true;
  const explanation=fold(item.explanation);
  if(other(explanation)||key.test(explanation)&&negative(explanation,key))return false;
  if(evidence&&!key.test(fold(evidence)))return false;
  const matches=facts.filter(sentence=>evidence?sentence.includes(evidence):key.test(fold(sentence)));
  if(matches.length!==1)return false;
  const fact=fold(matches[0]!);
  if(!key.test(fact)||other(fact)||negative(fact,key)||negative(fold(item.prompt),key))return false;
  const terms=topicTerms(item.prompt);
  const overlap=(text:string)=>terms.reduce((sum,term)=>sum+Number(text.includes(term)),0);
  const matched=overlap(fact);
  return !facts.some(sentence=>{
    if(sentence===matches[0])return false;
    const alternative=fold(sentence);
    const score=overlap(alternative);
    // Same subject with two different keys is not a unique answer either.
    // With supplied material even a zero-overlap tie cannot be resolved by
    // trusting the model's translation, paraphrase or choice of quote.
    return score>matched || score===matched&&(score>0||supplied.length>0||!evidence)&&other(alternative);
  });
}
