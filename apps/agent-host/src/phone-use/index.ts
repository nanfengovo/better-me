import type { PhoneCollectionMemory } from "./collection-memory.js";
import { PhoneDiscoveryOperations } from "./discovery-operations.js";
import type { DeviceMirrorService } from "../device-mirror/index.js";
import {
  findPlatformByAndroidPackage,
  getPhoneAppCatalogEntry,
  PHONE_APP_CATALOG,
  type PhoneAppCatalogEntry,
} from "./app-catalog.js";
import {
  createPhoneJobCollector,
  type PhoneCollectorDeps,
  type PhoneJobCollector,
} from "./collector.js";
import { createPhoneDriver, type PhoneDriver, type PhoneDriverDeps } from "./driver.js";
import {
  classifyScreenState,
  createPhoneNavigator,
  detectForegroundPlatform,
  detectVisibleHomeAppIcons,
  parseIosSpotlightDiscovery,
  type IosSpotlightDiscoveryParse,
  type PhoneNavigator,
  type PhoneNavigatorDeps,
  type ScreenStateClassification,
  type VisibleHomeAppIcon,
} from "./navigator.js";
import {
  buildPhoneCollectedJobId,
  detectHumanGateFromBlocks,
  extractJobDetailText,
  isForbiddenWriteActionText,
  normalizeJobDedupKey,
  parsePhoneJobCards,
  segmentCardsFallback,
} from "./platform-parsers.js";
import {
  PHONE_PLATFORM_NAMES,
  PHONE_PLATFORMS,
  PhoneUseError,
  type PhoneActionResult,
  type PhoneActionTraceEntry,
  type PhoneAppDiscoveryMethod,
  type PhoneAppDiscoveryOptions,
  type PhoneAppDiscoveryResult,
  type PhoneAppDiscoveryStrategy,
  type PhoneAppInstallState,
  type PhoneAppLaunchOptions,
  type PhoneAppLaunchResult,
  type PhoneAppSearchOptions,
  type PhoneAppSearchResult,
  type PhoneCollectedJob,
  type PhoneCollectPhase,
  type PhoneCollectSessionState,
  type PhoneCollectSessionStatus,
  type PhoneCollectStartOptions,
  type PhoneDeviceType,
  type PhoneDiscoveredApp,
  type PhoneHumanGate,
  type PhoneHumanGateReason,
  type PhoneKeyOptions,
  type PhoneNavigationKey,
  type PhoneObserveOptions,
  type PhoneObserveResult,
  type PhoneOcrBlock,
  type PhonePlatform,
  type PhonePlatformName,
  type PhoneScreenState,
  type PhoneSegmentedCard,
  type PhoneSwipeOptions,
  type PhoneTapOptions,
  type PhoneTypeOptions,
  type PhoneUseStatus,
  type PhoneVisionModelSettings,
} from "./types.js";
import {
  createPhoneVisionAdvisor,
  type PhoneVisionAdvisor,
  type PhoneVisionAdvisorDeps,
  type PhoneVisionHealth,
  type VlmLocateAppsResult,
  type VlmLocatedAppIcon,
  type VlmRecoveryAction,
  type VlmScreenDiagnosis,
} from "./vision-advisor.js";
import { createVisionBridge, type VisionBridge, type VisionBridgeDeps } from "./vision-bridge.js";

export {
  buildPhoneCollectedJobId,
  classifyScreenState,
  createPhoneDriver,
  createPhoneJobCollector,
  createPhoneNavigator,
  createPhoneVisionAdvisor,
  createVisionBridge,
  detectForegroundPlatform,
  detectHumanGateFromBlocks,
  detectVisibleHomeAppIcons,
  extractJobDetailText,
  findPlatformByAndroidPackage,
  getPhoneAppCatalogEntry,
  isForbiddenWriteActionText,
  normalizeJobDedupKey,
  parseIosSpotlightDiscovery,
  parsePhoneJobCards,
  PHONE_APP_CATALOG,
  PHONE_PLATFORM_NAMES,
  PHONE_PLATFORMS,
  PhoneUseError,
  segmentCardsFallback,
  type IosSpotlightDiscoveryParse,
  type PhoneActionResult,
  type PhoneActionTraceEntry,
  type PhoneAppCatalogEntry,
  type PhoneAppDiscoveryMethod,
  type PhoneAppDiscoveryOptions,
  type PhoneAppDiscoveryResult,
  type PhoneAppDiscoveryStrategy,
  type PhoneAppInstallState,
  type PhoneAppLaunchOptions,
  type PhoneAppLaunchResult,
  type PhoneAppSearchOptions,
  type PhoneAppSearchResult,
  type PhoneCollectedJob,
  type PhoneCollectorDeps,
  type PhoneCollectPhase,
  type PhoneCollectSessionState,
  type PhoneCollectSessionStatus,
  type PhoneCollectStartOptions,
  type PhoneDeviceType,
  type PhoneDiscoveredApp,
  type PhoneDriver,
  type PhoneDriverDeps,
  type PhoneHumanGate,
  type PhoneHumanGateReason,
  type PhoneJobCollector,
  type PhoneKeyOptions,
  type PhoneNavigationKey,
  type PhoneNavigator,
  type PhoneNavigatorDeps,
  type PhoneObserveOptions,
  type PhoneObserveResult,
  type PhoneOcrBlock,
  type PhonePlatform,
  type PhonePlatformName,
  type PhoneScreenState,
  type PhoneSegmentedCard,
  type PhoneSwipeOptions,
  type PhoneTapOptions,
  type PhoneTypeOptions,
  type PhoneUseStatus,
  type PhoneVisionAdvisor,
  type PhoneVisionAdvisorDeps,
  type PhoneVisionHealth,
  type PhoneVisionModelSettings,
  type ScreenStateClassification,
  type VisibleHomeAppIcon,
  type VisionBridge,
  type VisionBridgeDeps,
  type VlmLocateAppsResult,
  type VlmLocatedAppIcon,
  type VlmRecoveryAction,
  type VlmScreenDiagnosis,
};

export interface PhoneUseService {
  discovery: PhoneDiscoveryOperations;
  driver: PhoneDriver;
  navigator: PhoneNavigator;
  collector: PhoneJobCollector;
  visionAdvisor?: PhoneVisionAdvisor;
  close(): Promise<void>;
}

export interface CreatePhoneUseServiceOptions {
  memory?: PhoneCollectionMemory;
  discoveryDeadlineMs?: number;
  deviceMirrorService?: DeviceMirrorService;
  visionBridge?: VisionBridge;
  visionAdvisor?: PhoneVisionAdvisor | null;
  driver?: PhoneDriver;
  navigator?: PhoneNavigator;
  readingDelayMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  settleMs?: number;
  launchSettleMs?: number;
  searchSettleMs?: number;
}

export function createPhoneUseService(options: CreatePhoneUseServiceOptions = {}): PhoneUseService {
  const visionBridge = options.visionBridge ?? createVisionBridge();
  const visionAdvisor =
    options.visionAdvisor === null
      ? undefined
      : (options.visionAdvisor ?? createPhoneVisionAdvisor({ visionBridge }));
  const driver =
    options.driver ??
    createPhoneDriver({
      deviceMirrorService: options.deviceMirrorService,
      visionBridge,
      ...(visionAdvisor ? { visionAdvisor } : {}),
    });
  const navigator =
    options.navigator ??
    createPhoneNavigator({
      driver,
      ...(visionAdvisor ? { visionAdvisor } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}),
      ...(options.settleMs !== undefined ? { settleMs: options.settleMs } : {}),
      ...(options.launchSettleMs !== undefined ? { launchSettleMs: options.launchSettleMs } : {}),
      ...(options.searchSettleMs !== undefined ? { searchSettleMs: options.searchSettleMs } : {}),
    });
  const collector = createPhoneJobCollector({
    memory: options.memory,
    driver,
    navigator,
    visionBridge,
    ...(visionAdvisor ? { visionAdvisor } : {}),
    ...(options.readingDelayMs ? { readingDelayMs: options.readingDelayMs } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });

  const discovery = new PhoneDiscoveryOperations(options.discoveryDeadlineMs);
  return {
    discovery,
    driver,
    navigator,
    collector,
    ...(visionAdvisor ? { visionAdvisor } : {}),
    async close(): Promise<void> {
      const drain = discovery.close();
      try { await collector.close(); }
      finally {
        try { await driver.close(); }
        finally { await drain; }
      }
    },
  };
}
