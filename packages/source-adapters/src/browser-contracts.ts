/** Browser-safe schemas and pure matching helpers. No transports, Node builtins or network actions. */
export * from "./contracts.js";
export * from "./mapping-contracts.js";
export * from "./discovery-contracts.js";
export * from "./tencent-contracts.js";
export * from "./smartrecruiters-contracts.js";
export * from "./career-discovery-contracts.js";
export * from "./employer-signal-contracts.js";
export * from "./platform-search.js";
export * from "./local-match.js";
export * from "./reviewed-cards.js";
export * from "./jobposting-jsonld-contracts.js";
export * from "./platform-detail-locations.js";
export * from "./reviewed-detail-locations.js";
export * from "./official-job-discovery-contracts.js";
export * from "./job-watch-contracts.js";
export { describeJobPreferences } from "./official-job-preferences.js";
export {
  parseRecognizedAtsUrl,
  sourceFromCustomAtsUrl,
  type RecognizedPublicAtsBoard,
} from "./boutique-employer-catalog.js";
export { sourcePlaces, splitDisclosedLocationText } from "./source-country.js";
