import type http from "node:http";
import { z } from "zod";
import type { CuaDriverService } from "../cua-driver/service.js";
import {
  isValidAdbWifiAddress,
  STRICT_ADB_WIFI_ADDRESS_RE,
  type DeviceMirrorService,
  type StreamTicketStore,
} from "../device-mirror/index.js";
import type { HostHardwareLeaseManager } from "../hardware/lease-manager.js";
import type { PhoneUseService } from "../phone-use/index.js";
import type { SandboxBuildService } from "../sandbox/build-service.js";
import { vorkService } from "../vork/service.js";
import { capabilitySessionDigest, jsonResponse, readBody } from "./transport.js";

const phoneVisionModelSchema = z
  .object({
    provider: z.enum(["openai-compatible", "gemini", "ollama", "custom"]).optional(),
    baseUrl: z.string().url().max(500).optional(),
    model: z.string().trim().min(1).max(120),
    apiKey: z.string().max(4096).optional(),
    consent: z.boolean().optional(),
  })
  .strict();

function mergeVisionConsent<T extends { visionModel?: z.infer<typeof phoneVisionModelSchema>; visionConsent?: boolean }>(
  body: T,
): Omit<T, "visionConsent"> {
  const { visionConsent, ...rest } = body;
  if (rest.visionModel && visionConsent !== undefined && rest.visionModel.consent === undefined) {
    return { ...rest, visionModel: { ...rest.visionModel, consent: visionConsent } };
  }
  return rest;
}

export interface DeviceAndAutomationRouteDeps {
  ownerId: string;
  cookie: string | undefined;
  verifyCurrentOwner: () => Promise<boolean>;
  hardwareLeases: HostHardwareLeaseManager;
  activeDeviceMirror: DeviceMirrorService;
  mirrorTicketStore: StreamTicketStore;
  getActualPort: () => number;
  activePhoneUse: PhoneUseService;
  activeCuaDriver: CuaDriverService;
  sandboxBuildService: SandboxBuildService;
}

export async function handleDeviceAndAutomationRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
  deps: DeviceAndAutomationRouteDeps,
): Promise<boolean> {
  const sessionDigest = capabilitySessionDigest(deps.cookie);
  const acquireHardware = (channel: "device-mirror" | "phone-use", pinHold = false) =>
    deps.hardwareLeases.acquire({
      ownerId: deps.ownerId,
      sessionDigest,
      channel,
      pinHold,
      verifyCurrentOwner: deps.cookie ? deps.verifyCurrentOwner : undefined,
    });

  // ── Device Mirror (macOS ScreenCaptureKit iOS + Android scrcpy + WS ticket) ─
  if (req.method === "GET" && pathname === "/api/v1/agent/device-mirror/status") {
    jsonResponse(res, 200, await deps.activeDeviceMirror.getStatus());
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/launch") {
    const body = z
      .object({
        target: z.enum(["iphone-mirroring", "quicktime"]),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("device-mirror");
    jsonResponse(res, 200, await deps.activeDeviceMirror.launch(body.target));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/open-privacy") {
    const body = z
      .object({
        pane: z.enum(["screen-recording", "accessibility"]),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("device-mirror");
    jsonResponse(res, 200, await deps.activeDeviceMirror.openPrivacy(body.pane));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/hide-native") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const parsed =
      rawBody === undefined
        ? undefined
        : z
            .object({
              parkX: z.number().finite().min(-16000).max(16000).optional(),
              parkY: z.number().finite().min(-16000).max(16000).optional(),
            })
            .strict()
            .parse(rawBody);
    await acquireHardware("device-mirror");
    jsonResponse(
      res,
      200,
      await deps.activeDeviceMirror.hideNativeWindow(
        parsed && parsed.parkX !== undefined && parsed.parkY !== undefined
          ? { parkX: parsed.parkX, parkY: parsed.parkY }
          : undefined,
      ),
    );
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/show-native") {
    const rawBody = await readBody(req, 16 * 1024, true);
    if (rawBody !== undefined) {
      z.object({}).strict().parse(rawBody);
    }
    await acquireHardware("device-mirror");
    jsonResponse(res, 200, await deps.activeDeviceMirror.showNativeWindow());
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/android/connect") {
    const body = z
      .object({
        address: z.string().trim().min(3).max(128).regex(STRICT_ADB_WIFI_ADDRESS_RE),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    if (!isValidAdbWifiAddress(body.address)) {
      jsonResponse(res, 400, { error: "invalid_request" });
      return true;
    }
    await acquireHardware("device-mirror");
    jsonResponse(res, 200, await deps.activeDeviceMirror.connectAndroid(body.address));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/device-mirror/stream-ticket") {
    const body = z
      .object({
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]),
        serial: z.string().trim().min(1).max(128).optional(),
        maxDim: z.number().int().min(360).max(2560).optional(),
        fps: z.number().int().min(15).max(60).optional(),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("device-mirror");
    const minted = deps.mirrorTicketStore.mint({
      ownerId: deps.ownerId,
      deviceType: body.deviceType,
      ...(body.serial ? { serial: body.serial } : {}),
      ...(body.maxDim !== undefined ? { maxDim: body.maxDim } : {}),
      ...(body.fps !== undefined ? { fps: body.fps } : {}),
    });
    const actualPort = deps.getActualPort();
    const wsPath = `/api/v1/agent/device-mirror/stream?ticket=${minted.ticket}`;
    const wsUrl = `ws://127.0.0.1:${actualPort}${wsPath}`;
    jsonResponse(res, 200, {
      ok: true,
      ticket: minted.ticket,
      wsPath,
      wsUrl,
      deviceType: body.deviceType,
      expiresAt: minted.expiresAt,
    });
    return true;
  }

  // ── Phone-Use Visual Perception & 5-Platform Collector (fenced by owner hardware lease) ─
  if (req.method === "GET" && pathname === "/api/v1/agent/phone-use/status") {
    jsonResponse(res, 200, await deps.activePhoneUse.driver.getStatus());
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/observe") {
    const rawBody = await readBody(req, 32 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z
            .object({
              platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]).optional(),
              deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
              serial: z.string().trim().min(1).max(128).optional(),
              renderSom: z.boolean().optional(),
              fast: z.boolean().optional(),
            })
            .strict()
            .parse(rawBody);
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.driver.observe(body));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/tap") {
    const body = z
      .object({
        x: z.number().finite().min(0).max(1).optional(),
        y: z.number().finite().min(0).max(1).optional(),
        targetText: z.string().trim().min(1).max(200).optional(),
        index: z.number().int().min(0).max(50).optional(),
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
        serial: z.string().trim().min(1).max(128).optional(),
      })
      .strict()
      .refine(
        (val) => Boolean(val.targetText) || (typeof val.x === "number" && typeof val.y === "number"),
        "Either targetText or both x and y coordinates are required.",
      )
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.driver.tap(body));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/swipe") {
    const body = z
      .object({
        from: z.tuple([z.number().finite().min(0).max(1), z.number().finite().min(0).max(1)]),
        to: z.tuple([z.number().finite().min(0).max(1), z.number().finite().min(0).max(1)]),
        durationMs: z.number().int().min(80).max(2000).optional(),
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
        serial: z.string().trim().min(1).max(128).optional(),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.driver.swipe(body));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/type") {
    const body = z
      .object({
        text: z.string().min(1).max(1000),
        submit: z.boolean().optional(),
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
        serial: z.string().trim().min(1).max(128).optional(),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.driver.type(body));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/key") {
    const body = z
      .object({
        key: z.enum(["home", "back", "switcher", "enter", "spotlight", "escape", "clear"]),
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
        serial: z.string().trim().min(1).max(128).optional(),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.driver.key(body));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/apps/discover") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z
            .object({
              strategy: z.enum(["auto", "fast", "spotlight", "homescreen"]).optional(),
              platforms: z
                .array(z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]))
                .min(1)
                .max(5)
                .optional(),
              deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
              serial: z.string().trim().min(1).max(128).optional(),
              visionModel: phoneVisionModelSchema.optional(),
              visionConsent: z.boolean().optional(),
            })
            .strict()
            .parse(rawBody);
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.navigator.discoverApps(mergeVisionConsent(body)));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/apps/launch") {
    const body = z
      .object({
        platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]),
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
        serial: z.string().trim().min(1).max(128).optional(),
        visionModel: phoneVisionModelSchema.optional(),
        visionConsent: z.boolean().optional(),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.navigator.launchApp(mergeVisionConsent(body)));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/apps/search") {
    const body = z
      .object({
        platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]),
        keyword: z.string().trim().min(1).max(120),
        city: z.string().trim().min(1).max(40).optional(),
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
        serial: z.string().trim().min(1).max(128).optional(),
        visionModel: phoneVisionModelSchema.optional(),
        visionConsent: z.boolean().optional(),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.navigator.searchJobs(mergeVisionConsent(body)));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/start") {
    const body = z
      .object({
        platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]),
        maxJobs: z.number().int().min(1).max(50).optional(),
        openDetail: z.boolean().optional(),
        maxScrolls: z.number().int().min(1).max(30).optional(),
        autoRun: z.boolean().optional(),
        keyword: z.string().trim().min(1).max(120).optional(),
        city: z.string().trim().min(1).max(40).optional(),
        autoNavigate: z.boolean().optional(),
        deviceType: z.enum(["ios-continuity", "android-scrcpy"]).optional(),
        serial: z.string().trim().min(1).max(128).optional(),
        visionModel: phoneVisionModelSchema.optional(),
        visionConsent: z.boolean().optional(),
      })
      .strict()
      .parse(await readBody(req, 16 * 1024));
    await acquireHardware("phone-use");
    jsonResponse(res, 200, await deps.activePhoneUse.collector.startCollection(deps.ownerId, mergeVisionConsent(body)));
    return true;
  }
  if (req.method === "GET" && pathname === "/api/v1/agent/phone-use/collect/status") {
    const rawSessionId = url.searchParams.get("sessionId") ?? undefined;
    const sessionId =
      rawSessionId !== undefined ? z.string().trim().min(1).max(128).parse(rawSessionId) : undefined;
    jsonResponse(res, 200, deps.activePhoneUse.collector.getCollectionStatus(deps.ownerId, sessionId));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/step") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z.object({ sessionId: z.string().trim().min(1).max(128).optional() }).strict().parse(rawBody);
    if (deps.activePhoneUse.collector.getCollectionStatus(deps.ownerId, body.sessionId).session) {
      await acquireHardware("phone-use");
    }
    jsonResponse(res, 200, await deps.activePhoneUse.collector.stepCollection(deps.ownerId, body.sessionId));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/resume") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z.object({ sessionId: z.string().trim().min(1).max(128).optional() }).strict().parse(rawBody);
    if (deps.activePhoneUse.collector.getCollectionStatus(deps.ownerId, body.sessionId).session) {
      await acquireHardware("phone-use");
    }
    jsonResponse(res, 200, await deps.activePhoneUse.collector.resumeCollection(deps.ownerId, body.sessionId));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/stop") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z.object({ sessionId: z.string().trim().min(1).max(128).optional() }).strict().parse(rawBody);
    const stopped = await deps.activePhoneUse.collector.stopCollection(deps.ownerId, body.sessionId);
    deps.hardwareLeases.releaseOwner(deps.ownerId);
    jsonResponse(res, 200, stopped);
    return true;
  }

  // ── vork 3D Raytracing Engine ────────────────────────────────────────────────
  if (req.method === "GET" && pathname === "/api/v1/agent/vork/status") {
    jsonResponse(res, 200, vorkService.getStatus());
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/vork/render") {
    const request = z
      .object({
        presetId: z.string().min(1).max(64).optional(),
        resolution: z
          .tuple([z.number().int().min(64).max(4096), z.number().int().min(64).max(4096)])
          .optional(),
        profile: z.enum(["std/draft", "std/final", "std/path"]).optional(),
        samples: z.number().int().min(4).max(128).optional(),
        customText: z
          .object({
            title: z.string().max(32).optional(),
            subtitle: z.string().max(48).optional(),
            materialStyle: z.enum(["gold", "titanium", "crystal", "obsidian"]).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .parse(await readBody(req));
    jsonResponse(res, 200, await vorkService.render(request));
    return true;
  }

  // ── cua-driver Background Desktop Automation ─────────────────────────────────
  if (req.method === "GET" && pathname === "/api/v1/agent/cua/status") {
    jsonResponse(res, 200, await deps.activeCuaDriver.getStatus());
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/cua/invoke") {
    const body = z
      .object({
        tool: z.string().trim().min(1).max(120),
        args: z.record(z.string(), z.unknown()).optional(),
        consent: z.boolean(),
      })
      .strict()
      .parse(await readBody(req, 64 * 1024));
    jsonResponse(res, 200, await deps.activeCuaDriver.invokeTool(body));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/cua/run") {
    const body = z
      .object({
        goal: z.string().trim().min(1).max(2000),
        apiKey: z.string().trim().min(1).max(4096).optional(),
        model: z.string().trim().min(1).max(120).optional(),
        endpoint: z.string().url().max(500).optional(),
        targetApp: z.string().trim().min(1).max(160).optional(),
        maxSteps: z.number().int().min(1).max(20).optional(),
        consent: z.boolean(),
      })
      .strict()
      .parse(await readBody(req, 64 * 1024));
    jsonResponse(res, 200, await deps.activeCuaDriver.runGeminiLoop(body));
    return true;
  }

  // ── Sandbox Build ─────────────────────────────────────────────────────────────
  if (req.method === "POST" && pathname === "/api/v1/agent/sandbox/build") {
    const artifact = await deps.sandboxBuildService.build(await readBody(req, 192 * 1024));
    jsonResponse(res, 200, { ok: true, app: artifact, verification: artifact.verification });
    return true;
  }

  return false;
}
