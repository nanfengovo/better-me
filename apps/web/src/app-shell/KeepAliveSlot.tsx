import { memo, startTransition, useEffect, useState, type CSSProperties, type ReactNode } from "react";

/**
 * Yields a value that updates one animation frame *after* the browser paints the
 * urgent shell frame, preventing background mount/reconcile work from delaying Frame 1.
 */
export function useAfterPaintValue<T>(value: T): T {
  const [painted, setPainted] = useState(value);
  useEffect(() => {
    if (Object.is(painted, value)) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      startTransition(() => setPainted(value));
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      startTransition(() => setPainted(value));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [value, painted]);
  return painted;
}

export interface KeepAliveSlotProps {
  active: boolean;
  /**
   * Optional deferred activity flag (`useDeferredValue`). When provided:
   * - `active` controls immediate DOM `hidden={!active}` on Frame 1 (< 1ms).
   * - `childActive` defers subtree reconciliation off the urgent click frame.
   */
  childActive?: boolean;
  id?: string;
  role?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

const FrozenSubtree = memo(
  function FrozenSubtree({
    children,
  }: {
    visible: boolean;
    childActive: boolean;
    children: ReactNode;
  }) {
    return <>{children}</>;
  },
  (prev, next) => {
    if (!prev.childActive && !next.childActive) return true;
    if (!next.visible && prev.childActive && next.childActive) return true;
    return false;
  },
);

function KeepAliveSlotImpl({
  active,
  childActive,
  id,
  role,
  className,
  style,
  children,
}: KeepAliveSlotProps) {
  const effectiveChildActive = childActive ?? active;
  return (
    <div id={id} role={role} className={className} style={style} hidden={!active}>
      <FrozenSubtree visible={active} childActive={effectiveChildActive}>
        {children}
      </FrozenSubtree>
    </div>
  );
}

/**
 * Freezes subtree reconciliation while inactive (`!prev.active && !next.active` and `!childActive`).
 * When `active` flips on Frame 1 while `childActive` is deferred, only the outer `hidden`
 * attribute mutates on Frame 1 so already-mounted workspaces paint immediately.
 */
export const KeepAliveSlot = memo(KeepAliveSlotImpl, (prev, next) => {
  const prevChild = prev.childActive ?? prev.active;
  const nextChild = next.childActive ?? next.active;
  if (
    !prev.active &&
    !next.active &&
    !prevChild &&
    !nextChild &&
    prev.id === next.id &&
    prev.role === next.role &&
    prev.className === next.className
  ) {
    return true;
  }
  return false;
});
