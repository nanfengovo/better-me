import { ToolError } from '@better-me/opportunities';
import { createHash } from 'node:crypto';
import { SourceCursorChangedError, SourceJobRecordSchema, type SourceAdapter, type SourceDetailProgress, type SourceJobRecord, type SourceRecordCompensation, type SourceStopReason } from '../contracts.js';
import { assessSourceScopeMatch, countSourceScopeMatches } from '../local-match.js';
import { SourceTransportError } from '../transport.js';
import { baseRecord, companyName, disclosedEmploymentType, disclosedLocationWorkMode, idValue, jsonResponse, own, page, plainText, publicUrl, record, slug, stringValue, timeValue, workMode } from './common.js';
import { sourcePlaces } from '../source-country.js';
import { allocateDownloadedRecordQuota, compareRecordRecencyDesc } from './bounded-records.js';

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
  result.employmentType = disclosedEmploymentType(result.title);
  result.sourceRecordId = idValue(job.id);
  result.url = publicUrl(job.absolute_url);
  result.applicationUrl = result.url;
  result.companyName = stringValue(job.company_name) ?? defaultCompany;
  const description = format(job.content);
  if (description) { result.description = description; result.completeness = 'detail'; result.evidence.push({ field: 'description', selector: selector + '.content', sourceUrl }); }
  const location = format(own(job.location, 'name'));
  if (location) {
    result.locations = sourcePlaces(location);
    if (result.workMode === 'unknown') result.workMode = disclosedLocationWorkMode(location);
    result.evidence.push({ field: 'locations', selector: selector + '.location.name', quote: location, sourceUrl });
  }
  if (result.workMode === 'unknown' && Array.isArray(job.metadata)) {
    for (const [metaIndex, metaValue] of job.metadata.slice(0, 50).entries()) {
      const item = record(metaValue);
      if (!/^workplace\s*type$/i.test(plainText(item.name))) continue;
      const rawMode = plainText(item.value);
      const resolvedMode = workMode(rawMode);
      if (resolvedMode !== 'unknown') {
        result.workMode = resolvedMode;
        result.evidence.push({ field: 'workMode', selector: `${selector}.metadata[${metaIndex}].value`, quote: rawMode.slice(0, 240), sourceUrl });
        break;
      }
    }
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

type DetailCursor = { manifest: string; offset: number; omitted: number; retryTimedOut: boolean; omittedUnknown: number };

function readDetailCursor(token: string | undefined, filtersRoles: boolean): DetailCursor | undefined {
  if (!token) return undefined;
  const fields = /^gh-details-v([12]):([a-f0-9]{64}):(0|[1-9]\d{0,5}):(0|[1-9]\d{0,5}):([01])(?::(0|[1-9]\d{0,5}))?$/.exec(token);
  if (!fields || (fields[1] === '2') !== (fields[6] !== undefined)) throw new SourceCursorChangedError();
  const offset = Number(fields[3]), omitted = Number(fields[4]), omittedUnknown = Number(fields[6] ?? 0);
  // An old token cannot identify which unreadable details needed role evidence. Recheck that scope.
  if (omitted > offset || omittedUnknown > omitted || (filtersRoles && fields[1] === '1' && omitted > 0)) throw new SourceCursorChangedError();
  return { manifest: fields[2]!, offset, omitted, retryTimedOut: fields[5] === '1', omittedUnknown };
}

export const greenhouseAdapter: SourceAdapter = {
  adapterId: 'greenhouse', version: '1', capabilities: ['list-jobs'], remoteFilters: [], entityTypes: ['job-posting'],
  async list(request) {
    const filtersRoles = request.scope.roles.length > 0;
    const cursor = readDetailCursor(request.cursor, filtersRoles);
    const board = slug(request.source);
    const baseEndpoint = `https://boards-api.greenhouse.io/v1/boards/${board}/jobs`;
    const limit = request.source.refreshPolicy.maxRecords;
    const allowance = Math.min(request.context.budget.requests, request.source.refreshPolicy.requestsPerMinute);
    const begin = performance.now();
    // Leave the enclosing tool time to validate and persist the compact page after detail reads.
    const reserve = Math.min(5000, Math.floor(request.context.budget.timeoutMs / 10));
    let wireRequests = 0, logicalRequests = 0;
    const read = (url: string, timeoutMs?: number) => {
      const remaining = Math.floor(request.context.budget.timeoutMs - reserve - (performance.now() - begin));
      if (remaining < 1 || Math.max(wireRequests, logicalRequests) >= allowance) throw new ToolError('budget-exceeded');
      logicalRequests++;
      return jsonResponse({ ...request, context: { ...request.context,
        budget: { ...request.context.budget, timeoutMs: Math.min(remaining, timeoutMs ?? remaining) },
        consumeRequests(count = 1) {
          if (wireRequests + count > allowance) throw new ToolError('budget-exceeded');
          request.context.consumeRequests(count);
          wireRequests += count;
        },
      } }, url);
    };

    let compact = Boolean(cursor);
    let response;
    try {
      response = compact ? await read(baseEndpoint) : await read(`${baseEndpoint}?content=true`,
        allowance > 1 && request.context.budget.timeoutMs >= 20_000
          ? Math.min(18_000, Math.floor(request.context.budget.timeoutMs * 0.45)) : undefined);
    } catch (error) {
      if (compact || allowance <= 1 || request.context.signal.aborted || !(error instanceof SourceTransportError)
        || (error.code !== 'timeout' && error.code !== 'response-too-large')) throw error;
      compact = true;
      response = await read(baseEndpoint);
    }
    const jobs = own(response.data, 'jobs');
    if (!Array.isArray(jobs)) throw new ToolError('source-changed');
    const employer = companyName(request.source);
    const selected = allocateDownloadedRecordQuota(jobs.map((job, index) => greenhousePosting(job, response.url, index, employer)), request, limit);
    const declaredTotal = own(own(response.data, 'meta'), 'total');
    const total = typeof declaredTotal === 'number' && Number.isSafeInteger(declaredTotal) && declaredTotal >= jobs.length ? declaredTotal : jobs.length;
    const recordLimit = total > selected.records.length && selected.records.length === limit;
    const warnings: string[] = [];
    if (selected.invalidRecords) {
      warnings.push(`${selected.invalidRecords} downloaded source records failed validation and were omitted; enumeration is partial.`);
    }
    let partial = total > selected.records.length || selected.invalidRecords > 0;
    let stopReason: SourceStopReason = recordLimit ? 'record-limit' : 'source-error';
    let resumeCursor: string | undefined;
    let detailProgress: SourceDetailProgress | undefined;
    let unresolvedScopeRecords: number | undefined;
    if (compact) {
      const scoped = selected.records.map((record, index) => ({ record, index, match: assessSourceScopeMatch(record, request.scope) }))
        .filter(({ match }) => match.nonRoleMatch);
      const missing = scoped.filter(({ record }) => record.completeness !== 'detail');
      const candidates = missing.filter(({ record }) => /^\d{1,30}$/.test(record.sourceRecordId ?? ''))
        .sort((left, right) => Number(right.match.roleMatch) - Number(left.match.roleMatch)
          || compareRecordRecencyDesc(left.record, right.record)
          || left.record.sourceRecordId!.localeCompare(right.record.sourceRecordId!));
      const manifest = createHash('sha256').update(JSON.stringify({
        source: request.source.sourceId, board, limit, scope: request.scope,
        // Bind the continuation to the selected compact evidence, not to an upstream row order.
        candidates: candidates.map(({ record }) => [record.sourceRecordId, record.title, record.locations, record.sourceUpdatedAt, record.sourcePublishedAt]),
      })).digest('hex');
      if (cursor && (cursor.manifest !== manifest || cursor.offset >= candidates.length)) throw new SourceCursorChangedError();
      const previousOffset = cursor?.offset ?? 0;
      const earlierUnknownExcerpts = filtersRoles
        ? candidates.slice(0, previousOffset).filter(({ match }) => match.status === 'unknown').length : 0;
      let offset = previousOffset;
      let omitted = cursor?.omitted ?? 0;
      let omittedUnknown = cursor?.omittedUnknown ?? 0;
      let retryTimedOut = false;
      let blocked: SourceStopReason = 'source-error';
      let retryAfterSeconds: number | undefined;
      while (offset < candidates.length) {
        request.context.throwIfCancelled();
        const { record, index, match } = candidates[offset]!;
        const omitDetail = () => { omitted++; if (match.status === 'unknown') omittedUnknown++; };
        const requestsBefore = wireRequests;
        const retryThisDetail = cursor?.retryTimedOut === true && offset === cursor.offset;
        try {
          const detail = await read(`${baseEndpoint}/${record.sourceRecordId}`, 10_000);
          request.context.throwIfCancelled();
          if (idValue(own(detail.data, 'id')) !== record.sourceRecordId) throw new ToolError('source-changed');
          const parsed = SourceJobRecordSchema.safeParse(greenhousePosting(detail.data, detail.url, index, employer));
          if (parsed.success && parsed.data.completeness === 'detail') selected.records[index] = parsed.data;
          else omitDetail();
        } catch (error) {
          request.context.throwIfCancelled();
          if (error instanceof ToolError && error.code === 'budget-exceeded') { blocked = 'budget'; retryTimedOut = retryThisDetail; break; }
          if (error instanceof SourceTransportError) {
            if (error.code === 'rate-limited') {
              retryAfterSeconds = error.retryAfterSeconds;
              if (retryAfterSeconds !== undefined) warnings.push(`官网限流，建议 ${retryAfterSeconds} 秒后再试。`);
              blocked = 'rate-limit'; retryTimedOut = retryThisDetail; break;
            }
            if (error.code === 'timeout') {
              // A local rate-window wait can time out before any origin request was sent.
              if (wireRequests === requestsBefore) retryTimedOut = retryThisDetail;
              else if (retryThisDetail) { offset++; omitDetail(); }
              else retryTimedOut = true;
              break;
            }
            if (error.code === 'dns-error' || error.status === 401 || error.status === 403) {
              blocked = error.code === 'dns-error' ? 'source-error' : 'needs-human';
              warnings.push(error.code === 'dns-error' ? '读取岗位正文时域名解析失败（DNS），已保留已读取内容。' : '官网拒绝读取岗位正文，已保留已读取内容。');
              retryTimedOut = retryThisDetail; break;
            }
            if (!['http-error', 'response-too-large', 'invalid-response'].includes(error.code)) throw error;
          } else if (!(error instanceof ToolError && error.code === 'source-changed')) throw error;
          omitDetail();
        }
        offset++;
      }
      const pending = candidates.length - offset;
      const unavailable = missing.length - candidates.length + omitted;
      const done = scoped.length - pending - unavailable;
      detailProgress = { read: done, remaining: pending, unavailable, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) };
      if (filtersRoles) {
        // Prior detail reads are not in today's compact list. Do not turn their confirmed
        // matches/exclusions back into unknowns. Only earlier unreadable details stay unresolved.
        unresolvedScopeRecords = countSourceScopeMatches(selected.records, request.scope).unknown
          - earlierUnknownExcerpts + (cursor?.omittedUnknown ?? 0);
      }
      partial ||= pending > 0 || unavailable > 0 || selected.records.some(record => record.completeness !== 'detail') && scoped.length !== selected.records.length;
      if (pending > 0) {
        resumeCursor = `gh-details-v2:${manifest}:${offset}:${omitted}:${Number(retryTimedOut)}:${omittedUnknown}`;
        if (!recordLimit) stopReason = blocked;
      }
      warnings.push(cursor ? '已从上次同条件的官网索引继续。' : 'Full-content Greenhouse board response timed out or exceeded size limits; fell back to compact board index with targeted detail reads.');
      warnings.push(`本轮范围内正文已读取 ${done}/${scoped.length}${pending ? `，${pending} 条待补。稍后按相同条件重新采集可接着读取` : ''}${unavailable ? `，${unavailable} 条正文未能读取` : ''}。岗位已入库不代表正文齐全。`);
    } else if (selected.records.some(record => record.completeness !== 'detail')) {
      // A successful bulk list can still omit bodies. Report the evidence gap
      // without promising a compact continuation that was never scheduled.
      const scoped = selected.records.filter(record => assessSourceScopeMatch(record, request.scope).nonRoleMatch);
      const unavailable = scoped.filter(record => record.completeness !== 'detail').length;
      if (unavailable > 0) {
        partial = true;
        detailProgress = { read: scoped.length - unavailable, remaining: 0, unavailable };
        warnings.push(`官网完整清单响应中有 ${unavailable} 条岗位缺少可读正文，现有岗位信息仍可查询。`);
      }
    }
    request.context.throwIfCancelled();
    const result = page(request, selected.records, { totalAvailable: total, fetchedRecords: jobs.length,
      partial, stopReason, ...(warnings.length ? { warning: warnings.join(' ') } : {}),
    });
    return {
      ...result,
      ...(detailProgress ? { coverage: { ...result.coverage, detailProgress, ...(unresolvedScopeRecords === undefined ? {} : { unresolvedScopeRecords }) } } : {}),
      ...(resumeCursor ? { resumeCursor } : {}),
    };
  },
};
