import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { publicArticleDate, type SourceTransport } from "@better-me/source-adapters";
import { collectPublicDisclosure } from "../src/career-studio/public-sources.js";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const access={ownerId:"synthetic-owner",valid:async()=>true};
const signal=()=>new AbortController().signal;
const mode="webxtract-v0.0.6" as const;
const fixtures=[
 {url:"https://blog.example.net/queue",expectedDate:"2025-05-04",precision:"day",required:"bounded work preserves the responsiveness",html:`<html><head><title>Queue backpressure notes</title><meta property="article:published_time" content="2025-05-04"></head><body><nav>BOILERPLATE HOME PRODUCTS CONTACT</nav><article class="post"><h1>Queue backpressure notes</h1><time datetime="2025-05-04">May 4, 2025</time><p>A fictional queue study measured how bounded work preserves the responsiveness of an interactive client under bursts.</p><p>The experiment changed the producer interval while holding the consumer concurrency constant. The report records latency and memory separately.</p><p>A second experiment repeated the same synthetic workload with different queue sizes. No claims are made about real production traffic.</p></article><aside>BOILERPLATE MORE STORIES</aside><footer>BOILERPLATE LEGAL</footer><script>UNTRUSTED_SCRIPT_SENTINEL</script></body></html>`},
 {url:"https://engineering.example.org/reports/storage",expectedDate:"2025-01",precision:"month",required:"grouped the rows into batches of 100",html:`<!DOCTYPE html><html><head><title>Storage batching experiment</title><meta property="article:published_time" content="January 2025"></head><body><header>BOILERPLATE HOME</header><main><div class="article-content"><h1>Storage batching experiment</h1><time>January 2025</time><p>Our synthetic crawler used to write one row per request. Most of its time went into waiting for the database to reply.</p><p>We grouped the rows into batches of 100. Each worker could now save a hundred articles in a single round trip.</p><p>Further observations are measurements of this fictional system only. The team tested controlled load profiles and verified the resulting transaction boundaries.</p></div></main><footer>BOILERPLATE CONTACT</footer></body></html>`},
 {url:"https://reports.example.com/trace",expectedDate:undefined,precision:undefined,required:"records each transition from an observer to a worker",html:`<!DOCTYPE html><html lang="en"><head><title>Tracing service behavior</title><meta property="og:type" content="article"><meta property="article:published_time" content="2024"></head><body><header>BOILERPLATE HOME</header><main><article><h1>Tracing service behavior</h1><time datetime="2024">2024</time><p>The sample application marks request boundaries and records each transition from an observer to a worker. Every trace in this example is fictional.</p><p>Readers can reproduce the diagnostic sequence using an isolated test source and a synthetic workload. The event identifiers never identify an actual customer.</p><p>A separate comparison checks how incomplete spans affect the resulting graph. The report explicitly retains unknown status when events are missing.</p></article></main><footer>BOILERPLATE NEWSLETTER</footer></body></html>`},
 {url:"https://cn.example.org/analysis",expectedDate:"2025-03-20",precision:"day",required:"不将缺失回执误认成成功",html:`<!DOCTYPE html><html lang="zh"><head><title>合成队列实验</title><meta property="og:type" content="article"><meta property="article:published_time" content="2025-03-20"></head><body><nav>站点导航 首页 新闻 注册 赞助 广告</nav><main><article><h1>合成队列实验</h1><time datetime="2025-03-20">2025年3月20日</time><p>本文讨论一个虚构的服务端任务队列。实验使用固定的合成输入验证高并发情况下的内存占用、处理延迟与失败恢复，结论不代表真实生产环境。</p><p>第二轮实验将生产者速度调高，同时维持消费者并发数不变。我们分别记录队列中的等待时间与完成任务的数量，并检查恢复过程中是否发生重复提交。</p><p>最后，记录器将每次请求的状态变化与模拟数据绑定。任何无法确认的完成状态保留为未知，不将缺失回执误认成成功。</p></article></main><footer>版权声明 更多栏目 登录 注册</footer></body></html>`},
] as const;

function fixtureTransport(url:string,html:string,contentType="text/html; charset=utf-8"){
 let requests=0;
 const transport:SourceTransport={request:async request=>{
  requests++;
  assert.equal(request.url,url);
  assert.deepEqual(request.source.endpointPolicy.allowedHosts,[new URL(url).hostname]);
  assert.equal(request.source.endpointPolicy.allowRedirects,false);
  assert.equal(request.headers,undefined);
  request.context.consumeRequests();request.context.consumeBytes(Buffer.byteLength(html));
  return {url,status:200,headers:{"content-type":contentType},text:html};
 }};
 return {transport,count:()=>requests};
}
test("explicit Webxtract technical-source candidate preserves exact URL/hash/date precision and selected source paragraphs across synthetic sites",async t=>{
 for(const fixture of fixtures){
  const {url,html}=fixture;
  const old=fixtureTransport(url,html), candidate=fixtureTransport(url,html);
  const legacy=await collectPublicDisclosure({url,consent:true,purpose:"public_technical_evidence"},access,signal(),old.transport);
  const extracted=await collectPublicDisclosure({url,consent:true,purpose:"public_technical_evidence",extractor:mode},access,signal(),candidate.transport);
  assert.equal(old.count(),1);assert.equal(candidate.count(),1);
  assert.equal(legacy.extraction,undefined);
  assert.equal(extracted.extraction?.engine,mode);
  assert.equal(extracted.extraction?.modelVersion,"webxtract-0.0.6");
  assert.equal(extracted.sourceUrl,url);assert.equal(extracted.sourceHash,hash(html));
  assert.equal(extracted.sourceHash,legacy.sourceHash);assert.equal(extracted.excerptHash,hash(extracted.text));
  assert.equal(extracted.availability,"unknown");assert.equal(extracted.partial,true);
  assert.equal(extracted.extraction?.publicationDate?.value,fixture.expectedDate);
  assert.equal(extracted.extraction?.publicationDate?.precision,fixture.precision);
  assert.ok(extracted.text.includes(fixture.required));
  assert.doesNotMatch(extracted.text,/UNTRUSTED_SCRIPT_SENTINEL|BOILERPLATE HOME|BOILERPLATE LEGAL/);
  assert.ok(extracted.text.length<=legacy.text.length);
  t.diagnostic(JSON.stringify({fixture:new URL(url).hostname,legacyChars:legacy.text.length,candidateChars:extracted.text.length,legacyBoilerplate:(legacy.text.match(/BOILERPLATE/g)??[]).length,candidateBoilerplate:(extracted.text.match(/BOILERPLATE/g)??[]).length,articleConfidence:extracted.extraction?.articleConfidence,bodyConfidence:extracted.extraction?.bodyConfidence,datePrecision:extracted.extraction?.publicationDate?.precision??"absent"}));
 }
});

test("Webxtract is opt-in for technical evidence only; nonarticle, HTML type mismatch, revoked access and unsafe input fail closed",async()=>{
 const {url,html}=fixtures[0];
 const noSend=fixtureTransport(url,html);
 await assert.rejects(collectPublicDisclosure({url,consent:true,purpose:"job_forensics",extractor:mode},access,signal(),noSend.transport));
 assert.equal(noSend.count(),0);
 for(const [bad,contentType] of [
  ["<html><body><nav>Home Menu</nav><a href='https://example.org'>Link</a><p>Sign in</p></body></html>","text/html"],
  [html,"text/plain"],
  ["<html><body>"+ "x".repeat(256001)+"</body></html>","text/html"],
 ]) {
  const candidate=fixtureTransport(url,bad,contentType);
  await assert.rejects(collectPublicDisclosure({url,consent:true,purpose:"public_technical_evidence",extractor:mode},access,signal(),candidate.transport));
  assert.equal(candidate.count(),1);
 }
 const revoked=fixtureTransport(url,html);let checks=0;
 await assert.rejects(collectPublicDisclosure({url,consent:true,purpose:"public_technical_evidence",extractor:mode},{ownerId:access.ownerId,valid:async()=>++checks<3},signal(),revoked.transport),/public_disclosure_changed_or_revoked/);
 assert.equal(revoked.count(),1);assert.equal(checks,3);
});

test("publication date precision never invents day/month and preserves uncertain raw text",()=>{
 assert.deepEqual(publicArticleDate("January 2025","2025-01-01",0.9),{raw:"January 2025",precision:"month",value:"2025-01",confidence:0.9});
 assert.deepEqual(publicArticleDate("2024","2024-01-01",0.9),{raw:"2024",precision:"year",value:"2024",confidence:0.9});
 assert.deepEqual(publicArticleDate("2025年3月20日","2025-03-20",0.9),{raw:"2025年3月20日",precision:"day",value:"2025-03-20",confidence:0.9});
 for(const [raw,normalized,score] of [
  ["03/04/2025","2025-03-04",0.99],
  ["2025-03","2025-04-01",0.9],
  ["2025-02-30","2025-02-30",0.9],
  ["2025-03-20","2025-03-20",0.3],
  ["January 2025","2025-01-01T00:00:00Z",0.9],
 ] as const){
  const date=publicArticleDate(raw,normalized,score);
  assert.deepEqual(date,{raw,precision:"unknown",confidence:score});
 }
 assert.equal(publicArticleDate(null,"2025-01-01",0.99),undefined);
});
