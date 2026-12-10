import type { OfficialJobDiscoveryCandidate, WebJobDiscoveryState } from "@better-me/source-adapters";

type Cursor = Omit<WebJobDiscoveryState, "visited" | "knownCompanies" | "knownJobs" | "structuredJobs" | "listings" | "searched" | "backgroundChecked"> & {
  visited: string[]; knownCompanies: string[]; knownJobs: [string, OfficialJobDiscoveryCandidate][];
  structuredJobs: string[]; listings: [string, { url: string; links: string[]; kind: "html-list" | "sitemap-urlset" }][];
  searched: string[]; backgroundChecked: string[];
};
export function encodeCursor(state: WebJobDiscoveryState) {
  const cursor: Cursor = { ...state, visited: [...state.visited], knownCompanies: [...state.knownCompanies],
    knownJobs: [...state.knownJobs], structuredJobs: [...state.structuredJobs], listings: [...state.listings],
    searched: [...state.searched], backgroundChecked: [...state.backgroundChecked] };
  return JSON.stringify(cursor);
}
export function decodeCursor(raw: string): WebJobDiscoveryState {
  const cursor: Cursor = JSON.parse(raw);
  return { ...cursor, visited: new Set(cursor.visited), knownCompanies: new Set(cursor.knownCompanies),
    knownJobs: new Map(cursor.knownJobs), structuredJobs: new Set(cursor.structuredJobs), listings: new Map(cursor.listings),
    searched: new Set(cursor.searched), backgroundChecked: new Set(cursor.backgroundChecked) };
}
