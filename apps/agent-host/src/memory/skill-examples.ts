import { MemorySkillDocument, type CorrectionMemoryItem } from "@better-me/agent-contracts";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { disclosureViolations, redactDisclosureText } from "../privacy/content-guard.js";
import { digest, splitSentences } from "../tasks/evidence.js";
import { correctionSignals } from "./draft-feedback.js";

const checks = {
  ownership: {
    description: "职责与动词分寸",
    instructions: "Choose an action verb matching the confirmed contribution. Preserve explicit leadership when supported.",
    avoid: "Treating team ownership as personal leadership.",
  },
  metric: {
    description: "指标口径与单位",
    instructions: "Retain the confirmed metric, measurement window, units and attribution when revising this sentence.",
    avoid: "Changing the unit, population or measurement window.",
  },
  environment: {
    description: "运行环境与上线范围",
    instructions: "Keep the observed environment and release stage explicit, using the evidence for this sentence.",
    avoid: "Presenting a test result as a production deployment.",
  },
};

const exampleKey = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim().replace(/[.!。]+$/u, "");

function editPair(note: CorrectionMemoryItem) {
  const target = note.source?.target;
  if (note.origin !== "edit" || note.status !== "active" || !note.scope || target?.kind !== "claim_text" ||
      !note.source?.previousProposal || !["zh", "en"].includes(target.locale)) return;
  const before = splitSentences(note.source.previousProposal);
  const after = splitSentences(note.source.quote);
  // Inserting or removing sentences may shift their alignment. Only take an unambiguous pair.
  if (before.length !== after.length) return;
  const changed = after.flatMap((sentence, index) => correctionSignals(sentence, before[index]).includes(note.focus) ? [index] : []);
  if (changed.length !== 1) return;
  const original = before[changed[0]!]!;
  const edited = after[changed[0]!]!;
  if ([original, edited].some(text => text.length > 240 || containsGitEvidenceSecret(text) ||
    disclosureViolations(text).length || redactDisclosureText(text, []).redactions.length || /[\0\r\n]/u.test(text))) return;
  const beforeKey = exampleKey(original);
  const afterKey = exampleKey(edited);
  if (beforeKey === afterKey) return;
  const projectId = target.experienceId;
  const scope = note.scope;
  const group = digest(["review-edits", scope.workspaceKey, scope.resumeId, projectId, target.locale, note.focus]);
  return { original, edited, beforeKey, afterKey, note, group, projectId, scope, locale: target.locale };
}

type Pair = NonNullable<ReturnType<typeof editPair>>;

/** Rebuilt from the task journal for every preview and activation. No copied examples survive revocation. */
export function skillCandidates(notes: CorrectionMemoryItem[]) {
  const groups = new Map<string, Pair[]>();
  const recent = [...notes].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
    a.reference.id.localeCompare(b.reference.id));
  for (const note of recent) {
    const pair = editPair(note);
    if (!pair) continue;
    const rows = groups.get(pair.group) ?? [];
    // A paraphrase in a retried task is not an independent correction. An
    // example cannot also serve as the counterexample of this same rule.
    if (rows.length === 3 || rows.some(previous => previous.note.sourceTaskId === note.sourceTaskId ||
        (pair.beforeKey === previous.beforeKey && pair.afterKey === previous.afterKey) ||
        pair.beforeKey === previous.afterKey || pair.afterKey === previous.beforeKey)) continue;
    rows.push(pair);
    groups.set(pair.group, rows);
  }
  return [...groups.values()].flatMap(rows => {
    if (rows.length !== 3) return [];
    const { note, group, scope, projectId, locale } = rows[0]!;
    const rule = checks[note.focus];
    const parsed = MemorySkillDocument.safeParse({
      name: "review-" + note.focus + "-" + group.slice(0, 10),
      trigger: "resume_tailor", locale, projectId,
      description: rule.description, instructions: rule.instructions,
      examples: rows.map(row => row.edited), counterexamples: rows.map(row => row.original),
    });
    if (!parsed.success) return [];
    return [{
      skill: { group, scope, sourceReferences: rows.map(row => row.note.reference) },
      document: parsed.data,
      // The reusable procedure is the only part the model may see. The examples are for local human review.
      guidance: { ...parsed.data, examples: undefined, counterexamples: [rule.avoid] },
    }];
  });
}
