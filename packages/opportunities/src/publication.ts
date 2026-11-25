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

function publicationDisclosure(observation: SourceObservation) {
  const raw = observation.sourcePublishedRaw?.trim();
  const calendarDate = raw && calendarDatePattern.test(raw) ? raw : undefined;
  const publishedAt = observation.sourcePublishedAt ?? (raw && TimestampSchema.safeParse(raw).success ? raw : undefined);
  return { raw, calendarDate, publishedAt };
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
  disclosure: { calendarDate?: string; publishedAt?: string }, now: number, timeZone = "Asia/Shanghai",
): number | undefined {
  if (!Number.isFinite(now)) return undefined;
  const { calendarDate, publishedAt } = disclosure;
  if (calendarDate) {
    const calendar = timeZone === "Asia/Shanghai" ? shanghaiCalendar : new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    });
    const age = (dateTimestamp(calendar.format(now)) - dateTimestamp(calendarDate)) / dayMs;
    return Number.isFinite(age) && age >= 0 ? age : undefined;
  }
  const at = publishedAt && TimestampSchema.safeParse(publishedAt).success ? Date.parse(publishedAt) : NaN;
  return Number.isFinite(at) && at <= now ? Math.floor((now - at) / dayMs) : undefined;
}

export function matchPublicationAgeDays(days: number | undefined, filter: string): boolean {
  if (!filter || filter === "ALL") return true;
  if (days === undefined) return false;
  const thresholds: Record<string, number> = { "3d": 3, "7d": 7, "30d": 30, "90d": 90 };
  const max = thresholds[filter];
  return filter === ">90d" ? days > 90 : max === undefined || days <= max;
}
