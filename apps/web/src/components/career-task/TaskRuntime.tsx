import { type CareerTaskBudget } from "@better-me/agent-contracts";
import { CheckCircle2 } from "lucide-react";
import { useUiPreferences } from "../../lib/ui-preferences";
import { computeCareerTaskMissingSteps, formatCompactRuntimeLabel } from "../../lib/career-task-ui";
import { openSystemSettings } from "../../lib/settings-navigation";
import { WritingPlanReview } from "../WritingPlanReview";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import type { TaskSetup } from "./useTaskSetup";
import type { TaskAuthorization } from "./useTaskAuthorization";
import { fmt, locationLabels } from "./messages";
import { Sources } from "./TaskEvidence";

function BudgetFields({ value, onChange }: { value: CareerTaskBudget; onChange: (value: CareerTaskBudget) => void }) {
  const { t } = useUiPreferences();
  const fields = [
    ["maxModelCalls", t("模型调用（次）", "Model calls"), 500, 1],
    ["maxToolCalls", t("资料读取（次）", "Source reads"), 2000, 1],
    ["maxActiveMs", t("主动运行（分钟）", "Active runtime (minutes)"), 1440, 60_000],
  ] as const;
  return (
    <div className="ct-budget">
      {fields.map(([key, label, max, scale]) => (
        <label key={key}>
          {label}
          <input
            type="number"
            min={1}
            max={max}
            step={1}
            value={Number.isFinite(value[key]) ? value[key] / scale : ""}
            onChange={(event) => onChange({ ...value, [key]: event.target.valueAsNumber * scale })}
          />
        </label>
      ))}
    </div>
  );
}
type RuntimeProps = {
  session: TaskSession;
  setup: TaskSetup;
  access: TaskAuthorization;
  execute: (confirmedAnswer?: string) => Promise<void>;
};

export function ModelActions({
  activeJob,
  onOpenAiConfig,
  onEditJobResume,
}: Pick<TaskSession, "activeJob"> & Pick<TaskSessionProps, "onOpenAiConfig" | "onEditJobResume">) {
  const { t } = useUiPreferences();
  return (
    <div className="ct-actions">
      <button type="button" className="ct-secondary-btn" onClick={onOpenAiConfig ?? (() => openSystemSettings("connections"))}>
        {t("配置模型", "Configure model")}
      </button>
      {onEditJobResume && activeJob?.id && !activeJob.id.startsWith("manual-") && (
        <button type="button" className="ct-secondary-btn" onClick={() => onEditJobResume(activeJob.id!)}>
          {t("手动编辑岗位版", "Edit job resume manually")}
        </button>
      )}
    </div>
  );
}

function TaskConsent({ session, access }: Pick<RuntimeProps, "session" | "access">) {
  const { t } = useUiPreferences();
  const { consent, setConsent, busy } = session;
  const { model, scopeToken, pinnedLocal } = access;
  return (
    <label className="ct-check ct-consent-check">
      <input
        type="checkbox"
        checked={consent === scopeToken}
        disabled={busy || !model.binding}
        onChange={(e) => setConsent(e.target.checked ? scopeToken : "")}
      />
      <span>
        {t("允许本任务将以上资料用于所选模型", "Allow this task to use the sources above with the selected model")}
        {!pinnedLocal ? t("（包括可能的云端处理）", " (including possible cloud processing)") : ""}
        {t(
          "，在所列预算内运行。不授权投递或修改原稿。",
          " within the listed budget. This does not authorize applications or changes to the source resume.",
        )}
      </span>
    </label>
  );
}

export function SetupBudget({ session, setup, access, modelActions }: Omit<RuntimeProps, "execute"> & { modelActions: React.ReactNode }) {
  const { t } = useUiPreferences();
  const locText = locationLabels(t);
  const { model } = access;
  const { sharedRoot, busy, scope, setNotice } = session;
  const { budget, setBudget } = session.drafts;
  const { textWorkflow, allowBuild, setAllowBuild, installed, toolVersions, setToolVersions, hasValidBudget: validBudget } = setup;
  const compactRuntime = model.binding ? formatCompactRuntimeLabel(model.binding.label, model.endpoint) : undefined;
  return (
    <div className="ct-card ct-step-card ct-runtime-card" tabIndex={-1}>
      <div className="ct-card-head">
        <span className="ct-step-badge" aria-hidden="true">
          3
        </span>
        <h3>{t("执行与预算", "Execution and budget")}</h3>
      </div>
      {model.binding && compactRuntime ? (
        <div className="ct-runtime-chip" title={compactRuntime.hostHint}>
          <strong className="ct-runtime-name">{compactRuntime.primary}</strong>
          <span className="ct-loc-badge" data-location={model.binding.location}>
            {model.binding.location === "local"
              ? t("本机", "Local")
              : model.binding.location === "cloud"
                ? t("云端", "Cloud")
                : t("未证实", "Unverified")}
          </span>
        </div>
      ) : (
        <>
          <p className="ct-alert" role="alert">
            {model.error}
          </p>
          {modelActions}
        </>
      )}
      <p className="ct-budget-summary">
        {sharedRoot
          ? t(
              `继承工作区根上限：模型 ${sharedRoot.budget.maxModelCalls} 次 · 读取 ${sharedRoot.budget.maxToolCalls} 次 · 主动 ${fmt(sharedRoot.budget.maxActiveMs, t)}`,
              `Inherited workspace root limits: ${sharedRoot.budget.maxModelCalls} calls · ${sharedRoot.budget.maxToolCalls} reads · ${fmt(sharedRoot.budget.maxActiveMs, t)}`,
            )
          : t(
              `预算上限：模型 ${budget.maxModelCalls} 次 · 读取 ${budget.maxToolCalls} 次 · 主动 ${Math.round(budget.maxActiveMs / 60_000)} 分钟`,
              `Budget: ${budget.maxModelCalls} model calls · ${budget.maxToolCalls} reads · ${Math.round(budget.maxActiveMs / 60_000)}m active`,
            )}
      </p>
      <details className="ct-disclosure is-nested">
        <summary>
          {textWorkflow
            ? t("调整预算与查看端点", "Adjust budget and view endpoint")
            : t("调整预算、端点详情与沙箱工具", "Adjust budget, endpoint & sandbox tools")}
        </summary>
        <div className="ct-disclosure-body">
          {model.binding && (
            <small className="ct-endpoint-detail">
              {locText[model.binding.location]}
              {model.endpoint && (
                <>
                  {" "}
                  · <code>{model.endpoint}</code>
                </>
              )}
            </small>
          )}
          {model.binding?.location === "local" && (
            <small>
              {t(
                "按你配置的回环地址识别；如果该端点代理到远程服务，资料仍可能离开本机。",
                "Identified from your configured loopback address. If that endpoint proxies a remote service, sources may still leave this device.",
              )}
            </small>
          )}
          {sharedRoot ? (
            <small>
              {t(
                "累计用量和调额见「共识与进度 → 工作区共享额度」，本任务不另领预算。",
                "Review cumulative usage and adjustments under Consensus & progress → Shared workspace quota; this task receives no separate budget.",
              )}
            </small>
          ) : (
            <BudgetFields value={budget} onChange={setBudget} />
          )}
          <small>
            {t(
              "额度限制宿主发起的模型与读取次数，以及主动运行时间，等待回答不计时。CLI 内部步骤、重试和 token 用量不一定可见；费用未知，这不是账单上限。",
              "Limits cover Host model calls, reads, and active runtime; waiting for answers does not count. Internal CLI steps, retries, and token usage may be unavailable. Cost is unknown; this is not a billing cap.",
            )}
          </small>
          {!textWorkflow && (
            <details className="ct-disclosure is-nested">
              <summary>{t("沙箱工具 · 默认不构建、不借用已安装版本", "Sandbox tools · No builds or installed versions by default")}</summary>
              <div className="ct-disclosure-body">
                <label className="ct-check">
                  <input type="checkbox" checked={allowBuild} onChange={(e) => setAllowBuild(e.target.checked)} />
                  {t("允许在本任务内构建纯 JSON 工具", "Allow this task to build a JSON-only tool")}
                </label>
                <small>
                  {t(
                    "当前只支持材料逐行整理。使用同一底座和任务预算，最多 3 次构建、8 次调用；宿主固定测试与实际输入校验不可修改。无文件、网络、Shell 或凭据权限。通过仅代表此有限契约，不证明事实真实。",
                    "Only line-by-line material processing is supported. It shares this runtime and budget, with at most 3 builds and 8 calls. Host fixtures and real-input validation cannot be changed. No file, network, Shell, or credential access is granted. Passing proves only this limited contract, not factual truth.",
                  )}
                </small>
                {installed.map((tool) => (
                  <label className="ct-check" key={tool.versionId}>
                    <input
                      type="checkbox"
                      checked={toolVersions.includes(tool.versionId)}
                      onChange={(e) =>
                        setToolVersions((old) => (e.target.checked ? [...old, tool.versionId] : old.filter((id) => id !== tool.versionId)))
                      }
                    />
                    <span>
                      {t("允许本任务调用：", "Allow this task to call: ")}
                      {tool.label}
                      <code>{tool.versionId}</code>
                    </span>
                  </label>
                ))}
                {!installed.length && (
                  <p className="ct-empty-hint">
                    {t("当前账号没有可选择的已安装版本。", "This account has no installed versions available for selection.")}
                  </p>
                )}
              </div>
            </details>
          )}
          <button
            type="button"
            disabled={busy || !validBudget || !scope.lease.ownerId}
            onClick={() => {
              if (scope.saveBudget(budget))
                setNotice(
                  t("预算已设为本账号默认值；未授权任何模型请求。", "Budget saved as this account’s default; no model request was authorized."),
                );
            }}
          >
            {t("设为本账号默认预算", "Set as this account’s default budget")}
          </button>
        </div>
      </details>
    </div>
  );
}

export function LaunchTask({ session, setup, access, execute, focusStep }: RuntimeProps & { focusStep: (step: "job" | "materials") => void }) {
  const { t, locale } = useUiPreferences();
  const { model, localStart, allowed, scopeToken } = access;
  const { busy, consent } = session;
  const {
    hasJob,
    selectedFields,
    objective,
    hasValidBudget: validBudget,
    hasValidMaterials,
    focusInvalid,
    atsBlocked,
    investigation,
    followUpMatches,
    autoMemory,
    validSetup,
  } = setup;
  const missingSteps = computeCareerTaskMissingSteps({
    hasJob,
    selectedFieldCount: selectedFields.length,
    hasObjective: Boolean(objective.trim()),
    hasRuntime: Boolean(model.runtime && model.binding),
    hasConsent: localStart || consent === scopeToken,
    hasValidBudget: validBudget,
    hasValidMaterials,
    focusInvalid,
    uiLocale: locale,
  });
  if (atsBlocked) missingSteps.push(t("切换至英文底稿", "Select an English source"));
  if (investigation && !investigation.unverifiedIndexes.length) missingSteps.push(t("选择待核实项", "Select a question to investigate"));
  if (!followUpMatches)
    missingSteps.push(t("原岗位或简历已变化，请从待审稿重新选择", "The source changed. Open the original draft and review the scope again."));
  if (!hasJob || selectedFields.length === 0) {
    return (
      <footer className="ct-footer-dock">
        <div className="ct-start-row">
          <span className="ct-readiness-strip" role="status">
            {!hasJob ? t("先选这份简历的目标岗位。", "Choose the target job first.")
              : t("至少选择一条 Agent 可以读取的简历材料。", "Choose at least one resume entry the agent may read.")}
          </span>
          <button className="ct-primary ct-launch-btn ct-next-action" type="button" onClick={() => focusStep(hasJob ? "materials" : "job")}>
            {hasJob ? t("选择简历材料", "Choose resume material") : t("选择岗位", "Choose a job")}
          </button>
        </div>
      </footer>
    );
  }
  const destination = model.binding && formatCompactRuntimeLabel(model.binding.label, model.endpoint);
  const extraSourceCount = setup.materials.length + setup.directories.length + setup.activeRemoteSources.length + Number(Boolean(setup.memoryReference));
  return (
    <footer className="ct-footer-dock">
      {destination && model.binding && (
        <div className="ct-consent-summary">
          <strong>{destination.primary}</strong>
          <span className="ct-loc-badge" data-location={model.binding.location}>{locationLabels(t)[model.binding.location]}</span>
          <span>{t(`${selectedFields.length} 条简历材料`, `${selectedFields.length} resume entries`)}</span>
          {extraSourceCount > 0 && <span>{t(`另含 ${extraSourceCount} 项补充来源`, `${extraSourceCount} additional sources`)}</span>}
          {setup.textWorkflow && autoMemory && session.client.listCorrections && <span>{t("启用相关记忆", "Related memory enabled")}</span>}
        </div>
      )}
      {localStart ? (
        <p className="ct-local-grant">
          {t(
            `允许 ${model.binding?.label} 在本次预算内用岗位与 ${selectedFields.length} 条所选内容起草${autoMemory ? "，含已启用的相关记忆" : ""}。新增回答由你确认。`,
            `Authorize ${model.binding?.label} for this JD and ${selectedFields.length} entries within this budget${autoMemory ? ", including relevant enabled memories" : ""}. Confirm extra answers separately.`,
          )}
        </p>
      ) : (
        <TaskConsent session={session} access={access} />
      )}
      <div className="ct-start-row">
        <div className="ct-readiness-strip" data-ready={missingSteps.length === 0 ? "true" : undefined} role="status">
          {missingSteps.length === 0 ? (
            <>
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{t(`就绪 · 将读取 ${selectedFields.length} 条简历字段`, `Ready · ${selectedFields.length} resume fields selected`)}</span>
            </>
          ) : (
            <span>{t(`启动前还差：${missingSteps.join(" · ")}`, `Needed to start: ${missingSteps.join(" · ")}`)}</span>
          )}
        </div>
        <button className="ct-primary ct-launch-btn" type="button" disabled={busy || !allowed || !validSetup} onClick={() => void execute()}>
          {setup.textWorkflow
            ? t("授权并开始草拟", "Authorize and begin drafting")
            : t("授权并开始取证", "Authorize and begin investigation")}
        </button>
      </div>
    </footer>
  );
}

export function ContinueTask({ session, setup, access, execute, modelActions }: RuntimeProps & { modelActions: React.ReactNode }) {
  const { t } = useUiPreferences();
  const locText = locationLabels(t);
  const { model, localAnswer, allowed, runtimeMatches } = access;
  const { client, task, scope, busy, sourceMatches, uncertain, changeAnswer, budgetConsent, setBudgetConsent, act, adopt } = session;
  const { answer, setAnswer, budget, setBudget } = session.drafts;
  const { focus, focusField, hasValidBudget: validBudget } = setup;
  if (!task) return null;
  const increased =
    task &&
    validBudget &&
    budget.maxModelCalls >= task.budget.maxModelCalls &&
    budget.maxToolCalls >= task.budget.maxToolCalls &&
    budget.maxActiveMs >= task.budget.maxActiveMs &&
    (budget.maxModelCalls > task.budget.maxModelCalls ||
      budget.maxToolCalls > task.budget.maxToolCalls ||
      budget.maxActiveMs > task.budget.maxActiveMs);
  const budgetToken = JSON.stringify([task?.id, task?.revision, budget]);
  return (
    <>
      {["ready", "paused", "interrupted", "awaiting_answer", "failed", "budget_exhausted"].includes(task.status) && (
        <div className="ct-section">
          <h3>{task.status === "awaiting_answer" ? t("待回答的问题", "Question awaiting answer") : t("核对后继续", "Review before continuing")}</h3>
          {task.status === "awaiting_answer" &&
            (task.workflow && task.writingPlan ? (
              <WritingPlanReview
                client={client}
                key={`${task.id}:${task.writingPlan.hash}`}
                task={task}
                storage={scope.storage}
                onChange={setAnswer}
                onConfirm={localAnswer ? (value) => void execute(value) : undefined}
                disabled={
                  busy ||
                  !sourceMatches ||
                  uncertain ||
                  (localAnswer &&
                    (!allowed ||
                      (task.rootLedger?.usage ?? task.usage).modelCalls >= task.budget.maxModelCalls ||
                      (task.rootLedger?.usage ?? task.usage).activeMs >= task.budget.maxActiveMs))
                }
                supplement={focusField && focus?.userStatement ? { fieldId: focusField.id, text: focus.userStatement } : undefined}
              />
            ) : (
              <>
                <p>{task.question}</p>
                <Sources task={task} evidenceById={session.evidenceById} ids={task.questionEvidenceIds ?? []} />
                <label>
                  {t("只用于这项任务的回答", "Answer for this task only")}
                  <textarea value={answer} maxLength={12000} onChange={(e) => changeAnswer(e.target.value)} />
                </label>
                <small>{t("回答不会自动更新长期事实记录。", "This answer does not update long-term fact records automatically.")}</small>
              </>
            ))}
          {!sourceMatches && (
            <p className="ct-alert">
              {t(
                "当前岗位或简历原稿已变化。请切回相同来源，或新建任务。",
                "The current job or resume source changed. Return to the same source or create a new task.",
              )}
            </p>
          )}
          {(!runtimeMatches || model.error) && (
            <>
              <p className="ct-alert">
                {model.error ??
                  t(
                    "当前选中的模型与任务绑定的底座不同；未自动切换。",
                    "The selected model differs from the runtime bound to this task; nothing was switched automatically.",
                  )}
              </p>
              {modelActions}
            </>
          )}
          {model.runtime && model.binding && (
            <p>
              {t("本次接收资料：", "Sources will be sent to: ")}
              {model.binding.label} · {locText[model.binding.location]}
              {model.endpoint && (
                <>
                  {" "}
                  · <code>{model.endpoint}</code>
                </>
              )}
            </p>
          )}
          {!localAnswer && (
            <>
              <TaskConsent session={session} access={access} />
              <button
                className="ct-primary"
                type="button"
                disabled={
                  busy ||
                  !allowed ||
                  !sourceMatches ||
                  (task.rootLedger?.usage ?? task.usage).modelCalls >= task.budget.maxModelCalls ||
                  (task.rootLedger?.usage ?? task.usage).activeMs >= task.budget.maxActiveMs ||
                  (task.status === "awaiting_answer" && !answer.trim())
                }
                onClick={() => void execute()}
              >
                {task.status === "awaiting_answer"
                  ? t("确认回答并继续", "Confirm answer and continue")
                  : t("确认资料与底座并继续", "Confirm sources and runtime, then continue")}
              </button>
            </>
          )}
        </div>
      )}
      {task.parentTaskId ? (
        <p>
          {t(
            "本任务继承根额度；请在“共识与进度 → 工作区共享额度”核对或调整整组上限。",
            "This task inherits the root quota. Review or adjust the group limit under Consensus & progress → Shared workspace quota.",
          )}
        </p>
      ) : (
        ["paused", "budget_exhausted", "interrupted", "ready", "awaiting_answer", "awaiting_review", "failed"].includes(task.status) && (
          <details className="ct-section">
            <summary>{t("调整预算上限", "Adjust budget limits")}</summary>
            <BudgetFields value={budget} onChange={setBudget} />
            <label className="ct-check">
              <input
                type="checkbox"
                checked={budgetConsent === budgetToken}
                onChange={(e) => setBudgetConsent(e.target.checked ? budgetToken : "")}
              />
              {t(
                "我确认增加此任务额度；费用未知，此操作不会启动模型。",
                "I confirm the increased quota. Cost is unknown, and this action will not start the model.",
              )}
            </label>
            <button
              type="button"
              disabled={busy || uncertain || !increased || budgetConsent !== budgetToken}
              onClick={() =>
                void act(t("增加额度", "increasing the quota"), async () =>
                  adopt(await client.budget(task.id, { expectedRevision: task.revision, budget, consent: true })),
                )
              }
            >
              {t("确认增加预算", "Confirm budget increase")}
            </button>
          </details>
        )
      )}
    </>
  );
}
