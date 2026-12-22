import { z } from "zod";
import { AtlasDatasetSchema, CountryCodeSchema, EntityIdSchema, type AtlasDataset, type CanonicalJob, type Company, type JobLocation, type SourceListing } from "./schema.js";
import { DATASET_TABLES } from "./dataset-tables.js";
import { getFrozenTableDigest, isFrozenValidatedAtlasSnapshot, isFrozenValidatedTableArray, setFrozenTableDigest } from "./validated-snapshot.js";
import { deriveEntityId } from "./identity.js";
import { normalizeCompensation, salaryMetric, FxSnapshotSchema, type FxSnapshot } from "./compensation.js";
import { distanceToLocations, evaluateLocationDistance, hasOfficePoint, Wgs84CoordinateSchema } from "./geo.js";
import { classifyCompany, CompanyColorConfigSchema, createCompanyColorResolver, type CompanyColorConfig, type CompanyColorMatch } from "./colors.js";
import { normalizeGeographicName } from "./geocoding.js";
import { splitDisclosedLocationText } from "./disclosed-locations.js";
import { disclosedChinaScopeTerms, hasConflictingChinaPlaces } from "./china-harvest-scope.js";
import { MapReferencesResultSchema, type MapReferencesResult } from "./map-references.js";
import { buildCityReferenceBuckets, prepareCityMapReferences, type ResolvedCityMapReference } from "./query-map-references.js";
import { createJobQueryIndex, type JobQueryIndex, type QueryIndexContext } from "./query-index.js";
import { createKeywordLeadMatcher } from "./ai-job-relevance.js";
import { createPublicationPlanKey, latestListingPublication, matchPublicationAgeDays, publicationAgeDays, PublicationFilterSchema } from "./publication.js";
import { matchesWorkingConditions, WorkingConditionFilterSchema } from "./working-conditions.js";
import { matchCardSalary, SalaryBandSchema } from "./salary-bands.js";
import {
  EmploymentSignalFilterSchema, EnglishSignalSchema, RemoteEligibleRegionGroupSchema, TeamRoleSignalSchema, WorkArrangementSignalSchema,
  extractForeignDecisionSignals, hasForeignDecisionSignals, matchesForeignSignalFilters, matchesRemoteEligibleRegionGroups,
  type ForeignDecisionSignals,
} from "./foreign-signals.js";

const ids = () => z.array(z.string().trim().min(1).max(240)).max(200).default([]);
const entityIds = () => z.array(EntityIdSchema).max(200).default([]);
const BoundsSchema = z.tuple([
  z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90),
  z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90),
]).refine((b) => b[1] <= b[3], "South must not exceed north");

export const JobQuerySchema = z.object({
  schemaVersion: z.literal(1).default(1),
  search: z.object({ text: z.string().trim().max(300), mode: z.enum(["fuzzy", "exact"]).default("fuzzy") }).strict().optional(),
  keywordLeadsOnly: z.boolean().optional(),
  publication: PublicationFilterSchema.optional(),
  salaryBand: SalaryBandSchema.optional(),
  market: z.enum(["domestic", "global", "overseas"]).default("global"),
  /** Country and region constraints must match the same office, including multi-office jobs. */
  workCountryCodes: z.array(CountryCodeSchema).max(300).default([]),
  workRegionIds: ids(), companyIds: entityIds(),
  /** Literal substring of original/structured place text after Unicode, whitespace and case normalization.
   * No typo correction, administrative hierarchy, translation or inferred coordinates. */
  workRegionText: z.string().trim().min(1).max(300).optional(),
  /** Explicit aliases supplied by a caller: OR within a group, AND across groups on the same office.
   * Literal field-by-field place-text matching; no inferred administrative hierarchy or coordinates. */
  workRegionGroups: z.array(z.array(z.string().trim().min(1).max(300)).min(1).max(500)).max(3).optional(),
  /** Allow exact disclosed place references for the current domestic harvest subset only. */
  disclosedChinaScope: z.boolean().optional(),
  /** Explicit canonical-job subset; an empty subset matches nothing. */
  jobIds: z.array(EntityIdSchema).max(100_000).optional(),
  /** Explicit office subset, applied to both matching and map locations. */
  locationIds: z.array(EntityIdSchema).max(100_000).optional(),
  /** Origin stays local. Only qualifying office IDs cross the query boundary. */
  commuteLocationIds: z.array(EntityIdSchema).max(200_000).optional(),
  controllerJurisdictions: z.array(z.union([z.string().regex(/^[A-Z]{2}$/), z.literal("unknown")])).max(300).default([]),
  ownershipKinds: z.array(z.enum(["state", "private", "dispersed", "joint", "unknown"])).max(5).default([]), sourceIds: entityIds(),
  employmentTypes: z.array(z.enum(["social", "campus", "internship", "unknown"])).max(4).default([]),
  workModes: z.array(z.enum(["on-site", "hybrid", "remote", "unknown"])).max(4).default([]),
  workingConditions: z.array(WorkingConditionFilterSchema).max(2).optional(),
  employmentSignals: z.array(EmploymentSignalFilterSchema).max(3).optional(),
  workArrangementSignals: z.array(WorkArrangementSignalSchema).max(3).optional(),
  englishSignals: z.array(EnglishSignalSchema).max(2).optional(),
  teamRoleSignals: z.array(TeamRoleSignalSchema).max(3).optional(),
  remoteEligibleRegionGroups: z.array(RemoteEligibleRegionGroupSchema).max(3).optional(),
  statuses: z.array(z.enum(["open", "closed", "unknown"])).min(1).max(3).default(["open", "unknown"]),
  includeUnknownLocations: z.boolean().default(true),
  salary: z.object({
    currency: z.literal("CNY").default("CNY"), basis: z.literal("gross-annual-fixed").default("gross-annual-fixed"),
    range: z.object({ min: z.number().finite().nonnegative().optional(), max: z.number().finite().nonnegative().optional() }).strict()
      .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max, "Invalid salary range").optional(),
    rangeMode: z.enum(["overlap", "minimum", "contained"]).default("overlap"),
    metric: z.enum(["min", "mid", "max"]).default("min"),
    includeEstimates: z.boolean().default(true), includeUnknown: z.boolean().default(true),
  }).strict().optional(),
  distance: z.object({
    anchorRef: z.string().min(1).max(200), maxKm: z.number().finite().nonnegative().max(40_100).optional(),
    allowCityEstimate: z.boolean().default(false), includeUnknown: z.boolean().default(false),
    requireExact: z.boolean().optional(),
  }).strict().optional(),
  viewport: z.object({ enabled: z.boolean(), bounds: BoundsSchema }).strict().optional(),
  sort: z.object({ field: z.enum(["relevance", "salary", "distance", "updated", "companies"]).default("relevance"), direction: z.enum(["asc", "desc"]).default("desc") }).strict().prefault({}),
  mapLevel: z.enum(["country", "region", "city", "location"]).default("city"),
  /** Request the host's offline city distribution projection; office/distance facts remain separate. */
  mapCityReferences: z.boolean().optional(),
  page: z.object({ cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(200).default(30) }).strict().prefault({}),
}).strict();
export type JobQuery = z.infer<typeof JobQuerySchema>;
export type JobQueryInput = z.input<typeof JobQuerySchema>;

export const QueryOptionsSchema = z.object({
  domesticCountryCodes: z.array(z.string().regex(/^[A-Z]{2}$/)).max(300).optional(),
  fx: FxSnapshotSchema.optional(),
  now: z.string().datetime({ offset: true }).optional(),
  includeKeywordLeadCount: z.boolean().optional(),
  colorConfig: CompanyColorConfigSchema.optional(),
  anchor: Wgs84CoordinateSchema.extend({ ref: z.string().min(1).max(200) }).optional(),
  aliases: z.record(z.string().min(1).max(100), z.array(z.string().min(1).max(100)).max(30))
    .refine((aliases) => Object.keys(aliases).length <= 1000, "Too many search aliases").optional(),
  mapReferences: MapReferencesResultSchema.optional(),
}).strict();

export class JobQueryError extends Error {
  constructor(public readonly code: "invalid-query" | "stale-cursor" | "anchor-required", message: string) { super(message); this.name = "JobQueryError"; }
}
export type QueryOptions = {
  domesticCountryCodes?: readonly string[];
  fx?: FxSnapshot;
  now?: string;
  includeKeywordLeadCount?: boolean;
  colorConfig?: CompanyColorConfig;
  /** Ref must be replaced whenever the private position changes. Coordinates never enter query results. */
  anchor?: { ref: string; latitude: number; longitude: number; coordinateSystem: "WGS84" };
  aliases?: Record<string, string[]>;
  /** Snapshot-bound city display references. They never supply office coordinates or distance. */
  mapReferences?: MapReferencesResult;
};

export type JobSearchItem = {
  job: CanonicalJob; company: Company; locations: JobLocation[];
  salary?: ReturnType<typeof normalizeCompensation>; salaryCny?: number;
  salaryCandidates: Array<ReturnType<typeof normalizeCompensation> & { locationIds?: string[] }>;
  salarySelection: "none" | "single" | "equivalent" | "ambiguous";
  salaryLocationScope: "bound" | "unscoped";
  distance?: ReturnType<typeof distanceToLocations>;
  color: CompanyColorMatch;
  relevance: number; matchedFields: string[];
  sources: Array<{ sourceId: string; label: string; url?: string; listingId: string }>;
  mapReferences?: ResolvedCityMapReference[];
  foreignSignals?: ForeignDecisionSignals;
};
export type MapDisplayGrade = "building" | "street" | "address" | "city";
export type MapBucket = {
  id: string; label: string; latitude: number; longitude: number;
  jobIds: string[]; locationIds: string[]; jobCount: number; pinCount: number;
  categories: Array<{ ruleId: string; label: string; color: string; jobCount: number }>;
  positionBasis?: "city-reference"; precision?: "city"; estimated?: true;
  /** How the plotted point may be described. A city centroid is never a confirmed office building. */
  displayGrade?: MapDisplayGrade;
  /** Present only when the user has explicitly reviewed this coordinate's meaning. */
  coordinateMeaning?: "building" | "entrance" | "site";
};
export type JobQueryResult = {
  queryId: string; snapshotVersion: number; asOf: string; normalizedQuery: JobQuery;
  totalJobs: number; companyCount: number; mappedJobs: number; unlocatedJobs: number; locationPinCount: number;
  unknownSalaryCount: number; unknownDistanceCount: number;
  keywordLeadCount?: number;
  items: JobSearchItem[]; nextCursor?: string; mapBuckets: MapBucket[];
  facets: { countries: Record<string, number>; controllerJurisdictions: Record<string, number>; ownership: Record<string, number>; sources: Record<string, number> };
  sourceCoverage: Array<{ sourceId: string; listings: number; lastObservedAt?: string; partial: boolean; failed: boolean; needsHuman: boolean }>;
  /** Disjoint workplace facts for the complete result set, even when the page is short. */
  officeCoverage?: { unmappedStreetJobs: number; distanceJobs: number };
  mapReferenceCoverage?: { cityReferenceJobs: number; cityReferencePinCount: number; mapVisibleJobs: number; mapPendingJobs: number;
    processedLocations: number; totalLocations: number; truncated: boolean };
};

const technicalAliases: Record<string, string> = { "dotnet": "dotnet", "csharp": "csharp", "cpp": "cpp", "js": "javascript", "ts": "typescript" };
const exactTechnicalTerms = new Set(["cpp", "csharp", "dotnet"]);
const HAN_RE = /\p{Script=Han}/u;
const HAN_FUZZY_TERM_RE = /^\p{Script=Han}{3,}$/u;
function isAsciiWordCode(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95;
}
const compareIds = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

export const DEFAULT_TECHNICAL_ALIASES: Record<string, string[]> = {
  csharp: [
    "csharp", "c#", ".net", "dotnet", "asp.net", "asp.net core", ".net core", "wpf", "winform", "winforms",
    "上位机", "工控上位机", "上位机开发", "上位机软件", "avalonia", "prism", "mvvm", "xaml", "unity", "unity3d"
  ],
  dotnet: [
    "csharp", "c#", ".net", "dotnet", "asp.net", "asp.net core", ".net core", "wpf", "winform", "winforms",
    "上位机", "工控上位机", "上位机开发", "上位机软件", "avalonia", "entity framework", "blazor"
  ],
  上位机: [
    "上位机", "csharp", "c#", ".net", "dotnet", "wpf", "winform", "winforms",
    "工控上位机", "上位机开发", "上位机软件", "工控软件", "自动化软件", "plc", "scada"
  ],
  wpf: [
    "wpf", "csharp", "c#", ".net", "dotnet", "上位机", "xaml", "mvvm", "prism", "avalonia"
  ],
  winform: [
    "winform", "winforms", "csharp", "c#", ".net", "dotnet", "上位机"
  ],
  winforms: [
    "winform", "winforms", "csharp", "c#", ".net", "dotnet", "上位机"
  ],
  java: [
    "java", "spring", "springboot", "spring boot", "springcloud", "spring cloud", "mybatis", "jvm", "后端开发", "微服务", "dubbo", "kafka"
  ],
  python: [
    "python", "django", "flask", "fastapi", "pytorch", "tensorflow", "数据分析", "爬虫", "ai算法", "大模型", "pandas"
  ],
  cpp: [
    "cpp", "c++", "qt", "嵌入式", "底层开发", "系统软件", "音视频", "音视频开发", "linux c++", "cmake"
  ],
  前端: [
    "前端", "前端开发", "web前端", "frontend", "front end", "vue", "vuejs", "vue.js", "react", "reactjs", "typescript", "javascript", "h5", "uniapp", "nextjs"
  ],
  前端开发: [
    "前端", "前端开发", "web前端", "frontend", "front end", "vue", "react", "typescript", "javascript"
  ],
  frontend: [
    "frontend", "front end", "前端", "前端开发", "web前端", "react", "vue", "typescript", "javascript", "nextjs"
  ],
  react: [
    "react", "reactjs", "next.js", "nextjs", "typescript", "javascript", "前端", "frontend"
  ],
  vue: [
    "vue", "vuejs", "vue.js", "vue3", "nuxt", "typescript", "javascript", "前端", "web前端"
  ],
  javascript: [
    "javascript", "typescript", "react", "vue", "nodejs", "node.js", "前端", "frontend"
  ],
  typescript: [
    "typescript", "javascript", "react", "vue", "nodejs", "node.js", "前端", "frontend", "fullstack"
  ],
  后端: [
    "后端", "后端开发", "服务端", "服务端开发", "backend", "back end", "微服务", "分布式", "java", "golang", "python", "dotnet", "nodejs"
  ],
  后端开发: [
    "后端", "后端开发", "服务端", "服务端开发", "backend", "微服务", "分布式", "java", "golang", "python", "dotnet"
  ],
  backend: [
    "backend", "back end", "后端", "后端开发", "服务端开发", "microservices", "distributed", "java", "golang", "python", "dotnet", "nodejs"
  ],
  全栈: [
    "全栈", "全栈开发", "全栈工程师", "fullstack", "full stack", "react", "nodejs", "typescript"
  ],
  fullstack: [
    "fullstack", "full stack", "全栈", "全栈开发", "全栈工程师", "react", "nodejs", "typescript"
  ],
  golang: [
    "golang", "go", "go语言", "go开发", "gin", "gorm", "云原生", "kubernetes"
  ],
  go: [
    "golang", "go", "go语言", "go开发", "gin", "gorm", "云原生"
  ],
  rust: [
    "rust", "cargo", "tokio", "系统编程", "底层开发"
  ],
  ai: [
    "ai", "人工智能", "大模型", "llm", "agent", "智能体", "aigc", "rag", "机器学习", "machine learning", "深度学习", "算法工程师", "pytorch"
  ],
  人工智能: [
    "人工智能", "ai", "大模型", "llm", "agent", "智能体", "机器学习", "深度学习", "算法工程师", "视觉算法", "nlp"
  ],
  大模型: [
    "大模型", "大语言模型", "llm", "agent", "智能体", "rag", "aigc", "prompt", "langchain", "transformer", "nlp", "算法工程师"
  ],
  llm: [
    "llm", "large language model", "大模型", "大语言模型", "agent", "智能体", "rag", "aigc", "generative ai", "nlp"
  ],
  agent: [
    "agent", "ai agent", "智能体", "大模型", "llm", "rag", "langchain", "multi agent", "workflow"
  ],
  智能体: [
    "智能体", "agent", "ai agent", "大模型", "llm", "rag", "aigc"
  ],
  算法: [
    "算法", "算法工程师", "机器学习", "深度学习", "大模型", "llm", "计算机视觉", "cv", "nlp", "推荐算法", "pytorch"
  ],
  产品经理: [
    "产品经理", "产品", "product manager", "pm", "ai产品经理", "b端产品", "商业化产品"
  ],
  测试: [
    "测试", "测试工程师", "测试开发", "软件测试", "qa", "自动化测试", "sdet", "quality assurance"
  ],
  运维: [
    "运维", "运维工程师", "devops", "sre", "云原生", "kubernetes", "k8s", "docker", "linux运维", "platform engineer"
  ],
  devops: [
    "devops", "sre", "运维", "运维工程师", "kubernetes", "k8s", "docker", "ci cd", "terraform", "cloud engineer"
  ],
  嵌入式: [
    "嵌入式", "嵌入式开发", "嵌入式软件", "embedded", "firmware", "单片机", "stm32", "rtos", "arm", "驱动开发", "mcu"
  ],
  机器人: [
    "机器人", "机器人算法", "具身智能", "robotics", "ros", "ros2", "slam", "运动控制", "机械臂", "自动驾驶"
  ],
  数据分析: [
    "数据分析", "数据分析师", "商业分析", "data analyst", "bi", "sql", "数据挖掘", "数据科学", "data scientist"
  ],
};
const TECHNICAL_ALIAS_WORD_RE = /(?<![\p{L}\p{N}_])(?:js|ts)(?![\p{L}\p{N}_])/gu;
function expandTechnicalAlias(word: string, offset: number, text: string): string {
  // Keep department suffixes (_AB-TS) and standards (ISO/TS 16949) literal.
  // A real skill elsewhere in the same posting still participates in matching.
  if (text[offset - 1] === "-" && /_[a-z0-9]{1,6}-$/.test(text.slice(Math.max(0, offset - 8), offset))) return word;
  if (word === "ts" && /^(?:\s*[-/]\s*|\s+)\d{4,6}\b/.test(text.slice(offset + 2, offset + 16))) return word;
  return technicalAliases[word]!;
}
export function normalizeSearchText(value: string): string {
  let text = value.normalize("NFKC").toLowerCase();
  // Most fields have no technical aliases. Avoid repeated full-string scans
  // and Unicode lookarounds unless the normalized spelling could match.
  if (text.includes(".net")) text = text.replace(/(?<![a-z0-9_])\.net(?=$|[^a-z_])|(?<=\basp)\.net(?=$|[^a-z_])|(?<=\bvb)\.net(?=$|[^a-z_])/g, " dotnet ");
  if (text.includes("c++")) text = text.replace(/(?<![a-z0-9_])c\+\+/g, " cpp ");
  if (text.includes("c#")) text = text.replace(/(?<![a-z0-9_])c#/g, " csharp ");
  if (text.includes("js") || text.includes("ts")) text = text.replace(TECHNICAL_ALIAS_WORD_RE, expandTechnicalAlias);
  return text.replace(/[^\p{L}\p{N}_]+/gu, " ").trim();
}

type CompiledCandidate = {
  term: string;
  asciiStart: boolean;
  asciiEnd: boolean;
  isExactTech: boolean;
  hanGrams?: string[];
  hanThreshold: number;
  canFuzzyWord: boolean;
  maxEdit: number;
};

function compileCandidate(term: string): CompiledCandidate {
  const asciiStart = term.length > 0 && isAsciiWordCode(term.charCodeAt(0));
  const asciiEnd = term.length > 0 && isAsciiWordCode(term.charCodeAt(term.length - 1));
  const isExactTech = exactTechnicalTerms.has(term);
  if (!isExactTech && HAN_FUZZY_TERM_RE.test(term)) {
    const gramSet = new Set<string>();
    for (let i = 0; i < term.length - 1; i++) gramSet.add(term.slice(i, i + 2));
    const hanGrams = [...gramSet];
    return {
      term, asciiStart, asciiEnd, isExactTech,
      hanGrams, hanThreshold: Math.max(2, Math.ceil(hanGrams.length * 0.65)),
      canFuzzyWord: false, maxEdit: 0,
    };
  }
  const canFuzzyWord = !isExactTech && term.length >= 4 && !HAN_RE.test(term);
  return {
    term, asciiStart, asciiEnd, isExactTech,
    hanThreshold: 0,
    canFuzzyWord,
    maxEdit: term.length >= 8 ? 2 : 1,
  };
}

/** Literal substring matching keeps symbol-bearing languages distinct from C and near spellings. */
function containsCompiledPhrase(haystack: string, term: string, asciiStart: boolean, asciiEnd: boolean): boolean {
  if (!term) return false;
  const termLen = term.length;
  const hayLen = haystack.length;
  let offset = haystack.indexOf(term);
  while (offset !== -1) {
    const end = offset + termLen;
    const prevOk = !asciiStart || offset === 0 || !isAsciiWordCode(haystack.charCodeAt(offset - 1));
    const nextOk = !asciiEnd || end === hayLen || !isAsciiWordCode(haystack.charCodeAt(end));
    if (prevOk && nextOk) {
      if (asciiStart && asciiEnd) return true;
      let firstStart = offset, firstEnd = offset, lastStart = end, lastEnd = end;
      while (firstStart > 0 && isAsciiWordCode(haystack.charCodeAt(firstStart - 1))) firstStart--;
      while (firstEnd < hayLen && isAsciiWordCode(haystack.charCodeAt(firstEnd))) firstEnd++;
      while (lastStart > 0 && isAsciiWordCode(haystack.charCodeAt(lastStart - 1))) lastStart--;
      while (lastEnd < hayLen && isAsciiWordCode(haystack.charCodeAt(lastEnd))) lastEnd++;
      const startsInsideTechnical = firstStart < offset && exactTechnicalTerms.has(haystack.slice(firstStart, firstEnd));
      const endsInsideTechnical = lastEnd > end && exactTechnicalTerms.has(haystack.slice(lastStart, lastEnd));
      if (!startsInsideTechnical && !endsInsideTechnical) return true;
    }
    offset = haystack.indexOf(term, offset + 1);
  }
  return false;
}

function containsNormalizedPhrase(haystack: string, term: string): boolean {
  if (!term) return false;
  return containsCompiledPhrase(haystack, term, isAsciiWordCode(term.charCodeAt(0)), isAsciiWordCode(term.charCodeAt(term.length - 1)));
}

/** Shared source-scope phrase check; no fuzzy rewrite of an upstream keyword or original record. */
export function includesSearchText(haystack: string, term: string): boolean {
  return containsNormalizedPhrase(normalizeSearchText(haystack), normalizeSearchText(term));
}

let editPrev = new Int32Array(64);
let editBeforePrev = new Int32Array(64);
let editCurr = new Int32Array(64);

/** Bounded edit distance over word candidates; short technical tokens retain exact meaning. */
function closeWord(a: string, b: string, skipHanCheck = false): boolean {
  const aLen = a.length;
  const bLen = b.length;
  const max = aLen >= 8 ? 2 : 1;
  if (aLen < 4 || Math.abs(aLen - bLen) > max) return false;
  if (!skipHanCheck && (HAN_RE.test(a) || HAN_RE.test(b))) return false;
  const needed = bLen + 1;
  if (editPrev.length < needed) {
    const cap = Math.max(needed, editPrev.length * 2);
    editPrev = new Int32Array(cap);
    editBeforePrev = new Int32Array(cap);
    editCurr = new Int32Array(cap);
  }
  let previous = editPrev;
  let beforePrevious = editBeforePrev;
  let current = editCurr;
  for (let j = 0; j <= bLen; j++) previous[j] = j;
  for (let i = 1; i <= aLen; i++) {
    const ai = a.charCodeAt(i - 1);
    const aiPrev = i > 1 ? a.charCodeAt(i - 2) : -1;
    current[0] = i;
    let rowMin = i;
    for (let j = 1; j <= bLen; j++) {
      const bj = b.charCodeAt(j - 1);
      const del = previous[j]! + 1;
      const ins = current[j - 1]! + 1;
      const sub = previous[j - 1]! + (ai === bj ? 0 : 1);
      let cost = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && aiPrev === bj) {
        const trans = beforePrevious[j - 2]! + 1;
        if (trans < cost) cost = trans;
      }
      current[j] = cost;
      if (cost < rowMin) rowMin = cost;
    }
    if (rowMin > max) return false;
    const tmp = beforePrevious;
    beforePrevious = previous;
    previous = current;
    current = tmp;
  }
  return previous[bLen]! <= max;
}

/** Shared matching quality for a normalized field and one normalized query term.
 * Callers split a query into AND terms; C#/C++/.NET retain exact token meaning. */
export function getSearchTermMatchQuality(haystack: string, term: string, fuzzy: boolean): number {
  return matchQuality(haystack, term, fuzzy);
}

function groupFuzzyWords(text: string): Map<number, string[]> {
  const groups = new Map<number, string[]>();
  const seen = new Set<string>();
  const parts = text.split(" ");
  for (let i = 0; i < parts.length; i++) {
    const word = parts[i]!;
    const len = word.length;
    if (len < 2 || exactTechnicalTerms.has(word) || seen.has(word) || HAN_RE.test(word)) continue;
    seen.add(word);
    const group = groups.get(len);
    if (group) group.push(word);
    else groups.set(len, [word]);
  }
  return groups;
}

type SearchTerm = {
  candidates: CompiledCandidate[];
  scores: Map<string, number>;
  fuzzyByLength: Map<number, string[]>;
  nearWords?: Map<string, boolean>;
  han: CompiledCandidate[];
};

function compileSearchTerm(terms: string[], indexed: boolean): SearchTerm {
  const candidates = terms.map(compileCandidate);
  const fuzzyByLength = new Map<number, string[]>();
  for (const candidate of candidates) {
    if (!candidate.canFuzzyWord) continue;
    const { term, maxEdit } = candidate;
    for (let len = term.length - maxEdit; len <= term.length + maxEdit; len++) {
      const bucket = fuzzyByLength.get(len);
      if (bucket) bucket.push(term);
      else fuzzyByLength.set(len, [term]);
    }
  }
  return { candidates, scores: new Map(), fuzzyByLength, nearWords: indexed ? new Map() : undefined,
    han: candidates.filter(candidate => candidate.hanGrams) };
}

function fuzzyQualityForCompiled(
  haystack: string,
  term: SearchTerm,
  getGroupedWords: () => Map<number, string[]>,
): number {
  // All aliases of one query term have the same fuzzy weight. Test each
  // eligible word once against the relevant aliases, even in long JDs.
  if (term.fuzzyByLength.size) {
    for (const [len, bucket] of getGroupedWords()) {
      const candidates = term.fuzzyByLength.get(len);
      if (!candidates) continue;
      for (const word of bucket) {
        let matched = term.nearWords?.get(word);
        if (matched === undefined) {
          matched = candidates.some(candidate => closeWord(candidate, word, true));
          if (term.nearWords && term.nearWords.size < 4096) term.nearWords.set(word, matched);
        }
        if (matched) return 0.6;
      }
    }
  }
  for (const candidate of term.han) {
    let hits = 0;
    for (const gram of candidate.hanGrams!) {
      if (haystack.includes(gram) && ++hits >= candidate.hanThreshold) return 0.55;
    }
  }
  return 0;
}

function matchQuality(
  haystack: string,
  term: string,
  fuzzy: boolean,
  words?: Map<string, boolean>,
  descriptionWords?: () => Map<number, string[]>,
): number {
  if (containsNormalizedPhrase(haystack, term)) return 1;
  if (!fuzzy || exactTechnicalTerms.has(term)) return 0;
  if (HAN_FUZZY_TERM_RE.test(term)) {
    const grams = new Set(Array.from({ length: term.length - 1 }, (_, i) => term.slice(i, i + 2)));
    const hits = [...grams].filter((gram) => haystack.includes(gram)).length;
    return hits >= Math.max(2, Math.ceil(grams.size * 0.65)) ? 0.55 : 0;
  }
  if (term.length < 4 || HAN_RE.test(term)) return 0;
  const max = term.length >= 8 ? 2 : 1;
  const matchesWord = (word: string) => {
    if (Math.abs(term.length - word.length) > max) return false;
    const cached = words?.get(word);
    if (cached !== undefined) return cached;
    const matches = closeWord(term, word);
    // Query-local and bounded: shared JD vocabulary need not run edit-distance
    // once per job, while arbitrary descriptions cannot grow an unbounded cache.
    if (words && words.size < 4096) words.set(word, matches);
    return matches;
  };
  if (descriptionWords) {
    // Reuse this description's tokens across aliases and AND terms. The edit
    // distance cannot match a token outside the same UTF-16 length window.
    const groups = descriptionWords();
    for (let length = term.length - max; length <= term.length + max; length++) {
      if (groups.get(length)?.some(matchesWord)) return 0.6;
    }
    return 0;
  }
  return haystack.split(" ").some(word => !exactTechnicalTerms.has(word) && matchesWord(word)) ? 0.6 : 0;
}

function lookupAliases(term: string, aliases?: Record<string, string[]>): string[] {
  if (!aliases) return [];
  if (Object.hasOwn(aliases, term)) return aliases[term]!;
  const normalized = normalizeSearchText(term);
  if (Object.hasOwn(aliases, normalized)) return aliases[normalized]!;
  return [];
}

function searchScore(job: CanonicalJob, company: Company, locations: JobLocation[], query: JobQuery, alternatives: SearchTerm[], index?: QueryIndexContext): { score: number; fields: string[] } | undefined {
  if (!query.search?.text) return { score: 0, fields: [] };
  const normalized = index?.fields(job, company, locations) ?? ([
    ["title", 5, job.title.value], ["company", 4, company.names.join(" ")],
    ["role", 3, [job.roleFamily?.value, job.seniority?.value].filter(Boolean).join(" ")],
    ["location", 2, locations.map((l) => [l.raw, l.countryCode, l.region, l.city].filter(Boolean).join(" ")).join(" ")],
    ["description", 1, job.description],
  ] as Array<[string, number, string]>).map(([field, weight, value]) => ({ field, weight, value: normalizeSearchText(value) }));
  if (!alternatives.length) return { score: 0, fields: [] };
  const fuzzy = query.search.mode === "fuzzy";
  let groupedDescription: Map<number, string[]> | undefined;
  const fieldWordGroups: Array<Map<number, string[]> | undefined> = new Array(normalized.length);
  const getFieldWords = (fieldIndex: number): Map<number, string[]> => {
    const field = normalized[fieldIndex]!;
    if (field.field === "description") {
      if (groupedDescription) return groupedDescription;
      const cached = index?.fuzzyDescriptionWords.get(job.id);
      if (cached) { groupedDescription = cached; return cached; }
      groupedDescription = groupFuzzyWords(field.value);
      index?.fuzzyDescriptionWords.set(job.id, groupedDescription);
      return groupedDescription;
    }
    let grouped = fieldWordGroups[fieldIndex];
    if (!grouped) {
      grouped = groupFuzzyWords(field.value);
      fieldWordGroups[fieldIndex] = grouped;
    }
    return grouped;
  };
  let score = 0;
  const matched = new Set<string>();
  for (let a = 0; a < alternatives.length; a++) {
    const { candidates, scores } = alternatives[a]!;
    let best = 0;
    for (let f = 0; f < normalized.length; f++) {
      const field = normalized[f]!;
      const value = field.value;
      if (!value) continue;
      // Quality depends only on this normalized value and the query term.
      // Bound reuse to short recurring strings (e.g. role titles and cities).
      let quality = value.length <= 96 ? scores.get(value) : undefined;
      if (quality === undefined) {
        quality = 0;
        // Pass 1: check all exact phrase candidates before any fuzzy tokenization or edit distance.
        for (let c = 0; c < candidates.length; c++) {
          const candidate = candidates[c]!;
          if (containsCompiledPhrase(value, candidate.term, candidate.asciiStart, candidate.asciiEnd)) {
            quality = 1;
            break;
          }
        }
        // Pass 2: fuzzy matching only when no exact alias matched this field.
        if (fuzzy && quality === 0) quality = fuzzyQualityForCompiled(value, alternatives[a]!, () => getFieldWords(f));
        if (value.length <= 96 && scores.size < 256) scores.set(value, quality);
      }
      if (quality) { matched.add(field.field); const weighted = quality * field.weight; if (weighted > best) best = weighted; }
    }
    if (!best) return undefined;
    score += best;
  }
  return { score, fields: [...matched] };
}

function companyFacts(company: Company): { countries: string[]; ownership: string[] } {
  const facts = classifyCompany(company);
  return { countries: [...facts.jurisdictions, ...(!facts.jurisdictionComplete ? ["unknown"] : [])], ownership: [facts.ownership] };
}

const textEncoder = new TextEncoder();
const TABLE_HASH_CHUNK_SIZE = 256;

async function fingerprint(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(JSON.stringify(value)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashTableArray(rows: readonly unknown[], frozen: boolean): Promise<Uint8Array> {
  if (frozen) {
    const cached = getFrozenTableDigest(rows);
    if (cached) return cached;
  }
  let digest: Uint8Array;
  if (rows.length <= TABLE_HASH_CHUNK_SIZE) {
    digest = new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(JSON.stringify(rows))));
  } else {
    const chunkCount = Math.ceil(rows.length / TABLE_HASH_CHUNK_SIZE);
    const combined = new Uint8Array(4 + chunkCount * 32);
    new DataView(combined.buffer).setUint32(0, rows.length, false);
    for (let offset = 0, chunkIndex = 0; offset < rows.length; offset += TABLE_HASH_CHUNK_SIZE, chunkIndex++) {
      const chunk = rows.slice(offset, offset + TABLE_HASH_CHUNK_SIZE);
      const chunkDigest = await crypto.subtle.digest("SHA-256", textEncoder.encode(JSON.stringify(chunk)));
      combined.set(new Uint8Array(chunkDigest), 4 + chunkIndex * 32);
    }
    digest = new Uint8Array(await crypto.subtle.digest("SHA-256", combined));
  }
  if (frozen) setFrozenTableDigest(rows, digest);
  return digest;
}

async function fingerprintDataset(dataset: AtlasDataset): Promise<string> {
  const header = textEncoder.encode(JSON.stringify({ schemaVersion: dataset.schemaVersion, revision: dataset.revision }));
  const tableDigests = await Promise.all(
    DATASET_TABLES.map((table) => hashTableArray(dataset[table], isFrozenValidatedTableArray(dataset[table]))),
  );
  const combined = new Uint8Array(header.byteLength + DATASET_TABLES.length * 32);
  combined.set(header, 0);
  let offset = header.byteLength;
  for (const digest of tableDigests) {
    combined.set(digest, offset);
    offset += 32;
  }
  const finalDigest = await crypto.subtle.digest("SHA-256", combined);
  return [...new Uint8Array(finalDigest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function inBounds(location: Pick<JobLocation, "coordinates">, bounds: [number, number, number, number]): boolean {
  const c = location.coordinates;
  if (!c) return false;
  const [west, south, east, north] = bounds;
  return c.latitude >= south && c.latitude <= north && (west <= east ? c.longitude >= west && c.longitude <= east : c.longitude >= west || c.longitude <= east);
}
function increment(target: Record<string, number>, key: string): void {
  Object.defineProperty(target, key, { value: (Object.hasOwn(target, key) ? target[key]! : 0) + 1, enumerable: true, writable: true, configurable: true });
}
function regionMatch(location: JobLocation, ids: string[]): boolean {
  return !ids.length || ids.some((id) => [location.regionId, location.countryCode, location.region, location.city, location.district].includes(id));
}

function geographicFields(location: JobLocation) {
  const fields = [location.regionId, location.region, location.city, location.district];
  // Legacy multi-office strings remain display evidence, but cannot supply
  // any missing field for an exact location filter.
  if (!location.userResolution && splitDisclosedLocationText(location.raw).length === 1) fields.push(location.raw);
  return fields.filter((value): value is string => value !== undefined).map(normalizeGeographicName);
}

/** A legacy single-listing job has unambiguous ownership even without ownership arrays. */
function sourceContributions<T extends { id: string; evidence: readonly { observationId: string }[] }>(
  values: readonly T[], selectedListings: readonly SourceListing[], field: "locationIds" | "compensationIds", singleListing: boolean,
): T[] {
  const explicit = new Set(selectedListings.flatMap(listing => listing[field] ?? []));
  const legacy = selectedListings.filter(listing => listing[field] === undefined);
  if (singleListing && legacy.length) return [...values];
  const observationIds = new Set(legacy.flatMap(listing => listing.observationIds));
  return values.filter(value => explicit.has(value.id) || value.evidence.some(ref => observationIds.has(ref.observationId)));
}

function filterSalary(salary: JobSearchItem["salary"], query: JobQuery): boolean {
  if (!query.salary) return true;
  const interval = salary?.cnyAnnual;
  if (!interval || (!query.salary.includeEstimates && salary?.estimated)) return query.salary.includeUnknown;
  const range = query.salary.range;
  if (!range || (range.min === undefined && range.max === undefined)) return true;
  if (query.salary.rangeMode === "minimum") return interval.min === undefined ? query.salary.includeUnknown : (range.min === undefined || interval.min >= range.min) && (range.max === undefined || interval.min <= range.max);
  if (query.salary.rangeMode === "contained") {
    if ([interval.min, interval.max].some((endpoint) => endpoint !== undefined && ((range.min !== undefined && endpoint < range.min) || (range.max !== undefined && endpoint > range.max)))) return false;
    if ((range.min !== undefined && interval.min === undefined) || (range.max !== undefined && interval.max === undefined)) return query.salary.includeUnknown;
    return true;
  }
  // An unknown endpoint remains unknown. Known separation can still exclude the interval.
  if ((range.min !== undefined && interval.max !== undefined && interval.max < range.min) || (range.max !== undefined && interval.min !== undefined && interval.min > range.max)) return false;
  const inside = (value: number | undefined) => value !== undefined && (range.min === undefined || value >= range.min) && (range.max === undefined || value <= range.max);
  return inside(interval.min) || inside(interval.max) || (interval.min !== undefined && interval.max !== undefined) || query.salary.includeUnknown;
}

const displayGradeRank: Record<MapDisplayGrade, number> = { city: 0, address: 1, street: 2, building: 3 };

/** Confirmed office points and sourced address/street coordinates stay individual. Only city-level points may share a centroid. */
export function locationDisplayGrade(location: Pick<JobLocation, "coordinates" | "precision" | "officeResolution">): MapDisplayGrade {
  if (location.officeResolution && location.precision === "address" && location.coordinates) return "building";
  if (location.precision === "street" && location.coordinates) return "street";
  if ((location.precision === "address" || location.precision === "manual") && location.coordinates) return "address";
  return "city";
}

function buildMapBuckets(items: JobSearchItem[], level: JobQuery["mapLevel"]): MapBucket[] {
  type Accumulator = { label: string; grade: MapDisplayGrade; coordinateMeaning?: "building" | "entrance" | "site"; points: Array<{ latitude: number; longitude: number }>; jobs: Set<string>; locations: Set<string>; pins: Set<string>; categories: Map<string, { label: string; color: string; jobs: Set<string> }> };
  const buckets = new Map<string, Accumulator>();
  for (const item of items) for (const location of item.locations) {
    if (!location.coordinates) continue;
    const grade = locationDisplayGrade(location);
    // Real address/street coordinates must remain selectable at every map aggregation level.
    // Only city-level coordinates may be represented by a shared display centroid.
    const separate = grade !== "city" || level === "location";
    const parts = separate ? [grade, location.id] : level === "country" ? [location.countryCode ?? "unknown"] : level === "region" ? [location.countryCode, location.regionId ?? location.region ?? location.city ?? location.id] : [location.countryCode, location.regionId ?? location.region, location.city ?? location.id];
    const id = JSON.stringify(parts);
    let bucket = buckets.get(id);
    if (!bucket) {
      const area = (level === "country" ? location.countryCode : level === "region" ? location.region : location.city) ?? location.raw;
      const label = grade === "building" ? location.officeResolution?.formattedAddress ?? location.streetAddress ?? location.raw
        : grade === "street" ? location.streetAddress ?? location.raw
          : grade === "address" ? location.officeResolution?.formattedAddress ?? location.streetAddress ?? location.raw : area;
      bucket = { label, grade, points: [], jobs: new Set(), locations: new Set(), pins: new Set(), categories: new Map() };
      buckets.set(id, bucket);
    } else if (displayGradeRank[grade] < displayGradeRank[bucket.grade]) bucket.grade = grade;
    if (location.officeResolution) bucket.coordinateMeaning = location.officeResolution.coordinateMeaning;
    const pin = `${item.job.id}\0${location.id}`;
    if (!bucket.pins.has(pin)) bucket.points.push(location.coordinates);
    bucket.jobs.add(item.job.id); bucket.locations.add(location.id); bucket.pins.add(pin);
    let category = bucket.categories.get(item.color.ruleId);
    if (!category) { category = { label: item.color.label, color: item.color.color, jobs: new Set() }; bucket.categories.set(item.color.ruleId, category); }
    category.jobs.add(item.job.id);
  }
  return [...buckets.entries()].map(([id, bucket]) => {
    let x = 0, y = 0, z = 0;
    for (const p of bucket.points) { const lat = p.latitude * Math.PI / 180, lon = p.longitude * Math.PI / 180; x += Math.cos(lat) * Math.cos(lon); y += Math.cos(lat) * Math.sin(lon); z += Math.sin(lat); }
    // This is the centroid of observed job positions, never an invented office address.
    return { id, label: bucket.label, latitude: Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI, longitude: Math.atan2(y, x) * 180 / Math.PI,
      jobIds: [...bucket.jobs].sort(), locationIds: [...bucket.locations].sort(), jobCount: bucket.jobs.size, pinCount: bucket.pins.size, displayGrade: bucket.grade,
      ...(bucket.coordinateMeaning ? { coordinateMeaning: bucket.coordinateMeaning } : {}),
      categories: [...bucket.categories.entries()].map(([ruleId, c]) => ({ ruleId, label: c.label, color: c.color, jobCount: c.jobs.size })).sort((a, b) => compareIds(a.ruleId, b.ruleId)),
    };
  }).sort((a, b) => compareIds(a.id, b.id));
}

/** Reference query implementation shared by UI, transports and tools. No network or private storage. */
export async function queryJobs(inputDataset: AtlasDataset, input: JobQueryInput, inputOptions: QueryOptions = {}): Promise<JobQueryResult> {
  return executeJobQuery(inputDataset, input, inputOptions);
}

const validatedMapReferencesCache = new WeakMap<object, { parsed: MapReferencesResult; digest: Promise<string> }>();

// Publication cursors cross reader processes. Keep the existing query_<64 hex>
// wire shape: seven digits encode milliseconds since UTC midnight, and the
// other 57 bind the query and dataset fingerprint to that instant.
const publicationClockDigits = 7;
function publicationClock(cursor: string | undefined, now: number, day: number) {
  const elapsed = cursor ? Number.parseInt(cursor.slice("query_".length, "query_".length + publicationClockDigits), 16) : now - day;
  if (!Number.isSafeInteger(elapsed) || elapsed < 0 || day + elapsed > now) {
    throw new JobQueryError("stale-cursor", "查询或数据版本已变化，请从第一页重新查询。");
  }
  return { instant: new Date(day + elapsed).toISOString(), prefix: elapsed.toString(16).padStart(publicationClockDigits, "0") };
}

/** @internal Shared reference/index executor; indexed state is never accepted from a wire request. */
export async function executeJobQuery(inputDataset: AtlasDataset, input: JobQueryInput, inputOptions: QueryOptions = {}, index?: QueryIndexContext): Promise<JobQueryResult> {
  const parsed = JobQuerySchema.safeParse(input);
  if (!parsed.success) throw new JobQueryError("invalid-query", "岗位查询参数不受支持。");
  const query = parsed.data;
  let cachedMapRef: { parsed: MapReferencesResult; digest: Promise<string> } | undefined;
  let optionsToParse: QueryOptions = inputOptions;
  if (inputOptions.mapReferences && typeof inputOptions.mapReferences === "object") {
    cachedMapRef = validatedMapReferencesCache.get(inputOptions.mapReferences);
    if (!cachedMapRef) {
      const mrParsed = MapReferencesResultSchema.safeParse(inputOptions.mapReferences);
      if (!mrParsed.success) throw new JobQueryError("invalid-query", "查询上下文不受支持。");
      cachedMapRef = { parsed: mrParsed.data, digest: fingerprint(mrParsed.data) };
      validatedMapReferencesCache.set(inputOptions.mapReferences, cachedMapRef);
      validatedMapReferencesCache.set(mrParsed.data, cachedMapRef);
    }
    optionsToParse = { ...inputOptions, mapReferences: undefined };
  }
  const parsedOptions = QueryOptionsSchema.safeParse(optionsToParse);
  if (!parsedOptions.success) throw new JobQueryError("invalid-query", "查询上下文不受支持。");
  const options = cachedMapRef ? { ...parsedOptions.data, mapReferences: cachedMapRef.parsed } : parsedOptions.data;
  // Freeze derived values for the UTC calendar day so cursors survive separate requests.
  const now = options.now === undefined ? Date.now() : Date.parse(options.now);
  const asOf = `${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const clock = query.publication ? publicationClock(query.page.cursor, now, Date.parse(asOf)) : undefined;
  const publicationAsOf = clock?.instant;
  const dataset = index?.dataset ?? AtlasDatasetSchema.parse(inputDataset);
  if (query.mapCityReferences && !options.mapReferences) throw new JobQueryError("invalid-query", "城市分布参考尚未读取，请先取得当前索引的参考结果。");
  if ((query.distance || query.sort.field === "distance") && (!options.anchor || options.anchor.ref !== query.distance?.anchorRef)) throw new JobQueryError("anchor-required", "请先设置本次查询的本地距离参照点。");
  const { cursor, ...page } = query.page;
  const datasetFingerprint = index ? (index.fingerprint ??= fingerprintDataset(dataset)) : fingerprintDataset(dataset);
  const mapRefDigest = cachedMapRef ? await cachedMapRef.digest : undefined;
  const digest = await deriveEntityId("query", [await fingerprint({ ...query, page }), await datasetFingerprint, await fingerprint({ domestic: options.domesticCountryCodes ?? ["CN", "HK", "MO", "TW"], fx: options.fx, asOf, publicationAsOf, aliases: options.aliases, colors: options.colorConfig, ...(mapRefDigest ? { mapRefDigest } : {}) })]);
  const queryId = clock ? "query_" + clock.prefix + digest.slice("query_".length + publicationClockDigits) : digest;
  let offset = 0;
  if (cursor) {
    const match = /^(query_[a-f0-9]{64}):(\d+)$/.exec(cursor);
    if (!match || match[1] !== queryId || !Number.isSafeInteger(Number(match[2]))) throw new JobQueryError("stale-cursor", "查询或数据版本已变化，请从第一页重新查询。");
    offset = Number(match[2]);
  }
  const { page: ignoredPage, ...filters } = query;
  void ignoredPage;
  const { now: ignoredNow, mapReferences: ignoredMapRefs, ...lightComparisonOptions } = options;
  void ignoredNow; void ignoredMapRefs;
  const comparisonKey = mapRefDigest ? { ...lightComparisonOptions, mapRefDigest } : lightComparisonOptions;
  const publicationWindow = index && query.publication && publicationAsOf
    ? (index.publicationPlanKey ??= createPublicationPlanKey(dataset.observations))(query.publication, Date.parse(publicationAsOf))
    : undefined;
  const key = JSON.stringify([filters, comparisonKey, asOf, publicationWindow]);
  let plan = index?.plans.get(key);
  if (!plan) {
    const { sort: ignoredSort, mapLevel: ignoredLevel, ...matchingFilters } = filters;
    void ignoredSort; void ignoredLevel;
    const matchKey = JSON.stringify([matchingFilters, comparisonKey, asOf, publicationWindow]);
    let matches = index?.matches.get(matchKey);
    if (!matches) {
      matches = computeMatches(dataset, query, options, asOf, publicationAsOf, index);
      if (index) {
        index.matches.set(matchKey, matches);
        while (index.matches.size > 8) index.matches.delete(index.matches.keys().next().value!);
        void matches.catch(() => { if (index.matches.get(matchKey) === matches) index.matches.delete(matchKey); });
      }
    } else if (index) { index.matches.delete(matchKey); index.matches.set(matchKey, matches); }
    plan = matches.then(result => {
      const items = sortQueryItems(result.items, query, index);
      return { ...result, items, mapBuckets: [...buildMapBuckets(items, query.mapLevel), ...buildCityReferenceBuckets(items, query.mapLevel)] };
    });
    if (index) {
      index.plans.set(key, plan);
      while (index.plans.size > 8) index.plans.delete(index.plans.keys().next().value!);
      void plan.catch(() => { if (index.plans.get(key) === plan) index.plans.delete(key); });
    }
  } else if (index) { index.plans.delete(key); index.plans.set(key, plan); }
  const result = await plan;
  const pageItems = result.items.slice(offset, offset + query.page.limit).map((item) => {
    if (item.foreignSignals !== undefined) return item;
    const signals = index
      ? index.foreignSignals(item.job)
      : extractForeignDecisionSignals({ title: item.job.title.value, description: item.job.description });
    return hasForeignDecisionSignals(signals) ? { ...item, foreignSignals: signals } : item;
  });
  return { ...result, queryId, normalizedQuery: query,
    items: pageItems,
    ...(offset + query.page.limit < result.items.length ? { nextCursor: `${queryId}:${offset + query.page.limit}` } : {}),
  };
}

async function computeMatches(dataset: AtlasDataset, query: JobQuery, options: z.infer<typeof QueryOptionsSchema>, asOf: string, publicationAsOf: string | undefined, index?: QueryIndexContext): Promise<Omit<JobQueryResult, "queryId" | "normalizedQuery" | "nextCursor" | "mapBuckets">> {
  let cityReferences: Map<string, ResolvedCityMapReference> | undefined;
  if (options.mapReferences) {
    try { cityReferences = await prepareCityMapReferences(dataset, options.mapReferences); }
    catch { throw new JobQueryError("invalid-query", "城市分布参考与当前索引或地点不一致，请重新读取。"); }
  }
  const companies = index?.companies ?? new Map(dataset.companies.map((company) => [company.id, company]));
  const locations = index?.locations ?? new Map(dataset.locations.map((location) => [location.id, location]));
  const compensations = index?.compensations ?? new Map(dataset.compensations.map((compensation) => [compensation.id, compensation]));
  const listings = index?.listings ?? new Map(dataset.listings.map((listing) => [listing.id, listing]));
  const sources = index?.sources ?? new Map(dataset.sources.map((source) => [source.sourceId, source]));
  const publicationObservations = publicationAsOf ? new Map(dataset.observations.map(row => [row.id, row])) : undefined;
  const publicationTime = publicationAsOf ? Date.parse(publicationAsOf) : NaN;
  const withWordCache = Boolean(index);
  const countLeads = options.includeKeywordLeadCount && !!query.search?.text;
  const isLead = countLeads || query.keywordLeadsOnly ? createKeywordLeadMatcher(query.search?.text) : undefined;
  let keywordLeadCount = 0;
  const alternatives: SearchTerm[] = normalizeSearchText(query.search?.text ?? "").split(" ").filter(Boolean)
    .map(term => compileSearchTerm(
      [...new Set([term, ...lookupAliases(term, options.aliases).map(normalizeSearchText).filter(Boolean)])],
      withWordCache,
    ));
  const domestic = new Set(options.domesticCountryCodes ?? ["CN", "HK", "MO", "TW"]);
  const workRegionText = query.workRegionText === undefined ? undefined : normalizeGeographicName(query.workRegionText);
  const workRegionGroups = (query.workRegionGroups ?? []).map((group) => group.map(normalizeGeographicName));
  const hasLocationFilter = query.workCountryCodes.length > 0 || query.workRegionIds.length > 0 || workRegionText !== undefined || workRegionGroups.length > 0;
  const selectedJobIds = query.jobIds === undefined ? undefined : new Set(query.jobIds);
  const commuteIds = query.commuteLocationIds && new Set(query.commuteLocationIds);
  const selectedLocationIds = query.locationIds === undefined ? undefined : new Set(query.locationIds);
  const statusSet = new Set(query.statuses);
  const companyIdSet = query.companyIds.length ? new Set(query.companyIds) : undefined;
  const workModeSet = query.workModes.length ? new Set(query.workModes) : undefined;
  const employmentTypeSet = query.employmentTypes.length ? new Set(query.employmentTypes) : undefined;
  const controllerSet = query.controllerJurisdictions.length ? new Set<string>(query.controllerJurisdictions) : undefined;
  const ownershipSet = query.ownershipKinds.length ? new Set<string>(query.ownershipKinds) : undefined;
  const sourceIdSet = query.sourceIds.length ? new Set(query.sourceIds) : undefined;
  const workCountrySet = query.workCountryCodes.length ? new Set(query.workCountryCodes) : undefined;
  const useDisclosedScope = query.disclosedChinaScope && query.market === "domestic" && selectedJobIds !== undefined
    && (!workCountrySet || workCountrySet.has("CN"));
  const hasForeignSignalFilter = Boolean(
    query.employmentSignals?.length
    || query.workArrangementSignals?.length
    || query.englishSignals?.length
    || query.teamRoleSignals?.length,
  );
  const localSignals = hasForeignSignalFilter && !index ? new Map<string, ForeignDecisionSignals>() : undefined;
  const getForeignSignals = (job: CanonicalJob) => {
    if (index) return index.foreignSignals(job);
    let cached = localSignals?.get(job.id);
    if (!cached) {
      cached = extractForeignDecisionSignals({ title: job.title.value, description: job.description });
      localSignals?.set(job.id, cached);
    }
    return cached;
  };
  const resolveColor = createCompanyColorResolver(options.colorConfig);
  const companyColors = new Map<string, CompanyColorMatch>();
  const getCompanyColor = (company: Company) => {
    let color = companyColors.get(company.id);
    if (!color) { color = resolveColor(company); companyColors.set(company.id, color); }
    return color;
  };
  const getGeographicFields = (location: JobLocation) => {
    let fields = index?.geographicFields.get(location.id);
    if (!fields) {
      fields = geographicFields(location);
      index?.geographicFields.set(location.id, fields);
    }
    return fields;
  };
  const items: JobSearchItem[] = [];
  for (const job of index?.candidates(query) ?? dataset.jobs) {
    if (selectedJobIds && !selectedJobIds.has(job.id)) continue;
    if (!statusSet.has(job.status) || (companyIdSet && !companyIdSet.has(job.companyId)) || (workModeSet && !workModeSet.has(job.workMode)) || (employmentTypeSet && !employmentTypeSet.has(job.employmentType))) continue;
    const company = companies.get(job.companyId)!;
    const facts = index?.facts.get(company.id) ?? companyFacts(company);
    if ((controllerSet && !facts.countries.some((country) => controllerSet.has(country))) || (ownershipSet && !facts.ownership.some((kind) => ownershipSet.has(kind)))) continue;
    const jobListings = job.listingIds.map((id) => listings.get(id)!);
    const selectedListings = sourceIdSet ? jobListings.filter(listing => sourceIdSet.has(listing.sourceId)) : jobListings;
    if (sourceIdSet && !selectedListings.length) continue;
    const allJobLocations = job.locationIds.map((id) => locations.get(id)!);
    const jobLocations = sourceIdSet ? sourceContributions(allJobLocations, selectedListings, "locationIds", jobListings.length === 1) : allJobLocations;
    const needsGeoText = workRegionText !== undefined || workRegionGroups.length > 0;
    const needsCommute = commuteIds && job.workMode !== "remote"
      && !(allJobLocations.length && allJobLocations.every(l => l.kind === "remote-region"));
    let matchedLocations = jobLocations.filter((location) => {
      if (needsCommute && !commuteIds.has(location.id)) return false;
      const fields = needsGeoText ? getGeographicFields(location) : undefined;
      const contains = (term: string) => fields!.some(value => value.includes(term));
      if (useDisclosedScope && needsGeoText && !location.userResolution && !location.officeResolution
        && hasConflictingChinaPlaces(location.raw, location)) return false;
      const terms = useDisclosedScope ? disclosedChinaScopeTerms(location) : undefined;
      const scopeCountry = location.countryCode ?? (terms ? "CN" : undefined);
      return (!selectedLocationIds || selectedLocationIds.has(location.id))
        && (query.includeUnknownLocations || scopeCountry !== undefined)
        && (!workCountrySet || scopeCountry !== undefined && workCountrySet.has(scopeCountry))
        && regionMatch(location, query.workRegionIds) && (workRegionText === undefined || contains(workRegionText))
        && workRegionGroups.every(group => terms ? group.some(term => terms.includes(term)) : group.some(contains))
        && (!query.viewport?.enabled || inBounds({ coordinates: location.coordinates ?? (job.workMode === "remote" ? undefined : cityReferences?.get(location.id)?.coordinates) }, query.viewport.bounds))
        && (query.market === "global" || (scopeCountry ? domestic.has(scopeCountry) === (query.market === "domestic") : query.includeUnknownLocations));
    });
    if ((needsCommute || selectedLocationIds) && !matchedLocations.length) continue;
    const spatialFilter = !query.includeUnknownLocations || query.market !== "global" || hasLocationFilter || query.viewport?.enabled;
    if (spatialFilter && !matchedLocations.length && !(query.includeUnknownLocations && !jobLocations.length && !query.viewport?.enabled && !hasLocationFilter)) continue;
    if (query.remoteEligibleRegionGroups?.length && !matchesRemoteEligibleRegionGroups(job, matchedLocations, query.remoteEligibleRegionGroups)) continue;
    const anchor = options.anchor ? { latitude: options.anchor.latitude, longitude: options.anchor.longitude, coordinateSystem: options.anchor.coordinateSystem } : undefined;
    if (query.distance && anchor) {
      const distanceFilter = query.distance;
      matchedLocations = matchedLocations.filter((location) => {
        const value = job.workMode === "remote" ? undefined : evaluateLocationDistance(anchor, location, { allowCityEstimate: distanceFilter.allowCityEstimate }).distance;
        if (!value) return distanceFilter.includeUnknown && !distanceFilter.requireExact;
        return (!distanceFilter.requireExact || !value.estimated) && (distanceFilter.maxKm === undefined || value.km <= distanceFilter.maxKm);
      });
      if (!matchedLocations.length && (!distanceFilter.includeUnknown || distanceFilter.requireExact || jobLocations.length)) continue;
    }
    const relevance = searchScore(job, company, matchedLocations, query, alternatives, index);
    if (!relevance) continue;
    if (query.keywordLeadsOnly && !isLead?.(job)) continue;
    if (query.workingConditions?.length && !matchesWorkingConditions(job, query.workingConditions)) continue;
    if (hasForeignSignalFilter && !matchesForeignSignalFilters(getForeignSignals(job), query)) continue;
    const matchedLocationIds = new Set(matchedLocations.map((location) => location.id));
    const allSalaryRecords = job.compensationIds.map((id) => compensations.get(id)!);
    // For merged jobs, a listing-wide amount from an office outside this view
    // cannot become the salary of the selected office.
    const officeScope = (spatialFilter || selectedLocationIds || needsCommute || query.distance) && jobListings.length > 1 && matchedLocations.length;
    const salaryListings = officeScope
      ? selectedListings.filter(listing => sourceContributions(matchedLocations, [listing], "locationIds", false).length)
      : selectedListings;
    const selectedSalaryRecords = sourceIdSet || officeScope
      ? sourceContributions(allSalaryRecords, salaryListings, "compensationIds", jobListings.length === 1)
      : allSalaryRecords;
    const salaryRecords = selectedSalaryRecords.filter(compensation => !compensation.locationIds?.length || compensation.locationIds.some(id => matchedLocationIds.has(id)));
    const salaryCandidates = salaryRecords.map((compensation) => normalizeCompensation(compensation, { fx: options.fx, now: asOf, allowMonthlyEstimate: query.salary?.includeEstimates ?? true }));
    const metric = query.salary?.metric ?? "min";
    const comparable = salaryCandidates.filter((value) => value.cnyAnnual && (query.salary?.includeEstimates !== false || !value.estimated));
    const intervals = new Set(comparable.map((value) => `${value.cnyAnnual!.min ?? ""}:${value.cnyAnnual!.max ?? ""}`));
    const salarySelection = intervals.size > 1 ? "ambiguous" : comparable.length > 1 ? "equivalent" : comparable.length ? "single" : "none";
    const orderedSalaries = comparable.length <= 1 && salaryCandidates.length <= 1
      ? (comparable.length ? comparable : salaryCandidates)
      : [...(comparable.length ? comparable : salaryCandidates)].sort((a, b) => Number(a.estimated) - Number(b.estimated) || Number(b.verification === "verified") - Number(a.verification === "verified") || compareIds(a.compensationId, b.compensationId));
    const salary = salarySelection === "ambiguous" ? undefined : orderedSalaries[0];
    const salaryCny = salary ? salaryMetric(salary, metric) : undefined;
    if (!filterSalary(salary, query)) continue;
    const distance = anchor && query.distance && job.workMode !== "remote" ? distanceToLocations(anchor, matchedLocations, { allowCityEstimate: query.distance.allowCityEstimate }) : undefined;
    if (query.distance && ((!distance && !query.distance.includeUnknown) || (distance && query.distance.maxKm !== undefined && distance.km > query.distance.maxKm))) continue;
    const color = getCompanyColor(company);
    const mapReferences = job.workMode === "remote" ? [] : matchedLocations.flatMap(location => location.verification === "conflicting" || location.kind === "remote-region" ? [] : cityReferences?.get(location.id) ?? []);
    const item: JobSearchItem = { job, company, locations: matchedLocations, ...(salary ? { salary } : {}), ...(salaryCny !== undefined ? { salaryCny } : {}), ...(distance ? { distance } : {}), salaryCandidates, salarySelection, salaryLocationScope: salaryRecords.some((record) => !record.locationIds?.length) ? "unscoped" : "bound", color, relevance: relevance.score, matchedFields: relevance.fields,
      ...(mapReferences.length ? { mapReferences } : {}),
      sources: selectedListings.map((listing) => ({ sourceId: listing.sourceId, label: sources.get(listing.sourceId)!.name, ...(listing.canonicalUrl ? { url: listing.canonicalUrl } : {}), listingId: listing.id })),
    };
    if (query.salaryBand && !matchCardSalary(item, query.salaryBand)) continue;
    if (query.publication && publicationObservations) {
      let freshestAge: number | undefined;
      for (const source of item.sources) {
        const listing = listings.get(source.listingId);
        const disclosure = listing && latestListingPublication(listing, publicationObservations);
        if (!disclosure || disclosure.conflicting) continue;
        const age = publicationAgeDays(disclosure, publicationTime);
        if (age !== undefined && (freshestAge === undefined || age < freshestAge)) {
          freshestAge = age;
        }
      }
      if (freshestAge === undefined || !matchPublicationAgeDays(freshestAge, query.publication)) continue;
    }
    // Count after every scope, salary and publication filter, before paging.
    if (countLeads && (query.keywordLeadsOnly || isLead?.(job))) keywordLeadCount++;
    items.push(item);
  }
  const facets: JobQueryResult["facets"] = { countries: {}, controllerJurisdictions: {}, ownership: {}, sources: {} };
  let mappedJobs = 0, locationPinCount = 0, cityReferenceJobs = 0, cityReferencePinCount = 0, mapVisibleJobs = 0;
  let unknownSalaryCount = 0, unknownDistanceCount = 0;
  let unmappedStreetJobs = 0, distanceJobs = 0;
  const uniqueCompanies = new Set<string>();
  for (const item of items) {
    uniqueCompanies.add(item.company.id);
    if (item.salaryCny === undefined) unknownSalaryCount++;
    if (!item.distance) unknownDistanceCount++;
    if (item.job.workMode !== "remote") {
      if (item.locations.some(hasOfficePoint)) distanceJobs++;
      else if (item.locations.some(loc => loc.kind !== "remote-region" && loc.streetAddress?.trim())) unmappedStreetJobs++;
    }
    let mappedCount = 0;
    if (item.locations.length === 1) {
      const loc = item.locations[0]!;
      if (loc.coordinates) mappedCount = 1;
      increment(facets.countries, loc.countryCode ?? "unknown");
    } else if (item.locations.length === 0) {
      increment(facets.countries, "unknown");
    } else {
      const mapped = new Set<string>();
      const seenCountries = new Set<string>();
      for (const l of item.locations) {
        if (l.coordinates) mapped.add(l.id);
        seenCountries.add(l.countryCode ?? "unknown");
      }
      mappedCount = mapped.size;
      for (const country of seenCountries) increment(facets.countries, country);
    }
    if (mappedCount) mappedJobs++;
    locationPinCount += mappedCount;
    const refList = item.mapReferences;
    let refCount = 0;
    if (refList && refList.length) {
      if (refList.length === 1) refCount = 1;
      else refCount = new Set(refList.map(reference => reference.locationId)).size;
      cityReferenceJobs++;
      cityReferencePinCount += refCount;
    }
    if (mappedCount || refCount) mapVisibleJobs++;
    const facts = index?.facts.get(item.company.id) ?? companyFacts(item.company);
    for (const kind of facts.ownership) increment(facets.ownership, kind);
    for (const country of facts.countries) increment(facets.controllerJurisdictions, country);
    if (item.sources.length === 1) {
      increment(facets.sources, item.sources[0]!.sourceId);
    } else if (item.sources.length > 1) {
      for (const sourceId of new Set(item.sources.map((s) => s.sourceId))) increment(facets.sources, sourceId);
    }
  }
  let allCoverage = index?.coverage;
  if (!allCoverage) {
    const listingSource = new Map<string, string>();
    const listingCounts = new Map<string, number>();
    for (const listing of dataset.listings) {
      listingSource.set(listing.id, listing.sourceId);
      listingCounts.set(listing.sourceId, (listingCounts.get(listing.sourceId) ?? 0) + 1);
    }
    const latestByListing = new Map<string, { obs: AtlasDataset["observations"][number]; ts: number }>();
    const latestBySource = new Map<string, { obs: AtlasDataset["observations"][number]; ts: number }>();
    for (const obs of dataset.observations) {
      const sourceId = listingSource.get(obs.listingId);
      if (sourceId === undefined) continue;
      const ts = Date.parse(obs.fetchedAt);
      const prevListing = latestByListing.get(obs.listingId);
      if (!prevListing || ts > prevListing.ts || (ts === prevListing.ts && compareIds(obs.id, prevListing.obs.id) < 0)) {
        latestByListing.set(obs.listingId, { obs, ts });
      }
      const prevSource = latestBySource.get(sourceId);
      if (!prevSource || ts > prevSource.ts || (ts === prevSource.ts && compareIds(obs.id, prevSource.obs.id) < 0)) {
        latestBySource.set(sourceId, { obs, ts });
      }
    }
    const flagsBySource = new Map<string, { partial: boolean; failed: boolean; needsHuman: boolean }>();
    for (const [listingId, { obs }] of latestByListing) {
      const sourceId = listingSource.get(listingId)!;
      let flags = flagsBySource.get(sourceId);
      if (!flags) { flags = { partial: false, failed: false, needsHuman: false }; flagsBySource.set(sourceId, flags); }
      if (obs.result === "partial") flags.partial = true;
      else if (obs.result === "failed") flags.failed = true;
      else if (obs.result === "needs-human") flags.needsHuman = true;
    }
    allCoverage = dataset.sources.map((source) => {
      const latestObs = latestBySource.get(source.sourceId)?.obs;
      const flags = flagsBySource.get(source.sourceId);
      // Coverage describes current indexed listings, not completion of a remote enumeration run.
      return {
        sourceId: source.sourceId,
        listings: listingCounts.get(source.sourceId) ?? 0,
        ...(latestObs ? { lastObservedAt: latestObs.fetchedAt } : {}),
        partial: flags?.partial ?? false,
        failed: flags?.failed ?? false,
        needsHuman: flags?.needsHuman ?? false,
      };
    });
    if (index) index.coverage = allCoverage;
  }
  const sourceCoverage = sourceIdSet ? allCoverage.filter(source => sourceIdSet.has(source.sourceId)) : allCoverage;
  return { snapshotVersion: dataset.revision, asOf,
    ...(countLeads ? { keywordLeadCount } : {}),
    totalJobs: items.length, companyCount: uniqueCompanies.size, mappedJobs, unlocatedJobs: items.length - mappedJobs, locationPinCount,
    unknownSalaryCount, unknownDistanceCount, officeCoverage: { unmappedStreetJobs, distanceJobs },
    items,
    facets, sourceCoverage,
    ...(options.mapReferences ? { mapReferenceCoverage: { cityReferenceJobs, cityReferencePinCount, mapVisibleJobs, mapPendingJobs: items.length - mapVisibleJobs,
      processedLocations: options.mapReferences.processedLocations, totalLocations: options.mapReferences.totalLocations, truncated: options.mapReferences.truncated } } : {}),
  };
}

function compareTimestamps(left: number, right: number, direction: 1 | -1): number {
  const leftValid = Number.isFinite(left);
  const rightValid = Number.isFinite(right);
  if (leftValid && rightValid) return (left - right) * direction;
  if (leftValid !== rightValid) return leftValid ? -1 : 1;
  return 0;
}

// Assign rounds on the entire filtered set, before cursor slicing. Each
// employer's nth job stays in rank order relative to other nth jobs.
function interleaveCompanies(ranked: JobSearchItem[]): JobSearchItem[] {
  if (ranked.length < 2 || ranked.every(item => item.company.id === ranked[0]!.company.id)) return ranked;
  const occurrences = new Map<string, number>();
  const rounds: JobSearchItem[][] = [];
  for (const item of ranked) {
    const round = occurrences.get(item.company.id) ?? 0;
    (rounds[round] ??= []).push(item);
    occurrences.set(item.company.id, round + 1);
  }
  return rounds.flat();
}

function sortQueryItems(input: JobSearchItem[], query: JobQuery, index?: QueryIndexContext): JobSearchItem[] {
  const field = query.sort.field;
  const direction = query.sort.direction === "asc" ? 1 : -1;
  const breakTiesByDate = field === "relevance" || field === "companies";
  const needsUpdated = field === "updated" || breakTiesByDate;
  const updatedByJob = needsUpdated ? (index?.updatedMs ?? new Map<string, number>()) : undefined;
  if (updatedByJob) {
    for (let i = 0; i < input.length; i++) {
      const job = input[i]!.job;
      if (!updatedByJob.has(job.id)) updatedByJob.set(job.id, Date.parse(job.updatedAt));
    }
  }
  const ranked = [...input].sort((a, b) => {
    const left = field === "salary" ? a.salaryCny : field === "distance" ? a.distance?.km : field === "updated" ? updatedByJob!.get(a.job.id)! : a.relevance;
    const right = field === "salary" ? b.salaryCny : field === "distance" ? b.distance?.km : field === "updated" ? updatedByJob!.get(b.job.id)! : b.relevance;
    if (left === undefined && right !== undefined) return 1;
    if (right === undefined && left !== undefined) return -1;
    return (left !== undefined && right !== undefined ? (left - right) * direction : 0)
      || (breakTiesByDate ? compareTimestamps(updatedByJob!.get(a.job.id)!, updatedByJob!.get(b.job.id)!, field === "companies" ? direction : -1) : 0)
      || compareIds(a.job.id, b.job.id);
  });
  return field === "companies" ? interleaveCompanies(ranked) : ranked;
}

export function createJobQueryService(repository: { readSnapshot(): Promise<AtlasDataset> }) {
  // Revision and row counts cannot detect in-place edits, nor distinguish
  // independent owners. Only a validated immutable snapshot is a cache key.
  const indexes = new WeakMap<AtlasDataset, JobQueryIndex>();
  return {
    search: async (input: JobQueryInput, options?: QueryOptions | ((snapshot: AtlasDataset) => QueryOptions | Promise<QueryOptions>)) => {
      const snapshot = await repository.readSnapshot();
      const resolvedOptions = typeof options === "function" ? await options(snapshot) : options;
      let index = indexes.get(snapshot);
      if (!index) {
        index = createJobQueryIndex(snapshot);
        if (isFrozenValidatedAtlasSnapshot(snapshot)) indexes.set(snapshot, index);
      }
      return index.search(input, resolvedOptions);
    },
  };
}
