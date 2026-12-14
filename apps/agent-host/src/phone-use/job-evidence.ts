import { createHash } from "node:crypto";
import type { PhoneCollectedJob, PhonePlatform } from "./types.js";

type ReconciledJob = { kind: "new" | "updated" | "unchanged"; job: PhoneCollectedJob };

export function normalizeJobDedupKey(platform: PhonePlatform, title: string, company: string): string {
  const norm = (value: string) => value.replace(/[\u200B-\u200D\uFEFF]/gu, "")
    .normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
  return `${platform}|${norm(title)}|${norm(company)}`;
}

function normalized(value?: string) {
  return (value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/gu, "").replace(/[–—~至]/gu, "-");
}

function salary(value?: string) {
  return normalized(value).replace(/k-(?=\d+(?:\.\d+)?k)/u, "-").replace(/[•*×x-](?=\d{1,2}薪$)/u, "·");
}

function identity(job: PhoneCollectedJob) {
  const [range, months] = salary(job.salaryText).split(/·(?=\d{1,2}薪$)/u);
  return {
    key: normalizeJobDedupKey(job.platform, job.title, job.company),
    place: normalized(job.locationText).replace(/[·•]/gu, ""),
    salary: range,
    months,
    recruiter: normalized(job.recruiterText).replace(/[·•]/gu, ""),
    experience: normalized(job.experienceText),
    education: normalized(job.educationText),
  };
}

type Identity = ReturnType<typeof identity>;

function variantId(id: string, observed: Identity) {
  const suffix = createHash("sha256").update(JSON.stringify([id, observed])).digest("hex").slice(0, 16);
  return `phone-job-${suffix}`;
}

function separateRows(left: PhoneCollectedJob, right: PhoneCollectedJob) {
  return left.screenshotHash === right.screenshotHash && left.capturedAt === right.capturedAt &&
    left.bbox && right.bbox && (left.bbox[3] <= right.bbox[1] || right.bbox[3] <= left.bbox[1]);
}

function conflicts(left: Identity, right: Identity) {
  return (Object.keys(left) as Array<keyof Identity>).some(key =>
    left[key] && right[key] && left[key] !== right[key]);
}

function sharedSkills(a: PhoneCollectedJob, b: PhoneCollectedJob) {
  const incidental = /^(?:\d+(?:-\d+)?人(?:以上|以下)?|.*融资|已上市|未上市|不限|本科|大专|硕士|博士|.*年(?:以上|以下)?)$/u;
  const tags = new Set(a.tags.map(normalized).filter(tag => tag && !incidental.test(tag)));
  return new Set(b.tags.map(normalized).filter(tag => tags.has(tag))).size;
}

// List IDs contain the location. A clipped footer can therefore assign two
// IDs to one posting. Require independent anchors before joining across IDs.
function corroborates(previous: PhoneCollectedJob, current: PhoneCollectedJob, left: Identity, right: Identity) {
  if (!previous.company.trim() || /^(?:某|保密|未知|未披露|匿名|confidential)/iu.test(previous.company)) return false;
  if (!left.salary || !right.salary || /面议/u.test(left.salary)) return false;
  if (left.recruiter && right.recruiter && !/^(?:hr|招聘者|人事|招聘经理|猎头)$/iu.test(left.recruiter)) return true;
  return Boolean(left.experience && right.experience && left.education && right.education &&
    sharedSkills(previous, current) >= 2);
}

function enrich(previous: PhoneCollectedJob, current: PhoneCollectedJob): ReconciledJob {
  const job = { ...previous };
  const fields = ["locationText", "recruiterText", "experienceText", "educationText", "salaryText", "jdText"] as const;
  for (const field of fields) {
    if (!job[field]?.trim() && current[field]?.trim()) job[field] = current[field];
  }
  if (!/\d薪$/u.test(salary(previous.salaryText)) && /\d薪$/u.test(salary(current.salaryText))) {
    job.salaryText = current.salaryText;
  }
  const existingTags = new Set(previous.tags.map(normalized));
  const tags = [...previous.tags];
  for (const tag of current.tags) {
    if (tags.length >= 50) break; // PhoneCapturedCardSchema import limit.
    const key = normalized(tag);
    if (!key || existingTags.has(key)) continue;
    existingTags.add(key);
    tags.push(tag);
  }
  if (tags.length === previous.tags.length && fields.every(field => job[field] === previous[field])) {
    return { kind: "unchanged", job: previous };
  }
  job.tags = tags;
  job.cardText = [...new Set([previous.cardText, current.cardText].flatMap(text => text.split("\n")))].join("\n");
  if (previous.jdText) {
    job.listScreenshotHash = current.listScreenshotHash ?? current.screenshotHash;
  } else {
    job.listScreenshotHash = current.listScreenshotHash ?? previous.screenshotHash;
    job.screenshotHash = current.screenshotHash;
    job.capturedAt = current.capturedAt;
  }
  return { kind: "updated", job };
}

/** Preserve the first ID and manual review when an unambiguous repeat adds evidence. */
export function reconcilePhoneJobEvidence(
  reviewed: ReadonlyMap<string, PhoneCollectedJob>,
  card: PhoneCollectedJob,
): ReconciledJob {
  const current = identity(card);
  const original = reviewed.get(card.id);
  if (original && !conflicts(identity(original), current) &&
      (!separateRows(original, card) || original.cardText === card.cardText)) return enrich(original, card);

  // The parser's ID does not include pay, recruiter or qualifications. Keep
  // conflicting observations distinct, with stable IDs across repeated frames.
  let distinct = card;
  if (original) {
    distinct = { ...card, id: variantId(card.id, current) };
    const variant = reviewed.get(distinct.id);
    if (variant) return enrich(variant, card);
  }

  let match: PhoneCollectedJob | undefined;
  for (const previous of reviewed.values()) {
    if (previous.platform !== card.platform) continue;
    const prior = identity(previous);
    if (conflicts(prior, current) || separateRows(previous, card)) continue;
    // The order of colliding rows can reverse after returning from a detail.
    if (card.id !== variantId(previous.id, current) && !corroborates(previous, card, prior, current)) continue;
    // Two branches of the same employer may advertise identical roles.
    if (match) return { kind: "new", job: distinct };
    match = previous;
  }
  return match ? enrich(match, card) : { kind: "new", job: distinct };
}
