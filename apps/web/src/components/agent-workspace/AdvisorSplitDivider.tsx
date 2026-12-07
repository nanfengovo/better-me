/** @jsxRuntime automatic */
import type { KeyboardEvent, PointerEvent } from "react";
import { GripVertical } from "lucide-react";
import type { UiTranslator } from "../../lib/ui-preferences";

export interface AdvisorSplitDividerProps {
  displaySplitPercent: number;
  isDraggingSplitter: boolean;
  onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
  t: UiTranslator;
}

export function AdvisorSplitDivider({
  displaySplitPercent,
  isDraggingSplitter,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onKeyDown,
  onDoubleClick,
  t,
}: AdvisorSplitDividerProps) {
  return (
    <div
      className="hidden lg:flex w-4 shrink-0 items-center justify-center cursor-col-resize select-none touch-none group relative z-20 py-4"
      role="separator"
      tabIndex={0}
      aria-label={t("左右拖拽调整分栏宽度，双击重置默认", "Drag to resize split panels; double-click to reset")}
      aria-orientation="vertical"
      aria-valuemin={25}
      aria-valuemax={75}
      aria-valuenow={Math.round(displaySplitPercent)}
      onKeyDown={onKeyDown}
      title={t("拖动或使用方向键调整宽度；双击恢复当前阶段默认布局", "Drag or use arrow keys to resize; double-click to reset")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
    >
      <div
        className={`h-[calc(100%-20px)] w-[2px] origin-center rounded-full transition-[transform,background-color,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
          isDraggingSplitter
            ? "scale-x-150 bg-emerald-500 shadow-sm shadow-emerald-500/50"
            : "bg-[var(--ui-border,#484b58)] group-hover:scale-x-150 group-hover:bg-emerald-500/80"
        }`}
      />
      <div
        className={`absolute h-10 w-4 rounded-md border flex items-center justify-center transition-[transform,background-color,border-color,color,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] shadow-xs ${
          isDraggingSplitter
            ? "bg-[var(--ui-surface-raised,#2e3038)] border-emerald-500 text-emerald-400 scale-110 shadow-md"
            : "bg-[var(--ui-surface,#27282f)] border-[var(--ui-border,#484b58)] text-[var(--ui-text-muted,#a7adbd)] group-hover:border-emerald-500/60 group-hover:text-emerald-400"
        }`}
      >
        <GripVertical size={12} />
      </div>
      <div
        className={`absolute top-4 left-1/2 -translate-x-1/2 text-[10px] font-mono px-2 py-0.5 rounded-full border shadow-md transition-opacity pointer-events-none whitespace-nowrap bg-[var(--ui-surface-raised,#2e3038)] border-[var(--ui-border,#484b58)] text-[var(--ui-text-secondary,#c7cad4)] ${
          isDraggingSplitter ? "opacity-100" : "opacity-0 group-hover:opacity-100"
        }`}
      >
        {Math.round(displaySplitPercent)}% / {Math.round(100 - displaySplitPercent)}%
      </div>
    </div>
  );
}
