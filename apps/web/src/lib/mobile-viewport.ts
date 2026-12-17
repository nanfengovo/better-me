/** The on-screen keyboard can shrink only the visual viewport (not 100dvh).
 * Don't mistake browser chrome, pinch zoom or a hardware keyboard for the IME. */
export function bindMobileViewport(win: Window) {
  const view = win.visualViewport;
  if (!view) return;
  const doc = win.document;
  const root = doc.documentElement;
  let frame: number | undefined;
  let open = false;

  const clear = () => {
    if (!open) return;
    open = false;
    root.removeAttribute("data-keyboard-open");
    root.style.removeProperty("--bm-viewport-height");
    root.style.removeProperty("--bm-viewport-top");
  };
  const sync = () => {
    frame = undefined;
    const field = doc.activeElement as HTMLElement | null;
    const editing = field?.isContentEditable || field?.matches(
      'textarea:not([readonly]), input:not([readonly]):is(:not([type]), [type="text"], [type="email"], [type="tel"], [type="search"], [type="url"], [type="password"], [type="number"])',
    );
    if (!editing || Math.abs(view.scale - 1) > 0.01 || view.height <= 0 || win.innerHeight - view.height < 100) {
      clear();
      return;
    }
    open = true;
    root.setAttribute("data-keyboard-open", "");
    root.style.setProperty("--bm-viewport-height", Math.round(view.height) + "px");
    root.style.setProperty("--bm-viewport-top", Math.max(0, Math.round(view.offsetTop)) + "px");
  };
  const schedule = () => {
    frame ??= win.requestAnimationFrame(sync);
  };
  view.addEventListener("resize", schedule);
  view.addEventListener("scroll", schedule);
  doc.addEventListener("focusin", schedule);
  doc.addEventListener("focusout", schedule);
  sync();
  return () => {
    view.removeEventListener("resize", schedule);
    view.removeEventListener("scroll", schedule);
    doc.removeEventListener("focusin", schedule);
    doc.removeEventListener("focusout", schedule);
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    clear();
  };
}
