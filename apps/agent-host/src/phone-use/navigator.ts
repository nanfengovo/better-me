/**
 * navigator.ts — Backward-compatible public barrel for the Phone-Use Navigator FSM.
 *
 * Implementation is decomposed into cohesive <600L modules:
 * - `./navigator-types.js` (constants, regexes, shared types, coordinate/signature helpers)
 * - `./ios-surface-guards.js` (Home Screen icon detection, Spotlight/Jiggle guards, Continuity reconnect)
 * - `./screen-classifier.js` (foreground app & screen state classifier, benign popup dismissal)
 * - `./ios-spotlight.js` (Spotlight Top Hit parsing & Pinyin/CJK/VLM probe flows)
 * - `./app-discovery.js` (Android `pm` + verified screen discovery & iOS multi-stage discovery)
 * - `./ios-home-sweep-launcher.js` (bounded iOS Home Screen + folder VLM sweep launcher)
 * - `./app-launcher.js` (Android & iOS multi-path verified foreground launcher)
 * - `./fsm-runner.js` (in-app job search FSM & `createPhoneNavigator` factory)
 */

export {
  type IosSpotlightDiscoveryParse,
  type PhoneNavigator,
  type PhoneNavigatorDeps,
  type ScreenStateClassification,
  type VisibleHomeAppIcon,
} from "./navigator-types.js";
export {
  detectVisibleHomeAppIcons,
  isIosHomeJiggleMode,
  isSpotlightOpen,
} from "./ios-surface-guards.js";
export {
  classifyScreenState,
  detectForegroundPlatform,
} from "./screen-classifier.js";
export { parseIosSpotlightDiscovery } from "./ios-spotlight.js";
export { createPhoneNavigator } from "./fsm-runner.js";
