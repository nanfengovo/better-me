import assert from "node:assert/strict";
import test from "node:test";
import type { OfficialJobDiscoveryCandidate } from "../src/official-job-discovery-contracts.js";
import { rankOfficialJob } from "../src/official-job-discovery.js";
import { assessJobWatchMatch } from "../src/job-watch-match.js";

const base: OfficialJobDiscoveryCandidate = {
  title: "Software Engineer", description: "Required skills\nProduction experience with C#.", company: "Test Laboratory",
  url: "https://example.org/jobs/123", availability: "open", verification: "official-detail", travel: "unknown", matchedSkills: ["C#"],
};
const criteria = { role: "", skills: ["C#"], avoidStrictDegree: true };

test("when requested, product work and engineering improvements outrank an ATS hostname", () => {
  const owner = { ...base, description: "Own the full software lifecycle. Improve code quality and reliability.",
    url: "https://fixture.wd3.myworkdayjobs.com/External/job/post_01", companyScale: "enterprise" as const };
  const generic = { ...base, url: "https://boards.greenhouse.io/fixture/jobs/1234", companyScale: "boutique" as const };
  const preference = { ...criteria, preferProductOwnership: true, preferBoutiqueEmployer: true };
  assert.equal(rankOfficialJob(owner, criteria), rankOfficialJob(generic, criteria));
  assert.ok(rankOfficialJob(owner, preference) > rankOfficialJob(generic, preference));
  assert.ok(rankOfficialJob({ ...owner, educationGate: "strict" }, preference) < rankOfficialJob(generic, preference));
  const lead = { ...owner, verification: "unverified-lead" as const };
  assert.equal(rankOfficialJob(lead, preference), rankOfficialJob({ ...lead, description: undefined }, preference));
});

test("missing education evidence gets no degree boost, explicit flexibility ranks higher", () => {
  const score = (educationGate: OfficialJobDiscoveryCandidate["educationGate"]) => rankOfficialJob({ ...base, educationGate }, criteria);
  assert.equal(score("not-mentioned"), score(undefined));
  assert.equal(score("not-mentioned"), score("unknown"));
  assert.ok(score("friendly") > score("flexible") && score("flexible") > score("not-mentioned"));
  assert.ok(score("strict") < score("unknown"));
  assert.equal(rankOfficialJob({ ...base, educationGate: "strict" }, { ...criteria, avoidStrictDegree: false }), score("unknown"));
});

test("watches mark missing degree evidence for review when the user asked to avoid a degree gate", () => {
  for (const educationGate of [undefined, "not-mentioned", "unknown", "flexible"] as const) {
    assert.equal(assessJobWatchMatch({ ...base, educationGate }, criteria)?.tier, "confirm", String(educationGate));
  }
  assert.equal(assessJobWatchMatch({ ...base, educationGate: "friendly" }, criteria)?.tier, "priority");
  assert.equal(assessJobWatchMatch({ ...base, educationGate: "strict" }, criteria)?.tier, "related");
  assert.equal(assessJobWatchMatch(base, { ...criteria, avoidStrictDegree: false })?.tier, "priority");
});
