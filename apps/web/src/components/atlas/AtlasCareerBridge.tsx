import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bookmark, BookmarkCheck, ChevronRight, Loader2, X } from "lucide-react";
import type { AtlasDataset, JobSearchItem } from "@better-me/opportunities";
import { useUiPreferences } from "../../lib/ui-preferences";
import type { useAtlasSavedJobs } from "./use-atlas-saved-jobs";
import type { useAtlasProfileMatches } from "./use-atlas-profile-matches";
import { isAtlasBrowseDataset, readAtlasJobEvidence } from "./client";
import { atlasSnapshotOutsideSources, resolveAtlasReading, singleJobEvidence, stageLabels } from "./atlas-journey";

type BridgeProps = {
  data: AtlasDataset | null;
  narrow: boolean;
  writable: boolean;
  saved: ReturnType<typeof useAtlasSavedJobs>;
  matches?: ReturnType<typeof useAtlasProfileMatches>;
  onViewOpportunity?: (id: string) => void;
};
type Receipt = { jobId: string; error?: string; opportunityId?: string; starred?: boolean; title: string };
type CareerBridge = BridgeProps & {
  pending?: string;
  changeStar: (item: JobSearchItem, starred: boolean, evidence?: AtlasDataset) => void;
  receipt?: Receipt;
  dismiss: () => void;
};
const Context = createContext<CareerBridge | undefined>(undefined);
export const useAtlasCareer = () => useContext(Context);

export function AtlasCareerBridge({ data, narrow, saved, matches, onViewOpportunity, writable, children }: BridgeProps & { children: ReactNode }) {
  const [pending, setPending] = useState<string>();
  const [receipt, setReceipt] = useState<Receipt>();
  const dismiss = useCallback(() => setReceipt(undefined), []);
  const read = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setPending(undefined);
    return () => { read.current?.abort(); read.current = null; };
  }, [data, writable, saved.identity]);
  useLayoutEffect(() => {
    setReceipt(undefined);
  }, [saved.identity, writable]);
  useLayoutEffect(() => {
    if (!receipt || receipt.error) return;
    const timer = window.setTimeout(dismiss, 4600);
    return () => window.clearTimeout(timer);
  }, [receipt, dismiss]);

  const changeStar = useCallback(async (item: JobSearchItem, starred: boolean, loaded?: AtlasDataset) => {
    if (!writable || !data || read.current) return;
    const jobId = item.job.id;
    const title = item.job.title.value;
    const abort = new AbortController();
    read.current = abort;
    setReceipt(undefined);
    setPending(jobId);
    try {
      const evidence = loaded ?? (isAtlasBrowseDataset(data)
        ? singleJobEvidence(data, await readAtlasJobEvidence(data, jobId, abort.signal))
        : data);
      if (abort.signal.aborted) return;
      if (atlasSnapshotOutsideSources(item, evidence)) throw Error("当前来源缺少对应的 JD，请清除平台或来源筛选后重试。");
      const current = resolveAtlasReading(item, evidence);
      if (!current) throw new Error("岗位信息已更新，请重新打开并核对。");
      const result = saved.setStarred(current, evidence, starred);
      setReceipt({ jobId, title, starred: result.starred, opportunityId: result.opportunityId });
    } catch (error) {
      if (!abort.signal.aborted) setReceipt({ jobId, title, error: error instanceof Error ? error.message : "收藏更新失败，请重新读取机会库。" });
    } finally {
      if (read.current === abort) { read.current = null; setPending(undefined); }
    }
  }, [data, writable, saved]);

  const value = useMemo(() => ({
    data, narrow, saved, matches, onViewOpportunity, writable, changeStar, pending, receipt, dismiss,
  }), [data, narrow, saved, matches, onViewOpportunity, writable, changeStar, pending, receipt, dismiss]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function AtlasSavedAction({ item, evidence, disabled, compact }: {
  item: JobSearchItem; evidence?: AtlasDataset; disabled?: boolean; compact?: boolean;
}) {
  const ctx = useAtlasCareer();
  const { t } = useUiPreferences();
  if (!ctx) return null;
  const record = ctx.saved.lookup(item);
  const starred = Boolean(record?.starred);
  const busy = ctx.pending === item.job.id;
  const Icon = busy ? Loader2 : starred ? BookmarkCheck : Bookmark;
  const label = starred ? t("取消收藏", "Unstar job") : t("收藏岗位", "Save job");
  return <button type="button" className={compact ? "atlas-row-star" : "atlas-detail-star"}
    aria-label={label + " · " + item.job.title.value} aria-pressed={starred}
    title={starred ? t("取消收藏，保留申请和材料", "Unstar without deleting applications or materials") : label}
    aria-busy={busy} disabled={disabled || !ctx.writable || Boolean(ctx.pending) || !ctx.saved.ready || Boolean(ctx.saved.error)}
    onClick={() => ctx.changeStar(item, !starred, evidence)}>
    <Icon size={16} className={busy ? "animate-spin" : undefined} aria-hidden />
    {!compact && (busy ? t("处理中", "Saving") : starred ? t("已收藏", "Saved") : t("收藏", "Save"))}
  </button>;
}

export function AtlasJobContext({ item, detail = false }: { item: JobSearchItem; detail?: boolean }) {
  const ctx = useAtlasCareer();
  if (!ctx) return null;
  const record = ctx.saved.lookup(item);
  const match = detail ? ctx.matches?.matchDetail(item.job) : ctx.matches?.byId.get(item.job.id);
  const showStage = record && (detail || record.stage !== "saved");
  const closed = item.job.status === "closed" && !detail;
  if (!showStage && !match && !closed) return null;
  return <span className="atlas-career-line">
    {closed && <span className="atlas-closed-label">已停止招聘</span>}
    {showStage && <span className="atlas-progress-label">{stageLabels[record.stage]}</span>}
    {match && <span className="atlas-match-reason" title={match.reason}>{match.reason}</span>}
    {detail && record && ctx.onViewOpportunity && <button type="button" onClick={() => ctx.onViewOpportunity?.(record.opportunityId)}>
      查看机会记录<ChevronRight size={13} aria-hidden />
    </button>}
  </span>;
}

export function AtlasSaveReceipt({ forDetail }: { forDetail?: string }) {
  const ctx = useAtlasCareer();
  const receipt = ctx?.receipt;
  if (!ctx || !receipt || (forDetail && (!ctx.narrow || receipt.jobId !== forDetail))) return null;
  const link = receipt.opportunityId;
  return <div className="atlas-save-receipt" role={receipt.error ? "alert" : "status"}>
    {receipt.error ? <span>{receipt.error}</span> : <>
      <BookmarkCheck size={15} aria-hidden />
      <span title={receipt.title}>{receipt.starred ? "已收藏" : "已取消收藏，记录保留"} · {receipt.title}</span>
      {link && ctx.onViewOpportunity && <button type="button" onClick={() => { ctx.dismiss(); ctx.onViewOpportunity?.(link); }}>查看记录</button>}
    </>}
    <button type="button" aria-label="关闭收藏提示" onClick={ctx.dismiss}><X size={14} aria-hidden /></button>
  </div>;
}
