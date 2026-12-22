import { memo, useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import {
  Camera,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  Maximize2,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import {
  platformLabel,
  readUploadedCoverAsDataUrl,
  type PortfolioShowcaseItem,
  type PortfolioSnapshotRecord,
} from "../lib/portfolio-links";
import { safeImageSrc } from "../lib/safe-href";
import { useReducedMotion } from "../lib/ui-preferences";

interface PortfolioShowcaseCard3DProps {
  item: PortfolioShowcaseItem;
  snapshot?: PortfolioSnapshotRecord;
  locale: "zh" | "en";
  capturing?: boolean;
  errorMessage?: string;
  onCapture: (item: PortfolioShowcaseItem, forceRefresh?: boolean) => void;
  onUploadCover: (item: PortfolioShowcaseItem, record: PortfolioSnapshotRecord) => void;
  onClearCover: (item: PortfolioShowcaseItem) => void;
  onOpenLightbox: (item: PortfolioShowcaseItem) => void;
}

type ViewMode = "snapshot" | "live";
type DevicePreset = "desktop" | "tablet" | "mobile";

const DEVICE_WIDTH: Record<DevicePreset, number> = {
  desktop: 1440,
  tablet: 1024,
  mobile: 390,
};

export const PortfolioShowcaseCard3D = memo(function PortfolioShowcaseCard3D({
  item,
  snapshot,
  locale,
  capturing = false,
  errorMessage,
  onCapture,
  onUploadCover,
  onClearCover,
  onOpenLightbox,
}: PortfolioShowcaseCard3DProps) {
  const isEn = locale === "en";
  const reducedMotion = useReducedMotion();
  const cardRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rafRef = useRef<number | null>(null);
  const tiltState = useRef({ curRx: 0, curRy: 0, tgtRx: 0, tgtRy: 0, dirty: false, px: 0, py: 0 });
  const [viewMode, setViewMode] = useState<ViewMode>("snapshot");
  const [imgLoadFailed, setImgLoadFailed] = useState(false);
  const [iframeScale, setIframeScale] = useState(0.32);
  const [uploadError, setUploadError] = useState<string>("");

  const safeSnapshotSrc = snapshot ? safeImageSrc(snapshot.dataUrl) : undefined;
  const snapshotKey = safeSnapshotSrc
    ? `${snapshot?.source ?? ""}:${snapshot?.capturedAt ?? ""}:${safeSnapshotSrc.slice(0, 64)}:${safeSnapshotSrc.length}`
    : "";

  // Fix: whenever a snapshot is newly captured/uploaded or changes, immediately show it
  // instead of leaving the card stuck behind a live/blocked iframe.
  useEffect(() => {
    if (snapshotKey) {
      setViewMode("snapshot");
      setImgLoadFailed(false);
    }
  }, [snapshotKey]);

  // Never allow known X-Frame-Options blocked hosts into a broken iframe.
  const effectiveViewMode: ViewMode = item.iframeLikelyBlocked ? "snapshot" : viewMode;
  const hasVisibleSnapshot = Boolean(safeSnapshotSrc && !imgLoadFailed);

  useEffect(() => {
    if (effectiveViewMode !== "live") return;
    const node = stageRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const width = node.clientWidth || 420;
      setIframeScale(Math.max(0.2, Math.min(1, width / 1440)));
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(node);
    return () => obs.disconnect();
  }, [effectiveViewMode]);

  const clearTilt = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const s = tiltState.current;
    s.curRx = 0;
    s.curRy = 0;
    s.tgtRx = 0;
    s.tgtRy = 0;
    s.dirty = false;
    const el = cardRef.current;
    if (el) {
      el.removeAttribute("data-tilting");
      el.style.removeProperty("--pf-rx");
      el.style.removeProperty("--pf-ry");
    }
  }, []);

  useEffect(() => clearTilt, [clearTilt]);

  const stepTilt = useCallback(() => {
    rafRef.current = null;
    const el = cardRef.current;
    if (!el) return;
    const s = tiltState.current;
    if (s.dirty) {
      s.dirty = false;
      const rect = el.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (s.px - rect.left) / Math.max(1, rect.width)));
      const ny = Math.max(0, Math.min(1, (s.py - rect.top) / Math.max(1, rect.height)));
      s.tgtRx = (0.5 - ny) * 6;
      s.tgtRy = (nx - 0.5) * 6;
    }
    s.curRx += (s.tgtRx - s.curRx) * 0.22;
    s.curRy += (s.tgtRy - s.curRy) * 0.22;
    if (Math.abs(s.tgtRx - s.curRx) < 0.04 && Math.abs(s.tgtRy - s.curRy) < 0.04) {
      s.curRx = s.tgtRx;
      s.curRy = s.tgtRy;
    }
    el.setAttribute("data-tilting", "true");
    el.style.setProperty("--pf-rx", `${s.curRx.toFixed(2)}deg`);
    el.style.setProperty("--pf-ry", `${s.curRy.toFixed(2)}deg`);
    if (Math.abs(s.tgtRx - s.curRx) >= 0.04 || Math.abs(s.tgtRy - s.curRy) >= 0.04) {
      rafRef.current = requestAnimationFrame(stepTilt);
    }
  }, []);

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (reducedMotion || effectiveViewMode === "live" || event.pointerType === "touch") return;
      tiltState.current.px = event.clientX;
      tiltState.current.py = event.clientY;
      tiltState.current.dirty = true;
      if (rafRef.current === null && typeof requestAnimationFrame === "function") {
        rafRef.current = requestAnimationFrame(stepTilt);
      }
    },
    [reducedMotion, effectiveViewMode, stepTilt],
  );

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploadError("");
    try {
      const result = await readUploadedCoverAsDataUrl(file);
      onUploadCover(item, {
        dataUrl: result.dataUrl,
        width: result.width,
        height: result.height,
        title: item.title,
        capturedAt: new Date().toISOString(),
        source: "upload",
      });
      setImgLoadFailed(false);
      setViewMode("snapshot");
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : isEn ? "Image upload failed." : "封面上传失败。");
    }
  };

  const statusText = uploadError || errorMessage;

  return (
    <article className="bm-pf-scene" onPointerMove={handlePointerMove} onPointerLeave={clearTilt}>
      <div ref={cardRef} className="bm-pf-card">
        <div className="bm-pf-browser-bar">
          <div className="bm-pf-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="bm-pf-url-pill" title={item.url}>
            <Lock size={10} aria-hidden="true" />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {item.hostname}
              {item.displayPath}
            </span>
          </div>
          {hasVisibleSnapshot ? (
            <span className="bm-pf-badge is-hd">
              {snapshot?.width && snapshot.width >= 2000 ? "2× HD" : isEn ? "HD Cover" : "高清封面"}
            </span>
          ) : (
            <span className="bm-pf-badge">{platformLabel(item.platform, locale)}</span>
          )}
        </div>

        {/* Unobstructed 16:10 Retina display viewport */}
        <div ref={stageRef} className="bm-pf-viewport">
          {effectiveViewMode === "live" ? (
            <iframe
              className="bm-pf-iframe-scaler"
              src={item.url}
              title={item.title}
              loading="lazy"
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              style={{ transform: `scale(${iframeScale})` }}
            />
          ) : hasVisibleSnapshot ? (
            <button
              type="button"
              className="bm-pf-snapshot-btn"
              onClick={() => onOpenLightbox(item)}
              aria-label={isEn ? `Zoom ${item.title}` : `全屏放大查看 ${item.title}`}
            >
              <img
                className="bm-pf-snapshot-img"
                src={safeSnapshotSrc}
                alt={`${item.title} ${isEn ? "HD preview" : "超高清预览"}`}
                loading="lazy"
                onError={() => setImgLoadFailed(true)}
              />
              <span className="bm-pf-zoom-hint" aria-hidden="true">
                <Maximize2 size={11} />
                <span>{isEn ? "Zoom 2×" : "点击全屏放大"}</span>
              </span>
            </button>
          ) : (
            <div className="bm-pf-mock">
              <div className="bm-pf-mock-top">
                <span className="bm-pf-mock-repo">
                  {item.hostname}
                  {item.displayPath}
                </span>
                <Globe size={14} aria-hidden="true" style={{ opacity: 0.65 }} />
              </div>
              <div className="bm-pf-mock-hero">
                <strong>{item.title}</strong>
                {item.highlights[0] ? (
                  <p>{item.highlights[0]}</p>
                ) : (
                  <p>
                    {isEn
                      ? "Click 2× HD Snapshot below to capture this page at 2880×1800 Retina resolution, or upload a 4K cover."
                      : "点击下方「2× 超高清快照」将以 2880×1800 Retina 分辨率采集此页面，或上传本地 4K 封面图。"}
                  </p>
                )}
              </div>
              <div className="bm-pf-mock-bars" aria-hidden="true">
                <span style={{ width: "84%" }} />
                <span style={{ width: "62%" }} />
                <span style={{ width: "44%" }} />
              </div>
            </div>
          )}

          {capturing && (
            <div className="bm-pf-shimmer" role="status">
              <Loader2 size={18} className="bm-pf-spin" aria-hidden="true" />
              <span>{isEn ? "Capturing 2880×1800 Retina snapshot…" : "正在采集 2880×1800 2× 超高清快照…"}</span>
            </div>
          )}
        </div>

        {/* Dedicated action toolbar outside the preview image so 0% of the snapshot is occluded */}
        <div className="bm-pf-toolbar">
          <div className="bm-pf-toolbar-group">
            <button
              type="button"
              className="bm-stage3d-btn"
              disabled={capturing}
              onClick={() => onCapture(item, hasVisibleSnapshot)}
              title={isEn ? "Capture 2× Retina screenshot (local Chrome)" : "调用本机 Chrome 采集 2× Retina 超高清快照"}
            >
              {hasVisibleSnapshot ? <RefreshCw size={11} aria-hidden="true" /> : <Camera size={11} aria-hidden="true" />}
              <span>{hasVisibleSnapshot ? (isEn ? "Recapture" : "重采 2×") : isEn ? "2× HD" : "2× 超高清快照"}</span>
            </button>
            {!item.iframeLikelyBlocked && (
              <button
                type="button"
                className="bm-stage3d-btn"
                onClick={() => setViewMode((m) => (m === "live" ? "snapshot" : "live"))}
                title={isEn ? "Toggle live scaled interactive iframe" : "切换 1440×900 实时交互预览"}
              >
                <Globe size={11} aria-hidden="true" />
                <span>{effectiveViewMode === "live" ? (isEn ? "Card" : "回到封面") : isEn ? "Live" : "实时预览"}</span>
              </button>
            )}
            <button
              type="button"
              className="bm-stage3d-btn"
              onClick={() => fileInputRef.current?.click()}
              title={isEn ? "Upload local 4K PNG/JPG/WebP cover" : "上传本地 4K PNG/JPG/WebP 作品封面"}
            >
              <Upload size={11} aria-hidden="true" />
              <span>{isEn ? "Cover" : "上传封面"}</span>
            </button>
          </div>
          <div className="bm-pf-toolbar-group">
            {safeSnapshotSrc && (
              <button
                type="button"
                className="bm-stage3d-btn is-icon"
                aria-label={isEn ? "Remove cover" : "移除封面"}
                onClick={() => {
                  setImgLoadFailed(false);
                  onClearCover(item);
                }}
                title={isEn ? "Remove saved cover" : "移除当前封面"}
              >
                <Trash2 size={11} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="bm-stage3d-btn is-icon"
              onClick={() => onOpenLightbox(item)}
              title={isEn ? "Open Ultra-HD fullscreen lightbox" : "全屏超高清灯箱审阅"}
              aria-label={isEn ? `Fullscreen preview ${item.title}` : `全屏超高清预览 ${item.title}`}
            >
              <Maximize2 size={11} aria-hidden="true" />
            </button>
            <a
              className="bm-stage3d-btn is-icon"
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              title={isEn ? "Open original website" : "打开原网站"}
              aria-label={isEn ? `Open ${item.title}` : `打开 ${item.title}`}
            >
              <ExternalLink size={11} aria-hidden="true" />
            </a>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            style={{ display: "none" }}
            onChange={(e) => {
              void handleFileChange(e);
            }}
          />
        </div>

        <div className="bm-pf-body">
          <div>
            <h4 className="bm-pf-title">{snapshot?.title && item.source === "profile" ? snapshot.title : item.title}</h4>
            {item.subtitle && <p className="bm-pf-subtitle">{item.subtitle}</p>}
          </div>
          {item.techStack.length > 0 && (
            <div className="bm-pf-tags">
              {item.techStack.map((tech) => (
                <span key={tech} className="bm-pf-tag">
                  {tech}
                </span>
              ))}
            </div>
          )}
          {imgLoadFailed && (
            <p className="bm-pf-status is-warn">
              {isEn
                ? "Snapshot image failed to decode; click Recapture or upload a local cover."
                : "快照图片解码失败，请点击「重采 2×」或上传本地 4K 封面。"}
            </p>
          )}
          {statusText && <p className="bm-pf-status is-warn">{statusText}</p>}
        </div>
      </div>
    </article>
  );
});

interface PortfolioLightboxModalProps {
  item: PortfolioShowcaseItem;
  snapshot?: PortfolioSnapshotRecord;
  locale: "zh" | "en";
  appearance?: "light" | "dark";
  capturing?: boolean;
  onCapture?: (item: PortfolioShowcaseItem, forceRefresh?: boolean) => void;
  onClose: () => void;
}

export function PortfolioLightboxModal({
  item,
  snapshot,
  locale,
  appearance = "dark",
  capturing = false,
  onCapture,
  onClose,
}: PortfolioLightboxModalProps) {
  const isEn = locale === "en";
  const safeSnapshotSrc = snapshot ? safeImageSrc(snapshot.dataUrl) : undefined;
  const allowLiveIframe = !item.iframeLikelyBlocked;
  const [mode, setMode] = useState<ViewMode>(safeSnapshotSrc || !allowLiveIframe ? "snapshot" : "live");
  const [zoom, setZoom] = useState<100 | 150 | 200>(100);
  const [device, setDevice] = useState<DevicePreset>("desktop");

  useEffect(() => {
    if (safeSnapshotSrc) setMode("snapshot");
  }, [safeSnapshotSrc]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const imgStyle: CSSProperties =
    zoom === 100
      ? { width: "100%", maxWidth: 1120 }
      : { width: `${zoom}%`, minWidth: zoom === 150 ? 1280 : 1720 };

  return (
    <div
      className="bm-pf-lightbox-backdrop"
      data-appearance={appearance}
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? `Ultra-HD preview: ${item.title}` : `超高清灯箱预览：${item.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bm-pf-lightbox" data-appearance={appearance}>
        <div className="bm-pf-lightbox-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <strong style={{ fontSize: 13.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {item.title}
            </strong>
            <span className="bm-pf-badge">{item.hostname}</span>
            {snapshot?.width && snapshot?.height ? (
              <span className="bm-pf-badge is-hd">
                {snapshot.width}×{snapshot.height}
              </span>
            ) : null}
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="bm-stage3d-btn"
              onClick={() => setMode("snapshot")}
              aria-pressed={mode === "snapshot"}
              disabled={!safeSnapshotSrc && allowLiveIframe}
            >
              <ZoomIn size={12} aria-hidden="true" />
              <span>{isEn ? "2× Snapshot" : "2× 超高清快照"}</span>
            </button>
            {allowLiveIframe && (
              <button
                type="button"
                className="bm-stage3d-btn"
                onClick={() => setMode("live")}
                aria-pressed={mode === "live"}
              >
                <Globe size={12} aria-hidden="true" />
                <span>{isEn ? "Live 1:1" : "实时 1:1 交互"}</span>
              </button>
            )}

            {mode === "snapshot" && safeSnapshotSrc && (
              <div className="bm-stage3d-themes" role="group" aria-label={isEn ? "Zoom level" : "放大倍率"}>
                {([100, 150, 200] as const).map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    className="bm-stage3d-theme-btn"
                    aria-pressed={zoom === pct}
                    onClick={() => setZoom(pct)}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            )}

            {mode === "live" && allowLiveIframe && (
              <div className="bm-stage3d-themes" role="group" aria-label={isEn ? "Device viewport" : "设备视口"}>
                <button type="button" className="bm-stage3d-theme-btn" aria-pressed={device === "desktop"} onClick={() => setDevice("desktop")}>
                  <Monitor size={12} aria-hidden="true" /> 1440
                </button>
                <button type="button" className="bm-stage3d-theme-btn" aria-pressed={device === "tablet"} onClick={() => setDevice("tablet")}>
                  <Tablet size={12} aria-hidden="true" /> 1024
                </button>
                <button type="button" className="bm-stage3d-theme-btn" aria-pressed={device === "mobile"} onClick={() => setDevice("mobile")}>
                  <Smartphone size={12} aria-hidden="true" /> 390
                </button>
              </div>
            )}

            <a className="bm-stage3d-btn is-primary" href={item.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={12} aria-hidden="true" />
              <span>{isEn ? "Open" : "打开原站"}</span>
            </a>
            <button type="button" className="bm-stage3d-btn is-icon" onClick={onClose} aria-label={isEn ? "Close" : "关闭"}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="bm-pf-lightbox-body">
          <div className="bm-pf-lightbox-stage">
            {mode === "snapshot" && safeSnapshotSrc ? (
              <img className="bm-pf-lightbox-img" src={safeSnapshotSrc} alt={item.title} style={imgStyle} />
            ) : mode === "live" && allowLiveIframe ? (
              <iframe
                src={item.url}
                title={item.title}
                referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                style={{
                  width: DEVICE_WIDTH[device],
                  maxWidth: "100%",
                  height: "100%",
                  minHeight: 560,
                  border: "1px solid rgba(255,255,255,0.16)",
                  borderRadius: 12,
                  background: "#fff",
                }}
              />
            ) : (
              <div className="bm-pf-lightbox-empty">
                <Globe size={28} aria-hidden="true" style={{ opacity: 0.7 }} />
                <strong>{isEn ? "No 2× HD snapshot captured yet" : "尚未采集 2× 超高清快照"}</strong>
                <p>
                  {isEn
                    ? `${item.hostname} blocks inline iframes. Capture a 2880×1800 Retina snapshot or open the site directly.`
                    : `${item.hostname} 禁止网页内嵌 iframe，请点击下方按钮采集 2880×1800 Retina 超高清快照，或直接打开原站。`}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                  {onCapture && (
                    <button
                      type="button"
                      className="bm-stage3d-btn is-primary"
                      disabled={capturing}
                      onClick={() => onCapture(item, false)}
                    >
                      {capturing ? <Loader2 size={12} className="bm-pf-spin" aria-hidden="true" /> : <Camera size={12} aria-hidden="true" />}
                      <span>{capturing ? (isEn ? "Capturing…" : "采集中…") : isEn ? "Capture 2× HD Snapshot" : "采集 2× 超高清快照"}</span>
                    </button>
                  )}
                  <a className="bm-stage3d-btn" href={item.url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={12} aria-hidden="true" />
                    <span>{isEn ? "Open Site" : "打开原站"}</span>
                  </a>
                </div>
              </div>
            )}
          </div>
          <aside className="bm-pf-lightbox-rail">
            <div>
              <div className="bm-pf-lightbox-kicker">{platformLabel(item.platform, locale)}</div>
              <div className="bm-pf-lightbox-title">{item.title}</div>
              {item.subtitle && <div className="bm-pf-lightbox-sub">{item.subtitle}</div>}
            </div>
            {snapshot?.description && <p className="bm-pf-lightbox-desc">{snapshot.description}</p>}
            {item.techStack.length > 0 && (
              <div>
                <div className="bm-pf-lightbox-label">{isEn ? "Tech Stack" : "关联技术栈"}</div>
                <div className="bm-pf-tags">
                  {item.techStack.map((tech) => (
                    <span key={tech} className="bm-pf-tag">
                      {tech}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {item.highlights.length > 0 && (
              <div>
                <div className="bm-pf-lightbox-label">{isEn ? "Verified Highlights" : "关联项目要点"}</div>
                <ul className="bm-pf-lightbox-list">
                  {item.highlights.map((text, idx) => (
                    <li key={idx}>{text}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className="bm-pf-lightbox-url">{item.url}</p>
          </aside>
        </div>
      </div>
    </div>
  );
}
