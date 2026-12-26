/** Optional, text-only candidate for already-authorized HTML. This module does
 * not request URLs, fetch subresources, execute page scripts, or assert facts.
 * The caller retains all transport, access, storage and evidence checks. */
export const PUBLIC_ARTICLE_EXTRACTOR = "webxtract-v0.0.6" as const;
export const PUBLIC_ARTICLE_MAX_HTML_BYTES = 256_000;
// Conservative *uncalibrated* admission policy, not accuracy/confidence guarantees.
const MIN_ARTICLE_SCORE = 0.8;
const MIN_BODY_SCORE = 0.65;
const MIN_METADATA_SCORE = 0.7;
const MIN_BODY_CHARACTERS = 160;

const isScore = (value:unknown):value is number =>
  typeof value==="number" && Number.isFinite(value) && value>=0 && value<=1;
type DatePrecision = "day" | "month" | "year" | "unknown";
export type PublicArticleDate = {raw:string;precision:DatePrecision;value?:string;confidence:number};
export type PublicArticleExtraction = {
  engine:typeof PUBLIC_ARTICLE_EXTRACTOR;
  modelVersion:"webxtract-0.0.6";
  articleConfidence:number;
  bodyConfidence:number;
  title?:string;
  titleConfidence:number;
  publicationDate?:PublicArticleDate;
};
export class PublicArticleExtractionError extends Error {
  constructor(readonly code:"public_article_input_limit"|"public_article_low_confidence"|"public_article_extraction_failed"){
    super(code);
  }
}

const monthNames=["january","february","march","april","may","june","july","august","september","october","november","december"];
const monthNumber=(name:string)=>String(monthNames.indexOf(name.toLowerCase())+1).padStart(2,"0");
const two=(part:string)=>part.padStart(2,"0");

/** Preserve the original text and report only precision and normalized values
 * explicitly supported by it. In particular the vendor may normalize
 * "January 2025" to "2025-01-01"; the day is not a disclosed fact. */
export function publicArticleDate(raw:unknown, normalized:unknown, confidence:unknown):PublicArticleDate|undefined {
  if(typeof raw!=="string"||!raw.trim()||raw.length>200||!isScore(confidence))return undefined;
  const unresolved:PublicArticleDate={raw,precision:"unknown",confidence};
  if(confidence<MIN_METADATA_SCORE||typeof normalized!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(normalized))return unresolved;
  const calendar=new Date(normalized+"T00:00:00.000Z");
  if(!Number.isFinite(calendar.valueOf())||calendar.toISOString().slice(0,10)!==normalized)return unresolved;
  const text=raw.trim();
  const isoDay=/^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(text);
  if(isoDay&&isoDay.slice(1,4).join("-")===normalized)return {...unresolved,precision:"day",value:normalized};
  const isoMonth=/^(\d{4})-(\d{2})$/.exec(text);
  if(isoMonth&&isoMonth.slice(1,3).join("-")===normalized.slice(0,7))return {...unresolved,precision:"month",value:normalized.slice(0,7)};
  const zh=/^(\d{4})年\s*(\d{1,2})月(?:\s*(\d{1,2})日)?$/.exec(text);
  if(zh){
    const value=zh[1]+"-"+two(zh[2]!)+(zh[3]?"-"+two(zh[3]):"");
    if(normalized.slice(0,value.length)===value)return {...unresolved,precision:zh[3]?"day":"month",value};
  }
  const en=/^([a-z]+)\s+(?:(\d{1,2}),?\s+)?(\d{4})$/i.exec(text);
  if(en&&monthNames.includes(en[1]!.toLowerCase())){
    const value=en[3]+"-"+monthNumber(en[1]!)+(en[2]?"-"+two(en[2]):"");
    if(normalized.slice(0,value.length)===value)return {...unresolved,precision:en[2]?"day":"month",value};
  }
  if(/^\d{4}$/.test(text)&&normalized.slice(0,4)===text)return {...unresolved,precision:"year",value:text};
  return unresolved;
}

export async function extractPublicArticleCandidate(html:string,sourceUrl:string,signal:AbortSignal):Promise<{text:string;extraction:PublicArticleExtraction}> {
  signal.throwIfAborted();
  if(!html.trim()||Buffer.byteLength(html,"utf8")>PUBLIC_ARTICLE_MAX_HTML_BYTES)
    throw new PublicArticleExtractionError("public_article_input_limit");
  // Lazy import: default JD/legacy HTML extraction does not load the model.
  let result:Awaited<ReturnType<typeof import("webxtract").extract>>;
  try {
    const {extract}=await import("webxtract");
    signal.throwIfAborted();
    result=await extract(html,{url:sourceUrl,formats:["text"] as const});
  }catch{
    signal.throwIfAborted();
    throw new PublicArticleExtractionError("public_article_extraction_failed");
  }
  signal.throwIfAborted();
  const text=typeof result.bodyText==="string"?result.bodyText.trim():undefined;
  if(result.modelVersion!=="webxtract-0.0.6"||result.isArticle!==true||
    !isScore(result.isArticleConfidence)||result.isArticleConfidence<MIN_ARTICLE_SCORE||
    !isScore(result.bodyConfidence)||result.bodyConfidence<MIN_BODY_SCORE||
    typeof text!=="string"||text.length<MIN_BODY_CHARACTERS||Buffer.byteLength(text,"utf8")>PUBLIC_ARTICLE_MAX_HTML_BYTES)
    throw new PublicArticleExtractionError("public_article_low_confidence");
  const titleConfidence=isScore(result.titleConfidence)?result.titleConfidence:0;
  // Do not disclose a normalized date when the vendor cannot identify an
  // exact raw substring in this selected document. Encoding mismatches
  // conservatively omit the metadata rather than invent a date.
  const publicationDate=typeof result.publishedAtRaw==="string"&&html.includes(result.publishedAtRaw)
    ?publicArticleDate(result.publishedAtRaw,result.publishedAt,result.publishedAtConfidence):undefined;
  return {text,extraction:{engine:PUBLIC_ARTICLE_EXTRACTOR,modelVersion:result.modelVersion,articleConfidence:result.isArticleConfidence,
    bodyConfidence:result.bodyConfidence,titleConfidence,
    ...(titleConfidence>=MIN_METADATA_SCORE&&typeof result.title==="string"&&result.title.trim()&&result.title.length<=240?{title:result.title.trim()}:{}),
    ...(publicationDate?{publicationDate}:{})}};
}
