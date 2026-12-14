import { useUiPreferences } from "../../lib/ui-preferences";
import type { TaskSessionProps } from "./types";
import type { TaskSession } from "./useTaskSession";
import { unresolved } from "./messages";
import { Sources } from "./TaskEvidence";

export function TaskFacts({
  session,
  onCommitFact,
  onReconcile,
}: Pick<TaskSessionProps, "onCommitFact" | "onReconcile"> & {
  session: TaskSession;
}) {
  const { t } = useUiPreferences();
  const {
    task,
    client,
    scope,
    act,
    alive,
    busy,
    uncertain,
    sourceMatches,
    fresh,
    adopt,
    factEvidence,
    setFactEvidence,
    factText,
    setFactText,
    setNotice,
    readForReview,
  } = session;
  const { pendingFacts, writeFacts } = session.drafts;
  const { readFacts } = scope;
  if (!task) return null;

  const propose = () =>
    act(t("准备事实提案", "preparing a fact proposal"), async () => {
      if (!task || !factText.trim() || !factEvidence.length) return;
      const before = await fresh(task);
      if (
        !before.evidence.some(
          (e) => !e.revokedSource && factEvidence.includes(e.id) && e.kind === "user_statement" && e.excerpt.includes(factText.trim()),
        )
      )
        throw Error("只能从勾选的本人陈述中摘录原句。");
      adopt(await client.proposeFact(task.id, { expectedRevision: before.revision, text: factText.trim(), evidenceIds: factEvidence }));
      setFactText("");
      setFactEvidence([]);
    });
  const decideFact = (id: string, approve: boolean) =>
    act(t("核对事实", "reviewing the fact"), async () => {
      if (!task || task.status === "revoked" || uncertain) return;
      const before = await fresh(task),
        fact = before.facts.find((f) => f.id === id && f.status === "proposed");
      if (!fact) throw Error("该长期事实提案已变化，未更改。");
      if (readFacts(task.id).includes(fact.id)) throw Error("工作区已经保存此陈述，请只补写回执。");
      if (onReconcile) {
        const observed = await onReconcile(before, { kind: "fact", factId: id });
        scope.lease.assert();
        if (!alive.current) return;
        if (observed.state === "current") {
          setNotice(
            t(
              "工作区已有此本人陈述，不重复写入或拒绝；请核对并补写事实回执。",
              "The workspace already contains this statement. It was neither rewritten nor rejected; verify it and backfill the fact receipt.",
            ),
          );
          return;
        }
        if (observed.state !== "missing") {
          setNotice(unresolved(t, observed.state, t("本人陈述", "user statement")));
          return;
        }
      }
      if (approve) {
        if (!onCommitFact || !sourceMatches || !alive.current) throw Error("工作区没有确认写入本账号事实记录，未批准。");
        await onCommitFact(before, fact);
        scope.lease.assert();
        writeFacts(task.id, [...readFacts(task.id), fact.id]);
      }
      adopt(await client.fact(task.id, fact.id, approve ? "approve" : "reject", { expectedRevision: before.revision }));
    });
  const retryFact = (id: string) =>
    act(t("补写事实回执", "backfilling the fact receipt"), async () => {
      if (!task || !onReconcile) throw Error("工作区未提供只读核对能力，未补写事实回执。");
      const next = await readForReview(task);
      scope.lease.assert();
      if (!alive.current) return;
      const fact = next.facts.find((f) => f.id === id);
      const observed = await onReconcile(next, { kind: "fact", factId: id });
      scope.lease.assert();
      if (!alive.current) return;
      if (observed.state !== "current") {
        setNotice(unresolved(t, observed.state, t("本人陈述", "user statement")));
        return;
      }
      if (fact?.status === "approved") {
        adopt(next);
        setNotice(t("已核对：长期记录仍有该本人陈述。", "Verified: the long-term record still contains this statement."));
        return;
      }
      if (fact?.status !== "proposed" || next.status === "revoked") throw Error("当前工作区有此本人陈述，但宿主提案不同或已撤销；请人工核对。");
      const recorded = await client.fact(task.id, id, "approve", { expectedRevision: next.revision });
      if (!recorded.facts.some((f) => f.id === id && f.status === "approved")) throw Error("事实回执尚未确认。");
      adopt(recorded);
    });
  return (
    <>
      {!task.sourceHistoryRevoked &&
        task.status !== "revoked" &&
        task.status !== "running" &&
        (task.facts.length > 0 || task.evidence.some((e) => !e.revokedSource && e.kind === "user_statement")) && (
          <div className="ct-section">
            <h3>{t("长期事实 · 独立确认", "Long-term facts · Separate confirmation")}</h3>
            <small>
              {t(
                "本轮回答只服务当前任务。只有单独批准才写入长期本人陈述，不等于第三方已核验，也不改岗位简历。",
                "This answer serves only the current task. A long-term user statement is written only after separate approval; it is not third-party verification and does not change the job-specific resume.",
              )}
            </small>
            {task.facts.map((f) => (
              <div className="ct-diff" key={f.id}>
                <p>{f.text}</p>
                <Sources task={task} evidenceById={session.evidenceById} ids={f.evidenceIds} />
                {pendingFacts.includes(f.id) ? (
                  <>
                    <p>
                      {t("历史指针显示本人陈述曾落盘；宿主回执", "A history pointer shows that the user statement was saved; the Host receipt ")}
                      {f.status === "rejected"
                        ? t("存在冲突，请人工核对", "conflicts and needs manual review")
                        : t("待核对", "is awaiting verification")}
                      {t("。", ".")}
                    </p>
                    {f.status === "proposed" && (
                      <button type="button" disabled={busy || !onReconcile} onClick={() => void retryFact(f.id)}>
                        {t("仅补写事实回执", "Backfill fact receipt only")}
                      </button>
                    )}
                  </>
                ) : f.status === "proposed" ? (
                  <div className="ct-actions">
                    <button type="button" disabled={busy || uncertain || !onCommitFact || !sourceMatches} onClick={() => void decideFact(f.id, true)}>
                      {t("单独确认长期本人陈述", "Confirm long-term user statement separately")}
                    </button>
                    <button type="button" disabled={busy || uncertain} onClick={() => void decideFact(f.id, false)}>
                      {t("不记入长期事实", "Do not add to long-term facts")}
                    </button>
                    {onReconcile && (
                      <button type="button" disabled={busy} onClick={() => void retryFact(f.id)}>
                        {t("查找已有陈述并补写事实回执", "Find existing statement and backfill fact receipt")}
                      </button>
                    )}
                  </div>
                ) : (
                  <small>
                    {f.status === "approved"
                      ? t("历史回执：本人已单独确认", "Historical receipt: separately confirmed by the user")
                      : t("已拒绝，不记入", "Rejected and not recorded")}
                  </small>
                )}
              </div>
            ))}
            {task.evidence.some((e) => !e.revokedSource && e.kind === "user_statement") && (
              <details>
                <summary>{t("从本人陈述准备新提案", "Prepare a new proposal from user statements")}</summary>
                {task.evidence
                  .filter((e) => !e.revokedSource && e.kind === "user_statement")
                  .map((e) => (
                    <label className="ct-check" key={e.id}>
                      <input
                        type="checkbox"
                        checked={factEvidence.includes(e.id)}
                        onChange={(v) => setFactEvidence((old) => (v.target.checked ? [...old, e.id] : old.filter((i) => i !== e.id)))}
                      />
                      {e.excerpt}
                    </label>
                  ))}
                <label>
                  {t("摘录本人明确说过的话", "Extract the user’s exact words")}
                  <textarea maxLength={4000} value={factText} onChange={(e) => setFactText(e.target.value)} />
                </label>
                <button
                  type="button"
                  disabled={
                    busy ||
                    uncertain ||
                    !factText.trim() ||
                    !task.evidence.some(
                      (e) => !e.revokedSource && factEvidence.includes(e.id) && e.kind === "user_statement" && e.excerpt.includes(factText.trim()),
                    )
                  }
                  onClick={() => void propose()}
                >
                  {t("准备独立事实提案", "Prepare separate fact proposal")}
                </button>
              </details>
            )}
          </div>
        )}
    </>
  );
}
