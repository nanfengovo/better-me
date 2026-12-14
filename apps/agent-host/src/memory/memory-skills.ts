import { MemorySkillDocument, type CorrectionMemoryItem, type MemorySkillCommand, type MemorySkillItem, type MemorySkillView,
  type TaskMemoryReference, type TaskMemoryScope, type WritingMemoryBinding } from "@better-me/agent-contracts";
import type { StudioArtifactStore, StudioRecord } from "../career-studio/storage.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";
import type { CorrectionMemories, CorrectionTarget } from "./correction-memories.js";
import { skillCandidates } from "./skill-examples.js";

type Skill = Pick<MemorySkillItem, "group" | "scope" | "sourceReference" | "sourceReferences" | "document">;
type Choice = { version: string | null; previous?: string[] };
const namespace = "career-metric-skill";
const selection = "career-metric-skill-selection";
export const metricSkillQuestion = "复核指标的测试或生产环境、统计口径、单位及本人分工。按已授权原始记录确认，缺项写未知。";
const invalid = (): never => { throw new CareerTaskError("memory_skill_invalid_document", 422); };

export function stageSkillCandidates(store: StudioArtifactStore, notes: CorrectionMemoryItem[]) {
  for (const { skill } of skillCandidates(notes)) {
    const id = digest([namespace, skill]);
    if (!store.get(namespace, id)) store.put<Skill>(namespace, id, 0, skill);
  }
}

// SKILL.md deliberately supports only scalar front matter, prose and a list of negative examples.
export function parseMemorySkill(markdown: string): MemorySkillDocument {
  const text = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  if (!text.startsWith("---\n") || containsGitEvidenceSecret(text) || /(?:\x60{3}|<script\b|<iframe\b|\0)/iu.test(text)) invalid();
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) return invalid();
  const meta: Record<string, string> = Object.create(null);
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^(name|description|trigger|locale|projectId):[ \t]+(.+)$/u.exec(line);
    if (!match || meta[match[1]!]) return invalid();
    meta[match[1]!] = match[2]!.trim();
  }
  const [body, negatives, extra] = text.slice(end + 5).split(/^##\s+(?:Counterexamples|反例约束|反例)\s*$/imu);
  if (extra !== undefined || !negatives) return invalid();
  const [prose, exampleSection] = (body ?? "").split(/^##\s+(?:Examples|范例)\s*$/imu);
  const examples = exampleSection?.trim().split("\n").filter(Boolean).map(line => line.replace(/^[-*]\s+/, "").trim());
  const instructions = prose?.replace(/^##\s+(?:Instructions|检查指令)\s*$/imu, "").trim();
  const counterexamples = negatives.trim().split("\n").filter(line => line.trim()).map(line =>
    /^[-*]\s+/.test(line) ? line.replace(/^[-*]\s+/, "").trim() : invalid());
  const parsed = MemorySkillDocument.safeParse({ locale: "*", ...meta, instructions, counterexamples, examples });
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 1200) return invalid();
  return parsed.data;
}

const builtin = parseMemorySkill([
  "---", "name: metric-check", "trigger: resume_tailor", "description: 指标复核", "---",
  metricSkillQuestion, "## 反例", "- 将压测结果改写为生产流量", "- 把团队结果归给个人",
].join("\n"));

export function skillMatches(doc: MemorySkillDocument, kind: MemorySkillDocument["trigger"], locale: string, projectId?: string) {
  return doc.trigger === kind && (doc.locale === "*" || doc.locale === locale) && (!doc.projectId || doc.projectId === projectId);
}

function checks(doc: MemorySkillDocument, source?: CorrectionMemoryItem) {
  const locale = doc.locale === "*" ? "en" : doc.locale;
  const other = doc.trigger === "resume_tailor" ? "mock_interview" : "resume_tailor";
  return [
    { name: "valid_source", passed: !source || Boolean(source.source?.target?.kind === "claim_text" && source.focus === "metric") },
    { name: "matching_trigger", passed: skillMatches(doc, doc.trigger, locale, doc.projectId) },
    { name: "reject_other_task", passed: !skillMatches(doc, other, locale, doc.projectId) },
    { name: "reject_other_project", passed: !doc.projectId || !skillMatches(doc, doc.trigger, locale, doc.projectId + "-other") },
    { name: "avoid_examples", passed: doc.counterexamples.every(line => !doc.instructions.includes(line)) },
  ];
}

export class MemorySkills {
  constructor(private readonly store: StudioArtifactStore, private readonly corrections: CorrectionMemories) {}

  private async view(row: StudioRecord<Skill>, forModel = false): Promise<MemorySkillView> {
    const current = this.store.get<Choice>(selection, row.value.group);
    const enabled = current?.value.version === row.id;
    const archived = current?.value.previous?.includes(row.id) ?? Boolean(current);
    const status = enabled ? "active" : archived ? "archived" : "candidate";
    const base = { reference: { id: row.id, revision: row.revision }, ...row.value, groupRevision: current?.revision ?? 0 };
    if (row.value.sourceReferences) {
      const sources = await Promise.all(row.value.sourceReferences.map(ref => this.corrections.approved(ref)));
      const [candidate] = skillCandidates(sources.filter((s): s is CorrectionMemoryItem => Boolean(s)));
      if (!candidate || digest([namespace, candidate.skill]) !== row.id) {
        return { ...base, status: "archived", tests: [{ name: "valid_edit_sources", passed: false }] };
      }
      const document = forModel ? candidate.guidance : candidate.document;
      return { ...base, status, document, tests: checks(candidate.document) };
    }
    const source = row.value.sourceReference && await this.corrections.approved(row.value.sourceReference);
    const document = row.value.document ?? builtin;
    const tests = row.value.sourceReference && !source ? [{ name: "valid_source", passed: false }] : checks(document, source);
    return { ...base, status, document, source: source?.source, tests };
  }

  async list() {
    const items: MemorySkillView[] = [];
    for (const row of this.store.list<Skill>(namespace, 1000)) items.push(await this.view(row));
    return items;
  }

  async activated() {
    const items: MemorySkillView[] = [];
    for (const { value } of this.store.list<Choice>(selection, 1000)) {
      if (!value.version) continue;
      const row = this.store.get<Skill>(namespace, value.version);
      if (row) {
        const view = await this.view(row, true);
        if (view.status === "active" && view.tests.every(t => t.passed)) items.push(view);
      }
    }
    return items;
  }

  async command(input: MemorySkillCommand, assertAccess: () => Promise<void>) {
    if (input.action === "prepare" || input.action === "import") {
      let skill: Skill;
      if (input.action === "import") {
        const document = parseMemorySkill(input.markdown);
        skill = { document, group: digest([namespace, document.name, document.trigger, document.locale, document.projectId]) };
      } else {
        const source = await this.corrections.approved(input.reference);
        const target = source?.source?.target;
        if (!source?.scope || source.focus !== "metric" || target?.kind !== "claim_text") throw new CareerTaskError("memory_skill_prerequisite", 409);
        const group = digest([source.scope.workspaceKey, source.scope.resumeId, target, source.focus]);
        skill = { group, scope: source.scope, sourceReference: input.reference, document: { ...builtin, projectId: target.experienceId } };
      }
      const id = digest([namespace, skill]);
      const previous = this.store.get<Skill>(namespace, id);
      if (previous) return this.view(previous);
      await assertAccess();
      return this.view(this.store.put<Skill>(namespace, id, 0, skill));
    }
    const row = this.store.get<Skill>(namespace, input.reference.id);
    if (!row || row.revision !== input.reference.revision) throw new CareerTaskError("task_memory_revision_conflict", 409);
    const view = await this.view(row);
    if (input.action === "activate" && !view.tests.every(test => test.passed)) throw new CareerTaskError("memory_skill_prerequisite", 409);
    if (view.status === "active" && input.action === "activate") return view;
    if (view.groupRevision !== input.expectedGroupRevision || input.action === "disable" && view.status !== "active") {
      throw new CareerTaskError("task_memory_revision_conflict", 409);
    }
    await assertAccess();
    const choice = this.store.get<Choice>(selection, row.value.group)?.value;
    const previous = new Set(choice?.previous);
    if (choice?.version) previous.add(choice.version);
    this.store.put<Choice>(selection, row.value.group, input.expectedGroupRevision, {
      version: input.action === "activate" ? row.id : null, previous: [...previous],
    });
    return this.view(row);
  }

  async resolve(reference: TaskMemoryReference, scope: TaskMemoryScope, target: CorrectionTarget): Promise<WritingMemoryBinding | undefined> {
    const row = this.store.get<Skill>(namespace, reference.id);
    if (!row) return;
    const view = await this.view(row);
    if (!row.value.sourceReference || row.revision !== reference.revision || view.status !== "active" || !view.tests.every(test => test.passed)) {
      throw new CareerTaskError("task_memory_invalidated", 409);
    }
    const receipt = await this.corrections.resolve(row.value.sourceReference, scope, target);
    if (receipt?.purpose !== "recheck_correction") throw new CareerTaskError("task_memory_invalidated", 409);
    return { ...receipt, reference, skillVersion: row.id, skillSelectionRevision: view.groupRevision };
  }
}
