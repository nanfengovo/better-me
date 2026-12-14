import { z } from "zod";
import { TimestampSchema, type SourceListing, type SourceObservation } from "./schema.js";

export const PublicationFilterSchema = z.enum(["3d", "7d", "30d", "90d", ">90d"]);
const calendarDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = 86_400_000;
const shanghaiCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});

function dateTimestamp(date: string): number {
  const at = calendarDatePattern.test(date) ? Date.parse(date + "T00:00:00Z") : NaN;
  return Number.isFinite(at) && !date.startsWith("0000") && new Date(at).toISOString().slice(0, 10) === date ? at : NaN;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * Resolves clean source-disclosed relative publication phrases (e.g. "1 周前", "3 天前",
 * "22 小时前", "2 weeks ago") strictly anchored to `observation.fetchedAt` so age grows
 * honestly over time without treating activity/update labels or HTML fragments as dates.
 */
export function resolveRelativePublicationAt(raw: string | undefined, fetchedAt: string | undefined): string | undefined {
  if (!raw || !fetchedAt) return undefined;
  const text = raw.normalize("NFKC").trim();
  if (!text || text.length > 64 || /[<>]/.test(text) || /更新|活跃|在线|上线|回复|刷新|updated?|active|replied|viewed|promoted/i.test(text)) {
    return undefined;
  }
  const baseMs = Date.parse(fetchedAt);
  if (!Number.isFinite(baseMs)) return undefined;

  if (/^\d{10}$/.test(text)) {
    const sec = Number(text);
    if (sec >= 946_684_800 && sec <= 4_102_444_800) return new Date(sec * 1000).toISOString();
  }
  if (/^\d{13}$/.test(text)) {
    const ms = Number(text);
    if (ms >= 946_684_800_000 && ms <= 4_102_444_800_000) return new Date(ms).toISOString();
  }

  const cleaned = text.replace(/^(?:发布于|发表于|posted(?:\s+on)?|reposted)\s*/i, "").trim();
  if (/^(?:刚刚|今天|今日|just\s+now|today)$/i.test(cleaned)) {
    return new Date(baseMs).toISOString();
  }
  if (/^(?:昨天|昨日|yesterday)$/i.test(cleaned)) {
    return new Date(baseMs - dayMs).toISOString();
  }
  if (/^前天$/.test(cleaned)) {
    return new Date(baseMs - 2 * dayMs).toISOString();
  }
  if (/^半年前$/.test(cleaned)) {
    return new Date(baseMs - 182 * dayMs).toISOString();
  }

  const zhMatch = /^(\d{1,3})\s*(分钟|小时|天|日|周|星期|个月|月|年)前(?:\s*发布)?$/.exec(cleaned);
  if (zhMatch && zhMatch[1] && zhMatch[2]) {
    const count = Number(zhMatch[1]);
    const unit = zhMatch[2];
    const deltaMs = unit === "分钟"
      ? count * MINUTE_MS
      : unit === "小时"
        ? count * HOUR_MS
        : unit === "天" || unit === "日"
          ? count * dayMs
          : unit === "周" || unit === "星期"
            ? count * 7 * dayMs
            : unit === "个月" || unit === "月"
              ? count * 30 * dayMs
              : count * 365 * dayMs;
    return new Date(baseMs - deltaMs).toISOString();
  }

  const enMatch = /^(?:over\s+|almost\s+|about\s+)?(\d{1,3}|a|an)\s+(minute|min|hour|hr|day|week|month|year)s?\s+ago$/i.exec(cleaned);
  if (enMatch && enMatch[1] && enMatch[2]) {
    const count = /^(?:a|an)$/i.test(enMatch[1]) ? 1 : Number(enMatch[1]);
    const unit = enMatch[2].toLowerCase();
    const deltaMs = unit.startsWith("min")
      ? count * MINUTE_MS
      : unit.startsWith("hour") || unit === "hr"
        ? count * HOUR_MS
        : unit === "day"
          ? count * dayMs
          : unit === "week"
            ? count * 7 * dayMs
            : unit === "month"
              ? count * 30 * dayMs
              : count * 365 * dayMs;
    return new Date(baseMs - deltaMs).toISOString();
  }

  return undefined;
}

function publicationDisclosure(observation: SourceObservation) {
  const raw = observation.sourcePublishedRaw?.trim();
  const calendarDate = raw && calendarDatePattern.test(raw) ? raw : undefined;
  const publishedAt = observation.sourcePublishedAt ?? (raw && TimestampSchema.safeParse(raw).success ? raw : undefined);
  const estimatedAt = !calendarDate && !publishedAt ? resolveRelativePublicationAt(raw, observation.fetchedAt) : undefined;
  return { raw, calendarDate, publishedAt, ...(estimatedAt ? { estimatedAt } : {}) };
}

/** Keep source publication separate from capture time and preserve same-read conflicts. */
export function latestListingPublication(listing: SourceListing, observations: ReadonlyMap<string, SourceObservation>) {
  const published = listing.observationIds.flatMap(id => {
    const observation = observations.get(id);
    return observation?.listingId === listing.id && (observation.result === "read" || observation.result === "partial")
      && (observation.sourcePublishedAt || observation.sourcePublishedRaw?.trim()) ? [observation] : [];
  }).sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt) || a.id.localeCompare(b.id));
  const latest = published[0];
  if (!latest) return undefined;
  const observedAt = Date.parse(latest.fetchedAt);
  const disclosures = new Set(published.filter(row => Date.parse(row.fetchedAt) === observedAt).map(row => {
    const { raw, calendarDate, publishedAt } = publicationDisclosure(row);
    return calendarDate ? `date:${calendarDate}` : publishedAt ? `instant:${Date.parse(publishedAt)}` : `raw:${raw}`;
  }));
  return { observation: latest, conflicting: disclosures.size > 1, ...publicationDisclosure(latest) };
}

export function publicationAgeDays(
  disclosure: { calendarDate?: string; publishedAt?: string; estimatedAt?: string }, now: number, timeZone = "Asia/Shanghai",
): number | undefined {
  if (!Number.isFinite(now)) return undefined;
  const { calendarDate, publishedAt, estimatedAt } = disclosure;
  if (calendarDate) {
    const calendar = timeZone === "Asia/Shanghai" ? shanghaiCalendar : new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    });
    const age = (dateTimestamp(calendar.format(now)) - dateTimestamp(calendarDate)) / dayMs;
    return Number.isFinite(age) && age >= 0 ? age : undefined;
  }
  const effectiveAt = publishedAt ?? estimatedAt;
  const at = effectiveAt && TimestampSchema.safeParse(effectiveAt).success ? Date.parse(effectiveAt) : NaN;
  return Number.isFinite(at) && at <= now ? Math.floor((now - at) / dayMs) : undefined;
}

const publicationThresholds: Record<string, number> = { "3d": 3, "7d": 7, "30d": 30, "90d": 90, ">90d": 90 };

/** @internal A plan can be shared until a source instant becomes visible,
 * a disclosed age crosses the filter threshold, or the Shanghai date rolls over.
 * Index all disclosures once per snapshot. Older, superseded disclosures may
 * cause an extra miss but cannot hide a change to the latest disclosure. */
export function createPublicationPlanKey(observations: readonly SourceObservation[]) {
  const instants: number[] = [];
  for (const row of observations) {
    if (!row.sourcePublishedAt && !row.sourcePublishedRaw) continue;
    const { publishedAt, estimatedAt } = publicationDisclosure(row);
    const instant = publishedAt ?? estimatedAt;
    if (!instant) continue;
    const time = Date.parse(instant);
    if (Number.isFinite(time)) instants.push(time);
  }
  instants.sort((a, b) => a - b);
  function countThrough(time: number) {
    let low = 0, high = instants.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (instants[mid]! <= time) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  return (filter: z.infer<typeof PublicationFilterSchema>, time: number) => [
    shanghaiCalendar.format(time), countThrough(time), countThrough(time - (publicationThresholds[filter]! + 1) * dayMs),
  ];
}

export function matchPublicationAgeDays(days: number | undefined, filter: string): boolean {
  if (!filter || filter === "ALL") return true;
  if (days === undefined) return false;
  const max = publicationThresholds[filter];
  return max === undefined || (filter === ">90d" ? days > max : days <= max);
}
