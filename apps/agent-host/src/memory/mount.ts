import type { CareerTask, MemoryMount, MockInterviewTask, TaskMemoryScope } from "@better-me/agent-contracts";
import type { StudioArtifactStore } from "../career-studio/storage.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";
import { confirmedOwnershipForField, type CorrectionMemories } from "./correction-memories.js";
import { correctionSignals } from "./draft-feedback.js";
import type { ProjectMemories } from "./project-memories.js";
import { MemoryPreferences } from "./memory-review.js";
import { MemorySkills, skillMatches } from "./memory-skills.js";
import { bindWorkingContext, classifyCorrection, clearWorkingContext, type WorkingInput } from "./working-context.js";
import { hasReviewHint } from "./consolidation.js";
import { practiceGaps, type ReadInterview, type ReadRetests } from "./practice-cues.js";
import { skillUsage } from "./usage.js";

export async function mountTaskMemory(task: CareerTask | MockInterviewTask, store: StudioArtifactStore,
  corrections: CorrectionMemories, projects: ProjectMemories, readInterview: ReadInterview, assertAccess: () => Promise<void>,
  readRetests?: ReadRetests) {
  if (task.ownerId !== store.ownerId) throw new CareerTaskError("task_memory_invalidated", 409);
  if (task.kind !== "mock_interview" && (!task.workflow || task.autoMemory === false)) return clearWorkingContext(task);
  const local = task.runtimeBinding.location === "local";
  const preferences = local ? new MemoryPreferences(store).current() : [];
  const usage = task.kind === "mock_interview" ? undefined : skillUsage(store, task);
  const skills = (await new MemorySkills(store, corrections).activated()).map(skill => ({
    skill, score: usage?.({ reference: skill.reference, revision: skill.groupRevision }),
  })).sort((a, b) => (b.score?.activation ?? 0) - (a.score?.activation ?? 0));
  const input: WorkingInput = { preferences, skills: [], corrections: [], projects: [], pages: [], skillFields: new Map() };
  const mount: Omit<MemoryMount, "prefixBytes"> = { fields: [], preferences: preferences.map(row => row.topic), skills: [] };
  const previous = task.memoryMount;
  const matching = (locale: string, projectId?: string, scope?: TaskMemoryScope, fieldId?: string) => {
    for (const { skill, score } of skills) {
      const doc = skill.document;
      if (!doc || !skillMatches(doc, task.kind === "mock_interview" ? task.kind : "resume_tailor", locale, projectId)) continue;
      if (skill.scope && (skill.scope.workspaceKey !== scope?.workspaceKey || skill.scope.resumeId !== scope?.resumeId)) continue;
      if (skill.source?.target?.kind === "claim_text" && skill.source.target.experienceId !== projectId) continue;
      if (!local && !skill.sourceReference) continue;
      const pinned = previous?.skills.some(row => row.reference.id === skill.reference.id);
      if (score?.lowerPriority && !pinned) {
        const skipped = mount.deprioritizedSkills ??= [];
        if (!skipped.some(item => item.id === skill.reference.id)) skipped.push(skill.reference);
        continue;
      }
      let selected = mount.skills.find(item => item.reference.id === skill.reference.id);
      if (!selected) {
        if (mount.skills.length >= 6) continue;
        selected = { reference: skill.reference, revision: skill.groupRevision };
        mount.skills.push(selected);
        input.skills.push(doc);
      }
      if (fieldId) {
        const fields = selected.fieldIds ??= [];
        fields.push(fieldId);
        input.skillFields!.set(doc, fields);
      }
    }
  };
  if (task.kind === "mock_interview") {
    matching(task.interview.interviewLanguage ?? "zh");
    if (local && task.interview.phase === "interview") {
      const practice = await practiceGaps(store, readInterview, task, readRetests);
      input.practice = practice.map(item => item.gap);
      if (practice.length) mount.practiceIds = practice.map(item => item.id);
    }
  } else {
    const scope = { workspaceKey: task.workspaceKey, resumeId: task.resume.id, sourceFingerprint: task.resume.sourceFingerprint };
    const active = await corrections.activeForProjects(scope, task.resume.fields);
    const selection = new Set(task.writingConfirmation?.selectedFieldIds);
    const fields = [...task.resume.fields].sort((a, b) => Number(selection.has(b.id)) - Number(selection.has(a.id)));
    const projectHits = await projects.mount(scope, fields, task.job.title + " " + task.job.description.slice(0, 300), assertAccess);
    for (const field of fields) {
      const target = field.targetRef;
      const projectId = target.kind === "claim_text" ? target.experienceId : undefined;
      matching(target.locale, projectId, scope, field.id);
      if (target.kind !== "claim_text") continue;
      const signals = correctionSignals(field.originalText);
      const matches = active.filter(row => {
        const source = row.source?.target;
        if (source?.kind !== "claim_text" || source.experienceId !== projectId) return false;
        if (source.claimId === target.claimId) return true;
        // A translated edition may have regenerated claim IDs. Do not spread
        // one bullet's numbers or personal ownership across sibling bullets.
        return source.locale !== target.locale && signals.includes(row.focus) &&
          fields.filter(f => f.targetRef.kind === "claim_text" && f.targetRef.experienceId === projectId).length === 1;
      });
      const candidates = projectHits.get(target.experienceId) ?? [];
      const verified = candidates.filter(candidate => candidate.source);
      const drift = candidates.some(candidate => candidate.drift);
      if (!matches.length && !candidates.length) continue;
      if (projectId && local) {
        const page = "wiki://project/" + digest([scope.workspaceKey, scope.resumeId, projectId]).slice(0, 12);
        if (!input.pages!.includes(page)) input.pages!.push(page);
      }
      const reviewHint = hasReviewHint(store, matches);
      const needsNewDetails = task.materials.length > 0 || /补充|核实|核对|追问|新增|扩写|verify|clarify|expand|new facts|add details/iu.test(task.objective);
      const ownership = !drift && !needsNewDetails && task.writingPolicy === "source_rewrite" && !task.writingMemory
        ? confirmedOwnershipForField(matches, field) : undefined;
      const highlight = verified.find(item => item.highlight);
      const focuses = [...new Set(matches.map(item => item.focus))];
      mount.fields.push({ fieldId: field.id, focuses, drift,
        ...(ownership ? { reusedOwnership: ownership.reference } : {}),
        ...(reviewHint ? { reviewHint: true } : {}),
        ...(highlight ? { highlight: highlight.reference } : {}),
        corrections: matches.map(row => row.reference), projects: verified.map(row => row.reference) });
      for (const row of matches) {
        input.corrections.push({ ...classifyCorrection(field.id, row.focus, row.source!.quote),
          priority: (selection.has(field.id) ? 4 : 0) + (signals.includes(row.focus) ? 1 : 0),
          confirmedAt: row.updatedAt });
      }
      if (candidates.length && !ownership) input.projects.push({ fieldId: field.id, status: drift ? "verify-source" : "check-contribution" });
    }
  }
  for (const pinned of previous?.skills ?? []) {
    if (!mount.skills.some(current => current.reference.id === pinned.reference.id && current.revision === pinned.revision)) {
      throw new CareerTaskError("task_memory_invalidated", 409);
    }
  }
  await assertAccess();
  if (mount.fields.length || mount.preferences.length || mount.skills.length || input.practice?.length || mount.deprioritizedSkills?.length) {
    bindWorkingContext(task, input, mount);
  } else {
    clearWorkingContext(task);
  }
}
