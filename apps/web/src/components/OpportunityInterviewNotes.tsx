import { useEffect, useRef, useState } from "react";
import { inventoryDigest } from "@better-me/agent-contracts";
import type { BetterMeDocument, DocumentVersion } from "@better-me/storage";
import { peekOpportunityLibrary, type InterviewInvitation, type Opportunity } from "../lib/opportunities";
import { openInterviewNotes, type InterviewNote } from "../lib/interview-notes";
import { captureIdentityLease, capturePrivateStorage } from "../lib/identity";
import { editionLinkKey } from "../lib/job-journey";
import { useUiPreferences } from "../lib/ui-preferences";
import { analyzeInterviewNote, linkedQuestions, resolveInterviewSource, type InterviewSource } from "../lib/interview-review-source";
import { InterviewNotes } from "./InterviewNotes";

type Props = {
  document: BetterMeDocument;
  job: Opportunity;
  workspaceKey: string;
  listHistoryVersions: () => Promise<DocumentVersion[]>;
};

function NoteAnalysis({ note, source, round }: { note: InterviewNote; source: InterviewSource; round: InterviewInvitation }) {
  const { t } = useUiPreferences();
  const [results, setResults] = useState<Awaited<ReturnType<typeof analyzeInterviewNote>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const linked = linkedQuestions(note, source);
  if (!linked.length) return <p className="opportunity-muted">
    {t("笔记已保存在本机。关联简历原句后，可按题核对表达。", "Saved locally. Link a resume statement to review a question.")}
  </p>;
  async function review() {
    if (busy) return;
    const lease = captureIdentityLease();
    const request = new AbortController();
    controller.current = request;
    const store = openInterviewNotes({ workspace: note.workspace, jobId: note.jobId, interviewId: note.interviewId });
    const check = () => {
      lease.assert();
      if (store.read()?.revision !== note.revision) throw Error("笔记已变化，请重新打开本轮。");
    };
    setBusy(true);
    setError("");
    try {
      const report = await analyzeInterviewNote(note, source, round, request.signal, check);
      if (!request.signal.aborted) setResults(report);
    } catch (reason) {
      if (!request.signal.aborted && !lease.signal.aborted) {
        setError(t("原笔记已保存。暂时无法核对，请检查本机服务或重新选择简历原句。", "Notes saved. Check the local service or relink the original statement.") +
          (reason instanceof Error && /已变化|已更新/.test(reason.message) ? " " + reason.message : ""));
      }
    } finally { if (!request.signal.aborted) setBusy(false); }
  }
  const prompts = {
    clarify_contribution: t("你具体负责哪一步？哪些工作由同事完成？", "What did you own, and what did your teammates do?"),
    require_numeric_evidence: t("数字来自哪次测试？用的环境、基线和统计口径是什么？", "Which test produced the numbers? Name its environment, baseline and measurement method."),
    explain_architecture_constraints: t("当时有哪些限制？为什么选这个方案，失败时怎样恢复？", "What constraints drove the design, and how did you recover from failure?"),
    improve_claim_clarity: t("你采取了什么行动？哪条原始记录能支持这个结果？", "What did you do, and which original record supports the outcome?"),
  };
  return <section className="interview-note-analysis" aria-label={t("复盘核对", "Review interview links")}>
    <button className="studio-button" type="button" disabled={busy} onClick={() => void review()}
      title={t("按规则核对已关联的题目与原句。首答可在每道题下单独分析。", "Rule check for linked questions and claims. Analyze your answer at each question.")}>
      {busy ? t("正在核对…", "Checking…") : t(`用本机工作室核对 ${linked.length} 道问题与原句`, `Review ${linked.length} linked questions in local Studio`)}
    </button>
    {error && <p role="alert">{error}</p>}
    {results && <p role="status">{t(`已核对 ${linked.length} 题，得到 ${results.length} 条澄清建议。依据为题面与原句。`, `Reviewed ${linked.length} questions with their claims, ${results.length} clarifications.`)}</p>}
    {results?.map(item => <article key={item.id}><strong>{item.original}</strong><p>{prompts[item.rule] ?? item.prompt}</p></article>)}
  </section>;
}

function RoundNotes({ document, job, workspaceKey, listHistoryVersions, round }: Props & { round: InterviewInvitation }) {
  const [source, setSource] = useState<InterviewSource>();
  const history = useRef(listHistoryVersions);
  history.current = listHistoryVersions;
  useEffect(() => {
    const lease = captureIdentityLease();
    let active = true;
    const finish = (value: InterviewSource) => {
      if (active && !lease.signal.aborted) setSource(value);
    };
    const storage = capturePrivateStorage();
    void resolveInterviewSource(document, job, round, () => history.current(), {
      jobs: peekOpportunityLibrary().library.jobs,
      confirmedLink(view) {
        if (!document.documentId || !view.careerTaskReceipt) return null;
        try { return storage.getItem(editionLinkKey(document.documentId, view)); }
        catch { return null; }
      },
    }).then(finish, () => {
      finish({ materialLabel: "可先记录，稍后核对材料", resumeId: "", fingerprint: "", claims: [] });
    });
    return () => { active = false; };
  }, [document, job, round]);
  return <InterviewNotes job={job} workspaceKey={workspaceKey} round={round} claims={source?.claims ?? []} sourceFingerprint={source?.fingerprint}
    materialLabel={source?.materialLabel ?? "正在核对所投版本"}
    renderAnalysis={note => source && <NoteAnalysis key={inventoryDigest([source.fingerprint, note.questions.map(
      q => [q.id, q.question, q.claimId, q.claimHash, q.topic],
    )])} source={source} round={round} note={note} />} />;
}

export default function OpportunityInterviewNotes(props: Props) {
  return <>{[...props.job.application.interviews ?? []].reverse().map(round =>
    <RoundNotes key={JSON.stringify([props.workspaceKey, props.job.id, round.id])} {...props} round={round} />
  )}</>;
}
