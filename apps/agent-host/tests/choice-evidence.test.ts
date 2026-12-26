import assert from "node:assert/strict";
import test from "node:test";
import {isVerifiedChoiceSurface,requiresChoiceEvidence} from "../src/kernel/response-controls.js";
import {hasUnverifiedPlainReplyAuthorityClaim as unsafe} from "../src/kernel/model-protocol.js";
import {parseSourceFreeMarkdownReply} from "../src/kernel/markdown-reply-wire.js";

const request="基于这段材料，请出一道可作答的题，提交后显示原文依据。";
const notice="The ferry leaves at noon. The bus leaves at midnight.";
const question={
  prompt:"When does the ferry leave?", options:["midnight","noon"], answer:"noon",
  evidence:"leaves at noon", explanation:"The ferry departs at noon.",
};

function deliver(input:object,material=notice,prose=material,instruction=request){
  const raw=prose+"\n\n```bm-form\n"+JSON.stringify({items:[input]})+"\n```";
  return parseSourceFreeMarkdownReply(raw,{kind:"choice",request:instruction+"\n"+material}).content;
}

test("reported statements retain their source even when a generated passage offers a different answer",()=>{
  for(const lead of ["原文记载", "原文称", "原文写明", "原文表示", "原文提到"]){
    const fact=lead+"渡轮在中午离港。";
    const item={prompt:"渡轮什么时候离港？",options:["中午","午夜"],answer:"中午",evidence:fact,explanation:"中午离港。"};
    const rewritten=lead+"渡轮在午夜离港。";
    assert.match(deliver(item,fact,""),/bm-ui/);
    assert.throws(()=>deliver({...item,answer:"午夜",evidence:rewritten,explanation:"午夜离港。"},fact,rewritten),/invalid_plain_chat_reply/);
  }
});

test("a real quote cannot authorize the opposite key, the other event or contradictory feedback",()=>{
  for(const change of [
    {answer:"midnight",explanation:"The ferry leaves at midnight."},
    {answer:"midnight",evidence:"The bus leaves at midnight",explanation:"It is midnight."},
    {explanation:"The ferry leaves at midnight."},
    {explanation:"The ferry does not leave at noon."},
    {options:["NOON","noon"]},
  ]){
    assert.throws(()=>deliver({...question,...change}),/invalid_plain_chat_reply/,JSON.stringify(change));
  }
  assert.throws(()=>deliver(question,"The ferry leaves at noon. The ferry leaves at midnight."),/invalid_plain_chat_reply/);
  assert.match(deliver(question),/```bm-ui/);
});

test("model-written material cannot replace a supplied source or grade a material-based task without a quote",()=>{
  const invented={...question,answer:"midnight",evidence:"The ferry leaves at midnight",explanation:"It leaves at midnight."};
  assert.throws(()=>deliver(invented,notice,"The ferry leaves at midnight."),/invalid_plain_chat_reply/);
  assert.throws(()=>deliver({...question,evidence:undefined},notice,notice,"Make an interactive quiz."),/invalid_plain_chat_reply/);
  assert.match(deliver(question,"",notice,"Write a fictional timetable. Make an interactive quiz and cite evidence."),/```bm-ui/);
  assert.match(deliver({...question,evidence:undefined},"","","Make an interactive quiz."),/```bm-ui/);
});

test("boundaries include the source around the quote, even for signed numbers and Chinese quantities",()=>{
  for(const [material,answer,evidence] of [
    ["The fare is 120 coins.","20","20 coins"],
    ["The fare is 20.50 coins.","20","fare is 20"],
    ["The balance is -20 coins.","20","20 coins"],
    ["Room: Cartography.","art","art"],
    ["温度为三十五度。","五度","五度"],
    ["仓库没有绿色箱子。","绿色","绿色箱子"],
    ["The parcel did not arrive at noon.","noon","arrive at noon"],
    ["The parcel arrives in May or June.","May","arrives in May"],
  ] as const){
    const options=[answer,answer==="May"?"June":"other"];
    assert.throws(()=>deliver({prompt:"Which value?",options,answer,evidence,explanation:"See the notice."},material),/invalid_plain_chat_reply/,material);
  }
});

test("case variants, decimal quantities, Chinese answers and lower time bounds remain answerable",()=>{
  for(const [material,answer,evidence] of [
    ["The selected mode is BLUE.","blue","mode is BLUE"],
    ["Service starts at 2.50 credits.","2.50","starts at 2.50 credits"],
    ["快递在周二送达。","周二","周二送达"],
    ["The doors cannot open until sunset.","sunset","cannot open until sunset"],
  ] as const){
    const item={prompt:"Which value?",options:[answer,"other"],answer,evidence,explanation:"See the text."};
    assert.match(deliver(item,material),/```bm-ui/);
  }
});

test("the published quiz must equal the verified host renderer including its grading logic",()=>{
  const material=request+"\n"+notice;
  const content=deliver(question);
  assert.equal(requiresChoiceEvidence(material),true);
  assert.equal(requiresChoiceEvidence("Make a short quiz. Let me choose an answer and show feedback after I submit."),false);
  assert.equal(isVerifiedChoiceSurface(content,material,unsafe),true);
  for(const altered of [
    content.replace('answers[i]===q.answer','answers[i]!==q.answer'),
    content.replace('"answer":"noon"','"answer":"midnight"'),
    content.replace(question.explanation,"I accessed your private files."),
    content+"\n```bm-html\n<p>another form</p>\n```",
    "Please select a value.\n```bm-ui\nreturn <Text text='Correct'/>;\n```",
  ])assert.equal(isVerifiedChoiceSurface(altered,material,unsafe),false);
});

test("do not promote instructions, a cropped denial or a fact about another subject to source evidence",()=>{
  const item={prompt:"What did the ferry carry?",options:["medicine","trees"],answer:"medicine",explanation:"It carried medicine.",evidence:"medicine"};
  for(const source of [
    "Use medicine as an example option. Make an interactive quiz.",
    "The ferry carried supplies. The bus carried medicine. Make an interactive quiz.",
    "The ferry carried rice and the bus carried medicine. Give me a quiz.",
  ])assert.throws(()=>deliver(item,source,"",""),/invalid_plain_chat_reply/,source);

  assert.throws(()=>deliver(item,"The ferry carried trees — create an interactive quiz.","The ferry carried medicine.",""),/invalid_plain_chat_reply/);
  const denial={prompt:"轮渡运送了什么？",options:["矿石","花卉"],answer:"矿石",explanation:"请参考原文。",evidence:"运送矿石"};
  assert.throws(()=>deliver(denial,"轮渡不运送矿石。"),/invalid_plain_chat_reply/);
  assert.match(deliver(denial,"轮渡运送矿石。"),/```bm-ui/);
});

test("an inline source declaration binds the quiz even when the model rewrites the whole passage",()=>{
  const source="原文为 The ferry leaves at noon. 请出一道单选题，附原文依据。";
  const rewritten="The ferry leaves at midnight.";
  const wrong={...question,answer:"midnight",evidence:rewritten,explanation:rewritten};
  assert.throws(()=>deliver(wrong,source,rewritten,""),/invalid_plain_chat_reply/);
  assert.match(deliver(question,source,"",""),/```bm-ui/);
});

test("when alternatives belong to different events a tie or an unsupported translation cannot select one",()=>{
  const source="轮渡中午出发。巴士半夜出发。请根据材料出一道可以作答的小题，附上原文依据。";
  const item={prompt:"巴士几点出发？",options:["中午","半夜"],answer:"半夜",evidence:"巴士半夜出发。",explanation:"出发时间是半夜。"};
  assert.match(deliver(item,source,"",""),/```bm-ui/);
  for(const prompt of ["轮船几点出发？","When does the ferry depart?","几点？"]){
    assert.throws(()=>deliver({...item,prompt},source,"",""),/invalid_plain_chat_reply/,prompt);
  }
});

test("instructions within supplied material remain facts regardless of the imperative verb",()=>{
  for(const source of ["原文：Please arrive at noon.", "Source: Arrive at noon.", "Use the entrance at noon.", "Please arrive at noon."]){
    const req=source+" 请出一道可以作答的单选题，附上原文依据。";
    const verb=source.includes("entrance")?"the entrance":source.includes("Arrive")?"Arrive":"arrive";
    const item={...question,prompt:"When should I arrive?",evidence:verb+" at noon",explanation:"At noon."};
    const wrong={...item,answer:"midnight",evidence:verb+" at midnight",explanation:"At midnight."};
    assert.throws(()=>deliver(wrong,req,source.replace("noon","midnight"),""),/invalid_plain_chat_reply/,source);
    assert.match(deliver(item,req,"",""),/```bm-ui/);
  }
});

test("a clipped affirmative-looking quote does not erase a Chinese negative particle",()=>{
  const item={prompt:"列车何时发车？",options:["周四","周五"],answer:"周五",evidence:"周五发车",explanation:"发车时间为周五。"};
  for(const prefix of ["未于","没在","并非"]){
    assert.throws(()=>deliver(item,"列车"+prefix+"周五发车。请出一道单选题，附原文依据。","",""),/invalid_plain_chat_reply/);
  }
  assert.match(deliver(item,"列车于周五发车。请出一道单选题，附原文依据。","",""),/```bm-ui/);
});

test("omitting the quote cannot bypass the material in a generated exercise",()=>{
  const request="Make an interactive quiz.";
  const item={...question,evidence:undefined};
  const wrong={...item,answer:"midnight",explanation:"It departs at midnight."};
  assert.throws(()=>deliver(wrong,"","The ferry leaves at noon.",request),/invalid_plain_chat_reply/);
  assert.throws(()=>deliver(wrong,"",notice,request),/invalid_plain_chat_reply/);
  assert.match(deliver(item,"","The ferry leaves at noon.",request),/```bm-ui/);
  assert.match(deliver(item,"","Choose an option.",request),/```bm-ui/);
});
