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


const UNAMBIGUOUS_GLOBAL_CITIES: ReadonlyMap<string, { countryCode: string; city: string }> = new Map(
  [
    ["paris", "FR", "Paris"],
    ["lyon", "FR", "Lyon"],
    ["toulouse", "FR", "Toulouse"],
    ["berlin", "DE", "Berlin"],
    ["munich", "DE", "Munich"],
    ["münchen", "DE", "Munich"],
    ["munchen", "DE", "Munich"],
    ["hamburg", "DE", "Hamburg"],
    ["stuttgart", "DE", "Stuttgart"],
    ["düsseldorf", "DE", "Düsseldorf"],
    ["dusseldorf", "DE", "Düsseldorf"],
    ["frankfurt", "DE", "Frankfurt"],
    ["nuremberg", "DE", "Nuremberg"],
    ["nürnberg", "DE", "Nuremberg"],
    ["cologne", "DE", "Cologne"],
    ["köln", "DE", "Cologne"],
    ["london", "GB", "London"],
    ["oxford", "GB", "Oxford"],
    ["bristol", "GB", "Bristol"],
    ["manchester", "GB", "Manchester"],
    ["edinburgh", "GB", "Edinburgh"],
    ["amsterdam", "NL", "Amsterdam"],
    ["utrecht", "NL", "Utrecht"],
    ["rotterdam", "NL", "Rotterdam"],
    ["eindhoven", "NL", "Eindhoven"],
    ["zürich", "CH", "Zürich"],
    ["zurich", "CH", "Zürich"],
    ["lausanne", "CH", "Lausanne"],
    ["geneva", "CH", "Geneva"],
    ["genève", "CH", "Geneva"],
    ["basel", "CH", "Basel"],
    ["bern", "CH", "Bern"],
    ["vienna", "AT", "Vienna"],
    ["wien", "AT", "Vienna"],
    ["dublin", "IE", "Dublin"],
    ["stockholm", "SE", "Stockholm"],
    ["copenhagen", "DK", "Copenhagen"],
    ["oslo", "NO", "Oslo"],
    ["helsinki", "FI", "Helsinki"],
    ["madrid", "ES", "Madrid"],
    ["barcelona", "ES", "Barcelona"],
    ["milan", "IT", "Milan"],
    ["milano", "IT", "Milan"],
    ["rome", "IT", "Rome"],
    ["roma", "IT", "Rome"],
    ["warsaw", "PL", "Warsaw"],
    ["prague", "CZ", "Prague"],
    ["lisbon", "PT", "Lisbon"],
    ["brussels", "BE", "Brussels"],
    ["tokyo", "JP", "Tokyo"],
    ["osaka", "JP", "Osaka"],
    ["seoul", "KR", "Seoul"],
    ["toronto", "CA", "Toronto"],
    ["vancouver", "CA", "Vancouver"],
    ["montreal", "CA", "Montreal"],
    ["sydney", "AU", "Sydney"],
    ["melbourne", "AU", "Melbourne"],
  ].map(([key, countryCode, city]) => [normalizeGeographicName(key!), { countryCode: countryCode!, city: city! }]),
);

const NATIVE_COUNTRY_SYNONYMS: ReadonlyMap<string, string> = new Map(
  [
    ["schweiz", "CH"],
    ["suisse", "CH"],
    ["svizzera", "CH"],
    ["deutschland", "DE"],
    ["österreich", "AT"],
    ["osterreich", "AT"],
    ["nederland", "NL"],
    ["españa", "ES"],
    ["italia", "IT"],
    ["polska", "PL"],
  ].map(([name, code]) => [normalizeGeographicName(name!), code!]),
);

function resolveExtendedCountryToken(value: string): string | undefined {
  return resolveSourceCountryCode(value) ?? NATIVE_COUNTRY_SYNONYMS.get(normalizeGeographicName(value));
}

const US_STATE_CODES = new Set([
  "AK", "AL", "AR", "AZ", "CA", "CO", "CT", "DC", "FL", "GA",
  "HI", "IA", "ID", "IL", "IN", "KS", "KY", "LA", "MA", "MD",
  "ME", "MI", "MN", "MO", "MS", "MT", "NC", "ND", "NE", "NH",
  "NJ", "NM", "NV", "NY", "OH", "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VA", "VT", "WA", "WI", "WV", "WY",
]);

/** Resolve only separately named countries and exact aliases of catalogued cities. */
export function sourcePlace(raw: string, primaryCountry?: string): SourceRecordLocation {
  const parts = raw.split(/[,，]/).map(part => part.trim()).filter(Boolean);
  const name = parts[0];
  const trailing = parts.at(-1);
  const area = name && !resolveExtendedCountryToken(name) ? resolvePlatformSearchRegion(name) : undefined;
  const local = name && disclosedChinaCity(name);
  const globalCity = name && !local && !area ? UNAMBIGUOUS_GLOBAL_CITIES.get(normalizeGeographicName(name)) : undefined;
  let explicit: string | undefined;
  if (trailing) {
    if (parts.length >= 2 && /^[A-Za-z]{2}$/.test(trailing)) {
      const code = trailing.toUpperCase();
      if (globalCity && globalCity.countryCode === code) {
        explicit = code;
      } else if (US_STATE_CODES.has(code)) {
        explicit = "US";
      } else {
        explicit = resolveExtendedCountryToken(trailing);
      }
    } else if (!/^[A-Za-z]{2}$/.test(trailing)) {
      explicit = resolveExtendedCountryToken(trailing);
    }
  }
  if (!explicit && parts.length === 1) {
    const remoteMatch = /^(?:remote|hybrid)\s*[-–—:(（]\s*([A-Za-z]{2}|[A-Za-z\s]{3,32})[)）]?$/i.exec(raw.trim());
    if (remoteMatch?.[1]) explicit = resolveSourceCountryCode(remoteMatch[1].trim());
    if (!explicit) {
      const zhTokens = raw.trim().split(/\s+/u).filter(Boolean);
      if (zhTokens.length >= 2) {
        const leadingCountry = resolveExtendedCountryToken(zhTokens[0]!);
        if (leadingCountry) explicit = leadingCountry;
      }
    }
  }
  const countryCode = explicit ?? (primaryCountry ? resolveSourceCountryCode(primaryCountry) : undefined)
    ?? area?.countryCode ?? (local ? "CN" : undefined)
    ?? (globalCity && (!explicit || explicit === globalCity.countryCode) ? globalCity.countryCode : undefined);
  const city = area?.countryCode === countryCode
    ? area?.name
    : local && countryCode === "CN"
      ? local.city
      : globalCity && globalCity.countryCode === countryCode
        ? globalCity.city
        : undefined;
  return { raw, ...(countryCode ? { countryCode } : {}), ...(city ? { city } : {}) };
}

/** Retain one source location per explicitly disclosed place. */
export function sourcePlaces(raw: string): SourceRecordLocation[] {
  return splitDisclosedLocationText(raw).filter(value => value.trim()).slice(0, 1000).map(value => sourcePlace(value));
}

export { splitDisclosedLocationText };
