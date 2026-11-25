import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Type,
} from "lucide-react";
import {
  fetchVorkStatus,
  triggerVorkRender,
  type VorkMaterialStyle,
  type VorkRenderResponse,
  type VorkStatus,
} from "../../services/vork-client";
import { prepareWallpaper } from "../../lib/desktop-wallpaper";
import { publicAssetUrl } from "../../lib/public-assets";
import { useDesktopWallpaper } from "../../lib/use-desktop-wallpaper";
import { SelectMenu } from "../../design-system";

interface VorkStudioCardProps {
  onApplied?: () => void;
}

type OutputFormatId = "wallpaper-1080" | "wallpaper-2k" | "banner-1600" | "badge-1024" | "preview-720";

const OUTPUT_FORMATS: Record<
  OutputFormatId,
  { label: string; resolution: [number, number]; autoApplyWallpaper: boolean; ctaLabel: string }
> = {
  "wallpaper-1080": {
    label: "桌面壁纸 · 16:9 (1920×1080)",
    resolution: [1920, 1080],
    autoApplyWallpaper: true,
    ctaLabel: "启动 Metal 光追并设为壁纸",
  },
  "wallpaper-2k": {
    label: "超清壁纸 · 2K (2560×1440)",
    resolution: [2560, 1440],
    autoApplyWallpaper: true,
    ctaLabel: "渲染 2K 壁纸并应用",
  },
  "banner-1600": {
    label: "主页 / GitHub 封面 · 16:9 (1600×900)",
    resolution: [1600, 900],
    autoApplyWallpaper: false,
    ctaLabel: "生成 3D 职业主页封面",
  },
  "badge-1024": {
    label: "3D 立体徽章 · 1:1 (1024×1024)",
    resolution: [1024, 1024],
    autoApplyWallpaper: false,
    ctaLabel: "生成 1:1 个人 3D 徽章",
  },
  "preview-720": {
    label: "快速试光 · 720P (1280×720)",
    resolution: [1280, 720],
    autoApplyWallpaper: false,
    ctaLabel: "快速光追预览",
  },
};

const MATERIAL_OPTIONS: {
  id: VorkMaterialStyle;
  label: string;
  swatch: string;
}[] = [
  { id: "gold", label: "香槟流金", swatch: "linear-gradient(135deg, #f7d996 0%, #c8943a 100%)" },
  { id: "titanium", label: "拉丝钛银", swatch: "linear-gradient(135deg, #eef2f7 0%, #8d99a8 100%)" },
  { id: "crystal", label: "色散水晶", swatch: "linear-gradient(135deg, #e0f7ff 0%, #c7b8ff 52%, #ffd7e6 100%)" },
  { id: "obsidian", label: "曜石青辉", swatch: "linear-gradient(135deg, #1b2434 0%, #15b8d9 100%)" },
];

const QUICK_TITLES = ["BETTER ME", "ENGINEER", "ARCHITECT", "迈向更好"];

const PRESET_THUMB_FALLBACK: Record<string, string> = {
  personal_monogram: "/wallpapers/thumbs/vork_personal_monogram.jpg?v=3",
  quantum_prism: "/wallpapers/thumbs/vork_quantum_prism.jpg?v=3",
  sunset_solitude: "/wallpapers/thumbs/vork_sunset_solitude.jpg?v=3",
  cyber_neon: "/wallpapers/thumbs/vork_cyber_neon.jpg?v=3",
};

export function VorkStudioCard({ onApplied }: VorkStudioCardProps) {
  const { change } = useDesktopWallpaper();
  const [status, setStatus] = useState<VorkStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<string>("personal_monogram");
  const [outputFormat, setOutputFormat] = useState<OutputFormatId>("wallpaper-1080");
  const [quality, setQuality] = useState<"std/path" | "std/final">("std/path");
  const [customTitle, setCustomTitle] = useState("BETTER ME");
  const [customSubtitle, setCustomSubtitle] = useState("CRAFT · ARCHITECTURE · 2026");
  const [materialStyle, setMaterialStyle] = useState<VorkMaterialStyle>("gold");
  const [rendering, setRendering] = useState(false);
  const [applyingWallpaper, setApplyingWallpaper] = useState(false);
  const [appliedToWallpaper, setAppliedToWallpaper] = useState(false);
  const [renderResult, setRenderResult] = useState<VorkRenderResponse | null>(null);
  const [renderBlob, setRenderBlob] = useState<Blob | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadStatus = async (signal?: AbortSignal) => {
    setStatusLoading(true);
    setErrorMessage(null);
    try {
      const data = await fetchVorkStatus(signal);
      if (signal?.aborted) return;
      setStatus(data);
      if (data.presets.length > 0 && !data.presets.some((p) => p.id === selectedPreset)) {
        setSelectedPreset(data.presets[0]!.id);
      }
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setStatus(null);
      setErrorMessage(err instanceof Error ? err.message : "无法读取本机 vork 渲染引擎状态");
    } finally {
      if (!signal?.aborted) setStatusLoading(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentPreset = status?.presets.find((p) => p.id === selectedPreset);
  const isCustomizable = selectedPreset === "personal_monogram" || Boolean(currentPreset?.supportsCustomization);
  const formatSpec = OUTPUT_FORMATS[outputFormat];

  const applyBlobAsWallpaper = async (blob: Blob, name: string) => {
    setApplyingWallpaper(true);
    try {
      const file = new File([blob], `${name}.png`, { type: "image/png" });
      await change(() => prepareWallpaper(file));
      setAppliedToWallpaper(true);
      onApplied?.();
    } finally {
      setApplyingWallpaper(false);
    }
  };

  const handleStartRender = async () => {
    if (rendering) return;
    setRendering(true);
    setErrorMessage(null);
    setAppliedToWallpaper(false);
    try {
      const { response, blob } = await triggerVorkRender({
        presetId: selectedPreset,
        resolution: formatSpec.resolution,
        profile: quality,
        samples:
          quality === "std/path"
            ? outputFormat === "wallpaper-2k"
              ? 12
              : outputFormat === "wallpaper-1080" || outputFormat === "banner-1600"
                ? 16
                : 24
            : undefined,
        customText: isCustomizable
          ? {
              title: customTitle.trim() || "BETTER ME",
              subtitle: customSubtitle.trim(),
              materialStyle,
            }
          : undefined,
      });
      setRenderResult(response);
      setRenderBlob(blob);

      if (formatSpec.autoApplyWallpaper) {
        const presetSlug = selectedPreset || "vork-3d-render";
        await applyBlobAsWallpaper(blob, presetSlug);
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "渲染失败，请检查 GPU 运行状态");
    } finally {
      setRendering(false);
    }
  };

  const handleDownloadPng = () => {
    if (!renderBlob) return;
    const url = URL.createObjectURL(renderBlob);
    const link = document.createElement("a");
    const slug = (isCustomizable ? customTitle.trim() : selectedPreset)
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/gi, "-")
      .replace(/^-|-$/g, "") || "betterme-3d";
    link.href = url;
    link.download = `betterme-${slug}-${outputFormat}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="os-vork-studio-card">
      <div className="os-vork-header">
        <div className="os-vork-title-wrap">
          <div className="os-vork-badge">
            <Sparkles size={13} className="os-vork-badge-icon" />
            <span>本地 Metal GPU 3D 物理光追工坊</span>
          </div>
          <h4 className="os-vork-title">vork 3D 个人品牌与桌面视觉工坊</h4>
          <p className="os-vork-subtitle">
            由本机 Apple Silicon Metal GPU 执行 OpenPBR 完整路径追踪与 AgX 电影调色，一键定制专属 3D 桌面壁纸、个人职业主页 / GitHub 封面图与 1:1 立体铭牌徽章，全程本地离线渲染。
          </p>
        </div>

        <div className="os-vork-status-pill">
          <span className="os-vork-pulse-dot" />
          <div className="os-vork-device-info">
            <span className="os-vork-engine-name">{status?.engine ?? "vork 渲染引擎"}</span>
            <small className="os-vork-gpu-name">
              {status ? (status.available ? status.device : "未检测到本机 vork 可执行文件") : "等待 Agent Host 状态"}
            </small>
          </div>
          <button
            type="button"
            className="os-vork-refresh-btn"
            onClick={() => { void loadStatus(); }}
            disabled={statusLoading}
            aria-label="刷新引擎状态"
            title="刷新引擎状态"
          >
            <RefreshCw size={12} className={statusLoading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* Visual 3D Scene Gallery Picker */}
      <div className="os-vork-scene-section">
        <label className="os-vork-section-label">
          选择开源旗舰级 3D 物理光追场景（支持弯曲时空光线传播、Slang 程序化材质、32-bit HDR 与 7 级 Karis 辉光色散）：
        </label>
        <div className="os-vork-scene-grid">
          {(status?.presets || []).map((preset) => {
            const isSelected = selectedPreset === preset.id;
            const packagedThumb = PRESET_THUMB_FALLBACK[preset.id];
            const thumbSrc = packagedThumb ? publicAssetUrl(packagedThumb) : preset.thumb;
            return (
              <button
                key={preset.id}
                type="button"
                className={`os-vork-scene-card ${isSelected ? "is-selected" : ""}`}
                onClick={() => setSelectedPreset(preset.id)}
              >
                {thumbSrc && (
                  <div className="os-vork-scene-thumb-wrap">
                    <img
                      src={thumbSrc}
                      alt={preset.name}
                      loading="lazy"
                      className="os-vork-scene-thumb"
                    />
                    <span className="os-vork-scene-cat-pill">{preset.category}</span>
                    {isSelected && (
                      <span className="os-vork-scene-check" aria-hidden="true">
                        <Check size={11} strokeWidth={3} />
                      </span>
                    )}
                  </div>
                )}
                <div className="os-vork-scene-meta">
                  <strong className="os-vork-scene-name">{preset.name}</strong>
                  <p className="os-vork-scene-desc">{preset.description}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Personal 3D Brand Monogram Customizer */}
      {isCustomizable && (
        <div className="os-vork-customizer">
          <div className="os-vork-customizer-head">
            <Type size={13} />
            <span>定制你的专属 3D 铭牌文字与物理材质（支持中英文倒角立体字）</span>
          </div>
          <div className="os-vork-customizer-fields">
            <label className="os-vork-field">
              <span>主铭文（姓名 / 角色 / 标语）</span>
              <input
                type="text"
                maxLength={24}
                value={customTitle}
                disabled={rendering}
                placeholder="例如 BETTER ME / ENGINEER / 迈向更好"
                onChange={(event) => setCustomTitle(event.target.value)}
              />
              <div className="os-vork-quick-chips">
                {QUICK_TITLES.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={rendering}
                    className={`os-vork-chip ${customTitle.trim() === chip ? "is-active" : ""}`}
                    onClick={() => setCustomTitle(chip)}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </label>

            <label className="os-vork-field">
              <span>副铭文（可选 · 雕刻于底座上方）</span>
              <input
                type="text"
                maxLength={40}
                value={customSubtitle}
                disabled={rendering}
                placeholder="例如 SENIOR ENGINEER · 2026（留空可隐藏）"
                onChange={(event) => setCustomSubtitle(event.target.value)}
              />
            </label>
          </div>

          <div className="os-vork-material-row">
            <span className="os-vork-material-label">OpenPBR 材质：</span>
            <div className="os-vork-material-list" role="radiogroup" aria-label="OpenPBR 物理材质">
              {MATERIAL_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={materialStyle === opt.id}
                  disabled={rendering}
                  className={`os-vork-material-pill ${materialStyle === opt.id ? "is-active" : ""}`}
                  onClick={() => setMaterialStyle(opt.id)}
                >
                  <span className="os-vork-swatch" style={{ background: opt.swatch }} aria-hidden="true" />
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Output Purpose, Quality & Render Action Bar */}
      <div className="os-vork-action-bar">
        <div className="os-vork-options">
          <div className="os-vork-res-label">
            <span>用途与画幅：</span>
            <SelectMenu
              ariaLabel="用途与画幅"
              value={outputFormat}
              disabled={rendering}
              options={Object.entries(OUTPUT_FORMATS).map(([id, spec]) => ({
                value: id,
                label: spec.label,
              }))}
              onChange={(nextValue) => setOutputFormat(nextValue as OutputFormatId)}
            />
          </div>
          <div className="os-vork-res-label">
            <span>光追画质：</span>
            <SelectMenu
              ariaLabel="光追画质"
              value={quality}
              disabled={rendering}
              options={[
                { value: "std/path", label: "电影精追 (std/path · 色散与光影)" },
                { value: "std/final", label: "极速直出 (std/final · 约 5 秒)" },
              ]}
              onChange={(nextValue) => setQuality(nextValue as "std/path" | "std/final")}
            />
          </div>
        </div>

        <button
          type="button"
          className="os-vork-render-btn"
          onClick={handleStartRender}
          disabled={rendering || !status?.available}
        >
          {rendering ? (
            <>
              <Loader2 size={15} className="animate-spin" />
              <span>Metal GPU 正在执行路径追踪与 AI 降噪…</span>
            </>
          ) : (
            <>
              <Play size={14} fill="currentColor" />
              <span>{formatSpec.ctaLabel}</span>
            </>
          )}
        </button>
      </div>

      {/* Rendered Cinema Result Preview with Apply & Download */}
      {renderResult && !rendering && (
        <div className="os-vork-result-stage">
          <div className="os-vork-result-media">
            <img
              src={renderResult.dataUrl}
              alt="vork 3D 光追渲染成品"
              className="os-vork-result-img"
            />
          </div>
          <div className="os-vork-result-footer">
            <div className="os-vork-success-text">
              <strong>
                <CheckCircle2 size={14} className="inline-block mr-1 align-[-2px]" />
                Metal 3D 光追渲染完成！
              </strong>
              <span>
                耗时 {(renderResult.durationMs / 1000).toFixed(1)} 秒 · {renderResult.resolution.join("×")} · {renderResult.gpuDevice}
              </span>
            </div>
            <div className="os-vork-result-actions">
              <button
                type="button"
                className="os-vork-result-btn"
                disabled={applyingWallpaper || appliedToWallpaper || !renderBlob}
                onClick={() => {
                  if (renderBlob) void applyBlobAsWallpaper(renderBlob, selectedPreset);
                }}
              >
                <ImageIcon size={13} />
                <span>{appliedToWallpaper ? "已设为当前壁纸" : applyingWallpaper ? "应用中…" : "设为桌面壁纸"}</span>
              </button>
              <button
                type="button"
                className="os-vork-result-btn is-primary"
                disabled={!renderBlob}
                onClick={handleDownloadPng}
              >
                <Download size={13} />
                <span>下载高清 PNG</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {errorMessage && (
        <div className="os-vork-error-banner">
          <AlertCircle size={16} className="text-rose-400 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
    </div>
  );
}
