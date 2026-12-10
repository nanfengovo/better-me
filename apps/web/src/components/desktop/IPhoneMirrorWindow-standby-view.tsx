import type { Dispatch, FormEvent, SetStateAction } from "react";
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  Smartphone,
  Usb,
  Wifi,
} from "lucide-react";
import type {
  UnifiedMirrorEnvironmentStatus,
  UsbVideoInputOption,
} from "../../services/iphone-mirror-client";
import type { StandbyTab } from "./IPhoneMirrorWindow-geometry-storage";

export function IPhoneMirrorStandbyView({
  standbyTab,
  setStandbyTab,
  inlineNotice,
  setInlineNotice,
  envStatus,
  iosStatusLine,
  connectingTarget,
  probing,
  screenRecDenied,
  axDenied,
  wifiExpanded,
  setWifiExpanded,
  wifiAddress,
  setWifiAddress,
  wifiConnecting,
  wifiFeedback,
  videoInputs,
  selectedVideoDeviceId,
  setSelectedVideoDeviceId,
  onConnectIphonePrimary,
  onWebPickerFallback,
  onOpenPrivacy,
  onRefreshEnvironment,
  onConnectAndroidDevice,
  onAndroidWifiSubmit,
  onConnectUsb,
  collectorOpen,
  onToggleCollector,
  t,
}: {
  standbyTab: StandbyTab;
  setStandbyTab: Dispatch<SetStateAction<StandbyTab>>;
  inlineNotice: string | null;
  setInlineNotice: Dispatch<SetStateAction<string | null>>;
  envStatus: UnifiedMirrorEnvironmentStatus;
  iosStatusLine: string;
  connectingTarget: string | null;
  probing: boolean;
  screenRecDenied: boolean;
  axDenied: boolean;
  wifiExpanded: boolean;
  setWifiExpanded: Dispatch<SetStateAction<boolean>>;
  wifiAddress: string;
  setWifiAddress: Dispatch<SetStateAction<string>>;
  wifiConnecting: boolean;
  wifiFeedback: { tone: "ok" | "error"; text: string } | null;
  videoInputs: UsbVideoInputOption[];
  selectedVideoDeviceId: string;
  setSelectedVideoDeviceId: Dispatch<SetStateAction<string>>;
  onConnectIphonePrimary: () => void;
  onWebPickerFallback: () => void;
  onOpenPrivacy: (pane: "screen-recording" | "accessibility") => Promise<void>;
  onRefreshEnvironment: () => void;
  onConnectAndroidDevice: (serial: string) => void;
  onAndroidWifiSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  onConnectUsb: () => void;
  collectorOpen?: boolean;
  onToggleCollector?: () => void;
  t: (zh: string, en: string) => string;
}) {
  return (
    <div className="os-iphone-standby">
      <div className="os-iphone-segmented" role="tablist" aria-label={t("镜像模式切换", "Mirror mode")}>
        <button
          type="button"
          role="tab"
          className="os-iphone-seg-btn"
          aria-selected={standbyTab === "ios"}
          onClick={() => {
            setStandbyTab("ios");
            setInlineNotice(null);
          }}
        >
          iPhone
        </button>
        <button
          type="button"
          role="tab"
          className="os-iphone-seg-btn"
          aria-selected={standbyTab === "android"}
          onClick={() => {
            setStandbyTab("android");
            setInlineNotice(null);
          }}
        >
          Android
          {envStatus.android.devices.some((d) => d.state === "device") && (
            <span className="os-iphone-seg-dot" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          role="tab"
          className="os-iphone-seg-btn"
          aria-selected={standbyTab === "usb"}
          onClick={() => {
            setStandbyTab("usb");
            setInlineNotice(null);
          }}
        >
          USB
        </button>
      </div>

      {inlineNotice && (
        <div className="os-iphone-inline-alert" role="status">
          <ShieldAlert size={12} />
          <span>{inlineNotice}</span>
        </div>
      )}

      {standbyTab === "ios" && (
        <div className="os-iphone-continuity-panel" role="tabpanel" aria-label="iPhone Continuity">
          <div className="os-iphone-hero">
            <div className={`os-iphone-outline-glow${connectingTarget ? " is-pulsing" : ""}`} aria-hidden="true">
              <svg width="64" height="122" viewBox="0 0 64 122" fill="none">
                <rect x="2" y="2" width="60" height="118" rx="14" stroke="url(#ios-outline-grad)" strokeWidth="1.6" />
                <rect x="23" y="9.5" width="18" height="4.5" rx="2.25" fill="rgba(255,255,255,0.22)" />
                <rect x="22" y="112" width="20" height="2.2" rx="1.1" fill="rgba(255,255,255,0.28)" />
                <defs>
                  <linearGradient id="ios-outline-grad" x1="32" y1="2" x2="32" y2="120" gradientUnits="userSpaceOnUse">
                    <stop stopColor="rgba(125,211,252,0.85)" />
                    <stop offset="0.55" stopColor="rgba(148,163,184,0.34)" />
                    <stop offset="1" stopColor="rgba(10,132,255,0.52)" />
                  </linearGradient>
                </defs>
              </svg>
            </div>

            <h3 className="os-iphone-hero-title">{t("iPhone 镜像", "iPhone Mirroring")}</h3>
            <p className="os-iphone-hero-status" data-ready={envStatus.iphoneMirroringWindowFound ? "true" : undefined}>
              {envStatus.iphoneMirroringWindowFound && <span className="os-iphone-ready-dot" aria-hidden="true" />}
              <span>{iosStatusLine}</span>
            </p>
          </div>

          <div className="os-iphone-hero-actions">
            <button
              type="button"
              className="os-iphone-cta-apple"
              disabled={connectingTarget !== null}
              onClick={onConnectIphonePrimary}
            >
              {connectingTarget === "ios-continuity" || connectingTarget === "ios-electron" ? (
                <Loader2 size={14} className="is-spinning" />
              ) : (
                <Smartphone size={14} />
              )}
              <span>
                {connectingTarget === "ios-continuity" || connectingTarget === "ios-electron"
                  ? t("正在连接…", "Connecting…")
                  : t("连接 iPhone 镜像", "Connect iPhone Mirroring")}
              </span>
            </button>

            {onToggleCollector && (
              <button
                type="button"
                className="os-iphone-cta-collector"
                aria-pressed={Boolean(collectorOpen)}
                onClick={onToggleCollector}
              >
                <ScanSearch size={13.5} aria-hidden="true" />
                <span>{t("视觉岗位采集 · OpenCV / OCR", "Visual Job Collector · OpenCV / OCR")}</span>
              </button>
            )}

            <button
              type="button"
              className="os-iphone-link-btn"
              disabled={connectingTarget !== null}
              onClick={onWebPickerFallback}
            >
              {t("浏览器选窗兜底", "Browser Window Picker Fallback")}
            </button>
          </div>

          {(screenRecDenied || axDenied) && (
            <div className="os-iphone-perm-pills" role="group" aria-label={t("系统权限授权", "System permissions")}>
              {screenRecDenied && (
                <button
                  type="button"
                  className="os-iphone-perm-pill"
                  aria-label={t("前往授权屏幕录制", "Grant Screen Recording")}
                  onClick={() => void onOpenPrivacy("screen-recording")}
                >
                  <ShieldAlert size={11} />
                  <span>{t("屏幕录制", "Screen Recording")}</span>
                </button>
              )}
              {axDenied && (
                <button
                  type="button"
                  className="os-iphone-perm-pill"
                  aria-label={t("前往授权辅助功能", "Grant Accessibility")}
                  onClick={() => void onOpenPrivacy("accessibility")}
                >
                  <ShieldAlert size={11} />
                  <span>{t("辅助功能", "Accessibility")}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {standbyTab === "android" && (
        <div className="os-iphone-android-panel" role="tabpanel" aria-label="Android Mirror">
          <div className="os-iphone-panel-head">
            <div>
              <h3>{t("Android 设备", "Android Devices")}</h3>
              <p>
                {envStatus.android.scrcpyVersion
                  ? `scrcpy ${envStatus.android.scrcpyVersion} · 60fps`
                  : t("USB / 无线调试 60fps 直连", "USB / Wi-Fi 60fps stream")}
              </p>
            </div>
            <button
              type="button"
              className="os-iphone-icon-btn"
              aria-label={t("刷新 Android 设备", "Refresh Android devices")}
              disabled={probing}
              onClick={onRefreshEnvironment}
            >
              <RefreshCw size={12} className={probing ? "is-spinning" : undefined} />
            </button>
          </div>

          {envStatus.android.devices.length > 0 ? (
            <ul className="os-iphone-device-list">
              {envStatus.android.devices.map((dev) => {
                const ready = dev.state === "device" && envStatus.android.scrcpyInstalled;
                const displayName = dev.model || dev.product || dev.serial;
                return (
                  <li key={dev.serial} className="os-iphone-device-item">
                    <div className="os-iphone-device-meta">
                      <span className="os-iphone-device-name">{displayName}</span>
                      <span className="os-iphone-device-sub">
                        <span className="os-iphone-transport-tag">{dev.transport === "wifi" ? "Wi-Fi" : "USB"}</span>
                        <span>{dev.serial}</span>
                      </span>
                    </div>
                    {ready ? (
                      <button
                        type="button"
                        className="os-iphone-device-connect"
                        disabled={connectingTarget !== null}
                        onClick={() => onConnectAndroidDevice(dev.serial)}
                      >
                        {connectingTarget === dev.serial ? <Loader2 size={12} className="is-spinning" /> : null}
                        <span>{t("连接 60fps 镜像", "Connect 60fps")}</span>
                      </button>
                    ) : (
                      <span className="os-iphone-device-state" data-state={dev.state}>
                        {dev.state === "unauthorized"
                          ? t("请在手机确认允许 USB 调试", "Authorize USB debugging on phone")
                          : !envStatus.android.scrcpyInstalled
                            ? t("缺少 scrcpy", "scrcpy missing")
                            : dev.state}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="os-iphone-empty-card">
              <Smartphone size={20} className="os-iphone-empty-icon" />
              {!envStatus.android.adbInstalled || !envStatus.android.scrcpyInstalled ? (
                <p>
                  {t(
                    `未检测到 ${[!envStatus.android.adbInstalled && "adb", !envStatus.android.scrcpyInstalled && "scrcpy"].filter(Boolean).join(" / ")}，请先安装 Android 调试工具（如 brew install android-platform-tools scrcpy）。`,
                    `Missing ${[!envStatus.android.adbInstalled && "adb", !envStatus.android.scrcpyInstalled && "scrcpy"].filter(Boolean).join(" / ")}. Install android-platform-tools and scrcpy first.`,
                  )}
                </p>
              ) : (
                <p>
                  {t(
                    "连接 USB 数据线并开启开发者「USB 调试」，或在下方通过局域网无线调试直连。",
                    "Plug in via USB with USB Debugging enabled, or connect over Wi-Fi below.",
                  )}
                </p>
              )}
            </div>
          )}

          <div className="os-iphone-wifi-drawer">
            <button
              type="button"
              className="os-iphone-wifi-toggle"
              aria-expanded={wifiExpanded}
              onClick={() => setWifiExpanded((prev) => !prev)}
            >
              <span className="os-iphone-wifi-toggle-label">
                <Wifi size={12} />
                <span>{t("Wi-Fi 无线调试 (IP:端口)", "Wi-Fi Debugging (IP:Port)")}</span>
              </span>
              {wifiExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>

            {wifiExpanded && (
              <form className="os-iphone-wifi-form" onSubmit={(e) => void onAndroidWifiSubmit(e)}>
                <input
                  type="text"
                  className="os-iphone-wifi-input"
                  aria-label={t("Android Wi-Fi 调试地址", "Android Wi-Fi address")}
                  placeholder="192.168.1.88:5555"
                  value={wifiAddress}
                  onChange={(e) => setWifiAddress(e.target.value)}
                />
                <button
                  type="submit"
                  className="os-iphone-wifi-submit"
                  disabled={wifiConnecting || !wifiAddress.trim()}
                >
                  {wifiConnecting ? <Loader2 size={12} className="is-spinning" /> : t("连接", "Connect")}
                </button>
                {wifiFeedback && (
                  <p className={`os-iphone-wifi-feedback is-${wifiFeedback.tone}`} role="status">
                    {wifiFeedback.text}
                  </p>
                )}
              </form>
            )}
          </div>

          {onToggleCollector && (
            <button
              type="button"
              className="os-iphone-cta-collector"
              aria-pressed={Boolean(collectorOpen)}
              onClick={onToggleCollector}
            >
              <ScanSearch size={13.5} aria-hidden="true" />
              <span>{t("视觉岗位采集 · OpenCV / OCR", "Visual Job Collector · OpenCV / OCR")}</span>
            </button>
          )}
        </div>
      )}

      {standbyTab === "usb" && (
        <div className="os-iphone-usb-panel" role="tabpanel" aria-label="USB Video Fallback">
          <div className="os-iphone-panel-head">
            <div>
              <h3>{t("USB 有线视频输入", "USB Video Input")}</h3>
              <p>{t("适用于有线接入的 iPhone / 采集卡画面", "Wired iPhone or UVC capture fallback")}</p>
            </div>
            <button
              type="button"
              className="os-iphone-icon-btn"
              aria-label={t("刷新 USB 视频设备", "Refresh USB video devices")}
              disabled={probing}
              onClick={onRefreshEnvironment}
            >
              <RefreshCw size={12} className={probing ? "is-spinning" : undefined} />
            </button>
          </div>

          {envStatus.usbIosDevices.length > 0 && (
            <div className="os-iphone-usb-chips">
              {envStatus.usbIosDevices.map((dev, idx) => (
                <span key={`${dev.name}-${dev.serialSuffix ?? idx}`} className="os-iphone-usb-chip">
                  {dev.name}
                  {dev.serialSuffix ? ` ···${dev.serialSuffix}` : ""}
                </span>
              ))}
            </div>
          )}

          <div className="os-iphone-select-row">
            <select
              className="os-iphone-device-select"
              aria-label={t("选择 USB 视频输入设备", "Select USB video input device")}
              value={selectedVideoDeviceId}
              onChange={(e) => setSelectedVideoDeviceId(e.target.value)}
            >
              {videoInputs.length === 0 ? (
                <option value="">{t("默认视频输入（授权后显示设备名）", "Default video input")}</option>
              ) : (
                videoInputs.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.isLikelyIos ? `★ ${dev.label}` : dev.label}
                  </option>
                ))
              )}
            </select>
          </div>

          <button
            type="button"
            className="os-iphone-cta-apple"
            disabled={connectingTarget !== null}
            onClick={onConnectUsb}
          >
            {connectingTarget === "usb-video" ? <Loader2 size={14} className="is-spinning" /> : <Usb size={14} />}
            <span>
              {connectingTarget === "usb-video"
                ? t("正在接入 USB 画面…", "Connecting USB…")
                : t("连接 USB 画面", "Connect USB Video")}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
