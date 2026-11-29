/** @jsxRuntime automatic */
import type { CSSProperties, ReactNode } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  className,
}: {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (next: T) => void;
  ariaLabel: string;
  title?: string;
  className?: string;
}) {
  const matchedIndex = options.findIndex((option) => option.value === value);
  const hasThumb = options.length > 0 && matchedIndex >= 0;
  return (
    <div
      className={className ? `bm-segmented ${className}` : "bm-segmented"}
      role="group"
      aria-label={ariaLabel}
      title={title}
      data-has-thumb={hasThumb ? "true" : undefined}
      style={
        {
          "--seg-count": Math.max(1, options.length),
          "--seg-index": Math.max(0, matchedIndex),
        } as CSSProperties
      }
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="bm-segmented-item"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
      {hasThumb ? <span className="bm-segmented-thumb" aria-hidden="true" /> : null}
    </div>
  );
}
