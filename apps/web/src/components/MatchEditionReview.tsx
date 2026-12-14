import { useEffect, useRef, useState } from "react";
import type { BetterMeDocument } from "@better-me/storage";
import type { UseCareerTaskBridgeParams } from "../lib/use-career-task-bridge";
import { captureIdentityLease } from "../lib/identity";
import { inspectMatchEdition, bindMatchTarget, makeMatchEdition } from "../lib/match-edition";
import type { ReviewedMatchPacket } from "../lib/reviewed-match";
import { defaultJdMatchTaskClient } from "../services/jd-match-task-client";
import { readOpportunityLibrary } from "../lib/opportunities";
import { useUiPreferences } from "../lib/ui-preferences";
import "./match-edition-review.css";

type Props = {
  packet: ReviewedMatchPacket;
  docRef: UseCareerTaskBridgeParams["docRef"];
  save: UseCareerTaskBridgeParams["saveReviewedVersion"];
  onClose: () => void;
  onSaved: (resumeId: string) => void;
};

export default function MatchEditionReview({ packet, docRef, onClose, onSaved, save }: Props) {
  const { t } = useUiPreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const [scope] = useState(() => captureIdentityLease());
  const [result, setResult] = useState<ReturnType<typeof inspectMatchEdition>>();
  const [picks, setPicks] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fromHost = /^ct_[0-9a-f]{32}$/.test(packet.threadId);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const controller = new AbortController();
    async function check() {
      const source = docRef.current;
      if (!source || !scope.ownerId) throw Error("请重新打开原简历。");
      const task = fromHost ? await defaultJdMatchTaskClient.get(packet.threadId, controller.signal) : undefined;
      scope.assert();
      if (controller.signal.aborted) return;
      const report = inspectMatchEdition(source, packet, task, scope.ownerId);
      setResult(report);
      const targets = new Set<string>();
      const initial: string[] = [];
      for (const [id, patch] of report.patches) {
        const key = JSON.stringify(patch.targetRef);
        if (!targets.has(key)) initial.push(id);
        targets.add(key);
      }
      setPicks(initial);
    }
    void check().catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => { controller.abort(); node.close(); };
  }, [docRef, fromHost, packet, scope]);

  async function commit() {
    if (busy || !picks.length || !scope.ownerId) return;
    setBusy(true);
    setError("");
    try {
      const source: BetterMeDocument | null = docRef.current;
      if (!source) throw Error("请打开原简历。");
      const task = await defaultJdMatchTaskClient.get(packet.threadId, scope.signal);
      scope.assert();
      if (docRef.current !== source) throw Error("底稿刚刚变化，请重新核对。");
      const target = bindMatchTarget(packet);
      const edition = await makeMatchEdition(source, packet, task, scope.ownerId, picks, target);
      if (edition.editionState !== "as_saved") throw Error("定稿已有后续更改，请查看版本历史。");
      const verify = () => {
        scope.assert();
        const job = readOpportunityLibrary().library.jobs.find(row => row.id === target.id);
        const snapshot = job?.jdSnapshots?.find(item => item.id === target.version);
        if (!job || !snapshot || snapshot.description !== job.description || snapshot.company !== job.company || snapshot.title !== job.title) {
          throw Error("岗位原文已更新，请重新核对。");
        }
      };
      verify();
      if (!await save(edition.document, source, "岗位定稿 · " + packet.targetJobTitle, verify)) {
        throw Error("保存结果待核实，请先核对本岗位版本记录。");
      }
      scope.assert();
      onSaved(edition.receipt.resumeId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("保存失败，请重试。", "Could not save. Try again."));
    } finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="match-edition-review" aria-labelledby="match-edition-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <h2 id="match-edition-title">{packet.customResumeName}</h2>
      <button type="button" className="studio-button" disabled={busy} onClick={onClose}>{t("返回", "Back")}</button>
    </header>
    {packet.reviews.map(row => {
      const id = row.proposalId;
      const patch = result?.patches.get(id);
      if (row.status === "rejected") return <p key={id}>{t("已保留原文", "Original kept")} · {row.jdItem}</p>;
      return <article key={id}>
        <strong>{row.jdItem}</strong>
        {row.originalText && <p>{row.originalText}</p>}
        <label><input type="checkbox" disabled={busy || !patch} checked={picks.includes(id)} onChange={event => {
          const others = picks.filter(key => JSON.stringify(result?.patches.get(key)?.targetRef) !== JSON.stringify(patch?.targetRef));
          setPicks(event.target.checked ? [...others, id] : others);
        }} />{row.chosenText}</label>
        {result?.issues.has(id) && <p role="status">{result.issues.get(id)}</p>}
      </article>;
    })}
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" className="studio-button primary" disabled={busy || !picks.length} onClick={() => void commit()}>
      {packet.job.opportunityId ? t(`保存 ${picks.length} 处修改为岗位版`, `Save ${picks.length} changes`) : t("收藏岗位并保存所选修改", "Save job and selected changes")}
    </button></footer>
  </dialog>;
}
