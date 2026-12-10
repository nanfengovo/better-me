/** @jsxRuntime automatic */
import { useUiPreferences } from "../lib/ui-preferences";
import { memo, useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { DEFAULT_HIGHLIGHT_COLOR, getHighlightColor, splitStyledText, type TextStyleRange } from "@better-me/core";
import { Bold, Italic, Underline, Highlighter, RemoveFormatting, Type, ChevronDown, Wand2, Gauge, MessageSquare } from "lucide-react";
import { formatSelection, type TextStylePatch } from "../lib/text-formatting";
import { HighlightColorPicker } from "./HighlightColorPicker";
import { applyInlineWritingAction, BULLET_SCAFFOLDS, type InlineWritingActionId } from "../lib/inline-writing-actions";

type TranslateFn = ReturnType<typeof useUiPreferences>["t"];

const TextFormattingToolbar = memo(function TextFormattingToolbar({
  label,
  hasSelection,
  selectionCount,
  isBold,
  isItalic,
  isUnderline,
  fullyHighlighted,
  indicatorColor,
  colorOpen,
  colorPanelId,
  colorButtonRef,
  t,
  onToggleStyle,
  onToggleHighlight,
  onToggleColorPicker,
  onSelectFontScale,
  onClearFormat,
}: {
  label: string;
  hasSelection: boolean;
  selectionCount: number;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  fullyHighlighted: boolean;
  indicatorColor: string;
  colorOpen: boolean;
  colorPanelId: string;
  colorButtonRef: RefObject<HTMLButtonElement | null>;
  t: TranslateFn;
  onToggleStyle: (key: "bold" | "italic" | "underline") => void;
  onToggleHighlight: () => void;
  onToggleColorPicker: () => void;
  onSelectFontScale: (scale: number) => void;
  onClearFormat: () => void;
}) {
  return (
    <div className="text-format-toolbar" role="toolbar" aria-label={t(`${label}文字格式`, `${label} formatting`)}>
      {[
        { key: "bold" as const, name: t("加粗", "Bold"), active: isBold, Icon: Bold },
        { key: "italic" as const, name: t("斜体", "Italic"), active: isItalic, Icon: Italic },
        { key: "underline" as const, name: t("下划线", "Underline"), active: isUnderline, Icon: Underline },
      ].map(({ key, name, active, Icon }) => (
        <button
          key={key}
          type="button"
          aria-label={t(`${label}${name}`, `${label} ${name}`)}
          aria-pressed={active}
          disabled={!hasSelection}
          title={t(`${name}选中文字`, `${name} selected text`)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onToggleStyle(key)}
        >
          <Icon size={13} />
        </button>
      ))}
      <button
        type="button"
        className="format-highlight-button"
        aria-label={t(`${label}高亮`, `${label} Highlight`)}
        aria-pressed={fullyHighlighted}
        disabled={!hasSelection}
        title={t("高亮或取消高亮选中文字", "Highlight or remove highlighting from selected text")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggleHighlight}
      >
        <Highlighter size={13} />
        <span className="format-highlight-indicator" style={{ backgroundColor: indicatorColor }} />
      </button>
      <button
        ref={colorButtonRef}
        type="button"
        className="format-highlight-color"
        aria-label={t(`${label}高亮颜色`, `${label} highlight color`)}
        aria-expanded={colorOpen}
        aria-controls={colorOpen ? colorPanelId : undefined}
        aria-haspopup="dialog"
        disabled={!hasSelection}
        title={t("打开色板，预览或自定义高亮颜色", "Open the palette to preview or customize highlight colors")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggleColorPicker}
      >
        <span className="format-highlight-sample" style={{ backgroundColor: indicatorColor }}>A</span>
        <ChevronDown size={10} />
      </button>
      <span className="format-divider" />
      <Type size={12} aria-hidden="true" />
      <select
        aria-label={t(`${label}选中文字大小`, `${label} selected text size`)}
        disabled={!hasSelection}
        value=""
        onChange={(event) => onSelectFontScale(Number(event.target.value))}
      >
        <option value="" disabled>{t("字号", "Size")}</option>
        <option value="0.9">{t("小号 · 90%", "Small · 90%")}</option>
        <option value="1">{t("正文 · 100%", "Body · 100%")}</option>
        <option value="1.15">{t("放大 · 115%", "Large · 115%")}</option>
        <option value="1.3">{t("强调 · 130%", "Emphasis · 130%")}</option>
      </select>
      <button
        type="button"
        aria-label={t(`${label}清除格式`, `${label} clear formatting`)}
        disabled={!hasSelection}
        title={t("清除选中文字格式", "Clear selected text formatting")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClearFormat}
      >
        <RemoveFormatting size={13} />
      </button>
      <span className="format-selection-hint">
        {hasSelection
          ? t(`已选 ${selectionCount} 字`, `${selectionCount} characters selected`)
          : t("选中文字设置格式", "Select text to format")}
      </span>
    </div>
  );
});

type Props = {
  value: string;
  onChange: (value: string) => void;
  ranges?: TextStyleRange[];
  onStylesChange?: (ranges: TextStyleRange[]) => void;
  label: string;
  placeholder?: string;
  rows?: number;
  describedBy?: string;
  writingKey?: string;
  /** Enables `[bracket]` zero-fabrication bullet scaffolds when the field is empty. */
  allowScaffolds?: boolean;
  /** Locale used for inline verb sharpening and `[X]` scaffolds. */
  fieldLocale?: "zh" | "en";
  /** Optional hook to forward the exact selected snippet to AgentCompanion. */
  onAskAgent?: (selectedText: string) => void;
};

const pendingMountMeasureQueue = new Set<HTMLTextAreaElement>();
let mountMeasureScheduled = false;

function scheduleBatchedTextareaMountMeasure(el: HTMLTextAreaElement) {
  pendingMountMeasureQueue.add(el);
  if (mountMeasureScheduled) return;
  mountMeasureScheduled = true;
  queueMicrotask(() => {
    mountMeasureScheduled = false;
    const elements = [...pendingMountMeasureQueue].filter(node => node.isConnected && !node.closest("[hidden]"));
    pendingMountMeasureQueue.clear();
    if (elements.length === 0) return;
    for (const node of elements) node.style.height = "auto";
    const heights = elements.map(node => node.scrollHeight);
    for (let i = 0; i < elements.length; i++) {
      if (heights[i]! > 0) elements[i]!.style.height = `${heights[i]}px`;
    }
  });
}

export const TextFormattingField = memo(function TextFormattingField({ value, onChange, ranges = [], onStylesChange, label, placeholder, rows = 1, describedBy, writingKey, allowScaffolds = false, fieldLocale, onAskAgent }: Props) {
  const { t, locale } = useUiPreferences();
  const effectiveLocale = fieldLocale ?? locale;

  const ref = useRef<HTMLTextAreaElement>(null);
  const prevLenRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || el.closest("[hidden]")) return;
    const prevLen = prevLenRef.current;
    prevLenRef.current = value.length;
    if (prevLen === null) {
      scheduleBatchedTextareaMountMeasure(el);
      return () => {
        pendingMountMeasureQueue.delete(el);
      };
    }
    if (value.length < prevLen || !el.style.height) {
      el.style.height = "auto";
      if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
      return;
    }
    const sh = el.scrollHeight;
    if (sh > 0 && sh > el.clientHeight) {
      el.style.height = `${sh}px`;
    }
  }, [value]);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [lastHighlightColor, setLastHighlightColor] = useState(DEFAULT_HIGHLIGHT_COLOR);
  const colorButtonRef = useRef<HTMLButtonElement>(null);
  const colorPanelId = useId();
  const [colorSelection, setColorSelection] = useState<{ start: number; end: number; text: string } | null>(null);
  const hasSelection = selection.end > selection.start;
  const colorOpen = colorSelection !== null && colorSelection.text === value;
  // A changed document permanently invalidates the captured range, even after undo.
  if (colorSelection && colorSelection.text !== value) setColorSelection(null);
  let selectedStyles: ReturnType<typeof splitStyledText>[number]["style"][] = [];
  if (hasSelection) {
    let offset = 0;
    selectedStyles = splitStyledText(value, ranges).flatMap((segment) => {
      const start = offset; offset += segment.text.length;
      return start < selection.end && offset > selection.start ? [segment.style] : [];
    });
  }
  const selectionStyle = (key: keyof TextStylePatch) => hasSelection && selectedStyles.length > 0 && selectedStyles.every((style) => Boolean(style[key]));
  const selectedColors = [...new Set(selectedStyles.filter((style) => style.highlight).map((style) => getHighlightColor(style)))];
  const fullyHighlighted = selectionStyle("highlight");
  const colorValue = fullyHighlighted && selectedColors.length === 1 ? selectedColors[0]! : "";
  function closeColorPicker(restoreFocus: boolean) {
    if (restoreFocus && colorSelection?.text === value) {
      ref.current?.focus(); ref.current?.setSelectionRange(colorSelection.start, colorSelection.end);
    }
    setColorSelection(null);
  }
  function applyColor(color: string) {
    if (!colorSelection || colorSelection.text !== value || !onStylesChange) return;
    setLastHighlightColor(color);
    onStylesChange(formatSelection(value, ranges, colorSelection.start, colorSelection.end, { highlight: true, highlightColor: color }));
    ref.current?.setSelectionRange(colorSelection.start, colorSelection.end);
  }
  function apply(patch: TextStylePatch | "clear", restoreFocus = true) {
    if (!hasSelection || !onStylesChange) return;
    onStylesChange(formatSelection(value, ranges, selection.start, selection.end, patch));
    if (restoreFocus) ref.current?.focus();
    ref.current?.setSelectionRange(selection.start, selection.end);
  }
  function applyInline(action: InlineWritingActionId) {
    if (!hasSelection) return;
    const result = applyInlineWritingAction(value, selection.start, selection.end, action, effectiveLocale);
    if (!result.changed) return;
    onChange(result.nextText);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(result.nextStart, result.nextEnd);
      setSelection({ start: result.nextStart, end: result.nextEnd });
    });
  }
  const toolbarActionsRef = useRef({
    toggleStyle: (key: "bold" | "italic" | "underline") => {
      apply({ [key]: !selectionStyle(key) });
    },
    toggleHighlight: () => {
      if (fullyHighlighted && colorValue) setLastHighlightColor(colorValue);
      apply(fullyHighlighted ? { highlight: false } : { highlight: true, highlightColor: lastHighlightColor });
    },
    toggleColorPicker: () => {
      if (colorOpen) closeColorPicker(true);
      else if (hasSelection) setColorSelection({ ...selection, text: value });
    },
    selectFontScale: (scale: number) => {
      apply({ fontScale: scale });
    },
    clearFormat: () => {
      apply("clear");
    },
  });
  toolbarActionsRef.current = {
    toggleStyle: (key: "bold" | "italic" | "underline") => {
      apply({ [key]: !selectionStyle(key) });
    },
    toggleHighlight: () => {
      if (fullyHighlighted && colorValue) setLastHighlightColor(colorValue);
      apply(fullyHighlighted ? { highlight: false } : { highlight: true, highlightColor: lastHighlightColor });
    },
    toggleColorPicker: () => {
      if (colorOpen) closeColorPicker(true);
      else if (hasSelection) setColorSelection({ ...selection, text: value });
    },
    selectFontScale: (scale: number) => {
      apply({ fontScale: scale });
    },
    clearFormat: () => {
      apply("clear");
    },
  };

  const handleToggleStyle = useCallback((key: "bold" | "italic" | "underline") => {
    toolbarActionsRef.current.toggleStyle(key);
  }, []);
  const handleToggleHighlight = useCallback(() => {
    toolbarActionsRef.current.toggleHighlight();
  }, []);
  const handleToggleColorPicker = useCallback(() => {
    toolbarActionsRef.current.toggleColorPicker();
  }, []);
  const handleSelectFontScale = useCallback((scale: number) => {
    toolbarActionsRef.current.selectFontScale(scale);
  }, []);
  const handleClearFormat = useCallback(() => {
    toolbarActionsRef.current.clearFormat();
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!(event.ctrlKey || event.metaKey) || !hasSelection || !onStylesChange) return;
    const key = event.key.toLowerCase();
    const style = key === "b" ? "bold" : key === "i" ? "italic" : key === "u" ? "underline" : null;
    if (style) { event.preventDefault(); apply({ [style]: !selectionStyle(style) }); }
  }
  return (
    <div className="formatted-field" onKeyDownCapture={(event) => {
      if (event.key === "Escape" && colorOpen) {
        event.preventDefault(); event.stopPropagation(); closeColorPicker(true);
      }
    }}>
      {onStylesChange && (
        <TextFormattingToolbar
          label={label}
          hasSelection={hasSelection}
          selectionCount={selection.end - selection.start}
          isBold={selectionStyle("bold")}
          isItalic={selectionStyle("italic")}
          isUnderline={selectionStyle("underline")}
          fullyHighlighted={fullyHighlighted}
          indicatorColor={colorValue || lastHighlightColor}
          colorOpen={colorOpen}
          colorPanelId={colorPanelId}
          colorButtonRef={colorButtonRef}
          t={t}
          onToggleStyle={handleToggleStyle}
          onToggleHighlight={handleToggleHighlight}
          onToggleColorPicker={handleToggleColorPicker}
          onSelectFontScale={handleSelectFontScale}
          onClearFormat={handleClearFormat}
        />
      )}
      {colorOpen && onStylesChange && <HighlightColorPicker key={`${colorSelection.start}:${colorSelection.end}`} id={colorPanelId} anchorRef={colorButtonRef} color={colorValue || lastHighlightColor} activeColor={colorValue || undefined} mixed={fullyHighlighted && selectedColors.length > 1} selectedText={value.slice(colorSelection.start, colorSelection.end)} onApply={applyColor} onClose={closeColorPicker} />}
      {hasSelection && selection.end - selection.start >= 2 && (
        <div className="bm-inline-bubble" role="toolbar" aria-label={t("选中文字快捷改写", "Inline selection writing actions")}>
          <button
            type="button"
            className="bm-inline-bubble-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => applyInline("sharpen_verb")}
            title={t("将「负责/参与/协助」等弱动词精炼为具体动作词，不改变事实", "Replace weak openers with concrete ownership verbs without changing facts")}
          >
            <Wand2 size={11} aria-hidden="true" />
            <span>{t("精炼强动词", "Sharpen verb")}</span>
          </button>
          <button
            type="button"
            className="bm-inline-bubble-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => applyInline("metric_placeholder")}
            title={t("追加 [基线X → 结果Y] 零虚构量化占位骨架，绝不编造数字", "Append a non-fabricating [baseline X → result Y] metric scaffold")}
          >
            <Gauge size={11} aria-hidden="true" />
            <span>{t("插 [X] 量化占位", "Add [X] metric")}</span>
          </button>
          {onAskAgent && (
            <button
              type="button"
              className="bm-inline-bubble-btn"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onAskAgent(value.slice(selection.start, selection.end))}
            >
              <MessageSquare size={11} aria-hidden="true" />
              <span>{t("向 Agent 补证", "Ask Agent")}</span>
            </button>
          )}
        </div>
      )}
      {allowScaffolds && !value.trim() && (
        <div className="bm-scaffold-strip" aria-label={t("零虚构句式骨架", "Zero-fabrication bullet scaffolds")}>
          {BULLET_SCAFFOLDS.map((scaffold) => (
            <button
              key={scaffold.id}
              type="button"
              className="bm-scaffold-chip"
              onClick={() => onChange(effectiveLocale === "en" ? scaffold.enTemplate : scaffold.zhTemplate)}
              title={effectiveLocale === "en" ? scaffold.enTemplate : scaffold.zhTemplate}
            >
              + {effectiveLocale === "en" ? scaffold.enLabel : scaffold.zhLabel}
            </button>
          ))}
        </div>
      )}
      <textarea ref={ref} data-writing-key={writingKey} aria-label={label} aria-describedby={describedBy} value={value} onChange={(event) => onChange(event.target.value)} onSelect={(event) => {
        const start = event.currentTarget.selectionStart;
        const end = event.currentTarget.selectionEnd;
        setSelection((prev) => {
          if (start === end && prev.start === prev.end) return prev;
          return prev.start === start && prev.end === end ? prev : { start, end };
        });
        if (colorSelection && (start !== colorSelection.start || end !== colorSelection.end)) setColorSelection(null);
      }} onKeyDown={handleKeyDown} rows={rows} placeholder={placeholder} />
    </div>
  );
});
