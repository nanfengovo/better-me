import { normalizeSearchText } from "@better-me/opportunities";
import {
  PLATFORM_SEARCH_PROVIDERS, PlatformSearchError, buildPlatformSearchRequest, resolvePlatformSearchRegion,
} from "@better-me/source-adapters/browser-contracts";
import codes from "../../../../../config/geography/countries.json";
import { liveBatchPageBudget } from "../../lib/live-search-budgets";
import { countryName } from "./atlas-filter-presets";
import { buildChinaRegionFilter, type ChinaRegionSelection } from "./china-regions";
import type { HarvestRunInput } from "./harvest-checkpoint";

type SearchLocation = {
  mode: HarvestRunInput["view"]["mode"];
  country: string;
  region: string;
  regionText: string;
  regionLabel: string;
  chinaSelection: ChinaRegionSelection;
};

export function createAtlasSearchPlan(input: SearchLocation & {
  keyword: string;
  companyName?: string;
  configuredCompanies?: string[];
  sourceId?: string;
  depth: HarvestRunInput["depth"];
}) {
  const { mode, country, region, regionText, regionLabel, depth } = input;
  const domestic = mode === "domestic";
  const china = buildChinaRegionFilter(input.chinaSelection);
  const chineseCity = china.selectedCity?.isGrouping && ["11", "12", "31", "50"].includes(china.selectedProvince?.code ?? "")
    ? china.selectedProvince?.name : china.selectedCity?.name;
  const platformCity = domestic ? chineseCity ?? china.selectedProvince?.name ?? "" : regionText.trim() || regionLabel;
  const countryCode = domestic ? china.workCountryCodes[0] ?? "CN" : country;
  const districtCode = domestic ? china.selectedDistrict?.code : undefined;
  const district = domestic ? china.selectedDistrict?.name : undefined;
  const keyword = input.keyword.trim();
  const companyName = input.companyName?.trim() || (keyword && input.configuredCompanies?.find(name =>
    normalizeSearchText(name) === normalizeSearchText(keyword))) || undefined;
  const platformKeyword = [companyName, keyword && (!companyName || normalizeSearchText(keyword) !== normalizeSearchText(companyName)) ? keyword : ""]
    .filter(Boolean).join(" ");
  const countryCodes = domestic
    ? [...(china.workCountryCodes.length ? china.workCountryCodes : codes.domesticCountryCodes)]
    : country ? [country] : [];
  const scope = Object.freeze({
    roles: Object.freeze(keyword && (!companyName || normalizeSearchText(keyword) !== normalizeSearchText(companyName)) ? [keyword] : []),
    companyNames: Object.freeze(companyName ? [companyName] : []),
    regions: Object.freeze(domestic ? china.sourceRegions : platformCity ? [platformCity] : country ? [country] : []),
    countryCodes: Object.freeze(countryCodes),
    regionGroups: Object.freeze(domestic && district ? china.workRegionGroups.map(group => Object.freeze(group)) : []),
  });
  const harvestInput = Object.freeze({
    keyword: platformKeyword,
    ...(companyName ? { companyName } : {}),
    region: platformCity || (countryCode ? countryName(countryCode) : ""),
    ...(domestic ? { chinaSelection: Object.freeze({ ...input.chinaSelection }) } : {}),
    depth,
    maxPages: liveBatchPageBudget(depth),
    view: Object.freeze({ mode, country, region, regionText }),
  });
  return Object.freeze({ keyword, companyName, sourceId: input.sourceId, scope, harvestInput,
    platform: Object.freeze({ keyword: platformKeyword, regionText: platformCity, countryCode, districtCode }),
    district,
  });
}

/** Use one canonical request for direct links, opening the browser, resuming and cancelling. */
export function planAtlasPlatformSearch({ keyword, regionText, countryCode, districtCode }: ReturnType<typeof createAtlasSearchPlan>["platform"]) {
  const text = regionText.trim();
  const country = countryCode.trim().toUpperCase();
  const region = resolvePlatformSearchRegion(text || country);
  const regionError = (text || country) && !region ? "unknown" : region && country && region.countryCode !== country ? "mismatch" : undefined;
  return {
    region, regionError,
    searches: PLATFORM_SEARCH_PROVIDERS.map(provider => {
      if (regionError) return { provider };
      try {
        const request = buildPlatformSearchRequest({ provider: provider.id, keyword,
          ...(region ? { regionId: region.id } : {}), ...(districtCode ? { districtCode } : {}) });
        return { provider, request };
      } catch (error) {
        return { provider, error: error instanceof PlatformSearchError ? error.code : "invalid-input" };
      }
    }),
  };
}
