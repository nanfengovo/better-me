import { CountryCodeSchema, getSearchTermMatchQuality, includesSearchText, normalizeSearchText, splitDisclosedLocationText } from "@better-me/opportunities";
import type { SourceJobRecord, SourceScope } from "./contracts.js";

export type SourceScopeMatch = {
  status: "matched" | "unknown" | "excluded";
  roleMatch: boolean;
  nonRoleMatch: boolean;
};

/** Source interests use the same AND-of-terms semantics as the indexed UI search.
 * OR is retained between separate interests. Place/company constraints stay literal;
 * a country and its city must be disclosed on the same office. */
export function assessSourceScopeMatch(record: SourceJobRecord, scope: SourceScope): SourceScopeMatch {
  const includes = (haystack: string, values: string[]) => !values.length || values.some((term) => includesSearchText(haystack, term));
  const offices = record.locations.map(location => ({
    location,
    fields: [location.region, location.city, ...(splitDisclosedLocationText(location.raw).length === 1 ? [location.raw] : [])]
      .filter((value): value is string => value !== undefined),
  }));
  const matchOfficeTerm = (office: typeof offices[number], term: string) => CountryCodeSchema.safeParse(term).success
    ? office.location.countryCode === term : office.fields.some(field => includesSearchText(field, term));
  const matchesRegion = !scope.regions.length || scope.regions.some(term => offices.some(office => matchOfficeTerm(office, term))
    || !CountryCodeSchema.safeParse(term).success && record.remoteEligibleRegions.some(region => includesSearchText(region, term)));
  const hasLocalOfficeScope = Boolean(scope.countryCodes?.length || scope.regionGroups?.length);
  const matchesOfficeScope = hasLocalOfficeScope ? offices.some(office =>
    (!scope.countryCodes?.length || office.location.countryCode !== undefined && scope.countryCodes.includes(office.location.countryCode))
    && (!scope.regions.length || scope.regions.some(term => matchOfficeTerm(office, term)))
    && (!scope.regionGroups || scope.regionGroups.every(group => group.some(term => matchOfficeTerm(office, term))))
  ) : matchesRegion;
  const officeTexts = record.locations.map(location => [location.raw, location.countryCode, location.region, location.city].filter(Boolean).join(" "));
  const nonRoleMatch = includes(record.companyName ?? "", scope.companyNames) && matchesOfficeScope;
  const fields = [record.title, record.description ?? "", record.companyName ?? "", ...officeTexts].map(normalizeSearchText);
  const roleMatch = !scope.roles.length || scope.roles.some((interest) => {
    const terms = normalizeSearchText(interest).split(" ").filter(Boolean);
    return terms.length > 0 && terms.every((term) => fields.some((field) => getSearchTermMatchQuality(field, term, true) > 0));
  });
  // An unread requirement cannot supply a positive match or prove a negative one.
  const status = !nonRoleMatch ? "excluded" : roleMatch ? "matched" : record.completeness === "detail" ? "excluded" : "unknown";
  return { status, roleMatch, nonRoleMatch };
}

/** Unknown excerpts remain unresolved candidates, never confirmed keyword matches. */
export function locallyMatchesSourceScope(record: SourceJobRecord, scope: SourceScope): boolean {
  return assessSourceScopeMatch(record, scope).status === "matched";
}

export function countSourceScopeMatches(records: readonly SourceJobRecord[], scope: SourceScope): { matched: number; unknown: number; excluded: number } {
  const counts = { matched: 0, unknown: 0, excluded: 0 };
  for (const record of records) counts[assessSourceScopeMatch(record, scope).status]++;
  return counts;
}
