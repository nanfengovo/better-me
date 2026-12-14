import { createHash } from "node:crypto";
import type http from "node:http";
import { PhoneSearchStackSchema } from "@better-me/agent-contracts";
import { z } from "zod";
import type { CuaDriverService } from "../cua-driver/service.js";
import {
  isValidAdbWifiAddress,
  STRICT_ADB_WIFI_ADDRESS_RE,
  type DeviceMirrorService,
  type StreamTicketStore,
} from "../device-mirror/index.js";
import type { HostHardwareLeaseManager, HostHardwareLeaseSnapshot } from "../hardware/lease-manager.js";
import { startPhoneCollectionOnce } from "../hardware/collection-request.js";
import { pauseForTakeover } from "../hardware/phone-control.js";
import { invalidateDeviceInventory, readDeviceInventory } from "../phone-use/device-inventory.js";
import { phoneRequestScope } from "../phone-use/discovery-operations.js";
import { PhoneUseError, type PhoneUseService } from "../phone-use/index.js";
import type { SandboxBuildService } from "../sandbox/build-service.js";
import { attachAgUiObservation } from "../tasks/ag-ui-stream.js";
import { vorkService } from "../vork/service.js";
import { capabilitySessionDigest, jsonResponse, readBody } from "./transport.js";

const minMonthlyCnySchema = z.number().int().positive();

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
  ownerStreams: Map<string, Set<http.ServerResponse>>;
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
  if (pathname.startsWith("/api/v1/agent/phone-use/")) {
    const owner = JSON.stringify([deps.ownerId, capabilitySessionDigest(deps.cookie)]);
    return phoneRequestScope.run({ owner }, () => handle(req, res, pathname, url, deps));
  }
  return handle(req, res, pathname, url, deps);
}

async function handle(
  req: http.IncomingMessage, res: http.ServerResponse, pathname: string, url: URL,
  deps: DeviceAndAutomationRouteDeps,
): Promise<boolean> {
  const sessionDigest = capabilitySessionDigest(deps.cookie);
  const allowCached = url.searchParams.get("cached") === "1" && url.searchParams.get("fresh") !== "1";
  const authority = {
    ownerId: deps.ownerId, sessionDigest,
    verifyCurrentOwner: deps.cookie ? deps.verifyCurrentOwner : undefined,
  };
  const acquireHardware = async (channel: "device-mirror" | "phone-use") => {
    const lease = await deps.hardwareLeases.acquire({ ...authority, channel });
    if (channel === "device-mirror" && !pathname.endsWith("/stream-ticket")) {
      invalidateDeviceInventory(deps.activeDeviceMirror);
      res.once("close", () => invalidateDeviceInventory(deps.activeDeviceMirror));
    }
    return lease;
  };

  const isLeaseCurrent = (lease: HostHardwareLeaseSnapshot) => {
    const current = deps.hardwareLeases.snapshot();
    return current?.leaseId === lease.leaseId && current.sessionDigest === lease.sessionDigest;
  };
  const takeOver = () => pauseForTakeover(deps.activePhoneUse.collector, deps.ownerId);
  const withPhoneControl = async <T>(run: () => Promise<T>, manual = false): Promise<T> => {
    if (!manual && deps.activePhoneUse.discovery.busy) throw new PhoneUseError("discovery_busy", 409);
    const { lease, signal, release } = await deps.hardwareLeases.acquireControl(
      { ...authority, channel: "phone-use" },
      manual ? takeOver : undefined,
    );
    let retained = false;
    const check = () => {
      if (signal.aborted || !isLeaseCurrent(lease)) throw new PhoneUseError("collection_lease_lost", 409);
    };
    try {
      check();
      return await phoneRequestScope.run({
        owner: phoneRequestScope.getStore()!.owner,
        check,
        authorize: async () => {
          if (deps.cookie && !(await deps.verifyCurrentOwner())) {
            throw new PhoneUseError("authentication_required", 401);
          }
        },
        retain: () => {
          retained = true;
          return release;
        },
      }, run);
    } finally {
      if (!retained) release();
    }
  };

  const cuaContext = () => {
    const controller = new AbortController();
    const cancel = () => { if (!res.writableFinished) controller.abort(); };
    res.once("close", cancel);
    if (res.destroyed) cancel();
    return { ...authority, hardwareLeases: deps.hardwareLeases, signal: controller.signal };
  };

  // ── Device Mirror (macOS ScreenCaptureKit iOS + Android scrcpy + WS ticket) ─
  if (req.method === "GET" && pathname === "/api/v1/agent/device-mirror/status") {
    res.setHeader("Cache-Control", "no-store");
    jsonResponse(res, 200, await readDeviceInventory(deps.activeDeviceMirror, {
      scope: JSON.stringify([deps.ownerId, sessionDigest]), allowCached,
    }));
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
    const lease = await acquireHardware("device-mirror");
    const minted = deps.mirrorTicketStore.mint({
      ownerId: deps.ownerId,
      leaseId: lease.leaseId,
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
    res.setHeader("Cache-Control", "no-store");
    jsonResponse(res, 200, await deps.activePhoneUse.driver.getStatus({
      refreshCapabilities: url.searchParams.get("fresh") === "1", cacheInventory: allowCached,
    }));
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
    jsonResponse(res, 200, await withPhoneControl(() => deps.activePhoneUse.driver.tap(body), true));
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
    jsonResponse(res, 200, await withPhoneControl(() => deps.activePhoneUse.driver.swipe(body), true));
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
    jsonResponse(res, 200, await withPhoneControl(() => deps.activePhoneUse.driver.type(body), true));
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
    jsonResponse(res, 200, await withPhoneControl(() => deps.activePhoneUse.driver.key(body), true));
    return true;
  }
  const operationPath = /^\/api\/v1\/agent\/phone-use\/apps\/discover\/([0-9a-f-]{36})(\/cancel)?$/.exec(pathname);
  if (operationPath && (operationPath[2] ? req.method === "POST" : req.method === "GET")) {
    const view = deps.activePhoneUse.discovery.read(phoneRequestScope.getStore()!.owner, operationPath[1]!, Boolean(operationPath[2]));
    res.setHeader("Cache-Control", "no-store");
    jsonResponse(res, view ? (view.state === "running" ? 202 : 200) : 404, view ?? { error: "discovery_not_found" });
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
    const discovery = deps.activePhoneUse.discovery;
    const asyncRequested = url.searchParams.get("async") === "1" || req.headers.prefer === "respond-async";
    if (discovery.busy || deps.activePhoneUse.collector.getCollectionStatus(deps.ownerId).session?.status === "running") {
      jsonResponse(res, 409, { error: "discovery_busy" });
      return true;
    }
    const { lease, signal, release } = await deps.hardwareLeases.acquireControl({ ...authority, channel: "phone-use" });
    const owner = phoneRequestScope.getStore()!.owner;
    if (res.destroyed) {
      release();
      return true;
    }
    const op = discovery.start(owner, () => !signal.aborted && isLeaseCurrent(lease),
      () => deps.activePhoneUse.navigator.discoverApps(mergeVisionConsent(body)), release, authority.verifyCurrentOwner);
    if (!op) {
      release();
      jsonResponse(res, 409, { error: "discovery_busy" });
      return true;
    }
    const cancelOnDisconnect = () => {
      if (!res.writableFinished) discovery.read(owner, op.view.operationId, true);
    };
    res.once("close", cancelOnDisconnect);
    if (res.destroyed) cancelOnDisconnect();
    res.setHeader("Cache-Control", "no-store");
    if (asyncRequested) {
      jsonResponse(res, 202, { operationId: op.view.operationId, state: "running" });
    } else {
      await op.terminal;
      jsonResponse(res, op.view.result ? 200 : 503, op.view.result ?? { error: op.view.error });
    }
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
    jsonResponse(res, 200, await withPhoneControl(() => deps.activePhoneUse.navigator.launchApp(mergeVisionConsent(body))));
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
    jsonResponse(res, 200, await withPhoneControl(() => deps.activePhoneUse.navigator.searchJobs(mergeVisionConsent(body))));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/start") {
    const body = z
      .object({
        requestId: z.string().trim().min(1).max(200).optional(),
        platform: z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]).optional(),
        allApps: z.boolean().optional(),
        platforms: z
          .array(z.enum(["boss", "51job", "liepin", "linkedin", "zhaopin"]))
          .min(1)
          .max(5)
          .optional(),
        maxJobs: z.number().int().min(1).max(100).optional(),
        preferredStack: PhoneSearchStackSchema.optional(),
        minMonthlyCny: minMonthlyCnySchema.optional(),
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
      .refine(
        (v) => Boolean(v.platform || v.allApps || (v.platforms && v.platforms.length > 0)),
        "platform or allApps is required.",
      )
      .parse(await readBody(req, 16 * 1024));
    const resolvedPlatform = body.platform ?? body.platforms?.[0] ?? "boss";
    const { collector, driver } = deps.activePhoneUse;
    const result = await startPhoneCollectionOnce(
      collector, deps.ownerId, phoneRequestScope.getStore()!.owner, body.requestId,
      () => withPhoneControl(async () => {
        if (body.deviceType === "ios-continuity") await driver.prepareIosCollection?.();
        return collector.startCollection(deps.ownerId, mergeVisionConsent({ ...body, platform: resolvedPlatform }));
      }),
    );
    jsonResponse(res, 200, result);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/criteria") {
    const body = z.object({
      sessionId: z.string().trim().min(1).max(128),
      expectedVersion: z.number().int().positive(),
      minMonthlyCny: minMonthlyCnySchema.nullable(),
    }).strict().parse(await readBody(req, 16 * 1024));
    jsonResponse(res, 200, await deps.activePhoneUse.collector.updateCriteria(
      deps.ownerId, body.sessionId, body.expectedVersion, body.minMonthlyCny,
    ));
    return true;
  }
  if (req.method === "GET" && pathname === "/api/v1/agent/phone-use/collect/status") {
    const rawSessionId = url.searchParams.get("sessionId") ?? undefined;
    const sessionId =
      rawSessionId !== undefined ? z.string().trim().min(1).max(128).parse(rawSessionId) : undefined;
    res.setHeader("Cache-Control", "no-store");
    jsonResponse(res, 200, deps.activePhoneUse.collector.getCollectionStatus(deps.ownerId, sessionId));
    return true;
  }
  if (req.method === "GET" && pathname === "/api/v1/agent/phone-use/collect/ag-ui") {
    const sessionId = z.string().trim().min(1).max(128).parse(url.searchParams.get("sessionId"));
    if (!await deps.verifyCurrentOwner()) throw new PhoneUseError("identity_changed", 409);
    const streams = deps.ownerStreams.get(deps.ownerId) ?? new Set<http.ServerResponse>();
    if (streams.size >= 16) throw new PhoneUseError("execution_stream_limit", 429);
    const read = () => {
      const state = deps.activePhoneUse.collector.getCollectionProgress(deps.ownerId, sessionId);
      if (!state) throw new PhoneUseError("collect_session_not_found", 404);
      return { state };
    };
    const first = read();
    deps.ownerStreams.set(deps.ownerId, streams);
    void attachAgUiObservation({ res, first, read, isValidLease: deps.verifyCurrentOwner, ownerStreams: streams });
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/step") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z.object({ sessionId: z.string().trim().min(1).max(128).optional() }).strict().parse(rawBody);
    const run = () => deps.activePhoneUse.collector.stepCollection(deps.ownerId, body.sessionId);
    const session = deps.activePhoneUse.collector.getCollectionStatus(deps.ownerId, body.sessionId).session;
    jsonResponse(res, 200, session && !session.autoRun ? await withPhoneControl(run) : await run());
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/import-selection") {
    const { sessionId, expectedVersion, jobIds } = z.object({
      sessionId: z.string().min(1).max(128),
      expectedVersion: z.number().int().positive(),
      jobIds: z.array(z.string().min(1).max(128)).min(1).max(500),
    }).strict().parse(await readBody(req, 96 * 1024));
    const uniqueIds = [...new Set(jobIds)].sort();
    const selection = await deps.activePhoneUse.collector.withReviewedJobs(
      deps.ownerId, sessionId, expectedVersion, uniqueIds, async jobs => {
        if (!await deps.verifyCurrentOwner()) throw new PhoneUseError("identity_changed", 409);
        const ordered = [...jobs].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        const commandId = createHash("sha256").update(JSON.stringify([
          deps.ownerId, sessionId, expectedVersion, ordered.map(job => [job.id, job.screenshotHash, job.capturedAt]),
        ])).digest("hex");
        return { sessionId, criteriaVersion: expectedVersion, commandId, jobs: ordered };
      },
    );
    res.setHeader("Cache-Control", "no-store");
    jsonResponse(res, 200, selection);
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/review") {
    const body = z.object({
      sessionId: z.string().trim().min(1).max(128),
      jobId: z.string().trim().min(1).max(128),
      action: z.enum(["exclude", "restore"]),
    }).strict().parse(await readBody(req, 16 * 1024));
    jsonResponse(res, 200, await deps.activePhoneUse.collector.reviewJob(deps.ownerId, body.sessionId, body.jobId, body.action));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/resume") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z.object({ sessionId: z.string().trim().min(1).max(128).optional() }).strict().parse(rawBody);
    const run = () => deps.activePhoneUse.collector.resumeCollection(deps.ownerId, body.sessionId);
    const session = deps.activePhoneUse.collector.getCollectionStatus(deps.ownerId, body.sessionId).session;
    if (!session || (session.status !== "error" && session.status !== "paused_for_human")) {
      jsonResponse(res, 200, session ? { ok: true, session } : await run());
      return true;
    }
    jsonResponse(res, 200, await withPhoneControl(async () => {
      if (session.deviceType === "ios-continuity") await deps.activePhoneUse.driver.prepareIosCollection?.();
      return run();
    }));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/pause") {
    const { sessionId } = z.object({ sessionId: z.string().trim().min(1).max(128).optional() })
      .strict().parse((await readBody(req, 16 * 1024, true)) ?? {});
    jsonResponse(res, 200, await deps.activePhoneUse.collector.pauseCollection(deps.ownerId, sessionId));
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/takeover") {
    z.object({}).strict().parse((await readBody(req, 16 * 1024, true)) ?? {});
    await withPhoneControl(async () => {}, true);
    jsonResponse(res, 200, { ok: true });
    return true;
  }
  if (req.method === "POST" && pathname === "/api/v1/agent/phone-use/collect/stop") {
    const rawBody = await readBody(req, 16 * 1024, true);
    const body =
      rawBody === undefined
        ? {}
        : z.object({ sessionId: z.string().trim().min(1).max(128).optional() }).strict().parse(rawBody);
    const stopped = await deps.activePhoneUse.collector.stopCollection(deps.ownerId, body.sessionId);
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
    jsonResponse(res, 200, await deps.activeCuaDriver.invokeTool({ ...body, ...cuaContext() }));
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
    jsonResponse(res, 200, await deps.activeCuaDriver.runGeminiLoop({ ...body, ...cuaContext() }));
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
