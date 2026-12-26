/** @jsxRuntime automatic */
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AdaptiveBlockSchema, compileAdaptiveExpression, MAX_TEXT_REVIEW_LENGTH, parseTextReviewEnvelope,
  TEXT_REVIEW_MARKER, TEXT_REVIEW_PREFIX, type AdaptiveBlock,
} from "@better-me/agent-contracts";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { useUiPreferences } from "../lib/ui-preferences";
import { InteractiveUiFenceBlock, InteractiveUiReplyProvider, type InteractiveUiFenceBlockProps } from "./agent-workspace/InteractiveUiCatalogRenderer";
import "./adaptive-sandbox.css";

type SandboxBlock = Extract<AdaptiveBlock, { type: "draft" | "choice" | "checklist" | "calculator" | "app" }>;
interface Props {
  block: SandboxBlock;
  committed: boolean;
  attemptKey: string;
  isDark: boolean;
  onStageDraft?: (text: string) => boolean;
  onInteraction?: InteractiveUiFenceBlockProps["onInteraction"];
  onReadyChange?: InteractiveUiFenceBlockProps["onReadyChange"];
}

// Interpolate model data only as JSON in JS expression positions. Raw app
// source has a separate commit gate and never receives the draft capability.
function catalogSource(block: SandboxBlock): string | undefined {
  switch (block.type) {
    case "app":
      return block.source;
    case "draft":
      return `
        const [draft, edit] = useState("");
        const words = draft.trim() ? draft.trim().split(/\\s+/).length : 0;
        const chars = Array.from(draft).length;
        const over = draft.length > ${MAX_TEXT_REVIEW_LENGTH};
        const en = locale === "en";
        return <Stack gap="sm">
          <Text text={${JSON.stringify(block.hint)}}/>
          <Textarea rows={5} label={${JSON.stringify(block.label)}} value={draft} onChange={edit}/>
          <Row justify="between" wrap={true}>
            <Text variant="caption" text={en ? words+" words · "+chars+" characters" : words+" 词 · "+chars+" 字符"}/>
            <Button label={en ? "Draft feedback request" : "起草点评请求"} variant="primary"
              disabled={!words || over} stageDraft={draft}/>
          </Row>
          {over && <Text tone="warn" text={en ? "Shorten your draft to ${MAX_TEXT_REVIEW_LENGTH} characters." : "请将原稿缩短到 ${MAX_TEXT_REVIEW_LENGTH} 字符以内。"}/>}
        </Stack>;`;
    case "choice":
      return `
        const [choice, select] = useState(null);
        const [shown, reveal] = useState(false);
        const answer = ${JSON.stringify(block.answer)};
        const correct = choice === answer;
        const en = locale === "en";
        return <Stack gap="sm">
          <Radio label={${JSON.stringify(block.question)}} options={${JSON.stringify(block.options)}}
            value={choice} onChange={select} disabled={shown}/>
          {shown && <Callout tone={correct ? "good" : "neutral"}
            title={correct ? (en ? "Correct" : "答对了") : (en ? "Suggested answer · " : "参考答案 · ")+answer}
            text={${JSON.stringify(block.explanation)}}/>}
          <Row>
            {shown
              ? <Button label={en ? "Try again" : "重试"} onClick={()=>{select(null);reveal(false);}}/>
              : <Button label={en ? "Check answer" : "提交答案"} variant="primary" disabled={choice === null} onClick={()=>reveal(true)}/>}
          </Row>
        </Stack>;`;
    case "checklist":
      return `
        const items = ${JSON.stringify(block.items)};
        const [done, set] = useState(items.map(()=>false));
        return <Stack gap="sm">
          <Progress label={${JSON.stringify(block.title)}} value={done.filter(Boolean).length} max={items.length}/>
          {items.map((item,i)=><Checkbox label={item} checked={done[i]}
            onChange={checked=>set(prev=>prev.map((value,j)=>i===j ? checked : value))}/>)}
        </Stack>;`;
    case "calculator": {
      const expression = compileAdaptiveExpression(block);
      if (!expression) return;
      const variables = block.inputs.map((_, i) => "v" + i).join(",");
      // Text inputs retain an incomplete minus sign, decimal or blank while
      // editing. A partial entry must not silently mean zero.
      return `
        const labels = ${JSON.stringify(block.inputs.map(item => item.label))};
        const initial = ${JSON.stringify(block.inputs.map(item => String(item.value)))};
        const [fields, set] = useState(initial);
        const values = fields.map(value => /^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$/.test(value.trim()) ? Number(value) : NaN);
        const [${variables}] = values;
        const valid = values.every(Number.isFinite);
        const result = valid ? (${expression}) : NaN;
        const en = locale === "en";
        return <Stack gap="sm">
          <Heading text={${JSON.stringify(block.title)}}/>
          <Grid min={140}>
            {labels.map((label,i)=><Input label={label} value={fields[i]}
              onChange={value=>set(prev=>prev.map((old,j)=>i===j ? value : old))}/>)}
          </Grid>
          {Number.isFinite(result)
            ? <Metric label={en ? "Result" : "计算结果"} value={String(result)} unit={${JSON.stringify(block.unit)}}/>
            : <Text tone="warn" text={!valid ? (en ? "Enter a number in each field." : "请在每一项中输入数字。")
              : (en ? "Check for division by zero or an out-of-range value." : "请检查除数是否为零，或数值是否超出范围。")}/>}
          <Row><Button label={en ? "Reset" : "恢复初始值"} size="sm" onClick={()=>set(initial)}/></Row>
        </Stack>;`;
    }
  }
}

// The Catalog storageKey persists complete worker state to disk. This editor
// needs only its last keystroke, even if its worker is still applying it when
// the panel closes. Keep a bounded, page-local copy outside guest programs.
const drafts = new Map<string, string>();
subscribeIdentityChange(() => drafts.clear());

function draftSlot(attemptKey: string, block: SandboxBlock): string | undefined {
  if (block.type !== "draft" || !currentPrincipal() || !AdaptiveBlockSchema.safeParse(block).success) return;
  try {
    // Host identity: generation, workspace, conversation, task, user turn, wire slot.
    const path: unknown = JSON.parse(attemptKey);
    if (!Array.isArray(path) || path.length !== 6 || path[0] !== identityGenerationSnapshot() ||
        !path.slice(1, 5).every(v => typeof v === "string" && v.trim()) ||
        !Number.isSafeInteger(path[5]) || path[5] < 0) return;
    return JSON.stringify([attemptKey, block.label, block.hint]);
  } catch { return; }
}

function remember(slot: string, text: string) {
  drafts.delete(slot);
  if (!text || text.length > MAX_TEXT_REVIEW_LENGTH * 2) return;
  drafts.set(slot, text);
  if (drafts.size > 64) drafts.delete(drafts.keys().next().value!);
}

function useDraftMemory(slot: string | undefined, committed: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const lastInput = useRef<string | undefined>(undefined);
  const [generation] = useState(identityGenerationSnapshot);
  useLayoutEffect(() => {
    if (!slot || !committed || generation !== identityGenerationSnapshot()) return;
    // Preview input stays only in this mounted editor until the Host confirms
    // this exact declaration. A withdrawn preview never writes to the map.
    if (lastInput.current !== undefined) return remember(slot, lastInput.current);
    const stored = drafts.get(slot);
    const root = container.current;
    const view = root?.ownerDocument.defaultView;
    if (!stored || !root || !view) return;
    // The worker publishes its editor asynchronously. Replay once through the
    // same input queue as typing, never in source code or via a stage action.
    const observer = new view.MutationObserver(restore);
    function restore() {
      const editor = root?.querySelector<HTMLTextAreaElement>("textarea.bm-iui-textarea");
      if (!editor || !view) return;
      observer.disconnect();
      if (generation !== identityGenerationSnapshot() || lastInput.current !== undefined || editor.value || editor.disabled) return;
      const setter = Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(editor, stored);
      editor.dispatchEvent(new view.Event("input", { bubbles: true }));
    }
    observer.observe(root, { childList: true, subtree: true });
    restore();
    return () => observer.disconnect();
  }, [slot, committed, generation]);

  function capture(target: EventTarget) {
    if (!slot || generation !== identityGenerationSnapshot() || !(target instanceof window.HTMLTextAreaElement)) return;
    lastInput.current = target.value;
    if (committed) remember(slot, target.value);
  }
  return { container, capture };
}

export function AdaptiveSandbox(props: Props) {
  const { block, committed, attemptKey } = props;
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const { t } = useUiPreferences();
  if (block.type === "app" && !committed) {
    return <p className="bm-adaptive-status" role="status">{t("正在核对微应用…", "Checking the app…")}</p>;
  }
  const source = catalogSource(block);
  if (!source) return <p className="bm-adaptive-status" role="status">{t("公式无法安全计算。", "This formula cannot be evaluated safely.")}</p>;
  // Never reuse the last accepted frame across different declarations: an
  // untrusted app's Button must not acquire a later draft's callback.
  return <SandboxSession key={JSON.stringify([generation, attemptKey, block.type, source])} {...props} source={source}/>;
}

function SandboxSession({ block, source, attemptKey, committed, isDark, onStageDraft, onInteraction, onReadyChange }: Props & { source: string }) {
  const { t } = useUiPreferences();
  const [notice, setNotice] = useState("");
  const slot = useMemo(() => draftSlot(attemptKey, block), [attemptKey, block]);
  const memory = useDraftMemory(slot, committed);
  const blocks = useMemo(() => [{ blockIndex: 0, closed: true, code: source }], [source]);
  const review = (draft: string) => {
    const request = TEXT_REVIEW_PREFIX + TEXT_REVIEW_MARKER + draft;
    if (!parseTextReviewEnvelope(request)) {
      setNotice(t("原稿已保留。请检查长度和重复的评阅标记。", "Draft kept. Check the length and remove duplicate review markers."));
      return false;
    }
    let staged = false;
    try { staged = onStageDraft?.(request) === true; } catch { /* Keep the editor intact on a rejected handoff. */ }
    setNotice(staged ? "" : t("原稿已保留。请检查对话输入框和本轮资料。", "Draft kept. Check your composer and shared sources."));
    return staged;
  };
  return <div ref={memory.container} className="bm-adaptive-sandbox" onInputCapture={event => {
    memory.capture(event.target);
    setNotice("");
  }}>
    {block.type === "app" && <strong>{block.title}</strong>}
    <InteractiveUiReplyProvider replyKey={attemptKey} blocks={blocks} isDark={isDark}>
      <InteractiveUiFenceBlock blockIndex={0} closed isDark={isDark}
        onReadyChange={committed && block.type !== "draft" ? onReadyChange : undefined}
        onInteraction={committed && block.type !== "draft" ? onInteraction : undefined}
        onStageDraft={committed && block.type === "draft" && onStageDraft ? review : undefined}/>
    </InteractiveUiReplyProvider>
    {block.type === "draft" && <div className="bm-adaptive-status" role="status">
      {notice || (!committed
        ? t("可以先写。回复完成前离开，预览草稿将丢失。", "You can start now. Leaving before the reply is complete discards this preview.")
        : !onStageDraft
          ? t("历史草稿可查看和编辑，当前无法起草点评。", "You can edit this earlier draft, but feedback requests are unavailable.")
          : t("只填入对话框，由你确认发送。", "Review the draft in chat before sending."))}
      {committed && slot && <span> {t("原稿暂存于本页，刷新或切换账号后清空。", "Drafts stay on this page until refresh or account change.")}</span>}
    </div>}
  </div>;
}
