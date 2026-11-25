import { normalizeGeographicName, resolveLegacyCountryCode } from "@better-me/opportunities";
import { resolvePlatformSearchRegion } from "./platform-search.js";
import type { SourceRecordLocation } from "./contracts.js";
import countryCatalog from "../../../config/geography/countries.json" with { type: "json" };

const countryCodes = new Set(countryCatalog.countries);
const names = new Map<string, Set<string>>();
const labels = typeof Intl.DisplayNames === "function"
  ? ["en", "zh"].map(locale => new Intl.DisplayNames([locale], { type: "region" })) : [];
for (const code of countryCodes) {
  for (const name of [code, ...labels.map(label => label.of(code)).filter((value): value is string => !!value)]) {
    const key = normalizeGeographicName(name), matches = names.get(key) ?? new Set<string>();
    matches.add(code); names.set(key, matches);
  }
}

/** Exact explicit country fields only. The versioned ISO catalog excludes unknown and regional codes. */
export function resolveSourceCountryCode(value: string): string | undefined {
  const alias = resolveLegacyCountryCode(value);
  if (alias && countryCodes.has(alias)) return alias;
  const matches = names.get(normalizeGeographicName(value));
  return matches?.size === 1 ? [...matches][0] : undefined;
}


/** Resolve only separately named countries and exact aliases of catalogued cities. */
export function sourcePlace(raw: string, primaryCountry?: string): SourceRecordLocation {
  const parts = raw.split(/[,，]/).map(part => part.trim()).filter(Boolean);
  const name = parts[0];
  const trailing = parts.at(-1);
  const explicit = trailing && !/^[A-Za-z]{2}$/.test(trailing) ? resolveSourceCountryCode(trailing) : undefined;
  const area = name && !resolveSourceCountryCode(name) ? resolvePlatformSearchRegion(name) : undefined;
  const countryCode = explicit ?? area?.countryCode ?? (primaryCountry ? resolveSourceCountryCode(primaryCountry) : undefined);
  return { raw, ...(countryCode ? { countryCode } : {}), ...(area && area.countryCode === countryCode ? { city: area.name } : {}) };
}

/** Split a visible multi-city label only when every segment is a known city. */
export function sourcePlaces(raw: string): SourceRecordLocation[] {
  const parts = raw.split(/\s*(?:[·;；、]|\s+\/\s+)\s*/u).map(part => part.trim()).filter(Boolean);
  const places = parts.map(part => sourcePlace(part));
  return places.length > 1 && places.every(place => place.city) ? places : [sourcePlace(raw)];
}
