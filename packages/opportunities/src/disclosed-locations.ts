import aliases from "../../../config/geography/china-administrative/text-aliases.json" with { type: "json" };
import catalog from "../../../config/geography/china-administrative/catalog.json" with { type: "json" };

type CityLabel = { city: string; region: string };
const municipalities = new Set(["11", "12", "31", "50"]);
const provinces = catalog.map(province => province.name);
const cityLabels = new Map<string, CityLabel | null>();
const cityBoundaryAliases = new Set<string>();
for (const province of catalog) {
  if (["71", "81", "82"].includes(province.code)) continue;
  const provinceAliases = aliases.provinces.find(item => item.code === province.code)?.aliases ?? [];
  const municipal = municipalities.has(province.code);
  const cities = municipal ? [province] : (province.children ?? []).filter(city => city.name.endsWith("市"));
  for (const city of cities) {
    const short = city.name.slice(0, -1);
    const cityAliases = aliases.cities.find(item => item.code === city.code);
    const standalone = municipal ? provinceAliases : cityAliases?.aliases ?? [];
    const labels = [city.name, ...standalone, ...(!provinces.includes(short + "省") ? [short] : [])];
    for (const label of labels) {
      const key = label.toLowerCase();
      cityLabels.set(key, cityLabels.has(key) ? null : { city: city.name, region: province.name });
    }
    // A parent-required alias still can distinguish two list segments but cannot assign a particular city.
    for (const label of cityAliases?.parentRequiredAliases ?? []) cityBoundaryAliases.add(label.toLowerCase());
  }
}
const explicitLabels = [...cityLabels.keys()].filter(label => label.endsWith("市")).sort((a, b) => b.length - a.length);

/** Identify a uniquely disclosed domestic city. Abbreviations are accepted only as standalone labels. */
export function disclosedChinaCity(value: string): CityLabel | undefined {
  const text = value.trim().normalize("NFKC");
  const first = text.split(/[\s,·:()\-—]/u, 1)[0]!;
  const bare = cityLabels.get(text.toLowerCase()) ?? cityLabels.get(first.toLowerCase());
  if (bare) return bare;
  if (!/^[\p{Script=Han}].*市/u.test(text)) return undefined;
  const province = provinces.find(name => text.startsWith(name) && !name.endsWith("市"));
  const city = explicitLabels.find(label => (province ? text.slice(province.length) : text).startsWith(label));
  const match = city ? cityLabels.get(city) : undefined;
  return match && (!province || province === match.region) ? match : undefined;
}

/** Split explicit lists and adjacent known places without treating a district or an address fragment as a second office. */
export function splitDisclosedLocationText(raw: string): string[] {
  const result: string[] = [];
  for (const list of raw.split(/[、;；|\r\n]+/u)) {
    let current = "", hasCity = false;
    const parts = list.split(/(\s*[,，·/]\s*)/u);
    for (let index = 0; index < parts.length; index += 2) {
      const value = parts[index]!.trim();
      if (!value) continue;
      const city = disclosedChinaCity(value) || cityBoundaryAliases.has(value.normalize("NFKC").toLowerCase());
      const separator = parts[index - 1] ?? "";
      const separate = current && (hasCity && city
        || /\s\/\s/u.test(separator) && !/^\d/u.test(value) && !/\d$/u.test(current));
      if (separate) { result.push(current); current = ""; hasCity = false; }
      current += current ? separator + value : value;
      hasCity ||= Boolean(city);
    }
    if (current) result.push(current);
  }
  return result.length ? result : [raw];
}
