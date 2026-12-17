import type { Metric } from "../schema/fact.js";

/**
 * Unified Deterministic Grounding Engine (Zero-LLM).
 *
 * Single source of truth for:
 * - Bilingual numeric & magnitude extraction (CN 万/亿/千 & EN k/m/b/thousand/million/billion)
 * - Currency separation (CNY vs JPY vs USD vs EUR vs GBP vs HKD vs TWD — never collapsed)
 * - Chinese numeral parsing (三成, 五人, 两倍, 十余万, 百分之三十, 翻番, 一半, 百万级)
 * - Multiset quantity comparison (prevents citing one "30%" to fabricate two "30%" claims)
 * - Semantic contribution/scope & design-only polarity checks (no magic-string bypass)
 * - Metric extraction for resume & JSON Resume import confirmation gates
 */

export interface GroundedQuantity {
  index: number;
  end: number;
  raw: string;
  value: number;
  /** Canonical unit or currency code (`%`, `x`, `CNY`, `JPY`, `USD`, `EUR`, `GBP`, `HKD`, `TWD`, `ms`, `s`, `qps`, `人`, etc. or `""`). */
  kind: string;
  approx: boolean;
  ordinal: boolean;
  /** Canonical multiset comparison key. */
  key: string;
  /** Raw surface unit (useful when creating Metric records on import). */
  displayUnit: string;
}

export interface GroundingExtractOptions {
  /** Skip version identifiers (Node 24, Python 3, .NET 8, P99, v1.2.3) and date-like years/months (2023-05, Jan 2025). */
  ignoreVersionsAndDates?: boolean;
  /** Collapse generic entity classifiers (人/台/次/条/users/devices/requests) to unitless counts for cross-lingual rewrite matching. */
  collapseGenericUnits?: boolean;
}

export const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CN_SMALL_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const CN_LARGE_UNITS: Record<string, number> = { 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
const CN_NUMERAL = "[零〇一二两兩三四五六七八九十百千万萬亿億]";
const CN_DIGIT = "[零〇一二两兩三四五六七八九]";

/** Positional Chinese integer, including colloquial 一万五 = 15000. Digit runs like 二〇二四 are not quantities here. */
export function parseChineseInteger(text: string): number | undefined {
  let result = 0;
  let section = 0;
  let digit: number | undefined;
  let lastUnit = 0;
  let zeroSinceUnit = false;
  for (const character of text) {
    if (character in CN_DIGITS) {
      const value = CN_DIGITS[character]!;
      if (digit !== undefined && digit !== 0) return undefined;
      if (value === 0) zeroSinceUnit = true;
      digit = value;
    } else if (character in CN_SMALL_UNITS) {
      const value = CN_SMALL_UNITS[character]!;
      section += (digit ?? 1) * value;
      digit = undefined;
      lastUnit = value;
      zeroSinceUnit = false;
    } else if (character in CN_LARGE_UNITS) {
      const value = CN_LARGE_UNITS[character]!;
      section += digit ?? 0;
      digit = undefined;
      if (section === 0 && result === 0) section = 1;
      result = value === 1e8 ? (result + section) * value : result + section * value;
      section = 0;
      lastUnit = value;
      zeroSinceUnit = false;
    } else {
      return undefined;
    }
  }
  if (digit === undefined) return result + section;
  // 一万五 / 三千五 / 两百五: a trailing digit right after a unit scales by unit/10.
  const trailing = lastUnit >= 100 && !zeroSinceUnit ? digit * (lastUnit / 10) : digit;
  return result + section + trailing;
}

function parseChineseDecimal(integer: string, fraction?: string): number | undefined {
  const whole = parseChineseInteger(integer);
  if (whole === undefined) return undefined;
  if (!fraction) return whole;
  const digits = Array.from(fraction, (ch) => CN_DIGITS[ch]);
  if (digits.some((v) => v === undefined)) return undefined;
  const value = Number(`${whole}.${digits.join("")}`);
  return Number.isFinite(value) ? value : undefined;
}

function formatNormalizedNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

const SCALE_MAP: Record<string, number> = {
  k: 1_000,
  thousand: 1_000,
  thousands: 1_000,
  千: 1_000,
  万: 10_000,
  萬: 10_000,
  m: 1_000_000,
  million: 1_000_000,
  millions: 1_000_000,
  亿: 100_000_000,
  億: 100_000_000,
  b: 1_000_000_000,
  billion: 1_000_000_000,
  billions: 1_000_000_000,
};

function normalizeCurrencyPrefix(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (!upper) return "";
  if (upper === "$" || upper === "US$" || upper === "USD") return "USD";
  if (upper === "€" || upper === "EUR") return "EUR";
  if (upper === "£" || upper === "GBP") return "GBP";
  if (upper === "JP¥" || upper === "JP￥" || upper === "JPY") return "JPY";
  if (upper === "HK$" || upper === "HKD") return "HKD";
  if (upper === "NT$" || upper === "TWD") return "TWD";
  if (upper === "¥" || upper === "￥" || upper === "CNY" || upper === "RMB") return "CNY";
  return "";
}

function normalizeCurrencySuffix(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (lower === "美元" || lower === "美金" || lower === "usd") return "USD";
  if (lower === "欧元" || lower === "eur") return "EUR";
  if (lower === "英镑" || lower === "gbp") return "GBP";
  if (lower === "日元" || lower === "円" || lower === "jpy") return "JPY";
  if (lower === "港币" || lower === "港元" || lower === "hkd") return "HKD";
  if (lower === "新台币" || lower === "twd") return "TWD";
  if (lower === "元" || lower === "人民币" || lower === "rmb" || lower === "cny") return "CNY";
  return "";
}

const GENERIC_COUNT_UNITS = new Set([
  "人", "台", "次", "条", "个", "组", "套", "项", "家", "款", "种", "类", "支", "篇", "门", "场", "轮", "届",
]);

const UNIT_ALIASES: Record<string, string> = {
  "%": "%",
  "％": "%",
  percent: "%",
  percentage: "%",
  百分点: "%",
  成: "%",
  x: "x",
  times: "x",
  倍: "x",
  ms: "ms",
  millisecond: "ms",
  milliseconds: "ms",
  毫秒: "ms",
  us: "us",
  "μs": "us",
  微秒: "us",
  ns: "ns",
  纳秒: "ns",
  s: "s",
  sec: "s",
  secs: "s",
  second: "s",
  seconds: "s",
  秒: "s",
  秒钟: "s",
  min: "min",
  mins: "min",
  minute: "min",
  minutes: "min",
  分钟: "min",
  h: "h",
  hr: "h",
  hrs: "h",
  hour: "h",
  hours: "h",
  小时: "h",
  d: "d",
  day: "d",
  days: "d",
  天: "d",
  week: "week",
  weeks: "week",
  周: "week",
  month: "month",
  months: "month",
  个月: "month",
  quarter: "quarter",
  quarters: "quarter",
  季度: "quarter",
  year: "year",
  years: "year",
  yr: "year",
  yrs: "year",
  年: "year",
  qps: "qps",
  tps: "tps",
  rps: "rps",
  "req/s": "rps",
  uv: "uv",
  pv: "pv",
  dau: "dau",
  mau: "mau",
  kb: "kb",
  kib: "kib",
  mb: "mb",
  mib: "mib",
  gb: "gb",
  gib: "gib",
  tb: "tb",
  tib: "tib",
  人: "人",
  名: "人",
  位: "人",
  user: "人",
  users: "人",
  people: "人",
  用户: "人",
  台: "台",
  device: "台",
  devices: "台",
  server: "台",
  servers: "台",
  次: "次",
  request: "次",
  requests: "次",
  条: "条",
  笔: "条",
  record: "条",
  records: "条",
  order: "条",
  orders: "条",
  invoice: "条",
  invoices: "条",
  个: "个",
  project: "个",
  projects: "个",
  组: "组",
  套: "套",
  项: "项",
  家: "家",
  款: "款",
  种: "种",
  类: "类",
  支: "支",
  篇: "篇",
  门: "门",
  场: "场",
  轮: "轮",
  届: "届",
};

const VERSION_PREFIX_RE =
  /(?:python|node(?:\.js)?|java|go(?:lang)?|rust|react|vue|angular|next(?:\.js)?|typescript|ts|es|http\/?|tls|ipv|utf-?|sha-?|md|dotnet|\.net|c#|asp\.net\s*core|ef\s*core|postgres(?:ql)?|mysql|redis|k8s|docker|ros|s7-?|plc|version|ver\.?|v)\s*$/i;

const EN_MONTH_RE =
  /(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*$/i;

export function isDateLikeNumber(text: string, start: number, end: number, rawNumber: string): boolean {
  if (rawNumber.includes(".") || rawNumber.includes(",")) return false;
  const intVal = Number.parseInt(rawNumber, 10);
  const prefix = text.slice(Math.max(0, start - 24), start);
  const suffix = text.slice(end, Math.min(text.length, end + 16));

  if (intVal >= 1900 && intVal <= 2100) {
    if (EN_MONTH_RE.test(prefix)) return true;
    if (/(?:in|since|during|from|until|through|between|在|于)\s*$/i.test(prefix) && /^\s*(?:$|[,.;:)，。年])/.test(suffix)) return true;
    if (/\b\d{4}\s*[-–—/~至到]\s*$/.test(prefix)) return true;
    if (/^\s*[-–—/~至到]\s*(?:\d{4}|present|current|now|至今)/i.test(suffix)) return true;
    if (/^\s*(?:年|[-./](?:0?[1-9]|1[0-2])(?:\b|[^\d]))/.test(suffix)) return true;
  }

  if (intVal >= 1 && intVal <= 31) {
    if (/(?:19|20)\d{2}\s*[-./年]\s*$/.test(prefix)) return true;
    if (/^\s*月/.test(suffix) && /(?:19|20)\d{2}\s*年\s*$/.test(prefix)) return true;
  }

  return false;
}

export function isVersionOrIdentifierContext(text: string, start: number, end: number): boolean {
  const prefix = text.slice(Math.max(0, start - 20), start);
  const suffix = text.slice(end, Math.min(text.length, end + 8));
  if (VERSION_PREFIX_RE.test(prefix)) return true;
  if (/^\.\d+/.test(suffix) && /(?:v|version|\.)\s*\d*$/i.test(prefix)) return true;
  if (/\d\.\s*$/.test(prefix)) return true;
  if (/(?:^|[\s(/（·，,])(?:p|l|s|b|h|t|ec|i|w|k)\s*$/i.test(prefix)) return true;
  if (/(?:^|[\s(/（·，,])\d+$/.test(prefix + text.slice(start, end)) && /^[a-z]/i.test(suffix)) return true;
  return false;
}

// Separate scale multipliers from trailing currency / measurement units so "2万QPS", "5亿UV", "50万美元", "50万日元" parse cleanly.
const CURRENCY_PREFIX_SRC = String.raw`(?:US\$|JP[¥￥]|HK\$|NT\$|(?:USD|EUR|GBP|JPY|HKD|TWD|CNY|RMB)(?=\s*\d)|[$€£¥￥])`;
const SCALE_SRC = String.raw`(?:(?:thousand|million|billion)s?\b|千|万|萬|亿|億|k(?!(?:i?b|[a-z0-9]))|m(?!(?:s|in|onth|i?b|[a-z0-9]))|b(?![a-z0-9]))`;
const CURRENCY_SUFFIX_SRC = String.raw`(?:美元|美金|欧元|英镑|日元|円|港币|港元|新台币|人民币|元|(?:usd|eur|gbp|jpy|hkd|twd|cny|rmb)\b)`;
const MEASURE_UNIT_SRC = String.raw`(?:%|％|百分点|成(?![功本员果立熟长为型就绩交品])|毫秒|微秒|纳秒|秒钟?|分钟|小时|个月|季度|年|天|周|倍|用户|次|台|人|名|位|条|笔|个|组|套|项|家|款|种|类|支|篇|门|场|轮|届|(?:percent(?:age)?|milliseconds?|ms|μs|us|ns|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|quarters?|years?|yrs?|times|x|users?|people|devices?|requests?|invoices?|orders?|records?|servers?|projects?|qps|tps|rps|req\/s|uv|pv|dau|mau|[kmgt]i?b)\b|(?<=\d)s\b)`;

const ARABIC_QUANTITY_RE = new RegExp(
  String.raw`(?:(?<currencyPrefix>${CURRENCY_PREFIX_SRC})[ \t]*)?(?<number>(?:(?<![\w.])[+−-])?\d+(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)(?:[ \t]*(?<approxPre>余|多|\+))?(?:[ \t]*(?<scale>${SCALE_SRC}))?(?:[ \t]*(?<approxPost>余|多|\+))?(?:[ \t]*(?<currencySuffix>${CURRENCY_SUFFIX_SRC})|[ \t]*(?<unit>${MEASURE_UNIT_SRC}))?`,
  "giu",
);

function buildQuantityKey(
  value: number,
  kind: string,
  approx: boolean,
  ordinal: boolean,
): string {
  return `${ordinal ? "第" : ""}${kind}:${formatNormalizedNumber(value)}${approx ? "+" : ""}`;
}

function resolveUnitAndValue(
  rawValue: number,
  scaleRaw: string,
  currencyPrefix: string,
  currencySuffix: string,
  unitRaw: string,
  collapseGenericUnits: boolean,
): { value: number; kind: string; displayUnit: string } {
  let value = rawValue;
  const scaleLower = scaleRaw.trim().toLowerCase();
  const scaleFactor = scaleLower ? (SCALE_MAP[scaleLower] ?? 1) : 1;
  value *= scaleFactor;

  const suffixCurrency = normalizeCurrencySuffix(currencySuffix);
  const prefixCurrency = normalizeCurrencyPrefix(currencyPrefix);
  // Explicit suffix currency (e.g. 日元 / 美元 / 元) overrides ambiguous ¥ prefix.
  const currency = suffixCurrency || prefixCurrency;
  if (currency) {
    const displayUnit = currencySuffix
      ? `${scaleRaw}${currencySuffix}`
      : (scaleRaw ? `${currencyPrefix}${scaleRaw}` : currencyPrefix || currency);
    return { value, kind: currency, displayUnit };
  }

  const unitLower = unitRaw.trim().toLowerCase();
  if (unitLower === "成") {
    value = Math.round(value * 10 * 1e6) / 1e6;
    return { value, kind: "%", displayUnit: "%" };
  }

  let kind = unitLower ? (UNIT_ALIASES[unitLower] ?? unitLower) : "";
  if (collapseGenericUnits && GENERIC_COUNT_UNITS.has(kind)) {
    kind = "";
  }
  const displayUnit = unitRaw === "％" ? "%" : (scaleRaw && unitRaw ? `${scaleRaw}${unitRaw}` : unitRaw || scaleRaw);
  return { value, kind, displayUnit };
}

function extractArabicQuantities(text: string, options: GroundingExtractOptions): GroundedQuantity[] {
  const results: GroundedQuantity[] = [];
  const ignoreVD = Boolean(options.ignoreVersionsAndDates);
  const collapseGeneric = Boolean(options.collapseGenericUnits);

  for (const match of text.matchAll(ARABIC_QUANTITY_RE)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const end = start + raw.length;
    const groups = match.groups ?? {};
    const currencyPrefix = groups.currencyPrefix ?? "";
    const rawNumText = (groups.number ?? "").replace(/−/g, "-").replace(/,/g, "");
    const approx = Boolean(groups.approxPre || groups.approxPost);
    const scaleRaw = groups.scale ?? "";
    const currencySuffix = groups.currencySuffix ?? "";
    const unitRaw = groups.unit ?? "";

    if (!rawNumText) continue;
    // Prevent matching digits embedded inside alphanumeric tokens like "es2022" or "v2"
    if (start > 0 && !currencyPrefix && /[A-Za-z0-9_.]/.test(text[start - 1]!)) continue;
    // Prevent matching single-letter unit/scale right before another alphanumeric when not valid
    const hasQualifier = Boolean(currencyPrefix || currencySuffix || scaleRaw || unitRaw || approx);
    if (ignoreVD) {
      if (!currencyPrefix && !currencySuffix && !scaleRaw && (!unitRaw || unitRaw.toLowerCase() === "年" || unitRaw.toLowerCase() === "s")) {
        if (!unitRaw && isVersionOrIdentifierContext(text, start, end)) continue;
        if (isDateLikeNumber(text, start, end, rawNumText)) continue;
      }
      if (!hasQualifier && (isVersionOrIdentifierContext(text, start, end) || isDateLikeNumber(text, start, end, rawNumText))) {
        continue;
      }
      // Also guard "v1.2.3", "React 18", "Node.js 20", "K8s" (K8s has 's' unit attached)
      if (isVersionOrIdentifierContext(text, start, end) && (!unitRaw || unitRaw.toLowerCase() === "s")) {
        continue;
      }
    }

    const baseVal = Number.parseFloat(rawNumText);
    if (!Number.isFinite(baseVal)) continue;

    const { value, kind, displayUnit } = resolveUnitAndValue(
      baseVal,
      scaleRaw,
      currencyPrefix,
      currencySuffix,
      unitRaw,
      collapseGeneric,
    );

    results.push({
      index: start,
      end,
      raw: raw.trim(),
      value,
      kind,
      approx,
      ordinal: false,
      key: buildQuantityKey(value, kind, approx, false),
      displayUnit,
    });
  }
  return results;
}

const cnPercent = new RegExp(String.raw`百分之(${CN_NUMERAL}+)(?:点(${CN_DIGIT}+))?`, "gu");
const cnDoublingFan = /翻(?:了)?([一两兩三四])?番/gu;
const cnDoublingBei = /翻(?:了)?([一两兩三四])?倍/gu;
const cnHalf = /一半|减半|半数/gu;
const cnMagnitudeLevel = new RegExp(String.raw`(?<!${CN_DIGIT})([十百千万萬亿億]+)级`, "gu");
const cnQuantity = new RegExp(String.raw`(第)?(几|数|上)?(${CN_NUMERAL}+)(?:点(${CN_DIGIT}+))?(余|多|几)?([万萬亿億])?`, "gu");
const cnUnitAfter = new RegExp(String.raw`^[ \t]*(?:(${CURRENCY_SUFFIX_SRC})|(${MEASURE_UNIT_SRC}))`, "iu");
// A bare 一 before a classifier is usually an article (一个缓存层, 作为一名工程师, 一次性).
const ARTICLE_CLASSIFIERS = new Set(["个", "种", "套", "项", "次", "款", "名", "位", "类", "支", "门", "场", "家", "篇", "条", "组", "台", "笔", "轮", "届", "人"]);

function extractChineseQuantities(text: string, options: GroundingExtractOptions): GroundedQuantity[] {
  const found: GroundedQuantity[] = [];
  const collapseGeneric = Boolean(options.collapseGenericUnits);
  const overlaps = (start: number, end: number) => found.some((item) => start < item.end && end > item.index);

  for (const match of text.matchAll(cnPercent)) {
    const val = parseChineseDecimal(match[1]!, match[2]);
    if (val !== undefined) {
      found.push({
        index: match.index!,
        end: match.index! + match[0].length,
        raw: match[0],
        value: val,
        kind: "%",
        approx: false,
        ordinal: false,
        key: buildQuantityKey(val, "%", false, false),
        displayUnit: "%",
      });
    }
  }

  for (const match of text.matchAll(cnDoublingFan)) {
    const n = match[1] === "四" ? 4 : match[1] === "三" ? 3 : match[1] === "两" || match[1] === "兩" ? 2 : 1;
    const factor = 2 ** n;
    found.push({
      index: match.index!,
      end: match.index! + match[0].length,
      raw: match[0],
      value: factor,
      kind: "x",
      approx: false,
      ordinal: false,
      key: buildQuantityKey(factor, "x", false, false),
      displayUnit: "倍",
    });
  }

  for (const match of text.matchAll(cnDoublingBei)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (overlaps(start, end)) continue;
    const n = match[1] === "四" ? 4 : match[1] === "三" ? 3 : match[1] === "两" || match[1] === "兩" ? 2 : 1;
    const factor = 1 + n;
    found.push({
      index: start,
      end,
      raw: match[0],
      value: factor,
      kind: "x",
      approx: false,
      ordinal: false,
      key: buildQuantityKey(factor, "x", false, false),
      displayUnit: "倍",
    });
  }

  for (const match of text.matchAll(cnHalf)) {
    const start = match.index!;
    const end = start + match[0].length;
    if (!overlaps(start, end)) {
      found.push({
        index: start,
        end,
        raw: match[0],
        value: 50,
        kind: "%",
        approx: false,
        ordinal: false,
        key: buildQuantityKey(50, "%", false, false),
        displayUnit: "%",
      });
    }
  }

  for (const match of text.matchAll(cnMagnitudeLevel)) {
    const value = parseChineseInteger(match[1]!);
    const start = match.index!;
    const end = start + match[0].length;
    if (value !== undefined && !overlaps(start, end)) {
      found.push({
        index: start,
        end,
        raw: match[0],
        value,
        kind: "级",
        approx: false,
        ordinal: false,
        key: buildQuantityKey(value, "级", false, false),
        displayUnit: "级",
      });
    }
  }

  for (const match of text.matchAll(cnQuantity)) {
    const [whole, ordinalStr, prefix, numeral, fraction, approxSuffix, postScale] = match;
    const start = match.index!;
    const numeralEnd = start + whole!.length;
    const unitMatch = cnUnitAfter.exec(text.slice(numeralEnd));
    const hasTrailingLargeScale = Boolean(postScale) || /[万萬亿億]$/.test(numeral!);

    if (!unitMatch && !hasTrailingLargeScale) continue;
    // Ignore bare "万一" (in case) when no prefix/approx/unit follows
    if (!unitMatch && !prefix && !approxSuffix && numeral === "万" && text.slice(numeralEnd, numeralEnd + 1) === "一") {
      continue;
    }
    if (!unitMatch && !prefix && !approxSuffix && !ordinalStr && numeral === "万" && !postScale) {
      // Bare "万" without prefix (like "上万") or preceding digits (like "十万") is not a quantity by itself unless followed by a unit
      continue;
    }

    const currencySuffix = unitMatch?.[1] ?? "";
    const unitRaw = unitMatch?.[2] ?? "";
    const rawUnit = (currencySuffix || unitRaw).trim();
    const ordinal = Boolean(ordinalStr);
    const approx = Boolean(prefix || approxSuffix);

    if (!ordinal && !approx && numeral === "一" && !fraction && !postScale && ARTICLE_CLASSIFIERS.has(rawUnit)) continue;
    if (!ordinal && numeral === "二" && !postScale && rawUnit === "次") continue; // 二次开发 is a term, not a count

    let baseValue = parseChineseDecimal(numeral!, fraction);
    if (baseValue === undefined) continue;
    if (postScale) {
      baseValue *= CN_LARGE_UNITS[postScale] ?? 1;
    }

    // Look for currency prefix right before the Chinese numeral (e.g. ¥五十万)
    const beforeSlice = text.slice(Math.max(0, start - 4), start);
    const currPrefixMatch = /(US\$|JP[¥￥]|HK\$|NT\$|[$€£¥￥])$/i.exec(beforeSlice);
    const currencyPrefix = currPrefixMatch?.[1] ?? "";

    const { value, kind, displayUnit } = resolveUnitAndValue(
      baseValue,
      "",
      currencyPrefix,
      currencySuffix,
      unitRaw,
      collapseGeneric,
    );

    const end = numeralEnd + (unitMatch ? unitMatch[0].length : 0);
    if (overlaps(start, end)) continue;

    found.push({
      index: start,
      end,
      raw: text.slice(start, end).trim(),
      value,
      kind,
      approx,
      ordinal,
      key: buildQuantityKey(value, kind, approx, ordinal),
      displayUnit: displayUnit || (postScale ?? ""),
    });
  }

  return found;
}

/** Extract all normalized quantities (Arabic + Chinese numerals, CN/EN scales, separated currencies). */
export function extractGroundedQuantities(text: string, options: GroundingExtractOptions = {}): GroundedQuantity[] {
  if (!text) return [];
  const normalized = text.normalize("NFKC");
  const arabic = extractArabicQuantities(normalized, options);
  const chinese = extractChineseQuantities(normalized, options);
  const merged = [...arabic];
  for (const item of chinese) {
    if (!merged.some((a) => item.index < a.end && item.end > a.index)) {
      merged.push(item);
    }
  }
  return merged.sort((left, right) => left.index - right.index);
}

/**
 * Extract the first explicit quantifiable metric from resume text (both Chinese and English),
 * always marked `confirmed: false` so imported claims never bypass human confirmation.
 */
export function extractMetricFromText(text: string): Metric | undefined {
  if (!text || !text.trim()) return undefined;
  const quantities = extractGroundedQuantities(text, { ignoreVersionsAndDates: true, collapseGenericUnits: false });
  for (const q of quantities) {
    // Require an explicit unit, scale, or currency (bare numbers without unit/scale/currency do not qualify)
    if (!q.kind && !q.displayUnit) continue;
    // Skip dates/years if any slipped through (e.g. "2024年")
    if (q.kind === "year" && q.value >= 1900 && q.value <= 2100) continue;
    const unit = q.displayUnit || q.kind;
    if (!unit) continue;
    // Preserve original surface numeric value when displayUnit already includes a Chinese scale (e.g. "50万元" -> value 50, unit "万元")
    // or use normalized value for pure units (e.g. "37.5%" -> value 37.5, unit "%", "80ms" -> value 80, unit "ms", "1,250 条" -> value 1250, unit "条").
    const rawNumMatch = /([-+]?\d+(?:,\d{3})*(?:\.\d+)?)/.exec(q.raw);
    const hasScaleInDisplay = /(?:千|万|萬|亿|億|k|m|b|thousand|million|billion)/i.test(unit);
    const metricValue = hasScaleInDisplay && rawNumMatch?.[1]
      ? Number.parseFloat(rawNumMatch[1].replace(/,/g, ""))
      : q.value;
    if (!Number.isFinite(metricValue)) continue;
    return { value: metricValue, unit, confirmed: false };
  }
  return undefined;
}

// Each covered span must fit in ONE exact quote. Joining two clipped quotes
// must not manufacture a number, and a cropped verb cannot change its subject.
function coverage(text: string, quotes: readonly string[]): Uint32Array {
  const ends = new Uint32Array(text.length + 1);
  for (const quote of new Set(quotes.filter(Boolean))) {
    for (let start = text.indexOf(quote); start !== -1; start = text.indexOf(quote, start + 1)) {
      ends[start] = Math.max(ends[start]!, start + quote.length);
    }
  }
  for (let i = 1; i < ends.length; i++) ends[i] = Math.max(ends[i]!, ends[i - 1]!);
  return ends;
}

/**
 * Multiset quantity check: every quantity in `draft` must have enough covered occurrences
 * in `sources` within `quotes`. Citing one "30%" cannot ground two "30%" claims.
 */
export function findUncitedQuantities(
  draft: string,
  sources: readonly string[],
  quotes: readonly string[],
  options: GroundingExtractOptions = {},
): GroundedQuantity[] {
  const requested = extractGroundedQuantities(draft, options);
  if (!requested.length) return [];

  const citedCounts = new Map<string, number>();
  for (const source of sources) {
    const normalized = source.normalize("NFKC");
    const matchingQuotes = quotes.filter((q) => q && (source.includes(q) || normalized.includes(q.normalize("NFKC")))).map((q) => q.normalize("NFKC"));
    const ends = coverage(normalized, matchingQuotes);
    for (const token of extractGroundedQuantities(normalized, options)) {
      if (ends[token.index]! >= token.end) {
        citedCounts.set(token.key, (citedCounts.get(token.key) ?? 0) + 1);
      }
    }
  }

  const seenDraftCounts = new Map<string, number>();
  const uncited: GroundedQuantity[] = [];
  for (const token of requested) {
    const nextCount = (seenDraftCounts.get(token.key) ?? 0) + 1;
    seenDraftCounts.set(token.key, nextCount);
    if (nextCount > (citedCounts.get(token.key) ?? 0)) {
      uncited.push(token);
    }
  }
  return uncited;
}

export function hasUncitedWritingNumber(
  draft: string,
  sources: readonly string[],
  quotes: readonly string[],
): boolean {
  return findUncitedQuantities(draft, sources, quotes, {
    ignoreVersionsAndDates: false,
    collapseGenericUnits: false,
  }).length > 0;
}

const release = /上线|投产|投用|投入(?:生产|使用)|\b(?:launched|went live|gone live|deployed to production|in production|shipped to production)\b/gi;
const stages = [
  /主导|牵头|带领|\b(?:led|lead|spearheaded)\b/gi,
  /独立(?:完成|开发|实现)|\b(?:single[- ]handedly|independently)\b/gi,
  release,
];
// Match 开发 as a delivery verb, not an activity label like 参与项目开发
// or 参与开发. Those labels must not override a confirmed design-only role.
const development = /(?:^|(?<=:|我|本人|亲自|独立|实际|自行|负责|主导|已|并|未|没有))开发(?!环境|工具|阶段|周期|团队|人员|流程设计|规范)|(?<!参与|参与了|协助|配合)开发(?=了)|\bdeveloped\b/gi;
const implementation = [/实现|交付|部署|落地|\b(?:implemented|delivered|deployed|shipped|built)\b/gi, development, release];
const uncertainBefore = /是否|能否|未声明|未确认|无法确认|不能确认|不确定|尚不清楚|计划|拟于|预计|有待|尚待|\b(?:whether|may|might|planned|proposed|pending|unknown|unconfirmed|not confirmed)\b/i;
const uncertainAfter = /^(?:[\s的]|状态|情况|时间|与否)*(?:未知|待定|待确认|尚待确认|不确定|未确认|不清楚|尚不清楚|方案|计划|前检查)|^\s*(?:(?:status|date|is|was|remains|still)\s+)*(?:unknown|pending|unconfirmed|unclear)\b/i;
const negativeBefore = /尚未|并未|未曾|没有|不是|并非|未(?:能|负责|参与|实际|正式|亲自)?(?:实际|正式|亲自)?$|\b(?:not|never|didn't|did not|wasn't|was not|hasn't|has not|haven't|have not|without)\b/i;
const owners = /团队|小组|同事|客户|供应商|我们|本人|我|\b(?:team|we|they|colleagues?|customers?|vendor|i)\b/gi;
const predicateJoin = /并且|并(?!未|非|不|无)|同时|\band\b/i;
const clauseBreak = /[。！？!?；;，,.\n]+|但是|然而|不过|但|\b(?:but|however)\b/gi;

const designOnlyPattern =
  /(?:仅|只|只是|仅仅)(?:负责|参与|做了|完成了|提供|输出)?[^。！？!?；;\n]{0,14}(?:设计|方案|架构设计|评审|调研|评估|原型)|设计方案[，,、\s]*(?:未|尚?未|没有|不|暂未)|\b(?:only|just)\s+(?:designed|proposed|drafted|scoped|reviewed|evaluated)\b|\bdesign[- ]only\b/i;

function mentions(text: string, patterns: readonly RegExp[]) {
  const found: { group: number; start: number; end: number; polarity: "positive" | "negative" | "unknown"; otherOwner: boolean }[] = [];
  let start = 0;
  const visit = (end: number) => {
    const clause = text.slice(start, end);
    patterns.forEach((pattern, group) => {
      for (const match of clause.matchAll(pattern)) {
        const prefix = clause.slice(0, match.index);
        // “按计划上线” reports a release; “计划上线” only forecasts one.
        const local = (prefix.split(predicateJoin).at(-1) ?? prefix).replace(/按(?:照)?(?:原定|原|既定)?计划/gu, "");
        const suffix = clause.slice(match.index! + match[0].length);
        const owner = Array.from(prefix.matchAll(owners)).at(-1)?.[0]?.toLowerCase();
        const polarity = uncertainBefore.test(local) || uncertainAfter.test(suffix)
          ? "unknown"
          : negativeBefore.test(local)
            ? "negative"
            : "positive";
        found.push({
          group,
          start: start + match.index!,
          end: start + match.index! + match[0].length,
          polarity,
          otherOwner: Boolean(owner && !["本人", "我", "i"].includes(owner)),
        });
      }
    });
  };
  for (const separator of text.matchAll(clauseBreak)) {
    visit(separator.index!);
    start = separator.index! + separator[0].length;
  }
  visit(text.length);
  return found;
}

export function claimsWritingImplementation(draft: string): boolean {
  return mentions(draft.normalize("NFKC"), implementation).some((m) => m.polarity === "positive");
}

/**
 * Semantic check (no magic string): returns true when the confirmed sources declare
 * a design-only / non-implementation scope without any positive implementation statement.
 */
export function isDesignOnlyContribution(sources: readonly string[]): boolean {
  const nonEmpty = sources.filter(Boolean).map((src) => src.normalize("NFKC"));
  if (!nonEmpty.length) return false;
  const allMentions = nonEmpty.flatMap((src) => mentions(src, implementation));
  const hasPositiveImpl = allMentions.some((m) => m.polarity === "positive" && !m.otherOwner);
  if (hasPositiveImpl) return false;
  const hasNegatedOrUnknownImpl = allMentions.some((m) => m.polarity === "negative" || m.polarity === "unknown");
  const hasDesignOnlyPhrase = nonEmpty.some((src) => designOnlyPattern.test(src));
  return hasNegatedOrUnknownImpl || hasDesignOnlyPhrase;
}

export function hasUnbackedWritingScope(draft: string, sources: readonly string[], quotes: readonly string[]): boolean {
  const normalizedDraft = draft.normalize("NFKC");
  const requested = mentions(normalizedDraft, stages).filter((m) => m.polarity !== "unknown");
  if (!requested.length) return false;
  const normalizedQuotes = quotes.filter(Boolean).map((q) => q.normalize("NFKC"));
  const supported = sources.flatMap((source) => {
    const normalizedSource = source.normalize("NFKC");
    const ends = coverage(normalizedSource, normalizedQuotes);
    return mentions(normalizedSource, stages).filter((m) => ends[m.start]! >= m.end);
  });
  return requested.some(
    (d) => !supported.some((s) => s.group === d.group && s.polarity === d.polarity && s.otherOwner === d.otherOwner),
  );
}

const STRONGER_CLAIM_PATTERNS: readonly RegExp[] = [
  /显著/gu,
  /大幅/gu,
  /有效提升/gu,
  /明显提升/gu,
  /准确性/gu,
  /稳定性/gu,
  /效率/gu,
  /\bsignificantly\b/giu,
  /\bdramatically\b/giu,
  /\bsubstantially\b/giu,
  /\bmassively\b/giu,
  /\bgreatly\s+improved\b/giu,
];

/**
 * Checks whether `draft` positively asserts stronger impact claims (显著, 大幅, 效率, significantly...)
 * that are not positively supported inside cited spans of `sources`.
 */
export function hasUnbackedStrongerClaims(
  draft: string,
  sources: readonly string[],
  quotes: readonly string[],
): boolean {
  const normalizedDraft = draft.normalize("NFKC");
  const requested = mentions(normalizedDraft, STRONGER_CLAIM_PATTERNS).filter((m) => m.polarity === "positive");
  if (!requested.length) return false;
  const normalizedQuotes = quotes.filter(Boolean).map((q) => q.normalize("NFKC"));
  const supported = sources.flatMap((source) => {
    const normalizedSource = source.normalize("NFKC");
    const ends = coverage(normalizedSource, normalizedQuotes);
    return mentions(normalizedSource, STRONGER_CLAIM_PATTERNS).filter((m) => m.polarity === "positive" && ends[m.start]! >= m.end);
  });
  return requested.some((d) => !supported.some((s) => s.group === d.group));
}

export {
  decomposeAtomicClaims,
  detectCrossExperienceMisattribution,
  locateUtf16EvidenceSpans,
  type AlternateExperienceSource,
  type AtomicClaim,
  type CrossExperienceMisattributionInput,
  type CrossExperienceMisattributionItem,
  type CrossExperienceMisattributionResult,
  type Utf16EvidenceSpan,
} from "./claim-decomposition.js";
import {
  decomposeAtomicClaims,
  detectCrossExperienceMisattribution,
  type AtomicClaim,
  type CrossExperienceMisattributionResult,
} from "./claim-decomposition.js";

export interface GroundedRewriteCheckResult {
  ok: boolean;
  uncitedNumbers: string[];
  unbackedScope: boolean;
  unbackedImplementation: boolean;
  unbackedStrongerClaims: boolean;
  advisory?: {
    atomicClaims: AtomicClaim[];
    crossExperienceMisattribution?: CrossExperienceMisattributionResult;
  };
}

/**
 * Full rewrite grounding verification combining multiset numeric preservation,
 * scope/ownership check, design-only implementation guard, and stronger-claim check.
 */
export function verifyGroundedRewrite(
  candidateText: string,
  sources: readonly string[],
  quotes: readonly string[] = sources,
  options?: { alternateSources?: readonly string[]; includeAdvisory?: boolean },
): GroundedRewriteCheckResult {
  const uncited = findUncitedQuantities(candidateText, sources, quotes, {
    ignoreVersionsAndDates: true,
    collapseGenericUnits: true,
  });
  const unbackedScope = hasUnbackedWritingScope(candidateText, sources, quotes);
  const unbackedImplementation = isDesignOnlyContribution(sources) && claimsWritingImplementation(candidateText);
  const unbackedStrongerClaims = hasUnbackedStrongerClaims(candidateText, sources, quotes);
  const includeAdvisory = Boolean(options?.includeAdvisory || options?.alternateSources?.length);
  const advisory = includeAdvisory
    ? {
        atomicClaims: decomposeAtomicClaims(candidateText),
        ...(options?.alternateSources?.length
          ? {
              crossExperienceMisattribution: detectCrossExperienceMisattribution({
                draft: candidateText,
                citedSource: sources.join("\n"),
                alternateSources: options.alternateSources,
              }),
            }
          : {}),
      }
    : undefined;
  return {
    ok: uncited.length === 0 && !unbackedScope && !unbackedImplementation && !unbackedStrongerClaims,
    uncitedNumbers: [...new Set(uncited.map((q) => q.raw))],
    unbackedScope,
    unbackedImplementation,
    unbackedStrongerClaims,
    ...(advisory ? { advisory } : {}),
  };
}
