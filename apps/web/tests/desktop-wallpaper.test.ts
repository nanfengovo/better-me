import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { test } from "node:test";
import "fake-indexeddb/auto";
import {
  WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE,
  WALLPAPER_LIVE_CHANGED_EVENT,
  WALLPAPER_LIVE_PLAY_KEY,
  WALLPAPER_MAX_BYTES,
  WALLPAPER_VIDEO_MAX_BYTES,
  WALLPAPER_VIDEO_RATE_CHANGED_EVENT,
  WALLPAPER_VIDEO_RATE_KEY,
  clampWallpaperVideoRate,
  detectWallpaperMediaKind,
  prepareWallpaper,
  readWallpaper,
  readWallpaperLivePlay,
  readWallpaperVideoRate,
  validateWallpaperFile,
  writeWallpaper,
  writeWallpaperLivePlay,
  writeWallpaperVideoRate,
  type LocalWallpaper,
} from "../src/lib/desktop-wallpaper";
import { WALLPAPER_VIDEO_PLAYBACK_RATE, applySlowAerialRate } from "../src/components/desktop/DesktopShell-wallpaper-url";
import { PRESET_WALLPAPERS, WALLPAPER_CATEGORIES } from "../src/lib/preset-wallpapers";

test("original image bytes and 8K dimensions survive storage, fit changes and preset switching", async () => {
  const blob = new Blob([new Uint8Array([1, 3, 9, 27])], { type: "image/png" });
  const value: LocalWallpaper = { blob, width: 7680, height: 4320, name: "8k.png", enabled: true, fit: "cover" };
  await writeWallpaper(value);
  const loaded = (await readWallpaper())!;
  assert.equal(loaded.width, 7680);
  assert.equal(loaded.height, 4320);
  assert.deepEqual(await loaded.blob.arrayBuffer(), await blob.arrayBuffer());
  await writeWallpaper({ ...loaded, fit: "contain", enabled: false });
  const disabled = (await readWallpaper())!;
  assert.equal(disabled.fit, "contain");
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.blob.size, blob.size);
  await writeWallpaper(null);
  assert.equal(await readWallpaper(), null);
});

test("rejects unsupported, empty and oversized images", () => {
  assert.throws(() => validateWallpaperFile(new Blob(["<svg />"], { type: "image/svg+xml" })), /请选择/);
  assert.throws(() => validateWallpaperFile(new Blob([], { type: "image/png" })), /不能为空/);
  assert.throws(() => validateWallpaperFile({ type: "image/jpeg", size: 51 * 1024 * 1024 } as Blob), /50 MB/);
  assert.doesNotThrow(() => validateWallpaperFile(new Blob(["image"], { type: "image/avif" })));
});

test("validates MP4, WebM and QuickTime MOV live video files up to 150 MB and persists mediaKind", async () => {
  assert.equal(WALLPAPER_MAX_BYTES, 50 * 1024 * 1024);
  assert.equal(WALLPAPER_VIDEO_MAX_BYTES, 150 * 1024 * 1024);

  for (const mime of ["video/mp4", "video/webm", "video/quicktime"]) {
    assert.doesNotThrow(() => validateWallpaperFile(new Blob(["ftypmp42"], { type: mime })));
  }
  // Empty-MIME local macOS Aerial .mov / .mp4 / .webm files (common in Chromium/Electron)
  for (const ext of ["aerial.mov", "AERIAL.MOV", "clip.mp4", "clip.webm"]) {
    const emptyMimeVideo = new File(["ftypqt  "], ext, { type: "" });
    assert.equal(detectWallpaperMediaKind(emptyMimeVideo), "video");
    assert.doesNotThrow(() => validateWallpaperFile(emptyMimeVideo));
  }
  assert.throws(() => validateWallpaperFile(new File(["<svg/>"], "vector.svg", { type: "" })), /请选择/);
  assert.throws(() => validateWallpaperFile(new File(["<svg/>"], "spoof.mov", { type: "image/svg+xml" })), /请选择/);
  assert.throws(
    () => validateWallpaperFile({ name: "huge.mov", type: "", size: 151 * 1024 * 1024 } as unknown as Blob),
    /动态视频不能超过 150 MB。/,
  );
  assert.throws(() => validateWallpaperFile(new Blob([], { type: "video/mp4" })), /不能为空/);
  assert.throws(
    () => validateWallpaperFile({ type: "video/mp4", size: 151 * 1024 * 1024 } as Blob),
    /动态视频不能超过 150 MB。/,
  );

  const videoBlob = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], { type: "video/mp4" });
  const videoEntry: LocalWallpaper = {
    blob: videoBlob,
    width: 3840,
    height: 2160,
    name: "sequoia-aerial.mp4",
    enabled: true,
    fit: "cover",
    mediaKind: "video",
  };
  await writeWallpaper(videoEntry);
  const stored = (await readWallpaper())!;
  assert.equal(stored.mediaKind, "video");
  assert.equal(stored.width, 3840);
  assert.equal(stored.height, 2160);
  await writeWallpaper(null);
  assert.equal(await readWallpaper(), null);

  assert.equal(WALLPAPER_LIVE_PLAY_KEY, "betterme.desktop.wallpaper.livePlay");
  assert.equal(readWallpaperLivePlay(true), true);
  assert.equal(readWallpaperLivePlay(false), false);
});

test("prepareWallpaper probes video metadata dimensions with URL cleanup and writeWallpaperLivePlay dispatches sync event", async () => {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const revoked: string[] = [];
  const dispatched: string[] = [];
  const store = new Map<string, string>();

  URL.createObjectURL = () => "blob:BetterMe-live-aerial-test";
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      createElement(tag: string) {
        assert.equal(tag, "video");
        const el: {
          preload: string;
          muted: boolean;
          playsInline: boolean;
          videoWidth: number;
          videoHeight: number;
          onloadedmetadata: null | (() => void);
          onerror: null | (() => void);
          removeAttribute: () => void;
          load: () => void;
          src?: string;
        } = {
          preload: "",
          muted: false,
          playsInline: false,
          videoWidth: 3840,
          videoHeight: 2160,
          onloadedmetadata: null,
          onerror: null,
          removeAttribute() {},
          load() {},
        };
        Object.defineProperty(el, "src", {
          set() {
            queueMicrotask(() => el.onloadedmetadata?.());
          },
        });
        return el;
      },
    },
  });

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => {
          store.set(key, val);
        },
      },
      CustomEvent,
      dispatchEvent: (evt: Event) => {
        dispatched.push(evt.type);
        return true;
      },
    },
  });

  try {
    const file = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])], "sequoia-aerial.mp4", {
      type: "video/mp4",
    });
    const prepared = await prepareWallpaper(file);
    assert.equal(prepared.mediaKind, "video");
    assert.equal(prepared.width, 3840);
    assert.equal(prepared.height, 2160);
    assert.equal(prepared.fit, "cover");
    assert.equal(prepared.enabled, true);
    assert.deepEqual(revoked, ["blob:BetterMe-live-aerial-test"]);

    // Empty-MIME .mov also routes through video prober instead of Image()
    const movFile = new File([new Uint8Array([0, 0, 0, 20, 102, 116, 121, 112])], "sequoia.mov", { type: "" });
    const preparedMov = await prepareWallpaper(movFile);
    assert.equal(preparedMov.mediaKind, "video");
    assert.equal(preparedMov.width, 3840);
    assert.equal(revoked.length, 2);

    // Error path: video.onerror detaches handlers, clears timeout, and revokes URL
    let lastVideo: { onloadedmetadata: unknown; onerror: unknown } | undefined;
    (globalThis.document as { createElement: (tag: string) => unknown }).createElement = () => {
      const el = {
        preload: "",
        muted: false,
        playsInline: false,
        videoWidth: 0,
        videoHeight: 0,
        onloadedmetadata: null as null | (() => void),
        onerror: null as null | (() => void),
        removeAttribute() {},
        load() {},
      };
      lastVideo = el;
      Object.defineProperty(el, "src", {
        set() {
          queueMicrotask(() => el.onerror?.());
        },
      });
      return el;
    };
    await assert.rejects(() => prepareWallpaper(movFile), /无法解码动态视频/);
    assert.equal(lastVideo?.onloadedmetadata, null);
    assert.equal(lastVideo?.onerror, null);
    assert.equal(revoked.length, 3);

    // Synchronous src setter throw also cleans up timer and revokes URL
    (globalThis.document as { createElement: (tag: string) => unknown }).createElement = () => {
      const el = {
        preload: "",
        muted: false,
        playsInline: false,
        onloadedmetadata: null as null | (() => void),
        onerror: null as null | (() => void),
        removeAttribute() {},
        load() {},
      };
      lastVideo = el;
      Object.defineProperty(el, "src", {
        set() {
          throw new Error("sync src error");
        },
      });
      return el;
    };
    await assert.rejects(() => prepareWallpaper(movFile), /sync src error/);
    assert.equal(lastVideo?.onloadedmetadata, null);
    assert.equal(lastVideo?.onerror, null);
    assert.equal(revoked.length, 4);

    writeWallpaperLivePlay(false);
    assert.equal(store.get(WALLPAPER_LIVE_PLAY_KEY), "false");
    assert.equal(readWallpaperLivePlay(true), false);
    writeWallpaperLivePlay(true);
    assert.equal(readWallpaperLivePlay(false), true);
    assert.deepEqual(dispatched, [WALLPAPER_LIVE_CHANGED_EVENT, WALLPAPER_LIVE_CHANGED_EVENT]);
  } finally {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc);
    else Reflect.deleteProperty(globalThis, "document");
    if (prevWin) Object.defineProperty(globalThis, "window", prevWin);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("live aerial category and packaged Sequoia aerial MP4 + poster + thumbnail assets are complete", () => {
  assert.equal(WALLPAPER_CATEGORIES[0]?.id, "all");
  assert.equal(WALLPAPER_CATEGORIES[1]?.id, "live");
  assert.equal(WALLPAPER_CATEGORIES[1]?.name.zh, "🎬 动态航拍");

  const [dynamicSequoia, canopyAerial, mistAerial] = PRESET_WALLPAPERS;
  assert.equal(dynamicSequoia?.id, "macos-sequoia-dynamic");
  assert.equal(dynamicSequoia?.category, "live");
  assert.equal(dynamicSequoia?.isLiveVideo, true);
  assert.equal(dynamicSequoia?.videoUrl, "/wallpapers/sequoia-sunrise-aerial.mp4");
  assert.equal(dynamicSequoia?.darkVideoUrl, "/wallpapers/sequoia-night-aerial.mp4");

  assert.equal(canopyAerial?.id, "sequoia-canopy-aerial");
  assert.equal(canopyAerial?.category, "live");
  assert.equal(canopyAerial?.isLiveVideo, true);
  assert.equal(canopyAerial?.url, "/wallpapers/sequoia-canopy-aerial.mp4");

  assert.equal(mistAerial?.id, "sequoia-mist-aerial");
  assert.equal(mistAerial?.category, "live");
  assert.equal(mistAerial?.isLiveVideo, true);
  assert.equal(mistAerial?.url, "/wallpapers/sequoia-mist-aerial.mp4");

  const staticSunrise = PRESET_WALLPAPERS.find((item) => item.id === "sequoia-sunrise");
  const staticTwilight = PRESET_WALLPAPERS.find((item) => item.id === "sequoia-twilight");
  assert.equal(staticSunrise?.category, "nature");
  assert.equal(staticTwilight?.category, "nature");

  for (const name of [
    "sequoia-sunrise-aerial",
    "sequoia-night-aerial",
    "sequoia-canopy-aerial",
    "sequoia-mist-aerial",
  ]) {
    const mp4 = statSync(new URL(`../public/wallpapers/${name}.mp4`, import.meta.url));
    const poster = statSync(new URL(`../public/wallpapers/${name}.jpg`, import.meta.url));
    const thumb = statSync(new URL(`../public/wallpapers/thumbs/${name}.jpg`, import.meta.url));
    assert.ok(mp4.size > 100_000, `${name}.mp4 should be non-empty encoded video`);
    assert.ok(poster.size > 10_000, `${name}.jpg poster should be non-empty`);
    assert.ok(thumb.size > 2_000, `thumbs/${name}.jpg should be non-empty`);
  }
});

test("custom video playback rate defaults to 1.0x, clamps safely, dispatches sync event, and leaves preset aerial rate at 0.72x", () => {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");
  const store = new Map<string, string>();
  const events: Array<{ type: string; detail: unknown }> = [];

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => {
          store.set(key, val);
        },
      },
      CustomEvent,
      dispatchEvent: (evt: Event) => {
        events.push({ type: evt.type, detail: (evt as CustomEvent).detail });
        return true;
      },
    },
  });

  try {
    assert.equal(WALLPAPER_CUSTOM_VIDEO_DEFAULT_RATE, 1);
    assert.equal(WALLPAPER_VIDEO_PLAYBACK_RATE, 0.72);
    assert.equal(readWallpaperVideoRate(), 1);

    assert.equal(clampWallpaperVideoRate(Number.NaN), 1);
    assert.equal(clampWallpaperVideoRate(0.1), 0.25);
    assert.equal(clampWallpaperVideoRate(5), 2);
    assert.equal(clampWallpaperVideoRate(0.723), 0.72);

    writeWallpaperVideoRate(1.25);
    assert.equal(store.get(WALLPAPER_VIDEO_RATE_KEY), "1.25");
    assert.equal(readWallpaperVideoRate(), 1.25);

    writeWallpaperVideoRate(9);
    assert.equal(store.get(WALLPAPER_VIDEO_RATE_KEY), "2");
    assert.equal(readWallpaperVideoRate(), 2);

    assert.deepEqual(events, [
      { type: WALLPAPER_VIDEO_RATE_CHANGED_EVENT, detail: 1.25 },
      { type: WALLPAPER_VIDEO_RATE_CHANGED_EVENT, detail: 2 },
    ]);

    store.set(WALLPAPER_VIDEO_RATE_KEY, "not-a-number");
    assert.equal(readWallpaperVideoRate(), 1);

    const mockVideo = { defaultPlaybackRate: 0, playbackRate: 0 } as unknown as HTMLVideoElement;
    applySlowAerialRate(mockVideo);
    assert.equal(mockVideo.defaultPlaybackRate, 0.72);
    assert.equal(mockVideo.playbackRate, 0.72);

    applySlowAerialRate(mockVideo, 1);
    assert.equal(mockVideo.defaultPlaybackRate, 1);
    assert.equal(mockVideo.playbackRate, 1);
  } finally {
    if (prevWin) Object.defineProperty(globalThis, "window", prevWin);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
