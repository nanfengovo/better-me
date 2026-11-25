import { ToolError } from '@better-me/opportunities';
import type { SourceAdapter, SourceJobRecord, SourceRecordCompensation } from '../contracts.js';
import { baseRecord, companyName, idValue, jsonResponse, own, page, plainText, publicUrl, record, slug, stringValue, timeValue } from './common.js';
import { sourcePlaces } from '../source-country.js';
import { allocateDownloadedRecordQuota } from './bounded-records.js';

const payLabel = /(?:^|\b)(?:salary(?: range)?|base pay|pay range|compensation range|hourly rate)(?:\b|:)|薪资(?:范围|区间)?|月薪|年薪/i;
const payAmount = /(?:[$€£¥￥]|\b(?:USD|CAD|AUD|EUR|GBP|CNY|RMB)\s*)\s*\d|\d(?:[\d,.]*)(?:\s*[kK万]|\s*(?:USD|CAD|AUD|EUR|GBP|CNY|RMB|元))\b|\d[\d,.]*\s*(?:万元|元)/iu;
const payPeriod = (text: string): SourceRecordCompensation['period'] =>
  /\b(?:per hour|hourly)\b|时薪|[/／]时/i.test(text) ? 'hour'
    : /\b(?:per month|monthly)\b|月薪|[/／]月/i.test(text) ? 'month'
      : /\b(?:per year|annually|annual)\b|年薪|[/／]年/i.test(text) ? 'year' : 'unknown';

function greenhousePay(job: Record<string, unknown>, description: string) {
  const disclosed: Array<{ field: SourceRecordCompensation; selector: string; quote: string }> = [];
  const seen = new Set<string>();
  const append = (field: SourceRecordCompensation, selector: string, quote: string) => {
    if (field.raw && !seen.has(field.raw) && disclosed.length < 10) {
      seen.add(field.raw); disclosed.push({ field, selector, quote });
    }
  };
  const ranges = Array.isArray(job.pay_input_ranges) ? job.pay_input_ranges : [];
  for (const [index, value] of ranges.slice(0, 10).entries()) {
    const range = record(value);
    if (typeof range.currency_type !== 'string' || !/^[A-Z]{3}$/.test(range.currency_type)) continue;
    const cents = (amount: unknown) => typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0 ? amount / 100 : undefined;
    const min = cents(range.min_cents), max = cents(range.max_cents);
    if (min === undefined && max === undefined || min !== undefined && max !== undefined && max < min) continue;
    const title = plainText(range.title).slice(0, 240);
    const amount = min !== undefined && max !== undefined ? `${min} – ${max}` : min !== undefined ? `≥ ${min}` : `≤ ${max}`;
    const raw = [title, `${range.currency_type} ${amount}`].filter(Boolean).join(' · ');
    append({ raw, currency: range.currency_type, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}),
      period: payPeriod(title), tax: 'unknown', kind: 'unknown' }, `pay_input_ranges[${index}]`, JSON.stringify(range).slice(0, 20_000));
  }
  if (disclosed.length) return disclosed;
  const metadata = Array.isArray(job.metadata) ? job.metadata : [];
  for (const [index, value] of metadata.slice(0, 50).entries()) {
    const item = record(value), label = plainText(item.name);
    const raw = plainText(item.value);
    if (payLabel.test(label) && payAmount.test(raw)) append({ raw: `${label} · ${raw}`.slice(0, 5000), period: payPeriod(raw + ' ' + label), tax: 'unknown', kind: 'unknown' },
      `metadata[${index}]`, `${label}: ${raw}`.slice(0, 20_000));
  }
  if (disclosed.length) return disclosed;
  const lines = description.split('\n').map(line => line.trim()).filter(Boolean);
  for (const [index, line] of lines.entries()) {
    if (line.length > 600 || !payLabel.test(line)) continue;
    const next = lines[index + 1];
    const raw = payAmount.test(line) ? line : next && line.length < 120 && next.length < 250 && payAmount.test(next) ? `${line} · ${next}` : undefined;
    if (raw) append({ raw, period: payPeriod(raw), tax: 'unknown', kind: 'unknown' }, 'content', raw);
  }
  return disclosed;
}

export function greenhousePosting(value: unknown, sourceUrl: string, index: number, defaultCompany?: string,
  format: (value: unknown) => string = plainText): SourceJobRecord {
  const job = record(value);
  const selector = `jobs[${index}]`;
  const result = baseRecord(format(job.title), sourceUrl, selector + '.title');
  result.sourceRecordId = idValue(job.id);
  result.url = publicUrl(job.absolute_url);
  result.applicationUrl = result.url;
  result.companyName = stringValue(job.company_name) ?? defaultCompany;
  const description = format(job.content);
  if (description) { result.description = description; result.completeness = 'detail'; result.evidence.push({ field: 'description', selector: selector + '.content', sourceUrl }); }
  const location = format(own(job.location, 'name'));
  if (location) {
    result.locations = sourcePlaces(location);
    result.evidence.push({ field: 'locations', selector: selector + '.location.name', quote: location, sourceUrl });
  }
  for (const offer of greenhousePay(job, description)) {
    result.compensations.push(offer.field);
    result.evidence.push({ field: 'compensations', selector: selector + '.' + offer.selector, quote: offer.quote, sourceUrl });
  }
  const published = timeValue(job.first_published);
  const updated = timeValue(job.updated_at);
  if (published.raw) result.sourcePublishedRaw = published.raw;
  if (published.at) result.sourcePublishedAt = published.at;
  if (updated.raw) result.sourceUpdatedRaw = updated.raw;
  if (updated.at) result.sourceUpdatedAt = updated.at;
  return result;
}

export const greenhouseAdapter: SourceAdapter = {
  adapterId: 'greenhouse', version: '1', capabilities: ['list-jobs'], remoteFilters: [], entityTypes: ['job-posting'],
  async list(request) {
    if (request.cursor) throw new ToolError('invalid-input');
    const endpoint = `https://boards-api.greenhouse.io/v1/boards/${slug(request.source)}/jobs?content=true`;
    const response = await jsonResponse(request, endpoint);
    const jobs = own(response.data, 'jobs');
    if (!Array.isArray(jobs)) throw new ToolError('source-changed');
    const limit = request.source.refreshPolicy.maxRecords;
    const downloaded = jobs.map((value, index) => greenhousePosting(value, response.url, index, companyName(request.source)));
    const declaredTotal = own(own(response.data, 'meta'), 'total');
    const total = typeof declaredTotal === 'number' && Number.isSafeInteger(declaredTotal) && declaredTotal >= jobs.length ? declaredTotal : jobs.length;
    const selected = allocateDownloadedRecordQuota(downloaded, request, limit);
    return page(request, selected.records, { totalAvailable: total, fetchedRecords: jobs.length,
      partial: jobs.length > limit || total > jobs.length || selected.invalidRecords > 0,
      stopReason: jobs.length > limit ? 'record-limit' : 'source-error',
      ...(selected.invalidRecords ? { warning: `${selected.invalidRecords} downloaded source records failed validation and were omitted; enumeration is partial.` } : {}),
    });
  },
};
