import { useEffect, useRef, useState } from "react";
import type { InterviewAnswerReview, StudioLocalRuntime } from "@better-me/agent-contracts/career-studio";
import { analyzeInterviewAnswer, localInterviewStudio } from "../lib/interview-answer";
import { currentAnswerReview, type InterviewNote, type InterviewQuestion } from "../lib/interview-notes";
import { useUiPreferences } from "../lib/ui-preferences";

type Props = {
  note: InterviewNote; question: InterviewQuestion; claim?: string; sourceFingerprint?: string;
  runtime?: StudioLocalRuntime; onSelect: (runtime: StudioLocalRuntime) => void;
  onSave: (result: InterviewAnswerReview) => void;
};

export function InterviewAnswerPanel({ note, question, claim, sourceFingerprint, runtime, onSelect, onSave }: Props) {
  const { t, locale } = useUiPreferences();
  const [models, setModels] = useState<StudioLocalRuntime[]>();
  const [busy, setBusy] = useState<"loading" | "reviewing">();
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const result = currentAnswerReview(note, question, sourceFingerprint);
  useEffect(() => () => controller.current?.abort(), []);

  async function run(chosen?: StudioLocalRuntime) {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    const signal = request.signal;
    setBusy(chosen ? "reviewing" : "loading");
    setError("");
    try {
      if (!chosen) {
        const installed = await localInterviewStudio().runtimes(signal);
        if (signal.aborted) return;
        if (!installed.length) throw Error("local_models_unavailable");
        setModels(installed);
        return;
      }
      onSelect(chosen);
      setModels(undefined);
      const review = await analyzeInterviewAnswer({
        note, questionId: question.id, runtime: chosen, claim, sourceFingerprint, locale, signal,
      });
      if (!signal.aborted) onSave(review);
    } catch (reason) {
      if (signal.aborted) return;
      const code = reason instanceof Error ? reason.message : "";
      if (code === "local_interview_host_required") {
        setError(t("请在本机 BetterMe 打开此题，首答仅能交给本机模型。", "Open this question in local BetterMe to analyze your answer."));
      } else if (code === "studio_sensitive_or_large_input" || code === "local_input_limit") {
        setError(t("请缩短本题内容或移除敏感信息，再试一次。", "Shorten this answer or remove sensitive content, then retry."));
      } else if (code === "invalid_interview_answer_review" || code === "stale_interview_source") {
        setError(t("建议与这道题的依据无法对应。请核对首答和关联原句后重试。", "Check this answer and its linked statement, then retry."));
      } else if (code === "studio_operation_busy") {
        setError(t("请等上一题分析完成再试。", "Finish the previous review before starting another."));
      } else {
        setError(t("请检查本机 Ollama 和所选模型。仍可继续核对简历原句。", "Check local Ollama and your model. Resume checks remain available."));
      }
    } finally {
      if (!signal.aborted) { controller.current = null; setBusy(undefined); }
    }
  }

  return <section className="interview-answer-review" aria-label={t("本机首答复盘", "Local answer review")}>
    {result && <>
      <strong>{result.fallback ? t("范围核对 · 规则提示", "Scope check · rule guidance")
        : t("本机模型建议", "Local model suggestion") + " · " + result.runtime.model}</strong>
      <blockquote>{result.quote}</blockquote>
      {!result.fallback && <p><strong>{t("已回答", "Covered")}</strong>{result.addressed}</p>}
      <p><strong>{t("首答的练习重点", "Practice focus from your answer")}</strong>{result.gap}</p>
      <p><strong>{t("建议标准", "Suggested criterion")}</strong>{result.criterion}</p>
    </>}
    {busy ? <div className="opportunity-detail-actions">
      <span role="status">{busy === "loading" ? t("正在读取本机模型…", "Checking local models…")
        : t("正在对照首答和原题…", "Comparing your answer with the question…")}</span>
      <button className="studio-button" type="button" onClick={() => {
        controller.current?.abort(); controller.current = null; setBusy(undefined);
      }}>{t("停止", "Stop")}</button>
    </div> : models ? <>
      <p>{claim ? t("仅分析本题、我的回答和关联原句", "Analyze only this question, answer and linked statement")
        : t("仅分析本题和我的回答", "Analyze only this question and my answer")}</p>
      <div className="opportunity-detail-actions">
        {models.map(model => <button key={model.model + model.modelDigest} className="studio-button" type="button"
          onClick={() => void run(model)}>{t("用", "Use")} {model.model}</button>)}
        <button className="studio-button" type="button" onClick={() => setModels(undefined)}>{t("取消", "Cancel")}</button>
      </div>
    </> : <div className="opportunity-detail-actions">
      <button className="studio-button" type="button" onClick={() => void run(runtime)}>
        {result ? t("重新分析首答", "Analyze again") : t("本机分析首答", "Review answer locally")}{runtime && " · " + runtime.model}
      </button>
      {runtime && <button className="studio-button" type="button" onClick={() => void run()}>{t("换模型", "Change model")}</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
