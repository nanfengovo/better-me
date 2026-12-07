import type { FactBase, ProjectedResume } from "@better-me/core";
import { extractResumePrefill } from "../components/atlas/resume-prefill";
import { extractRecommendationProfile, skillsFromResumeTraits } from "./resume-job-recommendations";

const STREET_ADDRESS_OR_UNIT_RE =
  /\d|\b(?:street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|boulevard|blvd\.?|apartment|apt\.?|unit|suite|ste\.?|floor|fl\.?|room|rm\.?|building|bldg\.?)\b|[号弄室栋单元楼层]/i;

const SKILL_ECOSYSTEM_FAMILIES: readonly RegExp[] = [
  /^(?:c#|csharp|\.net(?: core| framework)?|dotnet|asp\.net(?: core)?|ef core|entity framework|blazor)$/i,
  /^(?:java|kotlin|scala|spring|spring boot|spring cloud|jvm|mybatis|hibernate)$/i,
  /^(?:javascript|typescript|js|ts|react(?:\.js)?|next\.?js|vue(?:\.js| ?3)?|nuxt(?:\.js)?|angular|svelte|sveltekit|node\.?js|nestjs|express|vite|tailwind(?: ?css)?)$/i,
  /^(?:python|fastapi|django|flask|pytorch|tensorflow|pandas|numpy|scikit-learn|langchain|llamaindex|vllm)$/i,
  /^(?:go|golang|gin|echo|fiber|grpc|protobuf|kubernetes|k8s|helm|istio|terraform)$/i,
  /^(?:rust|tokio|axum|actix|wasm|webassembly)$/i,
  /^(?:c\+\+|cpp|c|qt|cmake|cuda|opengl|vulkan|webgl|embedded|rtos)$/i,
  /^(?:swift|swiftui|uikit|ios|objective-c)$/i,
  /^(?:android|jetpack compose|flutter|dart|react native)$/i,
  /^(?:ruby|ruby on rails|rails|php|laravel|symfony)$/i,
  /^(?:sql|postgresql|postgres|mysql|clickhouse|spark|pyspark|flink|kafka|dbt|snowflake|airflow)$/i,
];

function isSafeInternationalLocation(rawLocation: string, publicTerm: (term: string) => boolean): boolean {
  const trimmed = rawLocation.trim();
  if (!trimmed || trimmed.length > 48) return false;
  if (!publicTerm(trimmed)) return false;
  if (STREET_ADDRESS_OR_UNIT_RE.test(trimmed)) return false;
  return true;
}

export function resumeDiscoveryCriteria(resume?: ProjectedResume | null, facts?: FactBase | null, direction?: string) {
  // Select by stable IDs so a job-specific version cannot pick up a hidden experience from another version.
  const visible = resume && new Map(resume.experiences.map(exp => [exp.id, new Set(exp.claims.map(claim => claim.id))]));
  const selectedFacts = facts && visible ? { ...facts, experiences: facts.experiences.filter(exp => visible.has(exp.id)).map(exp => ({
    ...exp, claims: exp.claims.filter(claim => visible.get(exp.id)?.has(claim.id)),
  })) } : facts;
  const profile = selectedFacts && extractRecommendationProfile(selectedFacts);
  const prefill = extractResumePrefill(resume, resume ? undefined : facts);
  const privateNames = [facts?.profile.displayName.zh, facts?.profile.displayName.en].filter((name): name is string => Boolean(name?.trim()));
  const publicTerm = (term: string) => term.length <= 80 && !/[\r\n@：:!?！？。]|https?:\/\/|www\.|(?:\d[\s()-]*){7}/i.test(term)
    && !privateNames.some(name => name.length > 1 && term.toLowerCase().includes(name.trim().toLowerCase()));
  const role = [direction, ...(resume?.profile.targetRoles ?? profile?.roles ?? []), resume?.experiences.find(exp => exp.type !== "education")?.title]
    .map(term => term?.trim()).find((term): term is string => Boolean(term && publicTerm(term)));
  const traits = resume?.profile.traits ?? facts?.profile.traits ?? [];
  const skills = [...skillsFromResumeTraits(traits), ...(profile?.skills ?? prefill.skills)]
    .flatMap(skill => skill.split(/\s+\/\s+/)).map(skill => skill.trim()).filter(skill => skill && publicTerm(skill));
  const constraints = (facts?.profile.constraints ?? []).join("；");
  const preferBoutiqueEmployer = /(?:小而美|小而精|精品外企|中小外企|隐形冠军|扁平外企|boutique|small[- ]to[- ]mid)/i.test(constraints);
  const avoidStrictDegree = /(?:不卡学历|学历友好|学历不限|大专|专科|非统招|过滤硬卡学历|equivalent experience|no degree)/i.test(constraints);
  const resolvedLocation = prefill.chinaSelection.provinceCode
    ? prefill.locationName
    : isSafeInternationalLocation(prefill.locationName, publicTerm)
      ? prefill.locationName.trim()
      : undefined;
  return {
    targetRole: role ?? "", skills: [...new Set(skills)].slice(0, 12),
    location: resolvedLocation,
    preferLowTravel: /(?:少|低频|减少|避免|不(?:想|愿|接受|喜欢|要)?|无|零|0)出差|(?:no|minimal|limited) travel/i.test(constraints),
    preferForeignEmployer: preferBoutiqueEmployer || (!/(?:不(?:想去|喜欢|考虑|要)|排除|拒绝)(?:外企|外资企业)/.test(constraints)
      && /(?:^|[，,、；;\s])(?:外企|外资企业)(?:优先|$|[，,、；;\s])|(?:优先|首选|偏好|只考虑|希望去|想去)(?:外企|外资企业)/.test(constraints)),
    ...(preferBoutiqueEmployer ? { preferBoutiqueEmployer: true } : {}),
    ...(avoidStrictDegree ? { avoidStrictDegree: true } : {}),
  };
}

export function uniqueSkills(value: string) {
  const seen = new Set<string>();
  return value.split(/[,，、;；\n]+/).map(term => term.trim()).filter(term => {
    const key = term.toLowerCase();
    if (!term || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function primaryResumeSkills(skills: readonly string[]) {
  const first = skills[0];
  if (!first) return [];
  const family = SKILL_ECOSYSTEM_FAMILIES.find(pattern => pattern.test(first));
  if (family) {
    return skills.filter(skill => family.test(skill)).slice(0, 3);
  }
  return skills.slice(0, 2);
}

