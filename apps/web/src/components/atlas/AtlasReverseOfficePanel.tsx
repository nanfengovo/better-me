/** @jsxRuntime automatic */
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, KeyRound, Loader2, MapPin, RefreshCw, Search, X } from "lucide-react";
import type { AtlasDataset, CanonicalJob, JobLocation } from "@better-me/opportunities";
import {
  buildReverseLookupInputWithEvidence,
  confirmReversedOfficeCandidate,
  fetchAmapKeyStatus,
  requestReverseOfficeLookup,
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

export function AtlasReverseOfficePanel({
  endpoint,
  token,
  data,
  job,
  location,
  onClose,
  onConfirmed,
}: AtlasReverseOfficePanelProps) {
  const [loading, setLoading] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [result, setResult] = useState<ReverseOfficeLookupResult | null>(null);
  const [error, setError] = useState("");
  const [savedAddress, setSavedAddress] = useState("");
  const [amapStatus, setAmapStatus] = useState<AmapKeyStatus | null>(null);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [amapInput, setAmapInput] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const runLookup = async (forceRefresh = false) => {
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
      if (!payload) throw new Error("该岗位缺少企业名称，无法执行办公地址反查。");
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
    void fetchAmapKeyStatus().then(setAmapStatus).catch(() => undefined);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, location.id]);

  const handleConfirm = async (candidate: ReverseOfficeCandidate) => {
    if (confirmingId) return;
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
        signal: controller.signal,
      });
      setSavedAddress(candidate.formattedAddress);
      onConfirmed(confirmed.snapshot, confirmed.location);
    } catch (problem) {
      if (!controller.signal.aborted) {
        setError(problem instanceof Error ? problem.message : "保存办公地址失败。");
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setConfirmingId(null);
    }
  };

  const handleSaveAmapKey = async () => {
    setSavingKey(true);
    setError("");
    try {
      const next = await updateLocalAmapKey(amapInput);
      setAmapStatus(next);
      setAmapInput("");
      setShowKeyForm(false);
      if (next.configured) void runLookup(true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "保存高德 Key 失败。");
    } finally {
      setSavingKey(false);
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
            disabled={loading || Boolean(confirmingId)}
            title="重新联网反查（跳过缓存）"
            aria-label="重新反查办公地址"
            onClick={() => void runLookup(true)}
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          </button>
          <button type="button" className="atlas-reverse-icon-btn" aria-label="关闭办公地址反查" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </header>

      {loading && (
        <p className="atlas-reverse-status" role="status">
          <Loader2 size={14} className="animate-spin" />
          正在按「岗位详情/正文 → 地图企业 POI → 公开地址检索」反查真实办公点…
        </p>
      )}

      {savedAddress && (
        <p className="atlas-reverse-saved" role="status">
          <Check size={14} />
          已核对并标注到地图：{savedAddress}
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
              <button type="button" disabled={savingKey} onClick={() => void handleSaveAmapKey()}>
                {savingKey ? "保存中…" : amapInput.trim() ? "保存并重查" : "清除 Key"}
              </button>
            </div>
          )}

          {result.warnings.map((warning) => (
            <p key={warning} className="atlas-reverse-warning">{warning}</p>
          ))}

          {result.candidates.length > 0 ? (
            <div className="atlas-reverse-candidates">
              {result.candidates.map((candidate) => (
                <article key={candidate.id} className="atlas-reverse-candidate">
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
                    <span>{candidate.matchReasons.join(" · ")}</span>
                  </div>
                  {candidate.extractedQuote && (
                    <blockquote className="atlas-reverse-quote">{candidate.extractedQuote}</blockquote>
                  )}
                  <div className="atlas-reverse-candidate-actions">
                    <button
                      type="button"
                      className="atlas-reverse-confirm-btn"
                      disabled={Boolean(confirmingId)}
                      onClick={() => void handleConfirm(candidate)}
                    >
                      {confirmingId === candidate.id ? <Loader2 size={13} className="animate-spin" /> : <MapPin size={13} />}
                      {confirmingId === candidate.id ? "正在写入索引…" : "核对并标注到地图"}
                    </button>
                    <a href={candidate.evidenceUrl} target="_blank" rel="noopener noreferrer">
                      核对出处<ArrowUpRight size={12} />
                    </a>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="atlas-reverse-empty">
              <p>
                {result.status === "remote-only"
                  ? "该岗位标明远程办公，无需固定办公地址。"
                  : "暂未匹配到可验证的楼宇/园区坐标（不会伪造行政区中心点）。"}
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
