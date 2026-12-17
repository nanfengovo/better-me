import aliases from "../../../config/geography/china-administrative/text-aliases.json" with { type: "json" };
import catalog from "../../../config/geography/china-administrative/catalog.json" with { type: "json" };
import countries from "../../../config/geography/countries.json" with { type: "json" };
import { splitDisclosedLocationText } from "./disclosed-locations.js";
import { normalizeGeographicName } from "./geocoding.js";
import type { JobLocation } from "./schema.js";

const provinces = new Set<string>();
const districts = new Map<string, readonly string[] | null>();
const cities = new Map<string, { terms: readonly string[]; districtNames: Set<string> } | null>();
for (const province of catalog) {
  const provinceAliases = aliases.provinces.find(entry => entry.code === province.code)?.aliases ?? [];
  const provinceTerms = [province.name, province.name.replace(/[省市]$/u, ""), ...provinceAliases].map(normalizeGeographicName);
  for (const label of provinceTerms) provinces.add(label);
  const municipal = province.name.endsWith("市");
  const municipalDistricts = new Set<string>();
  for (const city of province.children) {
    const cityAliases = aliases.cities.find(entry => entry.code === city.code)?.aliases ?? [];
    const cityTerms = municipal ? provinceTerms : [city.name, city.name.replace(/市$/u, ""), ...cityAliases].map(normalizeGeographicName);
    const parents = Object.freeze([...new Set([...provinceTerms, ...cityTerms])]);
    const districtNames = municipal ? municipalDistricts : new Set<string>();
    if (municipal || city.name.endsWith("市")) {
      for (const term of new Set(cityTerms)) {
        if (!municipal && catalog.some(other => other.name === term + "省")) continue;
        cities.set(term, cities.has(term) && !municipal ? null : { terms: parents, districtNames });
      }
    }
    for (const district of city.children) {
      if (!district.name.endsWith("区") || district.name === "市辖区") continue;
      const eligible = district.code.length === 6 && (municipal || !city.name.endsWith("直辖县级行政区划"));
      if (eligible) districtNames.add(district.name);
      // A duplicate anywhere in the directory, including a township, is ambiguous.
      districts.set(district.name, eligible && !districts.has(district.name) ? Object.freeze([district.name, ...parents]) : null);
    }
  }
}
// A shortened prefecture name can also be a district in a different city.
for (const district of districts.keys()) cities.delete(district.slice(0, -1));

/** Only exact standalone names may contribute parent terms to harvest filtering. */
export function standaloneDistrictScopeTerms(raw: string): readonly string[] | undefined {
  return districts.get(raw) ?? undefined;
}

/** Check one disclosed office at a time. A known country must not re-enable a contradictory raw substring. */
export function hasConflictingChinaPlaces(value: string, location?: JobLocation): boolean {
  const parts = normalizeGeographicName(value).split(/[\s,·•:–—-]+/u).flatMap(part => {
    // Split only a complete administrative label. Leave employer and street text untouched.
    const joined = /^(?:(\p{Script=Han}{2,}?省))?(\p{Script=Han}{2,}?市)(\p{Script=Han}{2,}(?:区|县))?$/u.exec(part);
    return joined ? joined.slice(1).filter(Boolean) : [part];
  });
  const city = parts.map(part => cities.get(part)).find(Boolean);
  if (!city) return false;
  const conflict = (part: string) => (cities.has(part) || provinces.has(part)) && !city.terms.includes(part)
    || districts.has(part) && !city.districtNames.has(part);
  if (parts.some(conflict)) return true;
  return [location?.region, location?.city, location?.district].some(part => part && conflict(normalizeGeographicName(part)));
}

function completeLocationTerms(raw: string): readonly string[] | undefined {
  const standalone = standaloneDistrictScopeTerms(raw) ?? cities.get(raw)?.terms;
  if (standalone) return standalone;
  const country = /^([^,]+),\s*(?:([^,]+),\s*)?china(?:\s*\((?:hybrid|on-site|remote)\))?$/u.exec(raw);
  if (country) {
    const terms = cities.get(country[1]!.trim())?.terms;
    if (!country[2] || terms?.includes(country[2].trim())) return terms;
  }
  // Accept only a complete city/district pair whose parent matches the
  // directory. A bare substring of a road or employer is not city evidence.
  const pair = /^([^·•–—-]+)[·•–—-]([^·•–—-]+)$/u.exec(raw)
    ?? /^(\p{Script=Han}{2,}?市)(\p{Script=Han}{2,}区)$/u.exec(raw);
  if (!pair) return;
  const city = cities.get(pair[1]!.trim()), district = pair[2]!.trim();
  if (city?.districtNames.has(district)) return [...city.terms, district];
}

// An OCR abbreviation is meaningful only beside its city. 北戴河, for example,
// could refer to either 北戴河区 or 北戴河新区 within the same city.
function phoneDistrictName(names: ReadonlySet<string>, label: string): string | undefined {
  if (names.has(label)) return label;
  if (!/^\p{Script=Han}{2,}$/u.test(label)) return;
  const matches = [label + "区", label + "新区"].filter(name => names.has(name) && name.replace(/新?区$/u, "") === label);
  return matches.length === 1 ? matches[0] : undefined;
}

let foreignLabels: string[] | undefined;
function phoneLocationTerms(raw: string): readonly string[] | undefined {
  // OCR may combine adjacent columns. Only accept a separate final city or a
  // city followed immediately by its own district, never a company substring.
  const columns = raw.split(/[\s·•:–—-]+/u);
  const city = columns.find(value => cities.has(value));
  if (!city || columns.filter(value => cities.has(value)).length !== 1) return;
  const label = columns[columns.indexOf(city) + 1];
  const reference = cities.get(city);
  if (!reference || columns.some(value => value !== city && value !== label
    && (districts.has(value) || phoneDistrictName(reference.districtNames, value)
      || /[\p{Script=Han}]{2}(?:省|市|区|县|自治州)/u.test(value)))) return;
  const district = label && phoneDistrictName(reference.districtNames, label);
  if (label ? !district : !raw.endsWith(" " + city)) return;
  if (!foreignLabels) {
    const labels = ["zh", "en"].map(locale => new Intl.DisplayNames([locale], { type: "region" }));
    foreignLabels = countries.countries.filter(code => code !== "CN")
      .flatMap(code => labels.map(names => normalizeGeographicName(names.of(code) ?? code)));
  }
  if (/\b(?:us|usa|uk|hk|tw|mo)\b|[、/;；|]/u.test(raw) || foreignLabels.some(value => raw.includes(value))) return;
  return district ? [...reference.terms, district] : reference.terms;
}

/** Scope evidence is transient. It never supplies a stored city, map position, address or country. */
export function disclosedChinaScopeTerms(location: JobLocation): readonly string[] | undefined {
  if (location.userResolution || location.officeResolution || location.countryCode && location.countryCode !== "CN"
    || location.regionId || location.coordinates) return;
  const raw = normalizeGeographicName(location.raw);
  if (location.district && normalizeGeographicName(location.district) !== raw) return;
  const structured = [location.city, location.region].filter((s): s is string => !!s).map(normalizeGeographicName);
  if (!structured.length) {
    const complete = completeLocationTerms(raw);
    if (complete) return complete;
  }
  if (location.evidence.some(e => /^phone-vision-ocr:[a-f0-9]{12}$/iu.test(e.selector ?? "") && e.quote
    && (e.quote === location.raw || splitDisclosedLocationText(e.quote).includes(location.raw)))) {
    const terms = phoneLocationTerms(raw);
    if (terms && structured.every(part => terms.includes(part))) return terms;
  }
  return;
}
