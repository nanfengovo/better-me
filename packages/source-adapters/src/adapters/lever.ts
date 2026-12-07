import { ToolError } from '@better-me/opportunities';
import type { SourceAdapter, SourceRecordCompensation } from '../contracts.js';
import { baseRecord, companyName, disclosedEmploymentType, idValue, jsonResponse, own, page, plainText, publicUrl, record, slug, stringValue, workMode } from './common.js';
import { sourcePlace, sourcePlaces } from '../source-country.js';
import { allocateDownloadedRecordQuota } from './bounded-records.js';

export function leverSalary(value: unknown): SourceRecordCompensation | undefined {
  const salary = record(value);
  const min = typeof salary.min === 'number' && Number.isFinite(salary.min) && salary.min >= 0 ? salary.min : undefined;
  const max = typeof salary.max === 'number' && Number.isFinite(salary.max) && salary.max >= 0 ? salary.max : undefined;
  if (min !== undefined && max !== undefined && min > max) return undefined;
  if (min !== undefined || max !== undefined) {
    const periods: Record<string, SourceRecordCompensation['period']> = { 'per-year-salary': 'year', 'per-month-salary': 'month', 'per-hour-wage': 'hour', 'per-week-wage': 'week', 'per-day-wage': 'day' };
    const period = typeof salary.interval === 'string' && Object.hasOwn(periods, salary.interval) ? periods[salary.interval]! : 'unknown';
    const currency = typeof salary.currency === 'string' && /^[A-Z]{3}$/.test(salary.currency) ? salary.currency : undefined;
    return { raw: JSON.stringify(salary), ...(currency ? { currency } : {}), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), period, tax: 'unknown', kind: 'unknown' };
  }
}

export function leverDescription(value: unknown, format: (value: unknown) => string = plainText): string {
  const job = record(value);
  const firstText = (...values: unknown[]) => format(values.find(item => typeof item === 'string' && item.trim()));
  const lists = Array.isArray(job.lists) ? job.lists.map(entry => [format(own(entry, 'text')), format(own(entry, 'content'))].filter(Boolean).join('\n')) : [];
  return [firstText(job.descriptionPlain, job.description, job.openingPlain, job.opening), ...lists, firstText(job.additionalPlain, job.additional)].filter(Boolean).join('\n\n');
}

export function leverLocations(value: unknown) {
  const categories = record(own(value, 'categories'));
  const additional = Array.isArray(categories.allLocations) ? categories.allLocations.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())) : [];
  return { primary: stringValue(categories.location), additional };
}

export const leverAdapter: SourceAdapter = {
  adapterId: 'lever', version: '1', capabilities: ['list-jobs'], remoteFilters: [], entityTypes: ['job-posting'],
  async list(request) {
    const skip = request.cursor === undefined ? 0 : Number(request.cursor);
    if (!Number.isSafeInteger(skip) || skip < 0 || (request.cursor !== undefined && !/^\d{1,9}$/.test(request.cursor))) throw new ToolError('invalid-input');
    const limit = Math.min(100, request.source.refreshPolicy.maxRecords);
    const apiOrigin = request.source.entryUrl && new URL(request.source.entryUrl).hostname === 'api.eu.lever.co'
      ? 'https://api.eu.lever.co' : 'https://api.lever.co';
    const endpoint = `${apiOrigin}/v0/postings/${slug(request.source)}?mode=json&skip=${skip}&limit=${limit}`;
    const response = await jsonResponse(request, endpoint);
    if (!Array.isArray(response.data)) throw new ToolError('source-changed');
    const downloaded = response.data.map((value, index) => {
      const job = record(value);
      const result = baseRecord(plainText(job.text), response.url, `[${index}].text`);
      result.employmentType = disclosedEmploymentType(result.title);
      result.sourceRecordId = idValue(job.id);
      result.url = publicUrl(job.hostedUrl);
      result.applicationUrl = publicUrl(job.applyUrl) ?? result.url;
      result.companyName = companyName(request.source);
      const description = leverDescription(job);
      if (description) { result.description = description; result.completeness = 'detail'; result.evidence.push({ field: 'description', selector: `[${index}].descriptionPlain`, sourceUrl: response.url }); }
      const { primary, additional: locations } = leverLocations(job);
      if (primary && !locations.includes(primary)) locations.unshift(primary);
      const country = typeof job.country === 'string' && /^[A-Za-z]{2}$/.test(job.country) ? job.country.toUpperCase() : undefined;
      result.workMode = workMode(job.workplaceType);
      if (result.workMode === 'remote') result.remoteEligibleRegions = [...new Set(locations)];
      else result.locations = [...new Set(locations)].flatMap(raw => {
        const places = sourcePlaces(raw);
        return raw === primary && country && places.length === 1 ? [sourcePlace(places[0]!.raw, country)] : places;
      });
      if (locations.length) result.evidence.push({ field: result.workMode === 'remote' ? 'remoteEligibleRegions' : 'locations', selector: `[${index}].categories`, sourceUrl: response.url });
      const salary = leverSalary(job.salaryRange);
      if (salary) {
        result.compensations = [salary];
        result.evidence.push({ field: 'compensations', selector: `[${index}].salaryRange`, quote: salary.raw, sourceUrl: response.url });
        result.warnings.push('Structured salary range does not disclose tax basis or guaranteed fixed/variable composition.');
      }
      if (typeof job.createdAt === 'number' && Number.isSafeInteger(job.createdAt) && job.createdAt >= 0 && job.createdAt <= 8.64e15) {
        result.sourcePublishedRaw = String(job.createdAt);
        result.sourcePublishedAt = new Date(job.createdAt).toISOString();
      }
      return result;
    });
    const selected = allocateDownloadedRecordQuota(downloaded, request, limit);
    return page(request, selected.records, { fetchedRecords: response.data.length,
      ...(response.data.length >= limit ? { nextCursor: String(skip + response.data.length) } : {}),
      partial: response.data.length > limit || selected.invalidRecords > 0,
      stopReason: response.data.length > limit ? 'record-limit' : 'source-error',
      ...(selected.invalidRecords ? { warning: `${selected.invalidRecords} downloaded source records failed validation and were omitted; enumeration is partial.` } : {}),
    });
  },
};
