import os from "node:os";
import type { AndroidMirrorStatus } from "./android-scrcpy.js";

export type MirrorPermissionState = "granted" | "denied" | "unknown";
export type MirrorLaunchTarget = "iphone-mirroring" | "quicktime";
export type MirrorPrivacyPane = "screen-recording" | "accessibility";

export interface UsbIosDevice {
  name: string;
  serialSuffix?: string;
  productId?: string;
}

export interface IosStreamEngineStatus {
  screenCaptureKitAvailable: boolean;
  helperBinaryReady: boolean;
  windowId?: number;
  windowBounds?: { width: number; height: number } | null;
}

export interface HostDeviceMirrorStatus {
  platform: string;
  iphoneMirroringAppInstalled: boolean;
  iphoneMirroringRunning: boolean;
  iphoneMirroringWindowFound: boolean;
  iphoneMirroringBundleId: "com.apple.ScreenContinuity";
  quickTimeInstalled: boolean;
  usbIosDevices: UsbIosDevice[];
  permissions: {
    screenRecording: MirrorPermissionState;
    accessibility: MirrorPermissionState;
  };
  iosStreamEngine: IosStreamEngineStatus;
  android: AndroidMirrorStatus;
  checkedAt: number;
}

/**
 * macOS 13.0 Ventura corresponds to Darwin kernel >= 22.0.0
 * (and ScreenCaptureKit originally shipped in macOS 12.3 = Darwin 21.4).
 */
export function isDarwinScreenCaptureKitSupported(
  platform: NodeJS.Platform = process.platform,
  release: string = os.release(),
): boolean {
  if (platform !== "darwin") return false;
  const parts = release.split(".").map((part) => Number.parseInt(part, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  if (!Number.isFinite(major)) return false;
  return major > 21 || (major === 21 && minor >= 4);
}

function maskSerialSuffix(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/[^A-Za-z0-9]/g, "");
  if (cleaned.length < 4) return undefined;
  return cleaned.slice(-4);
}

function normalizeProductId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const match = raw.trim().match(/0x[0-9a-fA-F]+/);
  return match ? match[0].toLowerCase() : undefined;
}

function isAppleIosUsbNode(node: Record<string, unknown>): boolean {
  const rawName = typeof node._name === "string" ? node._name.trim() : "";
  if (!rawName || !/\b(?:iPhone|iPad)\b/i.test(rawName)) {
    return false;
  }
  const vendor = typeof node.vendor_id === "string" ? node.vendor_id : "";
  const manufacturer = typeof node.manufacturer === "string" ? node.manufacturer : "";
  const productId = normalizeProductId(node.product_id) ?? "";

  if (vendor || manufacturer) {
    return /0x05ac|apple_vendor_id|apple/i.test(vendor) || /apple/i.test(manufacturer);
  }
  return /^0x12[0-9a-f]{2}$/i.test(productId);
}

export function parseSystemProfilerUsbIosDevices(stdout: string): UsbIosDevice[] {
  if (!stdout.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rootItems = (parsed as { SPUSBDataType?: unknown }).SPUSBDataType;
  if (!Array.isArray(rootItems)) return [];

  const found: UsbIosDevice[] = [];
  const seen = new Set<string>();

  const walk = (items: unknown[], depth: number): void => {
    if (depth > 16) return;
    for (const entry of items) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (isAppleIosUsbNode(record)) {
        const name = String(record._name).trim();
        const rawSerial = typeof record.serial_num === "string" ? record.serial_num.trim() : "";
        const serialSuffix = maskSerialSuffix(rawSerial);
        const productId = normalizeProductId(record.product_id);
        const dedupeKey = rawSerial
          ? `serial:${rawSerial}`
          : `device:${name}:${productId ?? ""}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          const device: UsbIosDevice = { name };
          if (serialSuffix) device.serialSuffix = serialSuffix;
          if (productId) device.productId = productId;
          found.push(device);
        }
      }
      if (Array.isArray(record._items)) {
        walk(record._items, depth + 1);
      }
    }
  };

  walk(rootItems, 0);
  return found;
}
