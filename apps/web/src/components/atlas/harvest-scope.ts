import { hasConflictingChinaPlaces, resolveLegacyCountryCode, standaloneDistrictScopeTerms, type AtlasDataset } from "@better-me/opportunities";
import { resolvePlatformSearchRegion, splitDisclosedLocationText } from "@better-me/source-adapters/browser-contracts";
import countryCatalog from "../../../../../config/geography/countries.json";
import { getChinaProvinces, matchDisclosedChinaCities } from "./china-regions";
import type { LiveHarvestCard, LiveHarvestQuery } from "./live-harvest-view";
import { liveCardIdentity } from "./live-card-identity";
import { attachDisclosedLocation } from "./live-platform-import-utils";
export { harvestCardUrl } from "./live-card-identity";

const normalized = (value: string) => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
function contains(value: string, term: string): boolean {
  const escaped = normalized(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return /[a-z]/i.test(term) ? new RegExp(`(?<![a-z])${escaped}(?![a-z])`, "iu").test(value) : value.includes(normalized(term));
}
const countryNames = [new Intl.DisplayNames(["zh"], { type: "region" }), new Intl.DisplayNames(["en"], { type: "region" })];
const names = countryCatalog.countries.map(code => ({ code, names: countryNames.map(display => display.of(code) ?? code) }));
const mainlandProvinceNames = getChinaProvinces().filter(province => province.catalogAvailable).map(province => province.name);
const countryMatchers = names.flatMap(entry => entry.names.map(name => {
  const escaped = normalized(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = /[a-z]/iu.test(name) ? new RegExp(`(?<![a-z])${escaped}(?![a-z])`, "iu") : undefined;
  return { code: entry.code, name: normalized(name), matches: (raw: string) => pattern ? pattern.test(raw) : raw.includes(normalized(name)) };
}));

export function harvestMarketScope(mode: "domestic" | "global", country: string): Pick<LiveHarvestQuery, "market" | "countryCodes"> {
  return { market: mode, countryCodes: mode === "domestic" ? [...countryCatalog.domesticCountryCodes] : country ? [country] : [] };
}

/** Only the disclosed location field is evidence. Employer names, search intent and HQ are never inputs. */
export function classifyHarvestLocation(location: string | undefined, query: LiveHarvestQuery): "matching" | "outside" | "unknown" {
  if (!query.countryCodes?.length && !query.region && !query.regionGroups?.length) return "matching";
  const raw = location?.trim();
  if (!raw) return "unknown";
  const parts = splitDisclosedLocationText(raw).map(part => classifyDisclosedPlace(normalized(part), query));
  return parts.includes("matching") ? "matching" : parts.includes("unknown") ? "unknown" : "outside";
}

function classifyDisclosedPlace(raw: string, query: LiveHarvestQuery): "matching" | "outside" | "unknown" {
  // A list parser can pick up an adjacent employer label. Check each office
  // separately so a genuine location alongside it can still match.
  if (/(?:公司|集团|合伙企业|[\s,](?:inc(?:orporated)?|corp(?:oration)?|ltd|llc|gmbh)\.?)\s*(?:\([^()]*\))?$/iu.test(raw)) return "unknown";
  // Inner Mongolia and Mongol autonomous administrative names are not Mongolia.
  // Strip only these names from country detection, never from the source evidence.
  const countryText = raw.replace(/内蒙古|inner mongolia|蒙古(?:族)?自治/giu, " ");
  const matched = countryMatchers.filter(entry => entry.matches(countryText));
  const codes = new Set(matched.filter(entry => !matched.some(other => other.code !== entry.code && other.name.length > entry.name.length && other.name.includes(entry.name))).map(entry => entry.code));
  for (const [code, aliases] of [["HK", ["香港", "Hong Kong"]], ["MO", ["澳门", "Macau", "Macao"]], ["TW", ["台湾", "Taiwan"]]] as const) {
    if (aliases.some(alias => contains(raw, alias))) codes.add(code);
  }
  if (codes.has("HK") || codes.has("MO") || codes.has("TW")) codes.delete("CN");
  const parts = raw.split(/[,，/·()（）]+/u);
  for (const [index, part] of parts.entries()) {
    if (/^[a-z]{2}$/iu.test(part.trim()) && index !== parts.length - 1) continue;
    const code = resolveLegacyCountryCode(part);
    if (code) codes.add(code);
  }
  if (/\b(?:usa|united states|u\.s\.)\b/iu.test(raw)) codes.add("US");
  if (/\b(?:uk|united kingdom)\b/iu.test(raw)) codes.add("GB");
  // Do not derive China from a city when an explicit different country is present.
  const districtTerms = !codes.size ? standaloneDistrictScopeTerms(raw) : undefined;
  if (!codes.size && (districtTerms || mainlandProvinceNames.some(name => contains(raw, name)) || /内蒙古|\binner mongolia\b/iu.test(raw)
    || matchDisclosedChinaCities({ countryCode: "CN", raw }).length)) codes.add("CN");
  const configured = query.region ? resolvePlatformSearchRegion(query.region) : undefined;
  const regionIsCountry = query.region && (resolveLegacyCountryCode(query.region)
    || names.find(entry => entry.names.some(name => normalized(name) === normalized(query.region!)))?.code);
  const countryCodes = query.countryCodes?.length ? query.countryCodes : regionIsCountry ? [regionIsCountry] : [];
  if (countryCodes.length) {
    if (!codes.size) return "unknown";
    if (!countryCodes.some(code => codes.has(code))) return "outside";
    if ([...codes].some(code => !countryCodes.includes(code))) return "unknown";
  }
  const groups = query.regionGroups?.length ? query.regionGroups
    : query.region && !regionIsCountry ? [[query.region, ...(configured ? [configured.name, ...configured.aliases] : [])]] : [];
  if (groups.length && codes.has("CN") && hasConflictingChinaPlaces(raw)) return "unknown";
  return groups.every(group => group.some(term => districtTerms
    ? districtTerms.includes(normalized(term)) : contains(raw, term))) ? "matching" : "outside";
}

export function scopeLiveHarvestCards(cards: readonly LiveHarvestCard[], query: LiveHarvestQuery) {
  const matching: LiveHarvestCard[] = [], outside: LiveHarvestCard[] = [], unknown: LiveHarvestCard[] = [];
  const cache = new Map<string | undefined, ReturnType<typeof classifyHarvestLocation>>();
  for (const entry of cards) {
    const card = attachDisclosedLocation(entry.card);
    // Treat a duplicated company field as missing evidence before caching.
    const raw = card.locationText && card.company && normalized(card.locationText) === normalized(card.company)
      ? undefined : card.locationText;
    const classification = cache.get(raw) ?? classifyHarvestLocation(raw, query);
    cache.set(raw, classification);
    (classification === "matching" ? matching : classification === "outside" ? outside : unknown).push(card === entry.card ? entry : { ...entry, card });
  }
  return { matching, outside, unknown };
}

/** Join official platform identities (or exact unknown-source URLs), never employer/title guesses. */
export function selectHarvestIndexJobIds(data: AtlasDataset | null, cards: readonly LiveHarvestCard[]): string[] {
  if (!data) return [];
  const identities = new Set(cards.map(entry => liveCardIdentity(entry.card.url, entry.provider)));
  const listingIds = new Set(data.listings.filter(entry => entry.canonicalUrl && identities.has(liveCardIdentity(entry.canonicalUrl))).map(entry => entry.id));
  return data.jobs.filter(job => job.listingIds.some(id => listingIds.has(id))).map(job => job.id);
}
