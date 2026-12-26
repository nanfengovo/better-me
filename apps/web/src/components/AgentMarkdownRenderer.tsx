/** @jsxRuntime automatic */
import { ReplyRenderMeasurement } from "./agent-workspace/ReplyRenderMeasurement";
import type { LiveReplyRender } from "../lib/reply-render-binding";
import { useReplyBlockStates } from "../lib/reply-block-state";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { createContext, Fragment, useContext, memo, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, Check, Copy, RefreshCw, Terminal, Sparkles } from "lucide-react";
import { buildAdaptiveRepairPrompt, deriveReplyBlockId, isInteractiveHtmlFenceLang, isInteractiveUiFenceLang, isInteractiveUiJsxBlock, isReplyUiFenceLang, REPLY_DOCUMENT_VERSION, validateReplyDocumentOrder, resolveReplyDataReference, type ReplyDocumentOrder, type ReplyDocumentFailure, type ReplyUiBlock } from "@better-me/agent-contracts";
import { normalizeDisplayMarkdown } from "../lib/clarification-normalize";
import { MAX_FORMULA, mathSpans, normalizeMathMarkdown, renderMathText } from "./MathFormula";
import { AgentMermaidDiagram } from "./AgentMermaidDiagram";
import { ReplyDocumentBlock } from "./agent-workspace/ReplyDocumentBlock";
import { InteractiveUiFenceBlock, InteractiveUiReplyProvider } from "./agent-workspace/InteractiveUiCatalogRenderer";
import { InteractiveHtmlAppBlock } from "./agent-workspace/InteractiveHtmlAppBlock";
import type { InteractiveUiBlockDraft } from "../services/interactive-ui-session";
import "./agent-reply-meta.css";

type InlineDatum = ReturnType<typeof resolveReplyDataReference>;
const InlineData = createContext<readonly InlineDatum[]>([]);
function DataText({text}:{text:string}) {
  const values=useContext(InlineData);
  if (!values.length) return <>{text}</>;
  return <>{text.split(/(\uE000\d+\uE001)/u).map((token,index)=>{
    if(!/^\uE000\d+\uE001$/u.test(token))return token;
    const datum=values[Number(token.slice(1,-1))];
    return datum?<output key={index} data-reference-status={datum.status}>{datum.display}</output>:null;
  })}</>;
}
function renderDataText(text:string) { return text.includes("\uE000") ? <DataText text={text}/> : text; }

interface AgentMarkdownRendererProps {
  content: string;
  renderProbe?: LiveReplyRender;
  replyBlocks?: readonly ReplyUiBlock[];
  documentOrder?: ReplyDocumentOrder;
  documentFailure?: ReplyDocumentFailure;
  isDark?: boolean;
  replyId?: string;
  scopeKey?: string;
  onQuickPrompt?: (prompt: string) => void;
  onStageDraft?: (text:string)=>boolean;
  onPartialRetry?: (prompt: string) => void;
  programTaskId?: string;
  programInteractive?: boolean;
  interactiveDisabled?: boolean;
  verificationState?: "provisional" | "verified" | "failed";
  /** Nested structured parts cannot independently certify reply-wide motion. */
  allowLocalMetricMotion?: boolean;
}

/**
 * Editorial-grade Markdown renderer with inline ReplyDocument v1.0 blocks,
 * isolated Mermaid diagrams, and streaming-safe frozen block memoization.
 */
export const AgentMarkdownRenderer = memo(function AgentMarkdownRenderer(props: AgentMarkdownRendererProps) {
  const { renderProbe, ...renderer } = props;
  return renderProbe && props.replyId === renderProbe.binding.replyId && props.verificationState !== "provisional" && props.verificationState !== "failed"
    ? <ReplyRenderMeasurement probe={renderProbe}><MarkdownContent {...renderer}/></ReplyRenderMeasurement>
    : <MarkdownContent {...renderer}/>;
});
const MarkdownContent = memo(function MarkdownContent({
  content,
  replyBlocks,
  documentOrder,
  documentFailure,
  isDark = true,
  replyId,
  scopeKey,
  onQuickPrompt,
  onStageDraft,
  onPartialRetry,
  programTaskId,
  programInteractive = false,
  interactiveDisabled = false,
  verificationState = "verified",
  allowLocalMetricMotion = true,
}: AgentMarkdownRendererProps) {
  useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const boundPrincipal=useRef(currentPrincipal()?.id).current;
  const principalChanged=boundPrincipal!==currentPrincipal()?.id;
  const streamCacheRef = useRef<{ prefix: string; blocks: BlockType[] }>({ prefix: "", blocks: [] });

  const blocks = useMemo(() => {
    if (!content) {
      streamCacheRef.current = { prefix: "", blocks: [] };
      return [];
    }
    const normalized = normalizeMathMarkdown(content, normalizeDisplayMarkdown);
    const cache = streamCacheRef.current;
    if (cache.prefix && normalized.startsWith(cache.prefix)) {
      const tail = normalized.slice(cache.prefix.length);
      const parsedTail = parseBlocksWithSafeCut(tail);
      if (parsedTail.safeCutOffset > 0 && parsedTail.frozenBlockCount > 0) {
        const nextFrozenBlocks = [
          ...cache.blocks,
          ...parsedTail.blocks.slice(0, parsedTail.frozenBlockCount),
        ];
        streamCacheRef.current = {
          prefix: cache.prefix + tail.slice(0, parsedTail.safeCutOffset),
          blocks: nextFrozenBlocks,
        };
        return [...nextFrozenBlocks, ...parsedTail.blocks.slice(parsedTail.frozenBlockCount)];
      }
      return [...cache.blocks, ...parsedTail.blocks];
    }

    const parsedFull = parseBlocksWithSafeCut(normalized);
    if (parsedFull.safeCutOffset > 0 && parsedFull.frozenBlockCount > 0) {
      streamCacheRef.current = {
        prefix: normalized.slice(0, parsedFull.safeCutOffset),
        blocks: parsedFull.blocks.slice(0, parsedFull.frozenBlockCount),
      };
    } else {
      streamCacheRef.current = { prefix: "", blocks: [] };
    }
    return parsedFull.blocks;
  }, [content]);

  const interactiveMapping = useMemo(() => {
    const drafts: InteractiveUiBlockDraft[] = [];
    const indexByBlock = new Map<number, number>();
    let seq = 0;
    blocks.forEach((block, idx) => {
      if (block.type !== "code") return;
      const isJsx =
        isInteractiveUiJsxBlock(block.lang, block.code) ||
        (!block.closed && isInteractiveUiFenceLang(block.lang) && !block.code.trim().startsWith("{"));
      if (isJsx) {
        indexByBlock.set(idx, seq);
        drafts.push({ blockIndex: seq, code: block.code, closed: block.closed });
        seq++;
      }
    });
    return { drafts, indexByBlock };
  }, [blocks]);

  const acceptedOrder = useMemo(()=>documentOrder && !validateReplyDocumentOrder(documentOrder,replyBlocks??[]) ? documentOrder : undefined,[documentOrder,replyBlocks]);
  const liveStates = useReplyBlockStates(scopeKey, boundPrincipal, !principalChanged && verificationState === "verified" && Boolean(acceptedOrder?.some(p=>p.kind==="value")));
  const blockId = (index:number) => deriveReplyBlockId(replyId ?? "provisional", index, "structured", REPLY_DOCUMENT_VERSION);
  const states = Object.fromEntries((replyBlocks??[]).map((_,index)=>[index,liveStates.blocks[blockId(index)]]));
  const renderStructured=(block:ReplyUiBlock,index:number) => <ReplyDocumentBlock key={blockId(index)} blockId={blockId(index)}
    code={JSON.stringify(block)} closed isDark={isDark} scopeKey={scopeKey} principalId={boundPrincipal} onQuickPrompt={onQuickPrompt}
    interactiveDisabled={interactiveDisabled} verificationState={verificationState}
    programBinding={block.kind==="program"&&verificationState==="verified"&&programTaskId&&replyId?{taskId:programTaskId,replyId,blockIndex:index}:undefined}
    committedEditorReply={(block.kind==="composition"||block.kind==="textReview")&&verificationState==="verified"&&programTaskId&&replyId&&scopeKey?{taskId:programTaskId,replyId}:undefined}
    committedTextReview={block.kind==="textReview"&&verificationState==="verified"&&programTaskId&&replyId&&scopeKey?block:undefined}
    onStageDraft={programInteractive?onStageDraft:undefined} programInteractive={programInteractive}/>;
  const groups: Array<{kind:"block";index:number}|{kind:"prose";text:string;lastText:boolean;values:InlineDatum[]}> = [];
  for(const part of acceptedOrder??[]) {
    if(part.kind==="block"){groups.push(part);continue;}
    let group=groups[groups.length-1];
    if(!group || group.kind==="block"){group={kind:"prose",text:"",lastText:false,values:[]};groups.push(group);}
    if(part.kind==="text"){group.text+=(group.lastText?"\n\n":"")+part.text;group.lastText=true;}
    else { group.text+="\uE000"+group.values.length+"\uE001";group.values.push(resolveReplyDataReference(replyBlocks??[],part.ref,states));group.lastText=false;}
  }
  if (principalChanged) return null;
  const acceptedFailure = verificationState === "verified" ? documentFailure : undefined;
  if (!content && !replyBlocks?.length && !acceptedOrder?.length && !acceptedFailure) return null;

  return (
    <div data-chat-reply={replyId} className="agent-markdown-content space-y-2.5 text-[13.5px] leading-[1.68] font-sans select-text">
      {acceptedFailure && <PartialDeliveryNotice failure={acceptedFailure} retained={(replyBlocks?.length ?? 0) + interactiveMapping.drafts.filter(draft => draft.closed).length}
        disabled={interactiveDisabled} onRetry={onPartialRetry}/>}
      {acceptedOrder ? groups.map((part, i) => {
        if (part.kind === "block") return renderStructured(replyBlocks![part.index]!,part.index);
        return <InlineData.Provider key={"text:"+i} value={part.values}><AgentMarkdownRenderer content={part.text} isDark={isDark} replyId={replyId ? replyId+":part:"+i : undefined}
          scopeKey={scopeKey} interactiveDisabled={interactiveDisabled} verificationState={verificationState} allowLocalMetricMotion={false}/></InlineData.Provider>;
      }) : (
        <InteractiveUiReplyProvider
          key={JSON.stringify([boundPrincipal, scopeKey, replyId, verificationState==="failed", interactiveMapping.drafts])}
          storageKey={boundPrincipal && replyId && scopeKey && !replyId.startsWith("stream:") && verificationState==="verified"
            ? JSON.stringify([boundPrincipal, scopeKey, replyId]) : undefined}
          blocks={verificationState==="failed" || verificationState==="provisional" && (!replyId || interactiveDisabled) ? [] : interactiveMapping.drafts}
          isDark={isDark}
        >
          {blocks.map((block, idx) => (
            <BlockRenderer
              key={idx}
              block={block}
              blockIndex={idx}
              interactiveBlockIndex={interactiveMapping.indexByBlock.get(idx)}
              replyId={replyId}
              scopeKey={scopeKey}
              isDark={isDark}
              onQuickPrompt={onQuickPrompt}
              onStageDraft={onStageDraft}
              interactiveDisabled={interactiveDisabled}
              allowLocalMetricMotion={allowLocalMetricMotion && verificationState === "verified" && !documentFailure && !replyBlocks?.length}
              verificationState={verificationState}
            />
          ))}
        </InteractiveUiReplyProvider>
      )}
      {!acceptedOrder && replyBlocks?.map(renderStructured)}
    </div>
  );
});

/** A Host receipt describes what was actually admitted, independent of the
 * model's prose. Retry requests only the missing presentation in a new turn. */
function PartialDeliveryNotice({ failure, retained, disabled, onRetry }: {
  failure: ReplyDocumentFailure; retained: number; disabled: boolean; onRetry?: (prompt: string) => void;
}) {
  const positions=[...new Set(failure.rejected)].sort((a,b)=>a-b).map(index=>index+1).join("、");
  const detail=`第 ${positions} 个组件未通过校验。`;
  return <aside className="agent-reply-partial-notice" data-document-status="partial" aria-label="部分交付">
    <div role="status" className="agent-reply-partial-detail">
      <AlertTriangle size={16} aria-hidden="true"/>
      <div><strong>部分交付</strong><p>{detail} {retained>0?`已保留 ${retained} 个通过校验的组件及正文。`:"已保留可用正文。"}未交付的交互不可用。</p></div>
    </div>
    {onRetry && <div className="agent-reply-partial-actions">
      <button type="button" disabled={disabled} onClick={()=>onRetry(buildAdaptiveRepairPrompt(positions))}>
        <RefreshCw size={12} aria-hidden="true"/>补齐未通过组件
      </button>
      <small>将发起新的生成请求</small>
    </div>}
  </aside>;
}

// ── Types ────────────────────────────────────────────────────────────
type TableAlignment = "left" | "center" | "right";

type BlockType =
  | { type: "paragraph"; text: string }
  | { type: "header"; level: number; text: string }
  | { type: "code"; lang: string; code: string; closed: boolean }
  | { type: "blockquote"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "table"; headers: string[]; alignments: TableAlignment[]; rows: string[][] }
  | { type: "hr" };

// ── Table Helpers ────────────────────────────────────────────────────
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  const formulas = mathSpans(trimmed);
  let formula = 0;

  for (let idx = 0; idx < trimmed.length; idx++) {
    const span = formulas[formula];
    if (span?.start === idx) {
      current += trimmed.slice(idx, span.end);
      idx = span.end - 1;
      formula++;
      continue;
    }
    const ch = trimmed[idx]!;
    const next = trimmed[idx + 1];
    if (ch === "\\" && next === "|") {
      current += "|";
      idx++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableDelimiter(line: string): TableAlignment[] | null {
  if (!line.includes("|") && !/^\s*:?-{3,}:?\s*$/.test(line)) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const startsColon = cell.startsWith(":");
    const endsColon = cell.endsWith(":");
    alignments.push(startsColon && endsColon ? "center" : endsColon ? "right" : "left");
  }
  return alignments;
}

function isTableStart(lines: string[], index: number): boolean {
  const headerLine = lines[index];
  const delimiterLine = lines[index + 1];
  if (headerLine === undefined || delimiterLine === undefined) return false;
  if (!headerLine.includes("|")) return false;
  const alignments = parseTableDelimiter(delimiterLine);
  if (!alignments) return false;
  const headers = splitTableRow(headerLine);
  return headers.length > 0 && headers.length === alignments.length;
}

function isTableDataLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes("|")) return false;
  if (
    trimmed.startsWith("```") ||
    trimmed.startsWith(">") ||
    /^(#{1,4})\s+/.test(line) ||
    /^(---|___|\*\*\*)\s*$/.test(trimmed)
  ) {
    return false;
  }
  return true;
}

// ── Block Parser ─────────────────────────────────────────────────────
function computeLineStartOffsets(markdown: string): number[] {
  const offsets: number[] = [0];
  for (let idx = 0; idx < markdown.length; idx++) {
    if (markdown[idx] === "\n") {
      offsets.push(idx + 1);
    }
  }
  return offsets;
}

function parseBlocksWithSafeCut(markdown: string): {
  blocks: BlockType[];
  frozenBlockCount: number;
  safeCutOffset: number;
} {
  const blocks: BlockType[] = [];
  const lines = markdown.split(/\r?\n/);
  const lineOffsets = computeLineStartOffsets(markdown);
  let frozenBlockCount = 0;
  let safeCutOffset = 0;
  let openDisplay = false;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined) {
      i++;
      continue;
    }

    // 1. Code Fence
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur === undefined || cur.trim().startsWith("```")) break;
        codeLines.push(cur);
        i++;
      }
      blocks.push({ type: "code", lang, code: codeLines.join("\n"), closed: /^`{3,}\s*$/.test(lines[i]?.trim() ?? "") });
      i++;
      continue;
    }

    // Standalone display math can contain lines beginning with a minus
    // sign, a blank line or a table-like expression. Keep it one paragraph.
    if (line.trim() === "$$" || line.trim() === "\\[") {
      const end = line.trim() === "$$" ? "$$" : "\\]";
      let size = 0, closing = i + 1;
      while (closing < lines.length && size < MAX_FORMULA) {
        const current = lines[closing]!;
        if (current.trim() === end || current.trim().startsWith("```")) break;
        size += current.length + 1;
        closing++;
      }
      if (lines[closing]?.trim() === end && size < MAX_FORMULA) {
        blocks.push({ type: "paragraph", text: lines.slice(i, closing + 1).join("\n").trim() });
        i = closing + 1;
        continue;
      }
      // A stream can stop on an empty line before the closing delimiter.
      // Its tail must stay eligible for reparsing when the next chunk arrives.
      if (closing === lines.length && size < MAX_FORMULA) openDisplay = true;
    }

    // 2. Horizontal Rule
    if (/^(---|___|\*\*\*)\s*$/.test(line.trim())) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // 3. Headers
    const headerMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headerMatch && headerMatch[1] && headerMatch[2]) {
      blocks.push({
        type: "header",
        level: headerMatch[1].length,
        text: headerMatch[2].trim(),
      });
      i++;
      continue;
    }

    // 4. GFM Table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(line);
      const alignments = parseTableDelimiter(lines[i + 1]!)!;
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur === undefined || !isTableDataLine(cur)) break;
        const parsedRow = splitTableRow(cur);
        const normalizedRow = headers.map((_, colIdx) => parsedRow[colIdx] ?? "");
        rows.push(normalizedRow);
        i++;
      }
      blocks.push({ type: "table", headers, alignments, rows });
      continue;
    }

    // 5. Blockquote
    if (line.trim().startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (cur === undefined || !cur.trim().startsWith(">")) break;
        quoteLines.push(cur.replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", text: quoteLines.join("\n") });
      continue;
    }

    // 6. Unordered List
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (cur === undefined || !/^\s*[-*•]\s+/.test(cur)) break;
        items.push(cur.replace(/^\s*[-*•]\s+/, ""));
        i++;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    // 7. Ordered List
    if (/^\s*\d+[.、]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        if (cur === undefined || !/^\s*\d+[.、]\s+/.test(cur)) break;
        items.push(cur.replace(/^\s*\d+[.、]\s+/, ""));
        i++;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    // 8. Empty line outside any code fence: safe blank-line block boundary when terminated by newline
    if (!line.trim()) {
      if (!openDisplay && blocks.length > 0 && i + 1 < lineOffsets.length) {
        frozenBlockCount = blocks.length;
        safeCutOffset = lineOffsets[i + 1]!;
      }
      i++;
      continue;
    }

    // 9. Paragraph (gather consecutive text lines until blank line or special block)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      if (cur === undefined || !cur.trim()) break;
      const trimmed = cur.trim();
      if (
        (paraLines.length > 0 && (trimmed === "$$" || trimmed === "\\[")) ||
        trimmed.startsWith("```") ||
        trimmed.startsWith(">") ||
        /^(#{1,4})\s+/.test(cur) ||
        /^\s*[-*•]\s+/.test(cur) ||
        /^\s*\d+[.、]\s+/.test(cur) ||
        /^(---|___|\*\*\*)\s*$/.test(trimmed) ||
        isTableStart(lines, i)
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", text: paraLines.join("\n") });
    }
  }

  return { blocks, frozenBlockCount, safeCutOffset };
}

// ── Block Component Renderer ─────────────────────────────────────────
function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface BlockRendererProps {
  block: BlockType;
  blockIndex: number;
  interactiveBlockIndex?: number;
  replyId?: string;
  scopeKey?: string;
  isDark: boolean;
  onQuickPrompt?: (prompt: string) => void;
  onStageDraft?: (text: string) => boolean;
  interactiveDisabled?: boolean;
  allowLocalMetricMotion?: boolean;
  verificationState?: "provisional" | "verified" | "failed";
}

function areBlocksEqual(
  prev: BlockRendererProps,
  next: BlockRendererProps,
): boolean {
  if (
    prev.isDark !== next.isDark ||
    prev.blockIndex !== next.blockIndex ||
    prev.interactiveBlockIndex !== next.interactiveBlockIndex ||
    prev.replyId !== next.replyId ||
    prev.scopeKey !== next.scopeKey ||
    prev.interactiveDisabled !== next.interactiveDisabled ||
    prev.allowLocalMetricMotion !== next.allowLocalMetricMotion ||
    prev.verificationState !== next.verificationState ||
    prev.onQuickPrompt !== next.onQuickPrompt ||
    prev.onStageDraft !== next.onStageDraft
  ) {
    return false;
  }
  const a = prev.block;
  const b = next.block;
  if (a === b) return true;
  if (a.type !== b.type) return false;
  switch (a.type) {
    case "hr":
      return true;
    case "paragraph":
    case "blockquote":
      return a.text === (b as typeof a).text;
    case "header":
      return a.level === (b as typeof a).level && a.text === (b as typeof a).text;
    case "code": {
      const codeB = b as typeof a;
      return a.closed === codeB.closed && a.lang === codeB.lang && a.code === codeB.code;
    }
    case "ul":
    case "ol":
      return areStringArraysEqual(a.items, (b as typeof a).items);
    case "table": {
      const tableB = b as typeof a;
      if (
        !areStringArraysEqual(a.headers, tableB.headers) ||
        !areStringArraysEqual(a.alignments, tableB.alignments) ||
        a.rows.length !== tableB.rows.length
      ) {
        return false;
      }
      for (let i = 0; i < a.rows.length; i++) {
        if (!areStringArraysEqual(a.rows[i]!, tableB.rows[i]!)) return false;
      }
      return true;
    }
  }
}

const BlockRenderer = memo(function BlockRenderer({
  block,
  blockIndex,
  interactiveBlockIndex,
  replyId,
  scopeKey,
  isDark,
  onQuickPrompt,
  onStageDraft,
  interactiveDisabled,
  allowLocalMetricMotion,
  verificationState,
}: BlockRendererProps) {
  switch (block.type) {
    case "header": {
      if (block.level === 1) {
        return (
          <h2 className={`text-sm font-extrabold pb-1.5 border-b mt-3 mb-1.5 flex items-center gap-1.5 ${
            isDark ? "text-emerald-400 border-[var(--ui-border,#484b58)]" : "text-emerald-800 border-slate-200"
          }`}>
            <Sparkles size={14} className="text-emerald-500 shrink-0" />
            <span>{renderInline(block.text, isDark)}</span>
          </h2>
        );
      }
      if (block.level === 2) {
        return (
          <h3 className={`text-xs font-bold pb-1 border-b mt-2.5 mb-1 flex items-center gap-1.5 ${
            isDark ? "text-[var(--ui-text,#edeef4)] border-[var(--ui-border,#484b58)]/60" : "text-slate-900 border-slate-200"
          }`}>
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
            <span>{renderInline(block.text, isDark)}</span>
          </h3>
        );
      }
      return (
        <h4 className={`text-xs font-bold mt-2 mb-1 flex items-center gap-1.5 ${
          isDark ? "text-teal-300" : "text-teal-800"
        }`}>
          <span>{renderInline(block.text, isDark)}</span>
        </h4>
      );
    }

    case "paragraph": {
      return (
        <p className="leading-relaxed whitespace-pre-wrap">
          {renderInline(block.text, isDark, true, true)}
        </p>
      );
    }

    case "blockquote": {
      return (
        <blockquote className={`my-2 px-3 py-2 rounded-r-xl border-l-3 text-[13px] leading-relaxed ${
          isDark
            ? "border-emerald-500/80 bg-[var(--ui-surface-soft,#363842)]/60 text-[var(--ui-text-secondary,#c7cad4)]"
            : "border-emerald-600/80 bg-emerald-50/50 text-slate-700"
        }`}>
          <div>{renderInline(block.text, isDark)}</div>
        </blockquote>
      );
    }

    case "ul": {
      return (
        <ul className="space-y-1.5 my-1.5 pl-0.5">
          {block.items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span className="shrink-0 h-1.5 w-1.5 rounded-full bg-emerald-400 mt-2 shadow-[0_0_6px_rgba(16,185,129,0.8)]" />
              <div className="flex-1 min-w-0 leading-relaxed">{renderInline(item, isDark)}</div>
            </li>
          ))}
        </ul>
      );
    }

    case "ol": {
      return (
        <ol className="space-y-2 my-1.5 pl-0.5">
          {block.items.map((item, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span
                className={`shrink-0 h-4.5 w-4.5 rounded-lg text-[10px] font-mono font-bold flex items-center justify-center mt-0.5 border shadow-2xs ${
                  isDark
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    : "bg-emerald-100 text-emerald-800 border-emerald-300"
                }`}
              >
                {idx + 1}
              </span>
              <div className="flex-1 min-w-0 leading-relaxed">{renderInline(item, isDark)}</div>
            </li>
          ))}
        </ol>
      );
    }

    case "table": {
      const alignClass = (align: TableAlignment | undefined) =>
        align === "center" ? "text-center" : align === "right" ? "text-right" : "text-left";
      return (
        <div
          className={`my-2.5 overflow-x-auto rounded-2xl border agent-custom-scrollbar ${
            isDark
              ? "border-[var(--ui-border,#484b58)] bg-[var(--ui-input,#22232a)]/65"
              : "border-slate-200 bg-white shadow-2xs"
          }`}
        >
          <table className="w-full border-collapse text-[11px] leading-relaxed">
            <thead>
              <tr
                className={
                  isDark
                    ? "bg-[var(--ui-surface-soft,#363842)]/85 text-[var(--ui-text,#edeef4)] border-b border-[var(--ui-border,#484b58)]"
                    : "bg-slate-50 text-slate-900 border-b border-slate-200"
                }
              >
                {block.headers.map((header, colIdx) => (
                  <th
                    key={colIdx}
                    scope="col"
                    className={`px-3 py-2 font-semibold align-top break-words ${alignClass(block.alignments[colIdx])} ${
                      colIdx === 0 ? "min-w-[84px]" : "min-w-[96px]"
                    }`}
                  >
                    {renderInline(header, isDark)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className={isDark ? "divide-y divide-[var(--ui-border,#484b58)]/55" : "divide-y divide-slate-100"}>
              {block.rows.map((row, rowIdx) => (
                <tr
                  key={rowIdx}
                  className={
                    isDark
                      ? rowIdx % 2 === 1
                        ? "bg-white/[0.02] hover:bg-white/[0.04] transition-colors"
                        : "hover:bg-white/[0.04] transition-colors"
                      : rowIdx % 2 === 1
                        ? "bg-slate-50/55 hover:bg-emerald-50/40 transition-colors"
                        : "hover:bg-emerald-50/40 transition-colors"
                  }
                >
                  {row.map((cell, colIdx) => (
                    <td
                      key={colIdx}
                      className={`px-3 py-2 align-top break-words ${alignClass(block.alignments[colIdx])} ${
                        colIdx === 0
                          ? isDark
                            ? "font-medium text-[var(--ui-text,#edeef4)]"
                            : "font-medium text-slate-900"
                          : isDark
                            ? "text-[var(--ui-text-secondary,#c7cad4)]"
                            : "text-slate-700"
                      }`}
                    >
                      {renderInline(cell, isDark)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    case "code": {
      if (interactiveBlockIndex !== undefined) {
        if (verificationState==="failed" || verificationState==="provisional" && (!replyId || interactiveDisabled)) return <span role="status">{verificationState === "failed" ? "交互组件未通过校验" : "正在校验交互组件…"}</span>;
        return (
          <InteractiveUiFenceBlock
            blockIndex={interactiveBlockIndex}
            isDark={isDark}
            interactiveDisabled={interactiveDisabled}
            metricMotionApproved={allowLocalMetricMotion === true}
            closed={block.closed}
            onStageDraft={onStageDraft}
          />
        );
      }
      if (isInteractiveHtmlFenceLang(block.lang)) {
        return (
          <InteractiveHtmlAppBlock
            code={block.code}
            closed={block.closed}
            isDark={isDark}
            verificationState={verificationState}
          />
        );
      }
      if (isReplyUiFenceLang(block.lang)) {
        return (
          <ReplyDocumentBlock
            blockId={deriveReplyBlockId(replyId ?? "provisional", blockIndex, "ui", REPLY_DOCUMENT_VERSION)}
            code={block.code}
            closed={block.closed}
            isDark={isDark}
            scopeKey={scopeKey}
            onQuickPrompt={onQuickPrompt}
            interactiveDisabled={interactiveDisabled}
            verificationState={verificationState}
          />
        );
      }
      if (block.closed && /^mermaid(?:\s|$)/i.test(block.lang)) {
        return <AgentMermaidDiagram source={block.code} isDark={isDark} sourceView={<CodeBlock lang="mermaid" code={block.code} isDark={isDark} />} />;
      }
      return <CodeBlock lang={block.lang} code={block.code} isDark={isDark} />;
    }

    case "hr": {
      return (
        <hr className={`my-3 border-t ${
          isDark ? "border-[var(--ui-border,#484b58)]/60" : "border-slate-200"
        }`} />
      );
    }

    default:
      return null;
  }
}, areBlocksEqual);

// ── Code Block with Copy Button ──────────────────────────────────────
function CodeBlock({ lang, code, isDark }: { lang: string; code: string; isDark: boolean }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className={`my-2 rounded-2xl border overflow-hidden text-xs font-mono shadow-xs ${
      isDark ? "bg-[var(--ui-input,#22232a)] border-[var(--ui-border,#484b58)]" : "bg-slate-900 text-slate-100 border-slate-800"
    }`}>
      <div className={`flex items-center justify-between px-3 py-1.5 border-b text-[10px] ${
        isDark ? "bg-[var(--ui-surface-raised,#2e3038)] border-[var(--ui-border,#484b58)] text-[var(--ui-text-muted,#a7adbd)]" : "bg-slate-800 border-slate-700 text-slate-400"
      }`}>
        <div className="flex items-center gap-1.5">
          <Terminal size={12} className="text-emerald-400" />
          <span className="uppercase font-semibold">{lang || "code"}</span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="agent-btn-press inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] hover:text-white transition cursor-pointer"
        >
          {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre className="p-3 overflow-x-auto agent-custom-scrollbar leading-relaxed text-[11px]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

// ── Inline Markdown & Standard Highlight Tokenizer ──────────────────
// Keep very long plain sections of a Markdown paragraph selectable and
// searchable. Completed groups of actual lines can skip offscreen layout.
function renderLongParagraphText(text: string) {
  if (text.length < 16_384) return text;
  const lines = text.split("\n");
  if (lines.length < 130) return text;
  const groups: ReactNode[] = [lines[0] + "\n"];
  const linesPerGroup = 64;
  for (let i = 1; i < lines.length - 1; i += linesPerGroup) {
    const end = Math.min(i + linesPerGroup, lines.length - 1);
    groups.push(
      <span key={i} style={{ display: "block", contentVisibility: "auto", containIntrinsicBlockSize: `auto ${end - i}lh` }}>
        {lines.slice(i, end).join("\n") + "\n"}
      </span>,
    );
  }
  groups.push(lines.at(-1));
  return groups;
}

function renderInline(text: string, isDark: boolean, allowBold = true, paragraph = false): ReactNode[] {
  if (!text) return [];

  // Match bold (**text**), inline code (`code`), markdown links ([label](url)), and special Chinese brackets (【tag】)
  const regex = allowBold
    ? /(\*\*[^*]+?\*\*|`[^`]+?`|\[[^\]]+?\]\([^)]+?\)|【[^】]+?】)/g
    : /(`[^`]+?`|\[[^\]]+?\]\([^)]+?\)|【[^】]+?】)/g;
  const parts = text.split(regex);

  return parts.map((part, index) => {
    if (!part) return null;

    // 1. **Bold text** -> readable inline emphasis, preserving nested inline code/links.
    if (allowBold && part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      const inner = part.slice(2, -2);
      return (
        <strong
          key={index}
          className={`font-semibold ${isDark ? "text-emerald-300" : "text-emerald-800"}`}
        >
          {renderInline(inner, isDark, false)}
        </strong>
      );
    }

    // 2. `Inline Code`
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      const inner = part.slice(1, -1);
      return (
        <code
          key={index}
          className={`font-mono text-[11px] px-1.5 py-0.5 mx-0.5 rounded border ${
            isDark
              ? "bg-[var(--ui-input,#22232a)] text-teal-300 border-[var(--ui-border,#484b58)]"
              : "bg-slate-100 text-teal-800 border-slate-300"
          }`}
        >
          {renderDataText(inner)}
        </code>
      );
    }

    // 3. 【Special Tags】
    if (part.startsWith("【") && part.endsWith("】")) {
      const inner = part.slice(1, -1);
      const isDefense = inner.includes("防守") || inner.includes("话术");
      const isPoint = inner.includes("考点") || inner.includes("技术") || inner.includes("深度");
      const isStar = inner.includes("STAR") || inner.includes("润色") || inner.includes("准则");

      return (
        <span
          key={index}
          className={`inline-flex items-center gap-1 px-2 py-0.5 mx-1 rounded-md text-[10px] font-bold border tracking-wide uppercase align-baseline shadow-2xs ${
            isDefense
              ? isDark
                ? "bg-amber-500/15 text-amber-300 border-amber-500/35"
                : "bg-amber-100 text-amber-900 border-amber-300"
              : isPoint
              ? isDark
                ? "bg-sky-500/15 text-sky-300 border-sky-500/35"
                : "bg-sky-100 text-sky-900 border-sky-300"
              : isStar
              ? isDark
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                : "bg-emerald-100 text-emerald-900 border-emerald-300"
              : isDark
              ? "bg-[var(--ui-surface-soft,#363842)] text-teal-300 border-[var(--ui-border,#484b58)]"
              : "bg-slate-100 text-slate-800 border-slate-300"
          }`}
        >
          {isDefense ? "🛡️ " : isPoint ? "🎯 " : isStar ? "✨ " : "🏷️ "}
          <span>{renderDataText(inner)}</span>
        </span>
      );
    }

    // 4. [Link](url)
    const linkMatch = part.match(/^\[([^\]]+?)\]\(([^)]+?)\)$/);
    if (linkMatch) {
      const rawHref = linkMatch[2]!.trim();
      const isSafeRelative = rawHref.startsWith("#") || (rawHref.startsWith("/") && !rawHref.startsWith("//"));
      let isSafeAbsolute = false;
      if (!isSafeRelative) {
        try {
          const parsed = new URL(rawHref);
          isSafeAbsolute = parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
        } catch {
          isSafeAbsolute = false;
        }
      }
      if ((!isSafeRelative && !isSafeAbsolute) || rawHref.includes("\uE000")) {
        return <span key={index}>{renderDataText(linkMatch[1]!)}</span>;
      }
      return (
        <a
          key={index}
          href={rawHref}
          target="_blank"
          rel="noopener noreferrer"
          className="text-emerald-400 hover:text-emerald-300 underline font-medium inline-flex items-center gap-0.5 mx-0.5"
        >
          {renderDataText(linkMatch[1]!)}
        </a>
      );
    }

    const plain = (text: string) => text.includes("\uE000") ? renderDataText(text)
      : paragraph ? renderLongParagraphText(text) : text;
    return <Fragment key={index}>{renderMathText(part, plain)}</Fragment>;
  });
}
