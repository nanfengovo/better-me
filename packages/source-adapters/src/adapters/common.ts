import { HttpUrlSchema, ToolError, type SourceDefinition } from '@better-me/opportunities';
import { isIP } from 'node:net';
import type { SourceAdapterRequest, SourceJobRecord, SourcePage } from '../contracts.js';
import { SourceJobRecordSchema, SourcePageSchema } from '../contracts.js';
import { SourceTransportError } from '../transport.js';

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function own(value: unknown, key: string): unknown {
  const object = record(value);
  return Object.hasOwn(object, key) ? object[key] : undefined;
}
const NAMED_ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ',
};
const NAMED_ENTITY_RE = /&(?:amp|lt|gt|quot|apos|nbsp);/gi;
const NUMERIC_ENTITY_RE = /&#(x[0-9a-f]+|\d+);/gi;
const FORMATTING_ENTITY_RE = /&(?:amp;)?lt;(\/?(?:a|abbr|article|b|blockquote|br|code|dd|div|dl|dt|em|h[1-6]|hr|i|img|li|ol|p|pre|script|section|span|strong|style|sub|sup|table|tbody|td|th|thead|tr|u|ul)(?:[\t\r\n /][^<>]{0,1000}?)?)&(?:amp;)?gt;/gi;
const HTML_COMMENT_RE = /<!--[^]*?(?:-->|$)/g;
const SCRIPT_STYLE_RE = /<(script|style)\b[^>]*>[^]*?(?:<\/\1\s*>|$)/gi;
const BLOCK_BREAK_RE = /<(?:br|\/p|\/div|\/li|\/h[1-6]|\/section)\b[^>]*>/gi;
const HTML_ANY_TAG_RE = /<[^>]*>/g;
const INLINE_TYPE_RE = /^<[\p{L}$_][\p{L}\p{N}.$_? [,<>\]&|]{0,200}>$/u;
const PREV_TYPE_CHAR_RE = /[\p{L}\p{N}_$>]/u;
const KNOWN_HTML_TAG_RE = /^<(?:a|abbr|article|b|blockquote|br|code|dd|div|dl|dt|em|h[1-6]|hr|i|img|li|ol|p|pre|script|section|span|strong|style|sub|sup|table|tbody|td|th|thead|tr|u|ul)(?:[\s/>])/i;
const CR_RE = /\r/g;
const HORIZONTAL_SPACE_RE = /[ \t]+/g;
const MULTI_NEWLINE_RE = /\n{3,}/g;

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input
    .replace(NAMED_ENTITY_RE, (entity) => NAMED_ENTITIES[entity.toLowerCase()] ?? entity)
    .replace(NUMERIC_ENTITY_RE, (_all, number: string) => {
      const code = number[0]?.toLowerCase() === 'x' ? Number.parseInt(number.slice(1), 16) : Number(number);
      return code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    });
}

export function plainText(value: unknown): string {
  if (typeof value !== 'string') return '';
  // Some boards escape their formatting markup. Unwrap only recognized HTML
  // tags before removing them; encoded type arguments stay ordinary text.
  const marked = value.includes('&')
    ? value.replace(FORMATTING_ENTITY_RE, (_tag, body: string) => "<" + decodeHtmlEntities(body) + ">")
    : value;
  const stripped = marked.includes('<')
    ? marked.replace(HTML_COMMENT_RE, '').replace(SCRIPT_STYLE_RE, '')
      .replace(BLOCK_BREAK_RE, '\n')
      .replace(HTML_ANY_TAG_RE, (tag, offset: number, text: string) => {
        const inlineType = INLINE_TYPE_RE.test(tag) && offset > 0 && PREV_TYPE_CHAR_RE.test(text[offset - 1]!);
        const htmlTag = KNOWN_HTML_TAG_RE.test(tag);
        return inlineType && !htmlTag ? tag : '';
      })
    : marked;
  return decodeHtmlEntities(decodeHtmlEntities(stripped)).replace(CR_RE, '').replace(HORIZONTAL_SPACE_RE, ' ').replace(MULTI_NEWLINE_RE, '\n\n').trim();
}
export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
export function idValue(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : stringValue(value);
}
export function publicUrl(value: unknown): string | undefined {
  const parsed = HttpUrlSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const url = new URL(parsed.data);
  const host = url.hostname.toLowerCase();
  return url.protocol === 'https:' && !url.port && !isIP(host.replace(/^\[|\]$/g, '')) && host.includes('.')
    && !/(?:^|\.)(?:localhost|local|internal|lan)$/.test(host) && !host.endsWith('.home.arpa') ? url.toString() : undefined;
}
export function timeValue(value: unknown): { raw?: string; at?: string } {
  if (typeof value !== 'string' || !value.trim()) return {};
  const raw = value.trim();
  // Date-only or timezone-free strings remain raw, with no invented UTC/time-of-day.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return { raw };
  const [year, month, day] = raw.slice(0, 10).split('-').map(Number) as [number, number, number];
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return { raw };
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? { raw, at: date.toISOString() } : { raw };
}
export function slug(source: SourceDefinition): string {
  const value = source.options?.boardToken ?? source.options?.company;
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(value)) throw new ToolError('invalid-input');
  return encodeURIComponent(value);
}
export function companyName(source: SourceDefinition): string | undefined {
  return stringValue(source.options?.companyName) ?? stringValue(source.options?.company);
}
export function baseRecord(title: string, sourceUrl: string, selector: string): SourceJobRecord {
  return {
    entityType: 'job-posting', title, locations: [], compensations: [], workMode: 'unknown', employmentType: 'unknown',
    remoteEligibleRegions: [], availability: 'unknown', completeness: 'excerpt',
    evidence: [{ field: 'title', selector, quote: title, sourceUrl }],
    warnings: ['Listing presence does not verify current availability or final controlling ownership.'],
  };
}
export async function jsonResponse(request: SourceAdapterRequest, url: string): Promise<{ data: unknown; url: string }> {
  request.context.throwIfCancelled();
  const response = await request.transport.request({ url, source: request.source, context: request.context });
  if (response.status < 200 || response.status >= 300) throw new SourceTransportError(response.status === 429 ? 'rate-limited' : 'http-error', response.status);
  try { return { data: JSON.parse(response.text), url: response.url }; } catch { throw new ToolError('source-changed'); }
}
export function page(
  request: SourceAdapterRequest,
  records: SourceJobRecord[],
  args: { totalAvailable?: number; fetchedRecords?: number; nextCursor?: string; partial?: boolean; warning?: string; stopReason?: SourcePage['stopReason'] } = {},
): SourcePage {
  const ignoredFilters = (['roles', 'regions', 'companyNames'] as const).filter((key) => request.scope[key].length > 0);
  const valid: SourceJobRecord[] = [];
  let invalidCount = 0;
  for (const item of records) {
    const parsed = SourceJobRecordSchema.safeParse(item);
    if (parsed.success) valid.push(parsed.data); else invalidCount++;
  }
  const partial = args.partial || invalidCount > 0;
  return SourcePageSchema.parse({
    records: valid, observedAt: request.context.observedAt,
    ...(args.nextCursor ? { nextCursor: args.nextCursor } : {}),
    coverage: { complete: !partial && !args.nextCursor, partial: Boolean(partial), fetchedRecords: args.fetchedRecords ?? records.length,
      ...(args.totalAvailable !== undefined ? { totalAvailable: args.totalAvailable } : {}), appliedFilters: [], ignoredFilters },
    ...(partial ? { stopReason: args.stopReason ?? 'source-error' } : {}),
    warnings: [
      ...(ignoredFilters.length ? ['This source enumerates a configured company/feed; requested role/region/company filters must be applied locally.'] : []),
      ...(invalidCount ? [`${invalidCount} source records failed validation and were omitted; enumeration is partial.`] : []),
      ...(args.warning ? [args.warning] : []),
    ],
  });
}
export function workMode(value: unknown): SourceJobRecord['workMode'] {
  const mode = typeof value === 'string' ? value.toLowerCase() : '';
  return mode === 'remote' ? 'remote' : mode === 'hybrid' ? 'hybrid' : ['onsite', 'on-site', 'on_site'].includes(mode) ? 'on-site' : 'unknown';
}

const INTERN_TITLE_RE = /(?:实习生|实习岗位|实习职位|日常实习|暑期实习|寒假实习)(?=$|[\s\p{P}])|(?:^|[\s\p{P}])实习(?=$|[\s\p{P}])|\bintern(?:ship)?\b/iu;
const CAMPUS_TITLE_RE = /(?:校园招聘|校招|应届(?:生|毕业生)|202[5-9]\s*届|\bcampus\s+(?:hire|hiring|recruitment|recruiting|graduate|program)\b|\bnew\s+grad(?:uate)?s?\b|\bgraduate\s+(?:program|scheme|trainee|engineer)\b)/iu;
const SOCIAL_TITLE_RE = /(?:社会招聘|社招)/u;
const REMOTE_LOCATION_RE = /^(?:fully\s+remote|remote(?:\s*[-–—,:·|(（]\s*[^/]+)?|anywhere|work\s+from\s+anywhere|全远程|完全远程|远程(?:办公|工作)?|可远程|居家办公)$/iu;
const HYBRID_LOCATION_RE = /^(?:hybrid(?:\s*[-–—,:·|(（]\s*[^/]+)?|混合办公|混合工作)$/iu;

export function disclosedEmploymentType(title: string): SourceJobRecord['employmentType'] {
  const text = title.trim();
  if (!text) return 'unknown';
  if (INTERN_TITLE_RE.test(text)) return 'internship';
  if (CAMPUS_TITLE_RE.test(text)) return 'campus';
  if (SOCIAL_TITLE_RE.test(text)) return 'social';
  return 'unknown';
}

export function disclosedLocationWorkMode(locationText?: string): SourceJobRecord['workMode'] {
  const text = locationText?.trim();
  if (!text) return 'unknown';
  const hasRemote = /\bremote\b|远程|居家办公/iu.test(text);
  const hasHybrid = /\bhybrid\b|混合/iu.test(text);
  if (hasRemote && hasHybrid) return 'unknown';
  if (REMOTE_LOCATION_RE.test(text)) return 'remote';
  if (HYBRID_LOCATION_RE.test(text)) return 'hybrid';
  return 'unknown';
}
