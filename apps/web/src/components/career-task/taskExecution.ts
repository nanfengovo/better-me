import { CareerTaskCreateSchema } from "@better-me/agent-contracts";
import { type UiTranslator } from "../../lib/ui-preferences";
import { canRestoreCareerTask, careerAnswerKey } from "../../lib/career-task-session";
import { careerRunCommand } from "../../lib/career-task-run";
import { dispatchWithCareerCheckpoint } from "../../lib/career-task-checkpoint";
import { assertTaskScope, taskCreatePayload } from "../../services/agent-task-scope";
import { CareerTaskError } from "../../services/career-task-client";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";
import type { TaskAuthorization } from "./useTaskAuthorization";

// These Host errors are raised before admitting a career task. A generic
// 4xx is not sufficient: interaction_lease_invalid can also follow a save
// when the HTTP route rechecks the lease before sending its acknowledgement.
function careerCreateRejected(error: unknown): boolean {
  if (!(error instanceof CareerTaskError)) return false;
  switch (error.code) {
    case "invalid_task_request":
      return error.status === 400;
    case "request_body_too_large":
      return error.status === 413;
    case "writing_text_only_no_directory":
    case "writing_text_only_no_tools":
    case "career_investigation_questions_invalid":
      return error.status === 422;
    default:
      return false;
  }
}

/** Dispatch only the command covered by the current grant, including after a delayed checkpoint. */
export function taskExecution(props: TaskSessionProps, session: TaskSession, setup: TaskSetup, access: TaskAuthorization, t: UiTranslator) {
  const { workspaceKey, slot, sourceResumeId, sourceFingerprint, sourceResumeName, onCaptureSourceVersion } = props;
  const { client, task, taskRef, activeJob, candidate, act, alive, checkOwned, adopt, rootScopeKey, scope, sharedRoot, sourceMatches } = session;
  const { confirmedInterrupt } = session.observation;
  const { budget, answer, lastSetup } = session.drafts;
  const { persist } = scope;
  const {
    validSetup,
    textWorkflow,
    investigation,
    objective,
    memoryReference,
    autoMemory,
    carryFieldId,
    selectedFields,
    materials,
    directories,
    activeRemoteSources,
    toolPolicy,
  } = setup;
  const { model, allowed, localStart, localModelDigest, localAnswer, runtimeMatches, scopeToken, isCurrent } = access;

  return (confirmedAnswer?: string) =>
    act(t("提交", "submitting"), async (requireReconciliation) => {
      let current = taskRef.current;
      // No first create has been sent yet. Keep a prior uncertain attempt
      // conservative even if this attempt fails before dispatch.
      requireReconciliation(Boolean(current || candidate.current));
      if (!isCurrent() || !!current !== !!task) throw Error("任务或授权内容已变化，请重新核对。");
      const fingerprint = current?.sharedWorkspace ? current.resume.sourceFingerprint : sourceFingerprint;
      if (!allowed || !model.runtime || !model.binding || !fingerprint) throw Error("请先核对本次资料与模型并授权。");
      if (!current) {
        if (!validSetup || !activeJob || !sourceResumeId || !sourceResumeName) throw Error("任务约定缺少岗位、源简历或选中的字段。");
        const same = candidate.current?.token === scopeToken;
        const key = same ? candidate.current!.key : crypto.randomUUID();
        const data = CareerTaskCreateSchema.safeParse({
          ...(textWorkflow ? { workflow: "text_v1", writingPolicy: "source_rewrite" } : investigation ? { investigation } : {}),
          workspaceKey,
          rootScopeKey,
          objective: objective.trim(),
          job: {
            id: activeJob.id,
            title: activeJob.title,
            company: activeJob.company ?? "",
            description: activeJob.description,
            version: activeJob.version,
          },
          ...(localStart ? { localModelDigest } : {}),
          ...(memoryReference ? { memoryReference } : {}),
          ...(textWorkflow && !autoMemory ? { autoMemory: false } : {}),
          ...(carryFieldId ? { correctionCarry: { fieldId: carryFieldId, consent: true } } : {}),
          resume: { id: sourceResumeId, name: sourceResumeName, sourceFingerprint: fingerprint, fields: selectedFields },
          materials,
          directories,
          ...(activeRemoteSources.length ? { remoteSources: activeRemoteSources } : {}),
          runtimeBinding: model.binding,
          budget,
          toolPolicy,
          consent: true,
          idempotencyKey: key,
        });
        if (!data.success) throw Error("任务约定格式超限或存在重复资料；请检查字段、材料、目录和预算。");
        const submittedSetup = lastSetup.current;
        const created = await dispatchWithCareerCheckpoint({
          key,
          retry: same,
          assertOwner: scope.lease.assert,
          isCurrent: () => alive.current && isCurrent(),
          retain:
            textWorkflow && onCaptureSourceVersion
              ? (reference, register) => onCaptureSourceVersion(sourceResumeId, fingerprint, reference, register)
              : undefined,
          prepare: (sourceHistoryId) => {
            // Including the ID can put the full request over the contract limit.
            const request = sourceHistoryId ? CareerTaskCreateSchema.parse({ ...data.data, sourceHistoryId }) : data.data;
            return taskCreatePayload(request, sharedRoot ? undefined : budget);
          },
          dispatch: (request) => {
            candidate.current = { token: scopeToken, key };
            requireReconciliation(true);
            return client.create(request);
          },
          isDefinitiveRejection: careerCreateRejected,
          onRejected: () => {
            candidate.current = undefined;
            requireReconciliation(false);
          },
        });
        if (!created) return;
        current = created;
        checkOwned(current);
        if (
          current.localModelDigest !== data.data.localModelDigest ||
          !canRestoreCareerTask(current, { workspaceKey, job: activeJob, sourceResumeId, sourceFingerprint })
        ) {
          throw Error("当前原稿、岗位或模型与授权不符，未继续。");
        }
        if (!alive.current) {
          // A late create acknowledgement can identify the original agreement,
          // but cannot select it in another job or start it with a stale grant.
          if (!scope.storage.getItem(slot) && scope.storage.getItem(slot + ":setup") === submittedSetup) {
            if (persist(slot, current.id)) persist(slot + ":setup", undefined);
          }
          return;
        }
        if (!isCurrent()) {
          adopt(current);
          throw Error("资料或底座在创建期间已更新，本机仅保存约定；未启动模型。");
        }
        if (persist(slot + ":setup", undefined)) lastSetup.current = undefined;
        if (localStart && current.status === "ready") {
          access.grantLocalPlan(current);
        }
        adopt(current);
        if (current.status !== "ready") return; // reconcile an idempotent create, never replay an existing run
      } else {
        if (!current.sharedWorkspace) assertTaskScope(current, rootScopeKey);
        if (!sourceMatches || !runtimeMatches) throw Error("当前原稿、岗位或模型与授权不符，未继续。");
      }
      const command = careerRunCommand(current, task, {
        sourceFingerprint: fingerprint,
        runtimeBinding: model.binding,
        runtime: model.runtime,
        answer: localAnswer && confirmedAnswer ? confirmedAnswer : answer,
        interruptId: confirmedInterrupt.current ?? undefined,
      });
      const next = await client.run(...command);
      if (command[1] === "answer" && !current.writingPlan && next.id === current.id && next.revision > current.revision) {
        persist(careerAnswerKey(current), undefined);
      }
      if (alive.current) adopt(next);
    });
}
