/** @jsxRuntime automatic */
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, KeyRound, Loader2, MapPin, RefreshCw, Search, X } from "lucide-react";
import type { AtlasDataset, CanonicalJob, JobLocation } from "@better-me/opportunities";
import {
  buildReverseLookupInputWithEvidence,
  confirmReversedOfficeCandidate,
  fetchAmapKeyStatus,
  requestReverseOfficeLookup,
  reverseOfficeAreaConflict,
  updateLocalAmapKey,
  type AmapKeyStatus,
  type ReverseOfficeCandidate,
  type ReverseOfficeLookupResult,
} from "./reverse-office-lookup";
import "./AtlasReverseOfficePanel.css";

export type AtlasReverseOfficePanelProps = {
  endpoint: string;
  token: string;
  data: AtlasDataset;
  job: CanonicalJob;
  location: JobLocation;
  onClose: () => void;
  onConfirmed: (snapshot: AtlasDataset, location: JobLocation) => void;
};

const MEANING_LABEL: Record<ReverseOfficeCandidate["coordinateMeaning"], string> = {
  building: "楼宇坐标",
  entrance: "入口坐标",
  site: "园区／场地",
};

const CONFIDENCE_LABEL: Record<ReverseOfficeCandidate["confidence"], string> = {
  high: "高置信",
  medium: "中置信",
  low: "参考线索",
};

export function AtlasReverseOfficePanel(props: AtlasReverseOfficePanelProps) {
  const scope = JSON.stringify([props.endpoint, props.token, props.job.id, props.location.id]);
  return <ReverseOfficeSession key={scope} {...props} />;
}

function ReverseOfficeSession({
  endpoint,
  token,
  data,
  job,
  location,
  onClose,
  onConfirmed,
}: AtlasReverseOfficePanelProps) {
  const [loading, setLoading] = useState(false);
  const [reviewedId, setReviewedId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [result, setResult] = useState<ReverseOfficeLookupResult | null>(null);
  const [error, setError] = useState("");
  const [savedAddress, setSavedAddress] = useState("");
  const [amapStatus, setAmapStatus] = useState<AmapKeyStatus | null>(null);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [amapInput, setAmapInput] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const lookupRevision = useRef(data.revision);
  useEffect(() => {
    if (lookupRevision.current === data.revision) return;
    abortRef.current?.abort();
    abortRef.current = null;
    lookupRevision.current = data.revision;
    setResult(null);
    setReviewedId(null);
    setConfirmingId(null);
    setSavingKey(false);
    setLoading(false);
    setSavedAddress("");
    setError("岗位索引已更新，请重新反查。");
  }, [data.revision]);

  const runLookup = async (forceRefresh = false) => {
    setResult(null);
    setReviewedId(null);
    setSavedAddress("");
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const payload = await buildReverseLookupInputWithEvidence(job, data, location, {
        forceRefresh,
        signal: controller.signal,
      });
      if (!payload) throw new Error("岗位或地点依据不足，请刷新后重试。");
      const lookup = await requestReverseOfficeLookup(payload, controller.signal);
      if (abortRef.current !== controller) return;
      setResult(lookup);
    } catch (problem) {
      if (abortRef.current !== controller || controller.signal.aborted) return;
      setError(problem instanceof Error ? problem.message : "反查办公地址失败。");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void runLookup(false);
    const statusController = new AbortController();
    void fetchAmapKeyStatus(statusController.signal).then(status => {
      if (!statusController.signal.aborted) setAmapStatus(status);
    }).catch(() => undefined);
    return () => {
      statusController.abort();
      abortRef.current?.abort();
      abortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, location.id]);

  const handleConfirm = async (candidate: ReverseOfficeCandidate) => {
    if (abortRef.current || lookupRevision.current !== data.revision || reviewedId !== candidate.id || !result?.candidates.includes(candidate)) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setConfirmingId(candidate.id);
    setError("");
    try {
      const confirmed = await confirmReversedOfficeCandidate({
        endpoint,
        token,
        jobId: job.id,
        locationId: location.id,
        candidate,
        expectedRevision: data.revision,
        signal: controller.signal,
      });
      if (abortRef.current !== controller || controller.signal.aborted) return;
      setReviewedId(null);
      setResult(null);
      lookupRevision.current = confirmed.snapshot.revision;
      setSavedAddress(candidate.formattedAddress);
      onConfirmed(confirmed.snapshot, confirmed.location);
    } catch (problem) {
      if (!controller.signal.aborted) {
        setReviewedId(null);
        setResult(null);
        setError(`${problem instanceof Error ? problem.message : "保存未完成。"} 请刷新核实地区与地址的保存状态，再重新反查。`);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setConfirmingId(null);
      }
    }
  };

  const handleSaveAmapKey = async () => {
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setSavingKey(true);
    setError("");
    try {
      const next = await updateLocalAmapKey(amapInput, controller.signal);
      if (abortRef.current !== controller) return;
      setAmapStatus(next);
      setAmapInput("");
      setShowKeyForm(false);
      if (next.configured) {
        setSavingKey(false);
        void runLookup(true);
      }
    } catch (problem) {
      if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : "保存高德 Key 失败。");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSavingKey(false);
      }
    }
  };

  return (
    <section className="atlas-reverse-office" aria-label="岗位办公地址反查" aria-busy={loading || Boolean(confirmingId)}>
      <header className="atlas-reverse-office-head">
        <div>
          <h3><Search size={14} aria-hidden="true" />反查办公地址</h3>
          <small>{location.raw}</small>
        </div>
        <div className="atlas-reverse-office-head-actions">
          <button
            type="button"
            className="atlas-reverse-icon-btn"
            disabled={loading || savingKey || Boolean(confirmingId)}
            title="重新联网反查（跳过缓存）"
            aria-label="重新反查办公地址"
            onClick={() => void runLookup(true)}
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          </button>
          <button type="button" className="atlas-reverse-icon-btn" aria-label="关闭办公地址反查" onClick={() => { abortRef.current?.abort(); onClose(); }}>
            <X size={14} />
          </button>
        </div>
      </header>

      {loading && (
        <p className="atlas-reverse-status" role="status">
          <Loader2 size={14} className="animate-spin" />
          正在查找岗位详情、地图企业标记和公开地址中的办公地点候选…
        </p>
      )}

      {savedAddress && (
        <p className="atlas-reverse-saved" role="status">
          <Check size={14} />
          已按你的选择保存办公地址，仍待来源核实 · {savedAddress}
        </p>
      )}

      {error && <p className="atlas-reverse-error" role="alert">{error}</p>}

      {result && !loading && (
        <>
          <div className="atlas-reverse-meta">
            <span>识别城市：{result.resolvedCity ?? "未明"}{result.resolvedDistrict ? ` · ${result.resolvedDistrict}` : ""}</span>
            <span>{result.cached ? "本机缓存" : `${result.elapsedMs}ms`}</span>
            <button
              type="button"
              className="atlas-reverse-key-toggle"
              onClick={() => setShowKeyForm((prev) => !prev)}
            >
              <KeyRound size={11} />
              {amapStatus?.configured ? `高德已配置（${amapStatus.maskedKey}）` : "配置高德 Key"}
            </button>
          </div>

          {showKeyForm && (
            <div className="atlas-reverse-key-box">
              <input
                type="password"
                value={amapInput}
                onChange={(event) => setAmapInput(event.target.value)}
                placeholder="输入高德 Web 服务 Key（仅存本机私有目录）"
                aria-label="高德 Web 服务 Key"
              />
              <button type="button" disabled={savingKey || !!confirmingId} onClick={() => void handleSaveAmapKey()}>
                {savingKey ? "保存中…" : amapInput.trim() ? "保存并重查" : "清除 Key"}
              </button>
            </div>
          )}

          {result.warnings.map((warning) => (
            <p key={warning} className="atlas-reverse-warning">{warning}</p>
          ))}

          {result.candidates.length > 0 ? (
            <div className="atlas-reverse-candidates">
              <small>候选未经企业核实。请对照原岗位核实办公地点，地点类型未明确时，保存会先确认现场办公和地区。已有地区需单独核对。</small>
              {location.evidence[0] && <details>
                <summary>核对原岗位地点依据</summary>
                {location.evidence[0].quote && <blockquote className="atlas-reverse-quote">{location.evidence[0].quote}</blockquote>}
                <a href={location.evidence[0].sourceUrl} target="_blank" rel="noopener noreferrer">查看地点来源<ArrowUpRight size={12} /></a>
              </details>}
              {result.candidates.map((candidate) => {
                const areaConflict = reverseOfficeAreaConflict(location, candidate);
                return <article key={candidate.id} className="atlas-reverse-candidate">
                  <div className="atlas-reverse-candidate-badges">
                    <span className={`atlas-reverse-badge is-${candidate.confidence}`}>
                      {CONFIDENCE_LABEL[candidate.confidence]}
                    </span>
                    <span className="atlas-reverse-badge is-tier">{candidate.tierLabel}</span>
                    <span className="atlas-reverse-badge is-meaning">{MEANING_LABEL[candidate.coordinateMeaning]}</span>
                  </div>
                  <strong>{candidate.formattedAddress}</strong>
                  <div className="atlas-reverse-candidate-sub">
                    <span>WGS84 {candidate.coordinates.latitude.toFixed(5)}, {candidate.coordinates.longitude.toFixed(5)}</span>
                    <span>{[candidate.countryCode, candidate.region, candidate.city, candidate.district, candidate.streetAddress, candidate.postalCode].filter(Boolean).join(" · ")}</span>
                    <span>{[candidate.attribution, ...candidate.matchReasons].join(" · ")}</span>
                  </div>
                  {candidate.extractedQuote && (
                    <blockquote className="atlas-reverse-quote">{candidate.extractedQuote}</blockquote>
                  )}
                  {areaConflict && <p className="atlas-reverse-warning">{areaConflict}</p>}
                  <div className="atlas-reverse-candidate-actions">
                    <label>
                      <input type="checkbox" disabled={!!confirmingId || savingKey || !!areaConflict} checked={reviewedId === candidate.id}
                        onChange={event => setReviewedId(event.target.checked ? candidate.id : null)} />
                      我已核对该岗位在此办公
                    </label>
                    <button
                      type="button"
                      className="atlas-reverse-confirm-btn"
                      disabled={!!confirmingId || savingKey || !!areaConflict || reviewedId !== candidate.id}
                      onClick={() => void handleConfirm(candidate)}
                    >
                      {confirmingId === candidate.id ? <Loader2 size={13} className="animate-spin" /> : <MapPin size={13} />}
                      {confirmingId === candidate.id ? "正在写入索引…" : "保存此办公地址"}
                    </button>
                    <a href={candidate.evidenceUrl} target="_blank" rel="noopener noreferrer">
                      核对出处<ArrowUpRight size={12} />
                    </a>
                  </div>
                </article>;
              })}
            </div>
          ) : (
            <div className="atlas-reverse-empty">
              <p>
                {result.status === "remote-only"
                  ? "该岗位标明远程办公，无需固定办公地址。"
                  : result.status === "failed" ? "地址查询未完成，请查看失败原因后重试。" : "暂未匹配到可验证的楼宇或园区坐标。"}
              </p>
              {result.addressLeads.length > 0 && (
                <div className="atlas-reverse-leads">
                  <strong>已提取到街址线索（尚未匹配精确坐标）：</strong>
                  {result.addressLeads.map((lead, index) => (
                    <div key={`${lead.streetAddress}:${index}`} className="atlas-reverse-lead-item">
                      <span>{lead.streetAddress}</span>
                      <a href={lead.evidenceUrl} target="_blank" rel="noopener noreferrer">查看原文<ArrowUpRight size={11} /></a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <details className="atlas-reverse-steps">
            <summary>查看反查链路明细（{result.steps.length} 步）</summary>
            <ul>
              {result.steps.map((step, index) => (
                <li key={`${step.stage}:${index}`} data-step-status={step.status}>
                  <strong>{step.stage}</strong>：{step.detail}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
