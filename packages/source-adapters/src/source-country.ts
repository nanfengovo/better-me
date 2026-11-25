import { disclosedChinaCity, normalizeGeographicName, resolveLegacyCountryCode, splitDisclosedLocationText } from "@better-me/opportunities";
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
  const local = name && disclosedChinaCity(name);
  const countryCode = explicit ?? (primaryCountry ? resolveSourceCountryCode(primaryCountry) : undefined)
    ?? area?.countryCode ?? (local ? "CN" : undefined);
  const city = area?.countryCode === countryCode ? area?.name : local && countryCode === "CN" ? local.city : undefined;
  return { raw, ...(countryCode ? { countryCode } : {}), ...(city ? { city } : {}) };
}

/** Retain one source location per explicitly disclosed place. */
export function sourcePlaces(raw: string): SourceRecordLocation[] {
  return splitDisclosedLocationText(raw).filter(value => value.trim()).slice(0, 1000).map(value => sourcePlace(value));
}

export { splitDisclosedLocationText };
