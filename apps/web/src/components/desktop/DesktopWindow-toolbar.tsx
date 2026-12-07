import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from "react";
import { Check, Layout, Maximize2, Minimize2, Minus, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import type { SnapMode } from "./DesktopWindow";

export const INTERACTIVE_TOOLBAR_TARGET =
  "button, a, input, select, textarea, summary, details, label, .workspace-menu-panel, .os-toolbar-popover, [role=button], [contenteditable=true]";

export interface DesktopWindowToolbarProps {
  title: string;
  snapMode: SnapMode;
  currentOpacity: number;
  currentBlur: number;
  actions?: ReactNode;
  windowRef: RefObject<HTMLElement | null>;
  t: (zh: string, en: string) => string;
  onHide: (options?: { shiftKey?: boolean }) => void;
  onToggleMaximize: () => void;
  onApplySnap: (mode: SnapMode) => void;
  onSetOpacity: (val: number) => void;
  onSetBlur: (val: number) => void;
  onResetTexture: () => void;
  onApplyTextureToAll: () => void;
  onStartDrag: (event: PointerEvent<HTMLElement>) => void;
  onMoveDrag: (event: PointerEvent<HTMLElement>) => void;
  onEndDrag: (event: PointerEvent<HTMLElement>, commitSnap?: boolean) => void;
}

export function DesktopWindowToolbar({
  title,
  snapMode,
  currentOpacity,
  currentBlur,
  actions,
  windowRef,
  t,
  onHide,
  onToggleMaximize,
  onApplySnap,
  onSetOpacity,
  onSetBlur,
  onResetTexture,
  onApplyTextureToAll,
  onStartDrag,
  onMoveDrag,
  onEndDrag,
}: DesktopWindowToolbarProps) {
  const [showSnapMenu, setShowSnapMenu] = useState(false);
  const [showOpacityMenu, setShowOpacityMenu] = useState(false);
  const snapPresence = useAnimatedPresence(showSnapMenu, 140);
  const opacityPresence = useAnimatedPresence(showOpacityMenu, 140);
  const snapWrapRef = useRef<HTMLDivElement>(null);
  const opacityWrapRef = useRef<HTMLDivElement>(null);
  const [snapPopoverStyle, setSnapPopoverStyle] = useState<CSSProperties | undefined>(undefined);
  const [opacityPopoverStyle, setOpacityPopoverStyle] = useState<CSSProperties | undefined>(undefined);

  useEffect(() => {
    if (!showSnapMenu && !showOpacityMenu) return;
    const computeStyle = (wrap: HTMLDivElement | null): CSSProperties | undefined => {
      const winEl = windowRef.current;
      if (!wrap || !winEl) return undefined;
      const winRect = winEl.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      if (winRect.width <= 0) return undefined;
      const margin = 8;
      const width = Math.min(260, Math.max(180, Math.floor(winRect.width - margin * 2)));
      const desiredLeft = Math.min(wrapRect.left, winRect.right - margin - width);
      const clampedLeft = Math.max(winRect.left + margin, desiredLeft);
      const offsetX = Math.round(clampedLeft - wrapRect.left);
      return {
        "--popover-offset-x": `${offsetX}px`,
        "--popover-width": `${width}px`,
      } as CSSProperties;
    };
    const update = () => {
      if (showSnapMenu) setSnapPopoverStyle(computeStyle(snapWrapRef.current));
      if (showOpacityMenu) setOpacityPopoverStyle(computeStyle(opacityWrapRef.current));
    };
    update();
    window.addEventListener("resize", update);
    const ro = typeof ResizeObserver === "function" && windowRef.current ? new ResizeObserver(update) : null;
    if (ro && windowRef.current) ro.observe(windowRef.current);
    return () => {
      window.removeEventListener("resize", update);
      ro?.disconnect();
    };
  }, [showSnapMenu, showOpacityMenu, windowRef]);

  useEffect(() => {
    if (!showSnapMenu && !showOpacityMenu) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node | null;
      if (snapWrapRef.current?.contains(target) || opacityWrapRef.current?.contains(target)) return;
      setShowSnapMenu(false);
      setShowOpacityMenu(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        setShowSnapMenu(false);
        setShowOpacityMenu(false);
      }
    }
    window.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [showSnapMenu, showOpacityMenu]);

  const selectSnap = (mode: SnapMode) => {
    setShowSnapMenu(false);
    onApplySnap(mode);
  };

  return (
    <header
      className="os-window-toolbar no-print"
      data-popover-open={snapPresence.mounted || opacityPresence.mounted ? "true" : undefined}
      onPointerDown={onStartDrag}
      onPointerMove={onMoveDrag}
      onPointerUp={(event) => onEndDrag(event, true)}
      onPointerCancel={(event) => onEndDrag(event, false)}
      onLostPointerCapture={(event) => onEndDrag(event, false)}
      onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest(INTERACTIVE_TOOLBAR_TARGET)) onToggleMaximize();
      }}
    >
      <div className="os-traffic" aria-label={t("窗口操作", "Window controls")}>
        <button
          type="button"
          aria-label={t(`关闭${title}窗口`, `Close ${title} window`)}
          title={t("关闭视图，保留草稿与任务", "Close view")}
          onClick={(event) => onHide({ shiftKey: event.shiftKey })}
        >
          <X size={10} />
        </button>
        <button
          type="button"
          aria-label={t(`最小化${title}`, `Minimize ${title}`)}
          onClick={(event) => onHide({ shiftKey: event.shiftKey })}
        >
          <Minus size={10} />
        </button>
        <button
          type="button"
          aria-label={t(snapMode === "maximized" ? "还原窗口大小" : "最大化窗口", "Maximize / Restore")}
          aria-pressed={snapMode === "maximized"}
          onClick={onToggleMaximize}
        >
          {snapMode === "maximized" ? <Minimize2 size={9} /> : <Maximize2 size={9} />}
        </button>
      </div>

      <div className="os-toolbar-control-wrap" ref={snapWrapRef}>
        <button
          type="button"
          className={`os-toolbar-icon-btn ${showSnapMenu ? "is-active" : ""}`}
          onClick={() => {
            setShowSnapMenu((v) => !v);
            setShowOpacityMenu(false);
          }}
          title={t("分屏与智能窗口布局", "Window Snapping & Layouts")}
          aria-label={t("分屏布局", "Snap layouts")}
          aria-expanded={showSnapMenu}
          aria-haspopup="menu"
        >
          <Layout size={13} />
          <span className="os-snap-label-tag">
            {snapMode === "split-left"
              ? t("左半屏", "Left")
              : snapMode === "split-right"
                ? t("右半屏", "Right")
                : snapMode === "centered"
                  ? t("居中", "Center")
                  : snapMode === "compact"
                    ? t("紧凑", "Compact")
                    : snapMode === "top-left"
                      ? t("左上角", "Top-Left")
                      : snapMode === "top-right"
                        ? t("右上角", "Top-Right")
                        : snapMode === "bottom-left"
                          ? t("左下角", "Bottom-Left")
                          : snapMode === "bottom-right"
                            ? t("右下角", "Bottom-Right")
                            : snapMode === "custom"
                              ? t("自由", "Custom")
                              : t("铺满", "Full")}
          </span>
        </button>

        {snapPresence.mounted && (
          <div
            className="os-snap-menu-popover"
            role="menu"
            data-state={snapPresence.phase}
            aria-hidden={snapPresence.phase === "closing" ? "true" : undefined}
            style={snapPopoverStyle}
            onAnimationEnd={snapPresence.onAnimationEnd}
          >
            <div className="os-snap-menu-header">
              <strong>{t("分屏与多窗口布局", "Window Snap Layouts")}</strong>
            </div>
            <div className="os-snap-grid-tiles">
              {(
                [
                  ["split-left", "left-half", t("◧ 左半屏", "Left Half"), t("靠左半屏对齐 (50%)", "Snap to left half (50%)")],
                  ["split-right", "right-half", t("◨ 右半屏", "Right Half"), t("靠右半屏对齐 (50%)", "Snap to right half (50%)")],
                  ["maximized", "full-screen", t("⤢ 最大化", "Maximize"), t("铺满整个工作区 (100%)", "Fill entire workspace (100%)")],
                  ["centered", "centered-box", t("◰ 居中视窗", "Centered"), t("居中沉浸式视窗 (75%)", "Centered window (75%)")],
                  ["compact", "compact-box", t("◲ 紧凑浮动", "Compact"), t("精巧浮动小窗 (960×600)", "Compact floating window (960×600)")],
                  ["top-left", "top-left-box", t("◱ 左上角", "Top-Left"), t("左上四分屏", "Top-left quarter")],
                ] as const
              ).map(([modeId, previewClass, label, tip]) => (
                <button
                  key={modeId}
                  type="button"
                  role="menuitem"
                  className={`os-snap-tile ${snapMode === modeId ? "is-active" : ""}`}
                  onClick={() => selectSnap(modeId)}
                  title={tip}
                >
                  <div className={`os-tile-preview ${previewClass}`} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="os-toolbar-control-wrap" ref={opacityWrapRef}>
        <button
          type="button"
          className={`os-toolbar-icon-btn ${showOpacityMenu ? "is-active" : ""}`}
          onClick={() => {
            setShowOpacityMenu((v) => !v);
            setShowSnapMenu(false);
          }}
          title={t(`调节此窗口透明度 (${Math.round(currentOpacity * 100)}%)`, `Adjust window opacity (${Math.round(currentOpacity * 100)}%)`)}
          aria-label={t("窗口透明度", "Window opacity")}
          aria-expanded={showOpacityMenu}
          aria-haspopup="dialog"
        >
          <SlidersHorizontal size={13} />
          <span className="os-opacity-val-badge">{Math.round(currentOpacity * 100)}%</span>
        </button>

        {opacityPresence.mounted && (
          <div
            className="os-window-opacity-popover"
            role="dialog"
            data-state={opacityPresence.phase}
            aria-hidden={opacityPresence.phase === "closing" ? "true" : undefined}
            style={opacityPopoverStyle}
            onAnimationEnd={opacityPresence.onAnimationEnd}
            aria-label={t("窗口透明度调节", "Window opacity controls")}
          >
            <div className="os-opacity-pop-header">
              <strong>{t("窗口透明度与毛玻璃", "Window Glass Opacity")}</strong>
              <button
                type="button"
                className="os-opacity-pop-reset"
                onClick={onResetTexture}
                title={t("重置为默认值", "Reset to default")}
              >
                <RotateCcw size={11} />
                <span>{t("重置", "Reset")}</span>
              </button>
            </div>

            <div className="os-opacity-pop-row">
              <div className="os-opacity-pop-label">
                <span>{t("当前窗口不透明度", "Window Opacity")}</span>
                <b>{Math.round(currentOpacity * 100)}%</b>
              </div>
              <input
                type="range"
                min="0.30"
                max="1.0"
                step="0.05"
                value={currentOpacity}
                onChange={(e) => onSetOpacity(parseFloat(e.target.value))}
                className="os-effect-slider"
                aria-label={t("窗口透明度滑块", "Window opacity slider")}
              />
            </div>

            <div className="os-opacity-pop-presets">
              {[
                { val: 1.0, label: t("100% 实体", "Solid") },
                { val: 0.9, label: t("90% 毛玻璃", "Glass") },
                { val: 0.8, label: t("80% 通透", "Translucent") },
                { val: 0.65, label: t("65% 晶莹", "Crystal") },
                { val: 0.5, label: t("50% 极透", "Ghost") },
              ].map((p) => (
                <button
                  key={p.val}
                  type="button"
                  className={`os-opacity-pill ${Math.abs(currentOpacity - p.val) < 0.03 ? "is-selected" : ""}`}
                  onClick={() => onSetOpacity(p.val)}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="os-opacity-pop-row" style={{ marginTop: 10 }}>
              <div className="os-opacity-pop-label">
                <span>{t("毛玻璃景深柔焦", "Glass Blur")}</span>
                <b>{currentBlur}px</b>
              </div>
              <input
                type="range"
                min="0"
                max="36"
                step="2"
                value={currentBlur}
                onChange={(e) => onSetBlur(parseInt(e.target.value, 10))}
                className="os-effect-slider"
                aria-label={t("毛玻璃虚化滑块", "Glass blur slider")}
              />
            </div>

            <button
              type="button"
              className="os-opacity-apply-all-btn"
              onClick={() => {
                onApplyTextureToAll();
                setShowOpacityMenu(false);
              }}
            >
              <Check size={12} />
              <span>{t("应用到所有窗口与菜单", "Apply to all windows & menus")}</span>
            </button>
          </div>
        )}
      </div>

      <strong>{title}</strong>
      <div className="os-window-actions">{actions}</div>
    </header>
  );
}
