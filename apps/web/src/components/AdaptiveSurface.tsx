/** @jsxRuntime automatic */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AudioLines, BookOpenText, Calculator, ChartSpline, CircleCheck, ListChecks, PenLine, Shapes, Sprout, type LucideIcon } from "lucide-react";
import type { AdaptiveBlock } from "@better-me/agent-contracts";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { speechChunks } from "../lib/local-speech";
import { useUiPreferences } from "../lib/ui-preferences";
import { AdaptiveFeedback, useFeedbackActivity } from "./AdaptiveFeedback";
import { AdaptivePlot } from "./AdaptivePlot";
import { renderMathText } from "./MathFormula";
import { AdaptiveSandbox } from "./AdaptiveSandbox";
import { GrowthGoalControl } from "./GrowthGoalControl";
import { SpokenRehearsal } from "./SpokenRehearsal";
import "./adaptive-surface.css";

type Props = {
  type: AdaptiveBlock["type"];
  block?: AdaptiveBlock;
  committed: boolean;
  attemptKey: string;
  sourceRequest?: string;
  isDark: boolean;
  onStageDraft?: (text: string) => boolean;
  onCleanDraft?: (text: string) => boolean;
  onSendFeedback?: (text: string) => Promise<boolean>;
};

function Layout({ type }: Pick<Props, "type">) {
  const { t } = useUiPreferences();
  const slots: Record<Props["type"], [LucideIcon, string]> = {
    text: [BookOpenText, t("正在整理正文", "Preparing text")],
    speech: [AudioLines, t("正在准备跟读内容", "Preparing speaking practice")],
    draft: [PenLine, t("正在准备草稿区", "Preparing the editor")],
    choice: [CircleCheck, t("正在整理选项", "Preparing choices")],
    checklist: [ListChecks, t("正在整理清单", "Preparing the checklist")],
    calculator: [Calculator, t("正在检查计算公式", "Checking the formula")],
    plot: [ChartSpline, t("正在绘制曲线", "Preparing the curve")],
    goal: [Sprout, t("正在整理成长目标", "Preparing a growth goal")],
    app: [Shapes, t("正在准备微应用", "Preparing an app")],
  };
  const [Icon, label] = slots[type];
  return <div className="bm-adaptive-layout" role="status">
    <Icon size={16} aria-hidden="true"/>{label}<span aria-hidden="true"/>
  </div>;
}

function SpeechPart({ lang, text }: Extract<AdaptiveBlock, { type: "speech" }>) {
  const { t } = useUiPreferences();
  const [index, setIndex] = useState(0);
  const sentences = useMemo(() => {
    try {
      const segmenter = new Intl.Segmenter(lang, { granularity: "sentence" });
      // ICU can mistake a leading dot in a word for the end of the
      // preceding sentence. Mask only for segmentation, preserving offsets.
      const mask = text.replace(/(^|\s)\.(?=\p{L})/gu, "$1_");
      return Array.from(segmenter.segment(mask), ({ index, segment }) =>
        text.slice(index, index + segment.length).trim()).filter(Boolean);
    } catch {
      return speechChunks(text).map(item => item.text);
    }
  }, [lang, text]);
  const selection = sentences[index - 1] ?? text;
  return <div className="bm-adaptive-speech">
    <div className="bm-adaptive-range">
      <AudioLines size={16} aria-hidden="true"/>{t("跟读", "Practice")} · {lang}
      {sentences.length > 1 && <select aria-label={t("跟读范围", "Practice selection")} value={index}
        onChange={event => setIndex(Number(event.target.value))}>
        <option value={0}>{t("全段", "Full passage")}</option>
        {sentences.map((line, i) => <option key={i} value={i + 1}>{i + 1} / {sentences.length} · {line.slice(0, 48)}</option>)}
      </select>}
    </div>
    <p dir="auto" lang={lang} className="bm-adaptive-prose">{selection}</p>
    <SpokenRehearsal key={index} lang={lang} text={selection}/>
  </div>;
}

function StagedPart({ block, committed, attemptKey, sourceRequest, isDark, onStageDraft, onCleanDraft, onSendFeedback }:
  Props & { block: Exclude<AdaptiveBlock, { type: "text" | "speech" }> }) {
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const [boundGeneration] = useState(identityGenerationSnapshot);
  const { t } = useUiPreferences();
  const [handoff, setHandoff] = useState("");
  const [failed, setFailed] = useState(false);
  const transfer = useRef<HTMLDivElement>(null);
  const catalog = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const feedback = useFeedbackActivity(block.type === "app");
  useEffect(() => {
    if (handoff) transfer.current?.scrollIntoView?.({ block: "nearest" });
  }, [handoff]);

  // A refused editor or plan request stays visible and requires a second,
  // explicit click. The custom app path never receives either callback.
  if (generation !== boundGeneration) return null;
  function stage(text: string) {
    if (!committed || !onStageDraft || identityGenerationSnapshot() !== boundGeneration) return false;
    let staged = false;
    try { staged = onStageDraft(text) === true; } catch { /* A rejected handoff leaves the original intact. */ }
    setFailed(false);
    setHandoff(!staged && onCleanDraft ? text : "");
    return staged;
  }
  function move() {
    if (!committed || !handoff || !onStageDraft || !onCleanDraft || identityGenerationSnapshot() !== boundGeneration) return;
    try {
      if (onCleanDraft(handoff)) {
        setHandoff("");
        return;
      }
    } catch { /* Keep the original visible for another attempt. */ }
    setFailed(true);
  }
  const stageRequest = committed && onStageDraft ? stage : undefined;
  const send = committed && !onCleanDraft && onSendFeedback
    ? (text: string) => identityGenerationSnapshot() === boundGeneration ? onSendFeedback(text) : Promise.resolve(false)
    : undefined;
  return <>
    <div ref={catalog} onInputCapture={() => setHandoff("")} onChangeCapture={() => setHandoff("")}
      onClickCapture={block.type !== "draft" ? () => setHandoff("") : undefined}>
      {block.type === "goal"
        ? <GrowthGoalControl title={block.title} objective={block.objective} next={block.next} target={block.target}
          attemptKey={attemptKey} sourceRequest={sourceRequest} onStageDraft={stageRequest}/>
        : block.type === "plot" ? <AdaptivePlot block={block} isDark={isDark} onChange={feedback.onPlotChange}/>
        : <AdaptiveSandbox block={block} committed={committed} isDark={isDark} attemptKey={attemptKey}
          onStageDraft={block.type === "draft" ? stageRequest : undefined}
          onReadyChange={setReady} onInteraction={feedback.onInteraction}/>}
      {stageRequest && (ready || block.type === "plot") && block.type !== "draft" && block.type !== "goal" && <AdaptiveFeedback block={block}
        root={catalog} activity={feedback.activity} onStage={stageRequest} onSend={send}/>}
    </div>
    {stageRequest && onCleanDraft && handoff && <div ref={transfer} className="bm-adaptive-handoff">
      <span>{t("保留当前会话，只把下方草稿带到新对话，不会自动发送。", "Keep this chat and take just the draft below to a new chat. Nothing is sent.")}</span>
      {block.type !== "draft" && block.type !== "goal" && <span>{t(
        "新对话只能根据下方摘要重建，无法带入原界面或简历，也无法核对上一版。",
        "The new chat can only rebuild from the summary. The previous view and résumé stay here, so the Agent cannot compare versions.",
      )}</span>}
      <textarea readOnly rows={3} aria-label={t("将带入的草稿", "Draft to transfer")} value={handoff}/>
      <button type="button" onClick={move}>{t("在不共享简历的新对话中起草", "Draft in a new chat without résumé")}</button>
      {failed && <span role="status">{t("未切换，原稿已保留。请检查输入框、资料和恢复提示。", "Draft kept here. Check your composer, sources and recovery status.")}</span>}
    </div>}
  </>;
}

function Content(props: Props) {
  const { type, block, committed, attemptKey } = props;
  const { t } = useUiPreferences();
  if (!block || block.type !== type) return <Layout type={type}/>;
  switch (block.type) {
    case "text":
      return <p className="bm-adaptive-prose" dir="auto">{renderMathText(block.text)}</p>;
    case "speech":
      return committed ? <SpeechPart key={JSON.stringify([attemptKey, block.lang, block.text])} {...block}/>
        : <p className="bm-adaptive-prose" lang={block.lang} dir="auto">{block.text}</p>;
    case "goal":
      return committed && currentPrincipal() && attemptKey.trim()
        ? <StagedPart key={JSON.stringify([attemptKey, block])} {...props} block={block}/>
        : <div className="bm-growth-goal">
          <strong><Sprout size={15} aria-hidden="true"/>{block.title} · {block.target} {t("次", "times")}</strong>
          <span className="bm-goal-row">{block.objective}</span>
          <span className="bm-goal-row">{t("下一步", "Next")} · {block.next}</span>
        </div>;
    default:
      return <StagedPart key={JSON.stringify([attemptKey, block])} {...props} block={block}/>;
  }
}

export function AdaptivePart(props: Props) {
  const { type, block, committed } = props;
  const status = block?.type !== type ? "layout" : committed ? "committed" : "preview";
  return <div className="bm-adaptive-part" data-adaptive-type={type} data-adaptive-status={status}>
    <Content {...props}/>
  </div>;
}
