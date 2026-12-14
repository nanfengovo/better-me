import Foundation
import AppKit
import CoreGraphics
import ApplicationServices
import AVFoundation
import CoreMediaIO
import CoreMedia
import CoreVideo
import VideoToolbox
import ImageIO
import UniformTypeIdentifiers
import ScreenCaptureKit
import Vision
import CryptoKit
import Darwin

private let iphoneMirroringAppPath = "/System/Applications/iPhone Mirroring.app"
private let quickTimeAppPath = "/System/Applications/QuickTime Player.app"
private let iphoneMirroringBundleId = "com.apple.ScreenContinuity"
private let iphoneMirroringOwnerNames: Set<String> = [
  "iPhone Mirroring",
  "iPhone 镜像",
  "iPhone镜像",
]

private struct MirrorWindowInfo {
  let pid: pid_t
  let windowId: Int
  let title: String
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let isOnscreen: Bool
}

private struct UsbIosVideoDeviceInfo: Encodable {
  let name: String
  let serialSuffix: String?
}

private struct WindowBoundsPayload: Encodable {
  let pid: Int32
  let windowId: Int
  let title: String
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let isOnscreen: Bool
}

private struct PermissionsPayload: Encodable {
  let screenRecording: String
  let accessibility: String
}

private struct StatusPayload: Encodable {
  let platform: String
  let iphoneMirroringAppInstalled: Bool
  let iphoneMirroringRunning: Bool
  let iphoneMirroringWindowFound: Bool
  let iphoneMirroringBundleId: String
  let quickTimeInstalled: Bool
  let usbIosDevices: [UsbIosVideoDeviceInfo]
  let permissions: PermissionsPayload
  let window: WindowBoundsPayload?
  let checkedAt: Int64
}

private func emitJsonLine<T: Encodable>(_ value: T) {
  let encoder = JSONEncoder()
  if let data = try? encoder.encode(value), let text = String(data: data, encoding: .utf8) {
    print(text)
  } else {
    print("{\"ok\":false,\"error\":\"encode_failed\"}")
  }
  fflush(stdout)
}

private func emitRawJson(_ object: [String: Any]) {
  if JSONSerialization.isValidJSONObject(object),
     let data = try? JSONSerialization.data(withJSONObject: object, options: []),
     let text = String(data: data, encoding: .utf8) {
    print(text)
  } else {
    print("{\"ok\":false,\"error\":\"encode_failed\"}")
  }
  fflush(stdout)
}

private func isOnboardingWindowTitle(_ raw: String) -> Bool {
  let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if trimmed.isEmpty { return false }
  return trimmed.contains("欢迎使用") || trimmed.contains("welcome")
}

private func matchesMirrorWindowTitle(_ raw: String) -> Bool {
  if isOnboardingWindowTitle(raw) { return false }
  let compact = raw
    .replacingOccurrences(of: "\\s+", with: "", options: .regularExpression)
    .lowercased()
  if compact.isEmpty { return false }
  return compact.contains("iphonemirroring") || compact.contains("iphone镜像") || compact == "iphone"
}

private func isPortraitPhoneAspect(width: Double, height: Double) -> Bool {
  return width >= 150.0 && height >= 250.0 && height > width * 1.35
}

private func enableIosScreenCaptureDevices() {
  var property = CMIOObjectPropertyAddress(
    mSelector: CMIOObjectPropertySelector(kCMIOHardwarePropertyAllowScreenCaptureDevices),
    mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
    mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain)
  )
  var allow: UInt32 = 1
  let dataSize = UInt32(MemoryLayout<UInt32>.size)
  _ = CMIOObjectSetPropertyData(
    CMIOObjectID(kCMIOObjectSystemObject),
    &property,
    0,
    nil,
    dataSize,
    &allow
  )
}

private func maskTrailingFour(_ raw: String) -> String? {
  let alphanumeric = raw.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }
  let cleaned = String(String.UnicodeScalarView(alphanumeric))
  guard cleaned.count >= 4 else { return nil }
  return String(cleaned.suffix(4))
}

private let usbTransportFourCC: Int32 = 0x75736220 // 'usb ' (kIOAudioDeviceTransportTypeUSB)

private func discoverUsbIosVideoDevices() -> [UsbIosVideoDeviceInfo] {
  enableIosScreenCaptureDevices()
  let session = AVCaptureDevice.DiscoverySession(
    deviceTypes: [.external],
    mediaType: nil,
    position: .unspecified
  )
  var results: [UsbIosVideoDeviceInfo] = []
  var seenIds = Set<String>()

  for device in session.devices {
    if #available(macOS 14.0, *), device.deviceType == .continuityCamera {
      continue
    }
    guard device.hasMediaType(.video) || device.hasMediaType(.muxed) else { continue }
    let isWiredUsbIos = device.hasMediaType(.muxed) || device.transportType == usbTransportFourCC
    guard isWiredUsbIos else { continue }
    let name = device.localizedName.trimmingCharacters(in: .whitespacesAndNewlines)
    let model = device.modelID
    let isIos = name.localizedCaseInsensitiveContains("iPhone")
      || name.localizedCaseInsensitiveContains("iPad")
      || model.localizedCaseInsensitiveContains("iOS")
    guard isIos, !name.isEmpty else { continue }
    let unique = device.uniqueID
    guard !seenIds.contains(unique) else { continue }
    seenIds.insert(unique)
    results.append(UsbIosVideoDeviceInfo(name: name, serialSuffix: maskTrailingFour(unique)))
  }
  return results
}

private func inspectMirroringState() -> (running: Bool, window: MirrorWindowInfo?) {
  let runningApps = NSRunningApplication.runningApplications(withBundleIdentifier: iphoneMirroringBundleId)
  let runningPids = Set(runningApps.map { $0.processIdentifier })
  var anyOwnerMatched = !runningPids.isEmpty
  var pidBundleCache: [pid_t: String] = [:]

  let options: CGWindowListOption = [.optionAll, .excludeDesktopElements]
  guard let windowList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    return (anyOwnerMatched, nil)
  }

  var candidates: [MirrorWindowInfo] = []

  for entry in windowList {
    guard let ownerPid = entry[kCGWindowOwnerPID as String] as? pid_t else { continue }
    let ownerName = (entry[kCGWindowOwnerName as String] as? String) ?? ""

    let matchesPid: Bool
    if runningPids.contains(ownerPid) {
      matchesPid = true
    } else if iphoneMirroringOwnerNames.contains(ownerName) || matchesMirrorWindowTitle(ownerName) {
      matchesPid = true
    } else {
      let bundleId: String
      if let cached = pidBundleCache[ownerPid] {
        bundleId = cached
      } else {
        let resolved = NSRunningApplication(processIdentifier: ownerPid)?.bundleIdentifier ?? ""
        pidBundleCache[ownerPid] = resolved
        bundleId = resolved
      }
      matchesPid = (bundleId == iphoneMirroringBundleId)
    }

    guard matchesPid else { continue }
    anyOwnerMatched = true

    let layer = (entry[kCGWindowLayer as String] as? Int) ?? -1
    guard layer == 0 else { continue }

    let rawWindowName = (entry[kCGWindowName as String] as? String) ?? ""
    if isOnboardingWindowTitle(rawWindowName) {
      continue
    }

    guard let boundsObj = entry[kCGWindowBounds as String] else { continue }
    let boundsRef = boundsObj as CFTypeRef
    guard CFGetTypeID(boundsRef) == CFDictionaryGetTypeID(),
          let rect = CGRect(dictionaryRepresentation: boundsObj as! CFDictionary) else {
      continue
    }

    let width = Double(rect.width)
    let height = Double(rect.height)
    // Enforce portrait phone window aspect and NEVER clamp negative multi-monitor X/Y coordinates.
    guard isPortraitPhoneAspect(width: width, height: height) else { continue }

    let windowId = (entry[kCGWindowNumber as String] as? Int) ?? 0
    let title = rawWindowName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? ownerName : rawWindowName
    if isOnboardingWindowTitle(title) {
      continue
    }
    let isOnscreen = ((entry[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue) ?? false

    candidates.append(
      MirrorWindowInfo(
        pid: ownerPid,
        windowId: windowId,
        title: title,
        x: Double(rect.origin.x),
        y: Double(rect.origin.y),
        width: width,
        height: height,
        isOnscreen: isOnscreen
      )
    )
  }

  candidates.sort { lhs, rhs in
    if lhs.isOnscreen != rhs.isOnscreen {
      return lhs.isOnscreen && !rhs.isOnscreen
    }
    let lhsExact = matchesMirrorWindowTitle(lhs.title)
    let rhsExact = matchesMirrorWindowTitle(rhs.title)
    if lhsExact != rhsExact {
      return lhsExact && !rhsExact
    }
    return (lhs.width * lhs.height) > (rhs.width * rhs.height)
  }

  return (anyOwnerMatched, candidates.first)
}

private func buildStatusPayload(includeCmioUsb: Bool = false) -> StatusPayload {
  let appInstalled = FileManager.default.fileExists(atPath: iphoneMirroringAppPath)
  let qtInstalled = FileManager.default.fileExists(atPath: quickTimeAppPath)
  let screenGranted = CGPreflightScreenCaptureAccess()
  let axGranted = AXIsProcessTrusted()
  let (running, mirrorWin) = inspectMirroringState()
  // CMIO DAL plugin cold-init takes ~4s on macOS 26; skip unless explicitly requested (--with-usb)
  // since callers already probe USB devices via cached system_profiler SPUSBDataType.
  let usbDevices = includeCmioUsb ? discoverUsbIosVideoDevices() : []

  let winPayload = mirrorWin.map {
    WindowBoundsPayload(
      pid: $0.pid,
      windowId: $0.windowId,
      title: $0.title,
      x: $0.x,
      y: $0.y,
      width: $0.width,
      height: $0.height,
      isOnscreen: $0.isOnscreen
    )
  }

  return StatusPayload(
    platform: "darwin",
    iphoneMirroringAppInstalled: appInstalled,
    iphoneMirroringRunning: running,
    iphoneMirroringWindowFound: mirrorWin != nil,
    iphoneMirroringBundleId: iphoneMirroringBundleId,
    quickTimeInstalled: qtInstalled,
    usbIosDevices: usbDevices,
    permissions: PermissionsPayload(
      screenRecording: screenGranted ? "granted" : "denied",
      accessibility: axGranted ? "granted" : "denied"
    ),
    window: winPayload,
    checkedAt: Int64(Date().timeIntervalSince1970 * 1000.0)
  )
}

private func runLaunchCommand() {
  let appUrl = NSWorkspace.shared.urlForApplication(withBundleIdentifier: iphoneMirroringBundleId)
    ?? URL(fileURLWithPath: iphoneMirroringAppPath)

  if FileManager.default.fileExists(atPath: appUrl.path) {
    let config = NSWorkspace.OpenConfiguration()
    config.activates = false
    let semaphore = DispatchSemaphore(value: 0)
    NSWorkspace.shared.openApplication(at: appUrl, configuration: config) { _, _ in
      semaphore.signal()
    }
    let deadline = Date().addingTimeInterval(1.2)
    while semaphore.wait(timeout: .now()) == .timedOut && Date() < deadline {
      RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
    }

    let pollDeadline = Date().addingTimeInterval(1.5)
    while Date() < pollDeadline {
      let (_, win) = inspectMirroringState()
      if win != nil { break }
      Thread.sleep(forTimeInterval: 0.1)
    }
  }

  emitJsonLine(buildStatusPayload())
}

private let preferredHostAppNames: [String] = [
  "BetterMe",
  "Google Chrome",
  "Arc",
  "Safari",
  "Chromium",
  "Electron",
]

private func matchesHostAppCandidate(_ app: NSRunningApplication, candidate: String) -> Bool {
  let name = (app.localizedName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  let bundleId = (app.bundleIdentifier ?? "").lowercased()
  let bundleUrlName = app.bundleURL?.deletingPathExtension().lastPathComponent ?? ""
  if name.caseInsensitiveCompare(candidate) == .orderedSame
    || bundleUrlName.caseInsensitiveCompare(candidate) == .orderedSame {
    return true
  }
  switch candidate {
  case "BetterMe":
    return name.localizedCaseInsensitiveContains("BetterMe")
      || name.contains("迈向更好")
      || bundleId.contains("better-me")
      || bundleId.contains("betterme")
  case "Google Chrome":
    return bundleId == "com.google.chrome" || name.localizedCaseInsensitiveContains("Google Chrome")
  case "Arc":
    return bundleId == "company.thebrowser.browser"
  case "Safari":
    return bundleId == "com.apple.safari"
  case "Chromium":
    return bundleId == "org.chromium.chromium"
  case "Electron":
    return bundleId == "com.github.electron" || name.localizedCaseInsensitiveContains("Electron")
  default:
    return false
  }
}

private func activateRunningApp(_ app: NSRunningApplication) {
  guard !app.isTerminated else { return }
  if #available(macOS 14.0, *) {
    NSApplication.shared.yieldActivation(to: app)
  }
  _ = app.activate()
}

private func activeDisplayBoundsList() -> [CGRect] {
  var displayCount: UInt32 = 0
  guard CGGetActiveDisplayList(0, nil, &displayCount) == .success, displayCount > 0 else {
    return [CGDisplayBounds(CGMainDisplayID())]
  }
  var displays = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
  guard CGGetActiveDisplayList(displayCount, &displays, &displayCount) == .success, displayCount > 0 else {
    return [CGDisplayBounds(CGMainDisplayID())]
  }
  return displays.prefix(Int(displayCount)).map { CGDisplayBounds($0) }
}

private func displayContainingOrNearest(to point: CGPoint, displays: [CGRect]) -> CGRect {
  let list = displays.isEmpty ? [CGDisplayBounds(CGMainDisplayID())] : displays
  if let containing = list.first(where: { $0.contains(point) }) {
    return containing
  }
  var best = list[0]
  var bestDistSq = Double.greatestFiniteMagnitude
  for rect in list {
    let cx = min(max(point.x, rect.minX), rect.maxX)
    let cy = min(max(point.y, rect.minY), rect.maxY)
    let dx = Double(point.x - cx)
    let dy = Double(point.y - cy)
    let distSq = dx * dx + dy * dy
    if distSq < bestDistSq {
      bestDistSq = distSq
      best = rect
    }
  }
  return best
}

private func clampWindowOriginToDisplay(
  target: CGPoint,
  windowSize: CGSize,
  preferredDisplayPoint: CGPoint? = nil
) -> CGPoint {
  let displays = activeDisplayBoundsList()
  let probe = preferredDisplayPoint ?? target
  let display = displayContainingOrNearest(to: probe, displays: displays)
  let minX = display.minX + 4.0
  let maxX = max(minX, display.maxX - windowSize.width - 4.0)
  let minY = display.minY + 26.0 // >= display.minY + 24, keeping window clear of menu bar and inside display
  let maxY = max(minY, display.maxY - windowSize.height - 4.0)
  let clampedX = min(max(target.x, minX), maxX).rounded()
  let clampedY = min(max(target.y, minY), maxY).rounded()
  return CGPoint(x: clampedX, y: clampedY)
}

private func readAxPoint(_ element: AXUIElement, attribute: String) -> CGPoint? {
  var valueRef: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute as CFString, &valueRef) == .success,
        let raw = valueRef,
        CFGetTypeID(raw) == AXValueGetTypeID() else {
    return nil
  }
  let axVal = unsafeBitCast(raw, to: AXValue.self)
  guard AXValueGetType(axVal) == .cgPoint else { return nil }
  var pt = CGPoint.zero
  guard AXValueGetValue(axVal, .cgPoint, &pt) else { return nil }
  return pt
}

private func readAxSize(_ element: AXUIElement, attribute: String) -> CGSize? {
  var valueRef: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute as CFString, &valueRef) == .success,
        let raw = valueRef,
        CFGetTypeID(raw) == AXValueGetTypeID() else {
    return nil
  }
  let axVal = unsafeBitCast(raw, to: AXValue.self)
  guard AXValueGetType(axVal) == .cgSize else { return nil }
  var sz = CGSize.zero
  guard AXValueGetValue(axVal, .cgSize, &sz) else { return nil }
  return sz
}

private func findMainMirrorAxWindow(pid: pid_t) -> (element: AXUIElement, position: CGPoint, size: CGSize)? {
  let appElem = AXUIElementCreateApplication(pid)
  var windowsRef: CFTypeRef?
  guard AXUIElementCopyAttributeValue(appElem, kAXWindowsAttribute as CFString, &windowsRef) == .success,
        let windows = windowsRef as? [AXUIElement],
        !windows.isEmpty else {
    return nil
  }

  var tallCandidates: [(element: AXUIElement, position: CGPoint, size: CGSize, isStandard: Bool)] = []
  var fallbackCandidates: [(element: AXUIElement, position: CGPoint, size: CGSize, isStandard: Bool)] = []

  for win in windows {
    guard let pos = readAxPoint(win, attribute: kAXPositionAttribute as String),
          let size = readAxSize(win, attribute: kAXSizeAttribute as String),
          size.width > 80,
          size.height > 80 else {
      continue
    }
    var subroleRef: CFTypeRef?
    let subrole = (AXUIElementCopyAttributeValue(win, kAXSubroleAttribute as CFString, &subroleRef) == .success)
      ? ((subroleRef as? String) ?? "")
      : ""
    let isStandard = (subrole == (kAXStandardWindowSubrole as String)) || subrole.isEmpty
    if size.height >= 400 {
      tallCandidates.append((win, pos, size, isStandard))
    } else if isStandard {
      fallbackCandidates.append((win, pos, size, isStandard))
    }
  }

  let pool = !tallCandidates.isEmpty ? tallCandidates : fallbackCandidates
  guard let best = pool.max(by: { lhs, rhs in
    if lhs.isStandard != rhs.isStandard {
      return !lhs.isStandard && rhs.isStandard
    }
    return (lhs.size.width * lhs.size.height) < (rhs.size.width * rhs.size.height)
  }) else {
    return nil
  }
  return (best.element, best.position, best.size)
}

@discardableResult
private func moveMirrorWindow(
  pid: pid_t,
  to target: CGPoint,
  preferredDisplayPoint: CGPoint? = nil
) -> CGPoint? {
  guard AXIsProcessTrusted(),
        let mainWin = findMainMirrorAxWindow(pid: pid) else {
    return nil
  }
  let clamped = clampWindowOriginToDisplay(
    target: target,
    windowSize: mainWin.size,
    preferredDisplayPoint: preferredDisplayPoint
  )
  let dx = abs(Double(clamped.x - mainWin.position.x))
  let dy = abs(Double(clamped.y - mainWin.position.y))
  if dx <= 2.0 && dy <= 2.0 {
    return mainWin.position
  }
  var mutablePt = clamped
  guard let posValue = AXValueCreate(.cgPoint, &mutablePt) else {
    return mainWin.position
  }
  let err = AXUIElementSetAttributeValue(mainWin.element, kAXPositionAttribute as CFString, posValue)
  if err == .success {
    return readAxPoint(mainWin.element, attribute: kAXPositionAttribute as String) ?? clamped
  }
  return mainWin.position
}

private func isEligibleHostApplication(_ app: NSRunningApplication, continuityPid: pid_t?) -> Bool {
  if app.isTerminated { return false }
  if app.processIdentifier == ProcessInfo.processInfo.processIdentifier { return false }
  if let cPid = continuityPid, app.processIdentifier == cPid { return false }
  guard app.activationPolicy == .regular else { return false }
  if app.bundleIdentifier == iphoneMirroringBundleId { return false }
  if let name = app.localizedName, iphoneMirroringOwnerNames.contains(name) { return false }
  return true
}

private func topmostOnScreenWindowBounds(forPid targetPid: pid_t) -> CGRect? {
  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  guard let windowList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    return nil
  }
  for entry in windowList {
    guard let ownerPid = entry[kCGWindowOwnerPID as String] as? pid_t,
          ownerPid == targetPid else { continue }
    let layer = (entry[kCGWindowLayer as String] as? Int) ?? -1
    guard layer == 0 else { continue }
    guard let boundsObj = entry[kCGWindowBounds as String] else { continue }
    let boundsRef = boundsObj as CFTypeRef
    guard CFGetTypeID(boundsRef) == CFDictionaryGetTypeID(),
          let rect = CGRect(dictionaryRepresentation: boundsObj as! CFDictionary),
          rect.width >= 320,
          rect.height >= 240 else {
      continue
    }
    return rect
  }
  return nil
}

private func resolveHostApplication(
  mirrorWindow: MirrorWindowInfo?,
  preferredPid: pid_t?
) -> (app: NSRunningApplication, windowBounds: CGRect?)? {
  let continuityPid = mirrorWindow?.pid

  // 1st choice: preferredPid if alive, regular activation policy, and != com.apple.ScreenContinuity
  if let pref = preferredPid,
     let app = NSRunningApplication(processIdentifier: pref),
     isEligibleHostApplication(app, continuityPid: continuityPid) {
    return (app, topmostOnScreenWindowBounds(forPid: app.processIdentifier))
  }

  // 2nd choice: NSWorkspace.shared.frontmostApplication if alive, regular, and != com.apple.ScreenContinuity
  if let front = NSWorkspace.shared.frontmostApplication,
     isEligibleHostApplication(front, continuityPid: continuityPid) {
    return (front, topmostOnScreenWindowBounds(forPid: front.processIdentifier))
  }

  // 3rd choice: Walk CGWindowListCopyWindowInfo in front-to-back Z-order!
  let displays = activeDisplayBoundsList()
  let mirrorRect = mirrorWindow.map {
    CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height)
  }
  let mirrorDisplay = mirrorRect.map {
    displayContainingOrNearest(to: CGPoint(x: $0.midX, y: $0.midY), displays: displays)
  }

  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  if let windowList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] {
    var pidAppCache: [pid_t: NSRunningApplication] = [:]
    var topmostSameDisplayOrOverlap: (app: NSRunningApplication, windowBounds: CGRect?)?
    var topmostAnyRegular: (app: NSRunningApplication, windowBounds: CGRect?)?

    for entry in windowList {
      guard let ownerPid = entry[kCGWindowOwnerPID as String] as? pid_t else { continue }
      if let cPid = continuityPid, ownerPid == cPid { continue }
      if ownerPid == ProcessInfo.processInfo.processIdentifier { continue }

      let ownerName = (entry[kCGWindowOwnerName as String] as? String) ?? ""
      if iphoneMirroringOwnerNames.contains(ownerName) || matchesMirrorWindowTitle(ownerName) {
        continue
      }

      let layer = (entry[kCGWindowLayer as String] as? Int) ?? -1
      guard layer == 0 else { continue }

      guard let boundsObj = entry[kCGWindowBounds as String] else { continue }
      let boundsRef = boundsObj as CFTypeRef
      guard CFGetTypeID(boundsRef) == CFDictionaryGetTypeID(),
            let rect = CGRect(dictionaryRepresentation: boundsObj as! CFDictionary),
            rect.width >= 320,
            rect.height >= 240 else {
        continue
      }

      let app: NSRunningApplication?
      if let cached = pidAppCache[ownerPid] {
        app = cached
      } else if let lookedUp = NSRunningApplication(processIdentifier: ownerPid) {
        pidAppCache[ownerPid] = lookedUp
        app = lookedUp
      } else {
        app = nil
      }
      guard let validApp = app, isEligibleHostApplication(validApp, continuityPid: continuityPid) else {
        continue
      }

      if topmostAnyRegular == nil {
        topmostAnyRegular = (validApp, rect)
      }

      if let mRect = mirrorRect, let mDisp = mirrorDisplay {
        let winDisp = displayContainingOrNearest(to: CGPoint(x: rect.midX, y: rect.midY), displays: displays)
        let sameDisplay = abs(winDisp.minX - mDisp.minX) < 1.0 && abs(winDisp.minY - mDisp.minY) < 1.0
        if rect.intersects(mRect) || sameDisplay {
          topmostSameDisplayOrOverlap = (validApp, rect)
          break
        }
      } else {
        topmostSameDisplayOrOverlap = (validApp, rect)
        break
      }
    }

    if let match = topmostSameDisplayOrOverlap ?? topmostAnyRegular {
      return match
    }
  }

  // Final fallback: preferredHostAppNames, then any regular non-Continuity running app
  let running = NSWorkspace.shared.runningApplications.filter {
    isEligibleHostApplication($0, continuityPid: continuityPid)
  }
  for candidate in preferredHostAppNames {
    if let matched = running.first(where: { matchesHostAppCandidate($0, candidate: candidate) }) {
      return (matched, topmostOnScreenWindowBounds(forPid: matched.processIdentifier))
    }
  }
  if let fallback = running.first {
    return (fallback, topmostOnScreenWindowBounds(forPid: fallback.processIdentifier))
  }
  return nil
}

private func runHideBehindCommand(args: [String]) {
  // NEVER minimize or hide com.apple.ScreenContinuity (minimizing/hiding pauses ScreenCaptureKit!).
  // Keep the capture source on screen, covered by the host. Never switch apps
  // when another application already has focus.
  var parkX: Double?
  var parkY: Double?
  var idx = 0
  while idx < args.count {
    let arg = args[idx]
    if arg == "--park-x", idx + 1 < args.count, let parsed = Double(args[idx + 1]), parsed.isFinite {
      parkX = parsed
      idx += 2
    } else if arg == "--park-y", idx + 1 < args.count, let parsed = Double(args[idx + 1]), parsed.isFinite {
      parkY = parsed
      idx += 2
    } else {
      idx += 1
    }
  }

  let (_, initialMirrorWin) = inspectMirroringState()
  var effectiveMirrorWin = initialMirrorWin
  let hasExplicitParkCoords = (parkX != nil && parkY != nil)

  if let px = parkX, let py = parkY, let win = effectiveMirrorWin {
    let targetPt = CGPoint(x: px, y: py)
    let displayProbe = CGPoint(x: px + min(147.0, win.width * 0.5), y: py + min(180.0, win.height * 0.5))
    if let moved = moveMirrorWindow(pid: win.pid, to: targetPt, preferredDisplayPoint: displayProbe) {
      effectiveMirrorWin = MirrorWindowInfo(
        pid: win.pid,
        windowId: win.windowId,
        title: win.title,
        x: Double(moved.x),
        y: Double(moved.y),
        width: win.width,
        height: win.height,
        isOnscreen: win.isOnscreen
      )
    }
  }

  guard let resolved = resolveHostApplication(mirrorWindow: effectiveMirrorWin, preferredPid: nil) else {
    emitRawJson(["ok": false, "error": "host_app_not_found"])
    return
  }

  // When no explicit park coords were given, ensure iPhone Mirroring lies inside the host window's bounds
  // so activating the host window genuinely occludes it even if the host window isn't full-screen.
  if !hasExplicitParkCoords,
     let win = effectiveMirrorWin,
     let hostBounds = resolved.windowBounds ?? topmostOnScreenWindowBounds(forPid: resolved.app.processIdentifier) {
    let mirrorRect = CGRect(x: win.x, y: win.y, width: win.width, height: win.height)
    let overlap = hostBounds.intersection(mirrorRect)
    let coveredByHost = !overlap.isNull
      && overlap.width >= min(mirrorRect.width, hostBounds.width) * 0.9
      && overlap.height >= min(mirrorRect.height, hostBounds.height) * 0.9
    if !coveredByHost {
      let targetX = min(
        max(mirrorRect.minX, hostBounds.minX + 16.0),
        max(hostBounds.minX + 16.0, hostBounds.maxX - mirrorRect.width - 16.0)
      )
      let targetY = min(
        max(mirrorRect.minY, hostBounds.minY + 36.0),
        max(hostBounds.minY + 36.0, hostBounds.maxY - mirrorRect.height - 16.0)
      )
      _ = moveMirrorWindow(
        pid: win.pid,
        to: CGPoint(x: targetX, y: targetY),
        preferredDisplayPoint: CGPoint(x: hostBounds.midX, y: hostBounds.midY)
      )
    }
  }

  guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == iphoneMirroringBundleId,
        preferredHostAppNames.contains(where: { matchesHostAppCandidate(resolved.app, candidate: $0) }) else {
    emitRawJson(["ok": true])
    return
  }
  activateRunningApp(resolved.app)

  let rawName = resolved.app.localizedName
    ?? resolved.app.bundleURL?.deletingPathExtension().lastPathComponent
    ?? "BetterMe"
  let cleanName = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
  emitRawJson([
    "ok": true,
    "activatedApp": cleanName.isEmpty ? "BetterMe" : cleanName
  ])
}

private func runRequestPermissionCommand(pane: String) {
  switch pane {
  case "screen-recording":
    let granted = CGRequestScreenCaptureAccess()
    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
      NSWorkspace.shared.open(url)
    }
    emitRawJson(["ok": true, "granted": granted])
  case "accessibility":
    let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
    let granted = AXIsProcessTrustedWithOptions(options)
    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
      NSWorkspace.shared.open(url)
    }
    emitRawJson(["ok": true, "granted": granted])
  default:
    emitRawJson(["ok": false, "granted": false, "error": "invalid_permission_pane"])
    exit(1)
  }
}

private let ansiKeyCodeByName: [String: CGKeyCode] = [
  "Backspace": 51,
  "Delete": 117,
  "Enter": 36,
  "Return": 36,
  "Escape": 53,
  "Tab": 48,
  "Space": 49,
  " ": 49,
  "ArrowLeft": 123,
  "ArrowRight": 124,
  "ArrowDown": 125,
  "ArrowUp": 126,
  "Home": 115,
  "End": 119,
  "PageUp": 116,
  "PageDown": 121,
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
  "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
  "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
  "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
  "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
  "m": 46, ".": 47, "`": 50
]

private let domCodeToKeyCode: [String: CGKeyCode] = [
  "Backspace": 51,
  "Delete": 117,
  "Enter": 36,
  "NumpadEnter": 76,
  "Escape": 53,
  "Tab": 48,
  "Space": 49,
  "ArrowLeft": 123,
  "ArrowRight": 124,
  "ArrowDown": 125,
  "ArrowUp": 126,
  "Digit1": 18, "Digit2": 19, "Digit3": 20, "Digit4": 21, "Digit5": 23,
  "Digit6": 22, "Digit7": 26, "Digit8": 28, "Digit9": 25, "Digit0": 29,
  "KeyA": 0, "KeyS": 1, "KeyD": 2, "KeyF": 3, "KeyH": 4, "KeyG": 5,
  "KeyZ": 6, "KeyX": 7, "KeyC": 8, "KeyV": 9, "KeyB": 11, "KeyQ": 12,
  "KeyW": 13, "KeyE": 14, "KeyR": 15, "KeyY": 16, "KeyT": 17, "KeyO": 31,
  "KeyU": 32, "KeyI": 34, "KeyP": 35, "KeyL": 37, "KeyJ": 38, "KeyK": 40,
  "KeyN": 45, "KeyM": 46
]

private func clampUnit(_ value: Double) -> Double {
  if !value.isFinite { return 0.5 }
  return min(max(value, 0.0), 1.0)
}

private func clampCropInset(_ value: Any?) -> Double {
  guard let num = (value as? NSNumber)?.doubleValue, num.isFinite else { return 0.0 }
  return min(max(num, 0.0), 0.45)
}

private func parseCropInsets(_ cropRaw: Any?) -> (top: Double, bottom: Double, left: Double, right: Double) {
  guard let crop = cropRaw as? [String: Any] else {
    return (0.0, 0.0, 0.0, 0.0)
  }
  return (
    clampCropInset(crop["top"]),
    clampCropInset(crop["bottom"]),
    clampCropInset(crop["left"]),
    clampCropInset(crop["right"])
  )
}

private func mapNormalizedPoint(
  window: MirrorWindowInfo,
  nxRaw: Any?,
  nyRaw: Any?,
  cropRaw: Any?
) -> CGPoint {
  let nx = clampUnit((nxRaw as? NSNumber)?.doubleValue ?? 0.5)
  let ny = clampUnit((nyRaw as? NSNumber)?.doubleValue ?? 0.5)
  let (top, bottom, left, right) = parseCropInsets(cropRaw)

  // Preserve exact global Quartz coordinates including negative multi-monitor X/Y.
  let contentX = window.x + window.width * left
  let contentY = window.y + window.height * top
  let contentW = max(1.0, window.width * max(0.1, 1.0 - left - right))
  let contentH = max(1.0, window.height * max(0.1, 1.0 - top - bottom))

  return CGPoint(
    x: contentX + nx * contentW,
    y: contentY + ny * contentH
  )
}

// All pointer and key events are addressed to the mirror process. Foreground
// handoffs would briefly expose a second phone and redirect the user's input.
private final class ControlDaemonContext: @unchecked Sendable {
  private struct Press {
    let window: MirrorWindowInfo
    let button: CGMouseButton
    var point: CGPoint
  }

  private struct Scroll {
    let window: MirrorWindowInfo
    let point: CGPoint
    let end: DispatchWorkItem
  }

  private let privateEventSource: CGEventSource? = {
    let s = CGEventSource(stateID: .privateState)
    s?.localEventsSuppressionInterval = 0.0
    return s
  }()

  private var cachedWindow: MirrorWindowInfo?
  private var cachedWindowAt: TimeInterval = 0
  private var press: Press?
  private var scroll: Scroll?

  func shutdown() {
    finishScroll()
    releasePress()
  }

  private func resolveWindow(forceRefresh: Bool) -> MirrorWindowInfo? {
    let now = ProcessInfo.processInfo.systemUptime
    if !forceRefresh, let win = cachedWindow, (now - cachedWindowAt) < 0.35 {
      return win
    }
    let (_, refreshed) = inspectMirroringState()
    cachedWindow = refreshed
    cachedWindowAt = now
    return refreshed
  }

  private func updateCachedWindow(_ base: MirrorWindowInfo, movedOrigin: CGPoint) -> MirrorWindowInfo {
    let updated = MirrorWindowInfo(
      pid: base.pid,
      windowId: base.windowId,
      title: base.title,
      x: Double(movedOrigin.x),
      y: Double(movedOrigin.y),
      width: base.width,
      height: base.height,
      isOnscreen: base.isOnscreen
    )
    cachedWindow = updated
    cachedWindowAt = ProcessInfo.processInfo.systemUptime
    return updated
  }

  // Some WindowServer versions preserve only the global point when a CGEvent
  // crosses processes. Resolve the optional local-coordinate setter at runtime.
  private typealias SetWindowPoint = @convention(c) (CGEvent, CGPoint) -> Void
  private static let setWindowPoint: SetWindowPoint? = {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGEventSetWindowLocation") else {
      return nil
    }
    return unsafeBitCast(symbol, to: SetWindowPoint.self)
  }()

  private func mouseEvent(
    _ type: CGEventType, at point: CGPoint, button: CGMouseButton, window: MirrorWindowInfo
  ) -> CGEvent? {
    // AppKit routes a background mouse event by its window number. The
    // WindowServer hit-test hints alone do not set NSEvent.windowNumber.
    let localPoint = NSPoint(x: point.x - window.x, y: window.height - (point.y - window.y))
    guard let kind = NSEvent.EventType(rawValue: UInt(type.rawValue)),
          let event = NSEvent.mouseEvent(
            with: kind, location: localPoint, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowId, context: nil, eventNumber: 0, clickCount: 1,
            pressure: type == .leftMouseUp || type == .rightMouseUp ? 0 : 1
          )?.cgEvent else { return nil }
    event.location = point
    Self.setWindowPoint?(event, CGPoint(x: point.x - window.x, y: point.y - window.y))
    event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(window.pid))
    event.setIntegerValueField(.mouseEventButtonNumber, value: Int64(button.rawValue))
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != window.pid {
      event.flags = .maskCommand
    }
    event.setIntegerValueField(.mouseEventClickState, value: 1)
    event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window.windowId))
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window.windowId))
    return event
  }

  @discardableResult
  private func releasePress(at point: CGPoint? = nil) -> Bool {
    guard let current = press else { return true }
    press = nil
    let type: CGEventType = current.button == .right ? .rightMouseUp : .leftMouseUp
    guard let up = mouseEvent(type, at: point ?? current.point, button: current.button, window: current.window) else {
      return false
    }
    up.postToPid(current.window.pid)
    return true
  }

  private func sendPointer(type: String, command: [String: Any], window: MirrorWindowInfo) -> Bool {
    finishScroll()
    let point = safeMirrorInteractionPoint(
      window: window, nxRaw: command["nx"], nyRaw: command["ny"], cropRaw: command["crop"],
      avoidWindowTitlebarDrag: true
    )
    if type == "pointerDown" {
      releasePress()
      let right = (command["button"] as? String) == "right"
      let button: CGMouseButton = right ? .right : .left
      guard let down = mouseEvent(right ? .rightMouseDown : .leftMouseDown, at: point, button: button, window: window) else {
        return false
      }
      press = Press(window: window, button: button, point: point)
      down.postToPid(window.pid)
      return true
    }
    guard let current = press else { return true }
    guard current.window.pid == window.pid, current.window.windowId == window.windowId else {
      return releasePress()
    }
    if type == "pointerUp" || (command["buttons"] as? Int) == 0 {
      return releasePress(at: point)
    }
    let dragType: CGEventType = current.button == .right ? .rightMouseDragged : .leftMouseDragged
    guard let drag = mouseEvent(dragType, at: point, button: current.button, window: window) else { return false }
    press?.point = point
    drag.postToPid(window.pid)
    return true
  }

  @discardableResult
  private func postContinuousTrackpadWheel(
    wheelY: Int32,
    wheelX: Int32,
    phase: Int64,
    location: CGPoint,
    window: MirrorWindowInfo
  ) -> Bool {
    guard let ev = CGEvent(
      scrollWheelEvent2Source: privateEventSource,
      units: .pixel,
      wheelCount: 2,
      wheel1: wheelY,
      wheel2: wheelX,
      wheel3: 0
    ) else {
      return false
    }
    ev.flags = []
    ev.location = location
    Self.setWindowPoint?(ev, CGPoint(x: location.x - window.x, y: location.y - window.y))
    ev.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(window.pid))
    // AppKit window number, independent of global pointer hit-testing.
    if let number = CGEventField(rawValue: 51) {
      ev.setIntegerValueField(number, value: Int64(window.windowId))
    }
    if phase != 0 {
      ev.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
      ev.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
    }
    ev.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window.windowId))
    ev.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window.windowId))
    ev.postToPid(window.pid)
    return true
  }

  private func finishScroll() {
    guard let current = scroll else { return }
    scroll = nil
    current.end.cancel()
    postContinuousTrackpadWheel(wheelY: 0, wheelX: 0, phase: 4, location: current.point, window: current.window)
  }

  private func sendWheel(_ cmd: [String: Any], window: MirrorWindowInfo) -> Bool {
    func pixels(_ raw: Any?) -> Int32 {
      guard let delta = (raw as? NSNumber)?.doubleValue, delta.isFinite else { return 0 }
      return Int32(min(max((-delta).rounded(), -240), 240))
    }
    let x = pixels(cmd["deltaX"])
    let y = pixels(cmd["deltaY"])
    if x == 0 && y == 0 { return true }
    if let current = scroll, current.window.windowId != window.windowId || current.window.pid != window.pid {
      finishScroll()
    }
    let point = safeMirrorInteractionPoint(
      window: window, nxRaw: cmd["nx"], nyRaw: cmd["ny"], cropRaw: cmd["crop"],
      avoidWindowTitlebarDrag: true
    )
    guard postContinuousTrackpadWheel(
      wheelY: y, wheelX: x, phase: scroll == nil ? 1 : 2, location: point, window: window
    ) else { return false }
    scroll?.end.cancel()
    let end = DispatchWorkItem { [weak self] in self?.finishScroll() }
    scroll = Scroll(window: window, point: point, end: end)
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(100), execute: end)
    return true
  }

  // Automated input targets this window's process. It leaves the macOS
  // pointer, foreground application and system pasteboard alone.
  private func sendBackgroundGesture(
    type: String, command: [String: Any], window: MirrorWindowInfo
  ) -> Bool {
    let isTap = type == "tap"
    let isBack = type == "action"
    let start = mapNormalizedPoint(
      window: window,
      nxRaw: isTap ? command["nx"] : isBack ? 0.03 : (command["fromX"] ?? 0.5),
      nyRaw: isTap ? command["ny"] : isBack ? 0.5 : (command["fromY"] ?? 0.74),
      cropRaw: command["crop"]
    )
    let end = isTap ? start : mapNormalizedPoint(
      window: window,
      nxRaw: isBack ? 0.65 : (command["toX"] ?? 0.5),
      nyRaw: isBack ? 0.5 : (command["toY"] ?? 0.26),
      cropRaw: command["crop"]
    )
    let requestedDuration = (command["durationMs"] as? NSNumber)?.doubleValue ?? (isBack ? 100 : 320)
    let durationMs = min(max(requestedDuration.isFinite ? requestedDuration : 320, 80), 1200)
    let steps = max(6, Int(durationMs / 16))
    let interval = durationMs / Double(steps) / 1000
    if type == "swipe" && abs(end.y - start.y) > 2 * abs(end.x - start.x) {
      // Mirroring scrolls at the phone's last pointer position. A release
      // without a press aims inside the list without opening a job card.
      let center = CGPoint(x: (start.x + end.x) / 2, y: (start.y + end.y) / 2)
      guard let release = mouseEvent(.leftMouseUp, at: center, button: .left, window: window),
            let hover = mouseEvent(.mouseMoved, at: center, button: .left, window: window) else { return false }
      release.postToPid(window.pid)
      hover.flags = []
      hover.postToPid(window.pid)
      Thread.sleep(forTimeInterval: 0.016)
      var sent: Int32 = 0
      for step in 1...steps {
        guard let current = resolveWindow(forceRefresh: false), current.windowId == window.windowId,
              current.pid == window.pid else { return false }
        let next = Int32(((end.y - start.y) * CGFloat(step) / CGFloat(steps)).rounded())
        guard postContinuousTrackpadWheel(wheelY: next - sent, wheelX: 0, phase: 0,
                                          location: center, window: window) else { return false }
        sent = next
        Thread.sleep(forTimeInterval: interval)
      }
      return true
    }
    let isRight = isTap && (command["button"] as? String) == "right"
    let button: CGMouseButton = isRight ? .right : .left
    func makeEvent(_ eventType: CGEventType, at point: CGPoint) -> CGEvent? {
      mouseEvent(eventType, at: point, button: button, window: window)
    }
    guard let down = makeEvent(isRight ? .rightMouseDown : .leftMouseDown, at: start) else { return false }
    down.postToPid(window.pid)
    if isTap {
      Thread.sleep(forTimeInterval: 0.035)
    } else {
      for step in 1...steps {
        Thread.sleep(forTimeInterval: interval)
        let progress = Double(step) / Double(steps)
        let point = CGPoint(x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress)
        guard let drag = makeEvent(.leftMouseDragged, at: point) else {
          makeEvent(.leftMouseUp, at: point)?.postToPid(window.pid)
          return false
        }
        drag.postToPid(window.pid)
      }
    }
    guard let up = makeEvent(isRight ? .rightMouseUp : .leftMouseUp, at: end) else { return false }
    up.postToPid(window.pid)
    return true
  }

  private func safeMirrorLocalOffset(
    window: MirrorWindowInfo,
    nxRaw: Any?,
    nyRaw: Any?,
    cropRaw: Any?,
    avoidWindowTitlebarDrag: Bool
  ) -> (dx: Double, dy: Double) {
    let nx = clampUnit((nxRaw as? NSNumber)?.doubleValue ?? 0.5)
    let ny = clampUnit((nyRaw as? NSNumber)?.doubleValue ?? 0.5)
    let (top, bottom, left, right) = parseCropInsets(cropRaw)
    let contentW = max(1.0, window.width * max(0.1, 1.0 - left - right))
    let contentH = max(1.0, window.height * max(0.1, 1.0 - top - bottom))
    let dx = window.width * left + nx * contentW
    var dy = window.height * top + ny * contentH
    // Protect iPhone Mirroring.app's top ~28pt macOS window-drag titlebar strip when uncropped
    // so top-edge swipes/clicks interact with iOS instead of dragging the native macOS window!
    if avoidWindowTitlebarDrag && top < 0.01 && window.height >= 200.0 {
      dy = max(dy, 29.0)
    }
    return (dx, dy)
  }

  private func safeMirrorInteractionPoint(
    window: MirrorWindowInfo,
    nxRaw: Any?,
    nyRaw: Any?,
    cropRaw: Any?,
    avoidWindowTitlebarDrag: Bool
  ) -> CGPoint {
    let offset = safeMirrorLocalOffset(
      window: window,
      nxRaw: nxRaw,
      nyRaw: nyRaw,
      cropRaw: cropRaw,
      avoidWindowTitlebarDrag: avoidWindowTitlebarDrag
    )
    return CGPoint(x: window.x + offset.dx, y: window.y + offset.dy)
  }

  private func pressContinuityMenuItem(
    pid: pid_t,
    cmdChar: String,
    fallbackTitles: [String]
  ) -> Bool {
    guard AXIsProcessTrusted() else { return false }
    let appEl = AXUIElementCreateApplication(pid)
    var menuBarRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(appEl, kAXMenuBarAttribute as CFString, &menuBarRef) == .success,
          let rawMenuBar = menuBarRef,
          CFGetTypeID(rawMenuBar) == AXUIElementGetTypeID() else {
      return false
    }
    let menuBar = unsafeBitCast(rawMenuBar, to: AXUIElement.self)

    var topMenusRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(menuBar, kAXChildrenAttribute as CFString, &topMenusRef) == .success,
          let topMenus = topMenusRef as? [AXUIElement] else {
      return false
    }

    let expectedCmd = cmdChar.lowercased()
    let expectedTitles = Set(fallbackTitles.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) })

    for topItem in topMenus {
      var submenusRef: CFTypeRef?
      guard AXUIElementCopyAttributeValue(topItem, kAXChildrenAttribute as CFString, &submenusRef) == .success,
            let submenus = submenusRef as? [AXUIElement],
            let submenu = submenus.first else {
        continue
      }

      var itemsRef: CFTypeRef?
      guard AXUIElementCopyAttributeValue(submenu, kAXChildrenAttribute as CFString, &itemsRef) == .success,
            let items = itemsRef as? [AXUIElement] else {
        continue
      }

      for item in items {
        var matched = false
        var cmdRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(item, "AXMenuItemCmdChar" as CFString, &cmdRef) == .success,
           let itemCmd = cmdRef as? String,
           itemCmd.lowercased() == expectedCmd {
          var modRef: CFTypeRef?
          let mods = (AXUIElementCopyAttributeValue(item, "AXMenuItemCmdModifiers" as CFString, &modRef) == .success)
            ? ((modRef as? NSNumber)?.intValue ?? 0)
            : 0
          if mods == 0 {
            matched = true
          }
        }

        if !matched {
          var titleRef: CFTypeRef?
          if AXUIElementCopyAttributeValue(item, kAXTitleAttribute as CFString, &titleRef) == .success,
             let title = titleRef as? String,
             expectedTitles.contains(title.trimmingCharacters(in: .whitespacesAndNewlines)) {
            matched = true
          }
        }

        guard matched else { continue }

        var enabledRef: CFTypeRef?
        let isEnabled = (AXUIElementCopyAttributeValue(item, kAXEnabledAttribute as CFString, &enabledRef) == .success)
          && ((enabledRef as? Bool) == true)
        if isEnabled, AXUIElementPerformAction(item, kAXPressAction as CFString) == .success {
          return true
        }
      }
    }
    return false
  }

  private func findAxElementByIdentifier(
    _ element: AXUIElement,
    axIdentifier: String,
    depth: Int
  ) -> AXUIElement? {
    var idRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(element, "AXIdentifier" as CFString, &idRef) == .success,
       let idStr = idRef as? String,
       idStr == axIdentifier {
      return element
    }
    guard depth < 5 else { return nil }
    var childrenRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenRef) == .success,
          let children = childrenRef as? [AXUIElement] else {
      return nil
    }
    for child in children {
      if let found = findAxElementByIdentifier(child, axIdentifier: axIdentifier, depth: depth + 1) {
        return found
      }
    }
    return nil
  }

  // Only Apple's native paused screen may consume this command. A "Continue"
  // button inside a mirrored app must never be treated as a connection control.
  private func resumePausedMirror(pid: pid_t) -> String? {
    func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
      var value: CFTypeRef?
      guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
      return value
    }
    func labelled(_ element: AXUIElement, _ labels: Set<String>) -> Bool {
      for key in [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute] {
        if let text = attribute(element, key) as? String,
           labels.contains(text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()) { return true }
      }
      return false
    }
    guard let win = findMainMirrorAxWindow(pid: pid)?.element,
          attribute(win, "AXIdentifier") as? String == "iphone-mirroring-main" else {
      return "mirror_resume_window_unverified"
    }
    var visited = 0
    var paused = false
    var buttons: [AXUIElement] = []
    func inspect(_ element: AXUIElement, depth: Int) {
      guard visited < 32, depth <= 5 else { return }
      visited += 1
      let role = attribute(element, kAXRoleAttribute) as? String
      if role == kAXStaticTextRole && labelled(element, ["连接暂停", "连接已暂停", "connection paused"]) {
        paused = true
      } else if role == kAXButtonRole && labelled(element, ["继续", "resume", "continue"]) {
        buttons.append(element)
      }
      if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
        for child in children.prefix(32) { inspect(child, depth: depth + 1) }
      }
    }
    inspect(win, depth: 0)
    guard paused else { return "mirror_resume_status_unverified" }
    guard buttons.count == 1 else { return "mirror_resume_button_unverified" }
    return AXUIElementPerformAction(buttons[0], kAXPressAction as CFString) == .success
      ? nil : "mirror_resume_press_failed"
  }

  private func pressContinuityToolbarButton(pid: pid_t, axIdentifier: String) -> Bool {
    guard AXIsProcessTrusted() else { return false }
    let appElem = AXUIElementCreateApplication(pid)
    var windowsRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(appElem, kAXWindowsAttribute as CFString, &windowsRef) == .success,
          let windows = windowsRef as? [AXUIElement] else {
      return false
    }
    for win in windows {
      if let button = findAxElementByIdentifier(win, axIdentifier: axIdentifier, depth: 0),
         AXUIElementPerformAction(button, kAXPressAction as CFString) == .success {
        return true
      }
    }
    return false
  }

  private func postZeroFocusKeyStrokeToPid(
    pid: pid_t,
    keyCode: CGKeyCode,
    flags: CGEventFlags
  ) -> Bool {
    guard let keyDown = CGEvent(keyboardEventSource: privateEventSource, virtualKey: keyCode, keyDown: true),
          let keyUp = CGEvent(keyboardEventSource: privateEventSource, virtualKey: keyCode, keyDown: false) else {
      return false
    }

    var modifiers: [(flag: CGEventFlags, keyCode: CGKeyCode)] = []
    if flags.contains(.maskCommand) { modifiers.append((.maskCommand, 55)) }
    if flags.contains(.maskShift) { modifiers.append((.maskShift, 56)) }
    if flags.contains(.maskAlternate) { modifiers.append((.maskAlternate, 58)) }
    if flags.contains(.maskControl) { modifiers.append((.maskControl, 59)) }

    if !modifiers.isEmpty {
      var activeFlags: CGEventFlags = []
      for mod in modifiers {
        activeFlags.insert(mod.flag)
        if let modDown = CGEvent(keyboardEventSource: privateEventSource, virtualKey: mod.keyCode, keyDown: true) {
          modDown.flags = activeFlags
          modDown.postToPid(pid)
        }
      }
      Thread.sleep(forTimeInterval: 0.020)
    }

    keyDown.flags = flags
    keyUp.flags = flags
    keyDown.postToPid(pid)
    Thread.sleep(forTimeInterval: 0.022)
    keyUp.postToPid(pid)

    if !modifiers.isEmpty {
      Thread.sleep(forTimeInterval: 0.015)
      var remainingFlags = flags
      for mod in modifiers.reversed() {
        remainingFlags.remove(mod.flag)
        if let modUp = CGEvent(keyboardEventSource: privateEventSource, virtualKey: mod.keyCode, keyDown: false) {
          modUp.flags = remainingFlags
          modUp.postToPid(pid)
        }
      }
    }
    return true
  }

  private func postZeroFocusUnicodeToPid(
    pid: pid_t,
    utf16: [UniChar],
    flags: CGEventFlags = []
  ) -> Bool {
    var chars = utf16
    guard let keyDown = CGEvent(keyboardEventSource: privateEventSource, virtualKey: 0, keyDown: true),
          let keyUp = CGEvent(keyboardEventSource: privateEventSource, virtualKey: 0, keyDown: false) else {
      return false
    }
    keyDown.flags = flags
    keyUp.flags = flags
    keyDown.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: &chars)
    keyUp.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: &chars)
    keyDown.postToPid(pid)
    Thread.sleep(forTimeInterval: 0.012)
    keyUp.postToPid(pid)
    return true
  }

  private func ansiHidKeyForAsciiScalar(_ scalar: Unicode.Scalar) -> (keyCode: CGKeyCode, flags: CGEventFlags)? {
    guard scalar.value <= 127 else { return nil }
    switch scalar.value {
    case 9: return (48, [])   // Tab
    case 10, 13: return (36, []) // Return
    default: break
    }
    let ch = String(scalar)
    if let code = ansiKeyCodeByName[ch] {
      return (code, [])
    }
    if scalar.value >= 65 && scalar.value <= 90,
       let code = ansiKeyCodeByName[ch.lowercased()] {
      return (code, .maskShift)
    }
    let shiftedAsciiKeyCodes: [String: CGKeyCode] = [
      "!": 18, "@": 19, "#": 20, "$": 21, "%": 23,
      "^": 22, "&": 26, "*": 28, "(": 25, ")": 29,
      "_": 27, "+": 24, "{": 33, "}": 30, "|": 42,
      ":": 41, "\"": 39, "<": 43, ">": 47, "?": 44,
      "~": 50
    ]
    if let code = shiftedAsciiKeyCodes[ch] {
      return (code, .maskShift)
    }
    return nil
  }

  private func sendText(_ text: String, pid: pid_t, shift: Bool = false) -> Bool {
    for (index, scalar) in text.unicodeScalars.enumerated() {
      if index > 0 { Thread.sleep(forTimeInterval: 0.024) }
      let flags: CGEventFlags = shift ? .maskShift : []
      if let mapped = ansiHidKeyForAsciiScalar(scalar) {
        guard postZeroFocusKeyStrokeToPid(pid: pid, keyCode: mapped.keyCode, flags: mapped.flags.union(flags)) else {
          return false
        }
      } else if !postZeroFocusUnicodeToPid(pid: pid, utf16: Array(scalar.utf16), flags: flags) {
        return false
      }
    }
    return true
  }

  func handleLine(_ rawLine: String) {
    let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return }

    guard let lineData = trimmed.data(using: .utf8),
          let jsonObj = try? JSONSerialization.jsonObject(with: lineData, options: []),
          let cmd = jsonObj as? [String: Any] else {
      emitRawJson(["ok": false, "error": "invalid_json"])
      return
    }
    let reqId = cmd["id"]
    func emitReply(_ payload: [String: Any]) {
      if let reqId = reqId, !(reqId is NSNull) {
        var withId = payload
        withId["id"] = reqId
        emitRawJson(withId)
      } else {
        emitRawJson(payload)
      }
    }
    guard let type = cmd["type"] as? String else {
      emitReply(["ok": false, "error": "invalid_json"])
      return
    }

    if type == "ping" {
      emitReply(["ok": true, "pong": true])
      return
    }

    // Accept the old command for compatibility. Input is always background-only.
    if type == "setSingleWindow" {
      guard cmd["enabled"] is Bool else {
        emitReply(["ok": false, "error": "invalid_enabled"])
        return
      }
      emitReply(["ok": true])
      return
    }

    if type == "syncAnchor" || type == "anchor" {
      guard let screenX = (cmd["screenX"] as? NSNumber)?.doubleValue,
            let screenY = (cmd["screenY"] as? NSNumber)?.doubleValue,
            let width = (cmd["width"] as? NSNumber)?.doubleValue,
            let height = (cmd["height"] as? NSNumber)?.doubleValue,
            screenX.isFinite,
            screenY.isFinite,
            width.isFinite,
            height.isFinite,
            width >= 100.0,
            height >= 100.0 else {
        emitReply(["ok": false, "error": "invalid_anchor"])
        return
      }
      if AXIsProcessTrusted(), let win = resolveWindow(forceRefresh: true) {
        let center = CGPoint(x: screenX + width / 2, y: screenY + height / 2)
        let origin = CGPoint(x: (center.x - win.width / 2).rounded(), y: (center.y - win.height / 2).rounded())
        if let moved = moveMirrorWindow(pid: win.pid, to: origin, preferredDisplayPoint: center) {
          _ = updateCachedWindow(win, movedOrigin: moved)
        }
      }
      emitReply(["ok": true])
      return
    }

    guard AXIsProcessTrusted() else {
      emitReply(["ok": false, "error": "accessibility_denied"])
      return
    }
    guard let targetWindow = resolveWindow(forceRefresh: type != "pointerMove") else {
      shutdown()
      emitReply(["ok": false, "error": "window_not_found"])
      return
    }
    if let expected = cmd["windowId"] as? Int, expected != targetWindow.windowId {
      shutdown()
      emitReply(["ok": false, "error": "mirror_window_changed"])
      return
    }
    let targetPid = targetWindow.pid
    func replyToEvent(_ ok: Bool) {
      emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
    }

    switch type {
    case "resumePausedMirror":
      if let error = resumePausedMirror(pid: targetPid) {
        emitReply(["ok": false, "error": error])
      } else {
        emitReply(["ok": true])
      }

    case "pointerDown", "pointerMove", "pointerUp":
      replyToEvent(sendPointer(type: type, command: cmd, window: targetWindow))

    case "wheel":
      replyToEvent(sendWheel(cmd, window: targetWindow))

    case "tap", "swipe":
      shutdown()
      replyToEvent(sendBackgroundGesture(type: type, command: cmd, window: targetWindow))

    case "text":
      guard let text = cmd["text"] as? String, !text.isEmpty else {
        emitReply(["ok": false, "error": "empty_text"])
        return
      }
      replyToEvent(sendText(text, pid: targetPid))

    case "action":
      let actionName = (cmd["action"] as? String) ?? ""
      if actionName == "back" {
        shutdown()
        replyToEvent(sendBackgroundGesture(type: type, command: cmd, window: targetWindow))
        return
      }
      if actionName == "clear" {
        for idx in 0..<18 {
          if idx > 0 { Thread.sleep(forTimeInterval: 0.012) }
          guard postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: 51, flags: []) else {
            replyToEvent(false)
            return
          }
        }
        replyToEvent(true)
        return
      }

      let actionSpec: (keyCode: CGKeyCode, cmdChar: String, fallbackTitles: [String], toolbarAxId: String?)?
      switch actionName {
      case "home": actionSpec = (18, "1", ["主屏幕", "Home Screen"], "app.grid.3x3")
      case "switcher": actionSpec = (19, "2", ["App切换器", "App Switcher"], "iphone.app.switcher")
      case "spotlight": actionSpec = (20, "3", ["聚焦", "Spotlight"], nil)
      default: actionSpec = nil
      }
      guard let spec = actionSpec else {
        emitReply(["ok": false, "error": "unknown_action"])
        return
      }
      let ok: Bool
      if let axId = spec.toolbarAxId,
         pressContinuityToolbarButton(pid: targetPid, axIdentifier: axId) {
        ok = true
      } else if pressContinuityMenuItem(pid: targetPid, cmdChar: spec.cmdChar, fallbackTitles: spec.fallbackTitles) {
        ok = true
      } else {
        ok = postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: spec.keyCode, flags: .maskCommand)
      }
      replyToEvent(ok)

    case "key":
      let key = (cmd["key"] as? String) ?? ""
      let code = (cmd["code"] as? String) ?? ""
      let text = cmd["text"] as? String
      var flags: CGEventFlags = []
      if (cmd["meta"] as? Bool) == true { flags.insert(.maskCommand) }
      if (cmd["ctrl"] as? Bool) == true { flags.insert(.maskControl) }
      if (cmd["alt"] as? Bool) == true { flags.insert(.maskAlternate) }
      if (cmd["shift"] as? Bool) == true { flags.insert(.maskShift) }

      let modifierOnlyKeys: Set<String> = ["Shift", "Control", "Alt", "Meta", "CapsLock"]
      if modifierOnlyKeys.contains(key) {
        emitReply(["ok": true, "ignored": true])
        return
      }

      let hasCommandModifier = flags.contains(.maskCommand) || flags.contains(.maskControl) || flags.contains(.maskAlternate)
      let specialKeys: Set<String> = [
        "Backspace", "Delete", "Enter", "Return", "Escape", "Tab", "Space", " ",
        "ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"
      ]

      if specialKeys.contains(key) || hasCommandModifier {
        let lowerKey = key.count == 1 ? key.lowercased() : key
        if let mapped = ansiKeyCodeByName[lowerKey] ?? domCodeToKeyCode[code] {
          replyToEvent(postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: mapped, flags: flags))
          return
        }
      }
      if let content = text ?? (key.count == 1 ? key : nil), !content.isEmpty {
        replyToEvent(sendText(content, pid: targetPid, shift: flags.contains(.maskShift)))
      } else {
        emitReply(["ok": true, "ignored": true])
      }

    default:
      emitReply(["ok": false, "error": "unknown_command_type"])
    }
  }
}

private func runControlDaemon() {
  setbuf(stdout, nil)
  let context = ControlDaemonContext()

  DispatchQueue.global(qos: .userInteractive).async {
    while let rawLine = readLine(strippingNewline: true) {
      DispatchQueue.main.sync {
        context.handleLine(rawLine)
      }
    }
    DispatchQueue.main.sync {
      context.shutdown()
      fflush(stdout)
      exit(0)
    }
  }

  withExtendedLifetime(context) {
    RunLoop.main.run()
  }
}

// ── Binary Packet Framing for `stream-ios` ───────────────────────────────────
// 12-byte big-endian header:
//   [0]      type: UInt8   (1 = JSON meta, 2 = video/image frame, 3 = JSON status/error, 4 = requested snapshot)
//   [1]      flags: UInt8  (bit 0 = 1 keyframe, bit 1 = 2 codec-config SPS/PPS, bit 2 = 4 lossless 4:4:4 PNG)
//   [2..5]   ptsMs: UInt32 (big-endian)
//   [6..9]   length: UInt32 (big-endian)
//   [10..11] reserved: UInt16 (0)

private let streamFlagKeyframe: UInt8 = 0x01
private let streamFlagConfig: UInt8 = 0x02
private let streamFlagLosslessPng: UInt8 = 0x04

private final class BinaryStdoutWriter: @unchecked Sendable {
  private let lock = NSLock()
  private var closed = false
  var onClosed: (() -> Void)?

  func writePacket(type: UInt8, flags: UInt8, ptsMs: UInt32, payload: Data) {
    var didClose = false
    lock.lock()
    if !closed {
      var header = Data(capacity: 12 + payload.count)
      header.append(type)
      header.append(flags)
      var ptsBe = ptsMs.bigEndian
      var lenBe = UInt32(payload.count).bigEndian
      var resBe = UInt16(0).bigEndian
      withUnsafeBytes(of: &ptsBe) { header.append(contentsOf: $0) }
      withUnsafeBytes(of: &lenBe) { header.append(contentsOf: $0) }
      withUnsafeBytes(of: &resBe) { header.append(contentsOf: $0) }
      header.append(payload)

      do {
        try FileHandle.standardOutput.write(contentsOf: header)
      } catch {
        closed = true
        didClose = true
      }
    }
    let closedHandler = didClose ? onClosed : nil
    lock.unlock()

    if didClose {
      if let handler = closedHandler {
        DispatchQueue.global(qos: .userInitiated).async {
          handler()
        }
      } else {
        exit(0)
      }
    }
  }

  func writeJsonPacket(type: UInt8, object: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(object),
          let data = try? JSONSerialization.data(withJSONObject: object, options: []) else {
      return
    }
    writePacket(type: type, flags: 0, ptsMs: 0, payload: data)
  }
}

private let annexBStartCode: [UInt8] = [0x00, 0x00, 0x00, 0x01]

private func extractH264ParameterSetsAnnexB(from formatDesc: CMFormatDescription) -> (annexB: Data, nalHeaderLength: Int)? {
  var paramCount: Int = 0
  var nalHeaderLength: Int32 = 4
  let countStatus = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
    formatDesc,
    parameterSetIndex: 0,
    parameterSetPointerOut: nil,
    parameterSetSizeOut: nil,
    parameterSetCountOut: &paramCount,
    nalUnitHeaderLengthOut: &nalHeaderLength
  )
  guard countStatus == noErr, paramCount >= 2 else { return nil }

  var out = Data()
  for idx in 0..<paramCount {
    var ptr: UnsafePointer<UInt8>?
    var size: Int = 0
    let st = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
      formatDesc,
      parameterSetIndex: idx,
      parameterSetPointerOut: &ptr,
      parameterSetSizeOut: &size,
      parameterSetCountOut: nil,
      nalUnitHeaderLengthOut: nil
    )
    if st == noErr, let validPtr = ptr, size > 0 {
      out.append(contentsOf: annexBStartCode)
      out.append(validPtr, count: size)
    }
  }
  guard !out.isEmpty else { return nil }
  return (out, max(1, Int(nalHeaderLength)))
}

private func convertAvccSampleBufferToAnnexB(_ sampleBuffer: CMSampleBuffer) -> (payload: Data, flags: UInt8)? {
  guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return nil }
  let totalLength = CMBlockBufferGetDataLength(dataBuffer)
  guard totalLength > 0 else { return nil }

  var rawBytes = [UInt8](repeating: 0, count: totalLength)
  let copyStatus = rawBytes.withUnsafeMutableBytes { dest -> OSStatus in
    guard let base = dest.baseAddress else { return -1 }
    return CMBlockBufferCopyDataBytes(dataBuffer, atOffset: 0, dataLength: totalLength, destination: base)
  }
  guard copyStatus == kCMBlockBufferNoErr else { return nil }

  var isKeyframe = true
  if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
     let first = attachments.first,
     let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool {
    isKeyframe = !notSync
  }

  var nalHeaderLength = 4
  var parameterSetsData = Data()
  if let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
     let extracted = extractH264ParameterSetsAnnexB(from: formatDesc) {
    nalHeaderLength = extracted.nalHeaderLength
    if isKeyframe {
      parameterSetsData = extracted.annexB
    }
  }

  var out = Data(capacity: parameterSetsData.count + totalLength + 16)
  if isKeyframe && !parameterSetsData.isEmpty {
    out.append(parameterSetsData)
  }

  var offset = 0
  while offset + nalHeaderLength <= totalLength {
    var nalLength = 0
    for i in 0..<nalHeaderLength {
      nalLength = (nalLength << 8) | Int(rawBytes[offset + i])
    }
    offset += nalHeaderLength
    if nalLength <= 0 || offset + nalLength > totalLength {
      break
    }
    out.append(contentsOf: annexBStartCode)
    out.append(contentsOf: rawBytes[offset..<(offset + nalLength)])
    offset += nalLength
  }

  guard !out.isEmpty else { return nil }
  var flags: UInt8 = 0
  if isKeyframe {
    flags |= streamFlagKeyframe
    if !parameterSetsData.isEmpty {
      flags |= streamFlagConfig
    }
  }
  return (out, flags)
}

private let motionGridCols = 64
private let motionGridRows = 128

private func sampleMotionGrid(_ imageBuffer: CVImageBuffer, into outGrid: inout [UInt32]) -> Bool {
  CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }
  guard let baseAddress = CVPixelBufferGetBaseAddress(imageBuffer) else {
    return false
  }
  let width = CVPixelBufferGetWidth(imageBuffer)
  let height = CVPixelBufferGetHeight(imageBuffer)
  let bytesPerRow = CVPixelBufferGetBytesPerRow(imageBuffer)
  guard width >= motionGridCols, height >= motionGridRows, bytesPerRow >= width * 4 else {
    return false
  }

  let total = motionGridCols * motionGridRows
  if outGrid.count != total {
    outGrid = [UInt32](repeating: 0, count: total)
  }

  var idx = 0
  for gy in 0..<motionGridRows {
    let y = (gy * (height - 1)) / (motionGridRows - 1)
    let rowPtr = baseAddress.advanced(by: y * bytesPerRow).assumingMemoryBound(to: UInt32.self)
    for gx in 0..<motionGridCols {
      let x = (gx * (width - 1)) / (motionGridCols - 1)
      outGrid[idx] = rowPtr[x] & 0x00FF_FFFF
      idx += 1
    }
  }
  return true
}

private func hasMeaningfulGridMotion(previous: [UInt32], current: [UInt32]) -> Bool {
  guard previous.count == current.count, !previous.isEmpty else {
    return true
  }
  var moderateDiffCount = 0
  for i in 0..<current.count {
    let a = previous[i]
    let b = current[i]
    if a == b { continue }
    let ar = Int((a >> 16) & 0xFF)
    let ag = Int((a >> 8) & 0xFF)
    let ab = Int(a & 0xFF)
    let br = Int((b >> 16) & 0xFF)
    let bg = Int((b >> 8) & 0xFF)
    let bb = Int(b & 0xFF)
    let maxDelta = max(abs(ar - br), max(abs(ag - bg), abs(ab - bb)))
    if maxDelta >= 20 {
      return true
    }
    if maxDelta >= 6 {
      moderateDiffCount += 1
      if moderateDiffCount >= 12 {
        return true
      }
    }
  }
  return false
}

private func encodePixelBufferToLosslessPng(_ imageBuffer: CVImageBuffer) -> Data? {
  var cgImageOut: CGImage?
  let status = VTCreateCGImageFromCVPixelBuffer(imageBuffer, options: nil, imageOut: &cgImageOut)
  if status != noErr || cgImageOut == nil {
    CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }
    if let baseAddress = CVPixelBufferGetBaseAddress(imageBuffer) {
      let width = CVPixelBufferGetWidth(imageBuffer)
      let height = CVPixelBufferGetHeight(imageBuffer)
      let bytesPerRow = CVPixelBufferGetBytesPerRow(imageBuffer)
      let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
      let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
      if let ctx = CGContext(
        data: baseAddress,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      ) {
        cgImageOut = ctx.makeImage()
      }
    }
  }
  guard let cgImage = cgImageOut else {
    return nil
  }
  let mutableData = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(
    mutableData as CFMutableData,
    UTType.png.identifier as CFString,
    1,
    nil
  ) else {
    return nil
  }
  CGImageDestinationAddImage(destination, cgImage, nil)
  guard CGImageDestinationFinalize(destination) else {
    return nil
  }
  return mutableData as Data
}

@available(macOS 13.0, *)
private final class IosMirrorStreamer: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private let writer: BinaryStdoutWriter
  private let fps: Int
  private let maxDim: Int
  private let encodeQueue = DispatchQueue(label: "betterme.mirror.scstream", qos: .userInteractive)
  private let pngQueue = DispatchQueue(label: "betterme.mirror.png", qos: .userInitiated)
  private let stateLock = NSLock()

  private var stream: SCStream?
  private var compressionSession: VTCompressionSession?
  private var keepaliveTimer: DispatchSourceTimer?
  private var pngDebounceWorkItem: DispatchWorkItem?
  private var startUptime: TimeInterval = 0
  private var lastPtsMs: Int64 = -1
  private var encodedCount: Int64 = 0
  private var lastSharpenedCount: Int64 = 0
  private var lastMotionGrid: [UInt32] = []
  private var scratchMotionGrid: [UInt32] = []
  private var lastFrameUptime: TimeInterval = 0
  private var lastImageBuffer: CVImageBuffer?
  // Owned by encodeQueue. Preview keepalives never advance the source frame.
  private var captureWindowId: UInt32 = 0
  private var sourceFrameId: UInt32 = 0
  private var requestedSnapshots: [(id: UInt32, requestedAt: Double)] = []
  private var stopped = false

  init(writer: BinaryStdoutWriter, fps: Int, maxDim: Int) {
    self.writer = writer
    self.fps = fps
    self.maxDim = maxDim
    super.init()
  }

  func start() {
    guard CGPreflightScreenCaptureAccess() else {
      writer.writeJsonPacket(type: 3, object: [
        "state": "error",
        "errorCode": "screen_recording_denied",
        "message": "Screen Recording permission is required to stream iPhone Mirroring."
      ])
      exit(2)
    }

    let (_, cgMirrorWin) = inspectMirroringState()

    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { [weak self] content, error in
      guard let self = self else { return }
      if let error = error {
        self.writer.writeJsonPacket(type: 3, object: [
          "state": "error",
          "errorCode": "shareable_content_failed",
          "message": error.localizedDescription
        ])
        exit(2)
      }
      guard let content = content else {
        self.writer.writeJsonPacket(type: 3, object: [
          "state": "error",
          "errorCode": "shareable_content_empty",
          "message": "No shareable windows returned by ScreenCaptureKit."
        ])
        exit(2)
      }

      let matchingWindows = content.windows.filter { win in
        let bundleId = win.owningApplication?.bundleIdentifier ?? ""
        let appName = win.owningApplication?.applicationName ?? ""
        let ownerMatches = (bundleId == iphoneMirroringBundleId)
          || iphoneMirroringOwnerNames.contains(appName)
          || matchesMirrorWindowTitle(appName)
        guard ownerMatches else { return false }
        guard win.windowLayer == 0 else { return false }
        let title = win.title ?? ""
        if isOnboardingWindowTitle(title) { return false }
        let w = Double(win.frame.width)
        let h = Double(win.frame.height)
        return isPortraitPhoneAspect(width: w, height: h)
      }.sorted { lhs, rhs in
        if let preferredId = cgMirrorWin?.windowId {
          let lhsPreferred = Int(lhs.windowID) == preferredId
          let rhsPreferred = Int(rhs.windowID) == preferredId
          if lhsPreferred != rhsPreferred { return lhsPreferred }
        }
        if lhs.isOnScreen != rhs.isOnScreen {
          return lhs.isOnScreen && !rhs.isOnScreen
        }
        let lhsTitleMatch = matchesMirrorWindowTitle(lhs.title ?? "")
        let rhsTitleMatch = matchesMirrorWindowTitle(rhs.title ?? "")
        if lhsTitleMatch != rhsTitleMatch {
          return lhsTitleMatch && !rhsTitleMatch
        }
        return (lhs.frame.width * lhs.frame.height) > (rhs.frame.width * rhs.frame.height)
      }

      guard let targetWindow = matchingWindows.first else {
        self.writer.writeJsonPacket(type: 3, object: [
          "state": "error",
          "errorCode": "window_not_found",
          "message": "iPhone Mirroring portrait window not found."
        ])
        exit(3)
      }

      self.beginStreamingWindow(targetWindow)
    }
  }

  private func beginStreamingWindow(_ scWindow: SCWindow) {
    let filter = SCContentFilter(desktopIndependentWindow: scWindow)
    let pixelScale: Double
    if #available(macOS 14.0, *) {
      pixelScale = max(1.0, Double(filter.pointPixelScale))
    } else {
      pixelScale = 2.0
    }
    let rawW = Double(scWindow.frame.width) * pixelScale
    let rawH = Double(scWindow.frame.height) * pixelScale
    let scale = min(1.0, Double(maxDim) / max(rawW, rawH))
    let outW = max(64, Int((rawW * scale).rounded()) & ~1)
    let outH = max(64, Int((rawH * scale).rounded()) & ~1)

    var sessionOut: VTCompressionSession?
    let status = VTCompressionSessionCreate(
      allocator: kCFAllocatorDefault,
      width: Int32(outW),
      height: Int32(outH),
      codecType: kCMVideoCodecType_H264,
      encoderSpecification: nil,
      imageBufferAttributes: nil,
      compressedDataAllocator: nil,
      outputCallback: nil,
      refcon: nil,
      compressionSessionOut: &sessionOut
    )

    guard status == noErr, let vtSession = sessionOut else {
      writer.writeJsonPacket(type: 3, object: [
        "state": "error",
        "errorCode": "encoder_init_failed",
        "message": "VTCompressionSessionCreate failed with status \(status)."
      ])
      exit(4)
    }

    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_High_AutoLevel)
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: max(15, fps / 2)))
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: 0.5))
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: 16_000_000))
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_Quality, value: NSNumber(value: 0.95))
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_ColorPrimaries, value: kCVImageBufferColorPrimaries_ITU_R_709_2)
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_TransferFunction, value: kCVImageBufferTransferFunction_sRGB)
    VTSessionSetProperty(vtSession, key: kVTCompressionPropertyKey_YCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_709_2)
    VTCompressionSessionPrepareToEncodeFrames(vtSession)

    let config = SCStreamConfiguration()
    config.width = outW
    config.height = outH
    if #available(macOS 14.0, *) {
      config.captureResolution = .best
      config.ignoreShadowsSingleWindow = true
    }
    config.scalesToFit = false
    config.showsCursor = false
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.colorSpaceName = CGColorSpace.sRGB
    config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    config.queueDepth = 4

    let scStream = SCStream(filter: filter, configuration: config, delegate: self)
    do {
      try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: encodeQueue)
    } catch {
      writer.writeJsonPacket(type: 3, object: [
        "state": "error",
        "errorCode": "stream_output_failed",
        "message": error.localizedDescription
      ])
      exit(4)
    }

    stateLock.lock()
    self.compressionSession = vtSession
    self.stream = scStream
    self.captureWindowId = scWindow.windowID
    self.startUptime = ProcessInfo.processInfo.systemUptime
    stateLock.unlock()

    let title = (scWindow.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let axGranted = AXIsProcessTrusted()
    writer.writeJsonPacket(type: 1, object: [
      "deviceName": title.isEmpty ? "iPhone 镜像" : title,
      "windowId": Int(scWindow.windowID),
      "width": outW,
      "height": outH,
      "windowWidth": Double(scWindow.frame.width),
      "windowHeight": Double(scWindow.frame.height),
      "fps": fps,
      "codec": "h264",
      "remoteControlSupported": true,
      "permissions": [
        "screenRecording": "granted",
        "accessibility": axGranted ? "granted" : "denied"
      ]
    ])

    scStream.startCapture { [weak self] error in
      guard let self = self else { return }
      if let error = error {
        self.writer.writeJsonPacket(type: 3, object: [
          "state": "error",
          "errorCode": "capture_start_failed",
          "message": error.localizedDescription
        ])
        exit(5)
      }
      self.writer.writeJsonPacket(type: 3, object: [
        "state": "streaming"
      ])
      self.startStaticFrameKeepalive()
    }
  }

  private func startStaticFrameKeepalive() {
    let timer = DispatchSource.makeTimerSource(queue: encodeQueue)
    timer.schedule(deadline: .now() + 0.25, repeating: 0.25)
    timer.setEventHandler { [weak self] in
      guard let self = self else { return }
      self.stateLock.lock()
      let isStopped = self.stopped
      let count = self.encodedCount
      let sharpened = self.lastSharpenedCount
      let lastUptime = self.lastFrameUptime
      let cachedBuffer = self.lastImageBuffer
      self.stateLock.unlock()
      if isStopped { return }
      // Never overwrite an already emitted lossless 4:4:4 PNG still frame with a 4:2:0 H.264 re-encode.
      if count > 0 && sharpened >= count { return }
      guard let imageBuffer = cachedBuffer else { return }
      let elapsed = ProcessInfo.processInfo.systemUptime - lastUptime
      if elapsed >= 0.85 {
        self.encodeImageBuffer(imageBuffer, forceKeyframe: count < 2)
      }
    }
    stateLock.lock()
    self.keepaliveTimer = timer
    stateLock.unlock()
    timer.resume()
  }

  private func scheduleLosslessSharpen(expectedCount: Int64, immediate: Bool) {
    stateLock.lock()
    if stopped {
      stateLock.unlock()
      return
    }
    pngDebounceWorkItem?.cancel()
    let workItem = DispatchWorkItem { [weak self] in
      self?.emitLosslessPngIfSettled(expectedCount: expectedCount)
    }
    pngDebounceWorkItem = workItem
    stateLock.unlock()

    if immediate {
      pngQueue.async(execute: workItem)
    } else {
      pngQueue.asyncAfter(deadline: .now() + 0.45, execute: workItem)
    }
  }

  private func emitLosslessPngIfSettled(expectedCount: Int64) {
    stateLock.lock()
    if stopped || encodedCount != expectedCount || lastSharpenedCount == expectedCount {
      stateLock.unlock()
      return
    }
    guard let pixelBuffer = lastImageBuffer else {
      stateLock.unlock()
      return
    }
    stateLock.unlock()

    guard let pngData = encodePixelBufferToLosslessPng(pixelBuffer), !pngData.isEmpty else {
      return
    }

    stateLock.lock()
    // Cancel/skip PNG emission if stream stopped or a newer motion frame arrived while encoding!
    if stopped || encodedCount != expectedCount || lastSharpenedCount == expectedCount {
      stateLock.unlock()
      return
    }
    let nowUptime = ProcessInfo.processInfo.systemUptime
    let rawMs = Int64(max(0.0, (nowUptime - startUptime) * 1000.0).rounded())
    let ptsMs = max(rawMs, lastPtsMs + 1)
    lastPtsMs = ptsMs
    lastSharpenedCount = expectedCount
    stateLock.unlock()

    let clampedPts = UInt32(truncatingIfNeeded: max(0, ptsMs))
    writer.writePacket(
      type: 2,
      flags: streamFlagLosslessPng,
      ptsMs: clampedPts,
      payload: pngData
    )
  }

  func requestSnapshot(_ id: UInt32) {
    let requestedAt = CMClockGetTime(CMClockGetHostTimeClock()).seconds
    encodeQueue.async { [weak self] in
      guard let self = self else { return }
      self.requestedSnapshots.removeAll { requestedAt - $0.requestedAt > 5 }
      if self.requestedSnapshots.count < 16 {
        self.requestedSnapshots.append((id, requestedAt))
      }
    }
  }

  // Type 4 uses the PTS field for the request ID. Its binary prefix contains
  // capture time (Unix ms), source window and frame number, all big-endian.
  private func answerSnapshots(_ image: CVImageBuffer, sampleTime: Double) {
    sourceFrameId &+= 1
    guard !requestedSnapshots.isEmpty, sampleTime.isFinite else { return }
    let now = CMClockGetTime(CMClockGetHostTimeClock()).seconds
    let age = now - sampleTime
    guard age >= -0.005, age < 1 else { return }
    let ids = requestedSnapshots.filter { $0.requestedAt <= sampleTime }.map(\.id)
    guard !ids.isEmpty else { return }
    requestedSnapshots.removeAll { $0.requestedAt <= sampleTime }
    let capturedAt = UInt64((Date().timeIntervalSince1970 - age) * 1000)
    let windowId = captureWindowId
    let frameId = sourceFrameId
    let source = SendableBox(image)
    pngQueue.async { [weak self] in
      guard let self = self, let png = encodePixelBufferToLosslessPng(source.value) else { return }
      var payload = Data(capacity: 16 + png.count)
      withUnsafeBytes(of: capturedAt.bigEndian) { payload.append(contentsOf: $0) }
      withUnsafeBytes(of: windowId.bigEndian) { payload.append(contentsOf: $0) }
      withUnsafeBytes(of: frameId.bigEndian) { payload.append(contentsOf: $0) }
      payload.append(png)
      for id in ids {
        self.writer.writePacket(type: 4, flags: streamFlagLosslessPng, ptsMs: id, payload: payload)
      }
    }
  }

  private func encodeImageBuffer(_ imageBuffer: CVImageBuffer, forceKeyframe: Bool) {
    stateLock.lock()
    if stopped {
      stateLock.unlock()
      return
    }
    guard let vtSession = compressionSession else {
      stateLock.unlock()
      return
    }
    pngDebounceWorkItem?.cancel()
    pngDebounceWorkItem = nil
    let nowUptime = ProcessInfo.processInfo.systemUptime
    let rawMs = Int64(max(0.0, (nowUptime - startUptime) * 1000.0).rounded())
    let ptsMs = max(rawMs, lastPtsMs + 1)
    lastPtsMs = ptsMs
    lastFrameUptime = nowUptime
    lastImageBuffer = imageBuffer
    let frameIndex = encodedCount
    let currentCount = frameIndex + 1
    encodedCount = currentCount
    stateLock.unlock()

    let pts = CMTime(value: ptsMs, timescale: 1000)
    let duration = CMTime(value: 1, timescale: CMTimeScale(fps))
    let props: CFDictionary? = (forceKeyframe || frameIndex == 0)
      ? ([kVTEncodeFrameOptionKey_ForceKeyFrame as String: true] as CFDictionary)
      : nil

    var infoFlags = VTEncodeInfoFlags()
    let writerRef = self.writer
    _ = VTCompressionSessionEncodeFrame(
      vtSession,
      imageBuffer: imageBuffer,
      presentationTimeStamp: pts,
      duration: duration,
      frameProperties: props,
      infoFlagsOut: &infoFlags
    ) { [weak self] status, _, sampleBuffer in
      guard status == noErr, let sampleBuffer = sampleBuffer else { return }
      guard let converted = convertAvccSampleBufferToAnnexB(sampleBuffer) else { return }
      let clampedPts = UInt32(truncatingIfNeeded: max(0, ptsMs))
      writerRef.writePacket(
        type: 2,
        flags: converted.flags,
        ptsMs: clampedPts,
        payload: converted.payload
      )
      self?.scheduleLosslessSharpen(expectedCount: currentCount, immediate: currentCount == 1)
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
    guard outputType == .screen, CMSampleBufferIsValid(sampleBuffer) else { return }
    if let attachmentsArray = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
       let first = attachmentsArray.first,
       let rawStatus = first[.status] as? Int,
       let frameStatus = SCFrameStatus(rawValue: rawStatus),
       frameStatus != .complete {
      return
    }
    guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    answerSnapshots(imageBuffer, sampleTime: CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds)
    if sampleMotionGrid(imageBuffer, into: &scratchMotionGrid) {
      stateLock.lock()
      let alreadyHasFrame = encodedCount > 0 && !lastMotionGrid.isEmpty
      if alreadyHasFrame && !hasMeaningfulGridMotion(previous: lastMotionGrid, current: scratchMotionGrid) {
        lastImageBuffer = imageBuffer
        stateLock.unlock()
        return
      }
      swap(&lastMotionGrid, &scratchMotionGrid)
      stateLock.unlock()
    }
    encodeImageBuffer(imageBuffer, forceKeyframe: false)
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    stateLock.lock()
    let alreadyStopped = stopped
    stateLock.unlock()
    if alreadyStopped { return }
    writer.writeJsonPacket(type: 3, object: [
      "state": "ended",
      "errorCode": "stream_stopped",
      "message": error.localizedDescription
    ])
    stopAndExit(code: 0)
  }

  func stopAndExit(code: Int32 = 0) {
    stateLock.lock()
    if stopped {
      stateLock.unlock()
      return
    }
    stopped = true
    let activeStream = stream
    let activeVt = compressionSession
    let activeTimer = keepaliveTimer
    let activePngWork = pngDebounceWorkItem
    stream = nil
    compressionSession = nil
    keepaliveTimer = nil
    pngDebounceWorkItem = nil
    lastImageBuffer = nil
    stateLock.unlock()

    activeTimer?.cancel()
    activePngWork?.cancel()
    if let activeStream = activeStream {
      let sem = DispatchSemaphore(value: 0)
      activeStream.stopCapture { _ in sem.signal() }
      _ = sem.wait(timeout: .now() + 0.35)
    }
    if let activeVt = activeVt {
      VTCompressionSessionCompleteFrames(activeVt, untilPresentationTimeStamp: .invalid)
      VTCompressionSessionInvalidate(activeVt)
    }
    fflush(stdout)
    exit(code)
  }
}

private func runStreamIosCommand(args: [String]) {
  signal(SIGPIPE, SIG_IGN)
  var fps = 60
  var maxDim = 2160

  var idx = 0
  while idx < args.count {
    let arg = args[idx]
    if arg == "--fps", idx + 1 < args.count, let parsed = Int(args[idx + 1]) {
      fps = min(max(parsed, 15), 60)
      idx += 2
    } else if arg == "--max-dim", idx + 1 < args.count, let parsed = Int(args[idx + 1]) {
      maxDim = min(max(parsed, 360), 2560)
      idx += 2
    } else {
      idx += 1
    }
  }

  let writer = BinaryStdoutWriter()
  guard #available(macOS 13.0, *) else {
    writer.writeJsonPacket(type: 3, object: [
      "state": "error",
      "errorCode": "macos_too_old",
      "message": "ScreenCaptureKit requires macOS 13.0 or newer."
    ])
    exit(2)
  }

  let streamer = IosMirrorStreamer(writer: writer, fps: fps, maxDim: maxDim)
  writer.onClosed = { [weak streamer] in
    streamer?.stopAndExit(code: 0)
  }

  signal(SIGTERM, SIG_IGN)
  signal(SIGINT, SIG_IGN)
  let sigQueue = DispatchQueue(label: "betterme.mirror.signals")
  let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: sigQueue)
  termSource.setEventHandler { streamer.stopAndExit(code: 0) }
  termSource.resume()

  let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: sigQueue)
  intSource.setEventHandler { streamer.stopAndExit(code: 0) }
  intSource.resume()

  // Read complete lines so concurrent and split pipe writes remain correlated.
  DispatchQueue.global(qos: .utility).async {
    while let line = readLine() {
      let fields = line.split(separator: " ")
      if fields.count == 2, fields[0] == "SNAP", let id = UInt32(fields[1]) {
        streamer.requestSnapshot(id)
      }
    }
    streamer.stopAndExit(code: 0)
  }

  streamer.start()
  withExtendedLifetime((termSource, intSource, streamer)) {
    RunLoop.main.run()
  }
}

// ── Phase C Native `snapshot` & `vision-ocr` Subcommands ─────────────────────

private func encodeCgImageToPngData(_ cgImage: CGImage) -> Data? {
  let mutableData = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(
    mutableData as CFMutableData,
    UTType.png.identifier as CFString,
    1,
    nil
  ) else {
    return nil
  }
  CGImageDestinationAddImage(destination, cgImage, nil)
  guard CGImageDestinationFinalize(destination) else {
    return nil
  }
  return mutableData as Data
}

private func sha256LowercaseHex(_ data: Data) -> String {
  let digest = SHA256.hash(data: data)
  return digest.map { String(format: "%02x", $0) }.joined()
}

private func roundCoord(_ value: Double) -> Double {
  return (value * 10000.0).rounded() / 10000.0
}

private struct HelperCaptureError: Error {
  let code: String
}

private final class SendableBox<T>: @unchecked Sendable {
  var value: T
  init(_ value: T) {
    self.value = value
  }
}

private func captureLiveMirrorCgImage(maxDim: Int, windowId: Int?) -> Result<CGImage, HelperCaptureError> {
  guard CGPreflightScreenCaptureAccess() else {
    return .failure(HelperCaptureError(code: "screen_recording_denied"))
  }
  guard #available(macOS 14.0, *) else {
    return .failure(HelperCaptureError(code: "macos_14_required"))
  }

  let (_, cgMirrorWin) = inspectMirroringState()
  let contentSem = DispatchSemaphore(value: 0)
  let contentBox = SendableBox<Result<SCShareableContent, HelperCaptureError>>(
    .failure(HelperCaptureError(code: "shareable_content_timeout"))
  )

  SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, error in
    if let error = error {
      contentBox.value = .failure(HelperCaptureError(code: "shareable_content_failed: \(error.localizedDescription)"))
    } else if let content = content {
      contentBox.value = .success(content)
    } else {
      contentBox.value = .failure(HelperCaptureError(code: "shareable_content_empty"))
    }
    contentSem.signal()
  }

  let contentDeadline = Date().addingTimeInterval(4.0)
  while contentSem.wait(timeout: .now()) == .timedOut && Date() < contentDeadline {
    RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.005))
  }

  let content: SCShareableContent
  switch contentBox.value {
  case .success(let resolved):
    content = resolved
  case .failure(let err):
    return .failure(err)
  }

  let matchingWindows = content.windows.filter { win in
    let bundleId = win.owningApplication?.bundleIdentifier ?? ""
    let appName = win.owningApplication?.applicationName ?? ""
    let ownerMatches = (bundleId == iphoneMirroringBundleId)
      || iphoneMirroringOwnerNames.contains(appName)
      || matchesMirrorWindowTitle(appName)
    guard ownerMatches else { return false }
    guard win.windowLayer == 0 else { return false }
    let title = win.title ?? ""
    if isOnboardingWindowTitle(title) { return false }
    let w = Double(win.frame.width)
    let h = Double(win.frame.height)
    return isPortraitPhoneAspect(width: w, height: h)
  }.sorted { lhs, rhs in
    if let preferredId = cgMirrorWin?.windowId {
      let lhsPreferred = Int(lhs.windowID) == preferredId
      let rhsPreferred = Int(rhs.windowID) == preferredId
      if lhsPreferred != rhsPreferred { return lhsPreferred }
    }
    if lhs.isOnScreen != rhs.isOnScreen {
      return lhs.isOnScreen && !rhs.isOnScreen
    }
    let lhsTitleMatch = matchesMirrorWindowTitle(lhs.title ?? "")
    let rhsTitleMatch = matchesMirrorWindowTitle(rhs.title ?? "")
    if lhsTitleMatch != rhsTitleMatch {
      return lhsTitleMatch && !rhsTitleMatch
    }
    return (lhs.frame.width * lhs.frame.height) > (rhs.frame.width * rhs.frame.height)
  }

  guard let scWindow = matchingWindows.first else {
    return .failure(HelperCaptureError(code: "window_not_found"))
  }

  if let expected = windowId, expected != Int(scWindow.windowID) {
    return .failure(HelperCaptureError(code: "mirror_window_changed"))
  }

  let filter = SCContentFilter(desktopIndependentWindow: scWindow)
  let pixelScale = max(1.0, Double(filter.pointPixelScale))
  let rawW = Double(scWindow.frame.width) * pixelScale
  let rawH = Double(scWindow.frame.height) * pixelScale
  let clampedMaxDim = min(max(maxDim, 360), 4096)
  let scale = min(1.0, Double(clampedMaxDim) / max(rawW, rawH))
  let outW = max(64, Int((rawW * scale).rounded()) & ~1)
  let outH = max(64, Int((rawH * scale).rounded()) & ~1)

  let config = SCStreamConfiguration()
  config.width = outW
  config.height = outH
  config.captureResolution = .best
  config.ignoreShadowsSingleWindow = true
  config.scalesToFit = false
  config.showsCursor = false
  config.pixelFormat = kCVPixelFormatType_32BGRA
  config.colorSpaceName = CGColorSpace.sRGB

  var lastShotResult: Result<CGImage, HelperCaptureError> = .failure(
    HelperCaptureError(code: "screenshot_timeout")
  )
  for attempt in 0..<2 {
    if attempt > 0 {
      let retryPause = Date().addingTimeInterval(0.085)
      while Date() < retryPause {
        RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.01))
      }
    }
    let shotSem = DispatchSemaphore(value: 0)
    let shotBox = SendableBox<Result<CGImage, HelperCaptureError>>(
      .failure(HelperCaptureError(code: "screenshot_timeout"))
    )

    SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { cgImage, error in
      if let error = error {
        shotBox.value = .failure(HelperCaptureError(code: "screenshot_failed: \(error.localizedDescription)"))
      } else if let cgImage = cgImage {
        shotBox.value = .success(cgImage)
      } else {
        shotBox.value = .failure(HelperCaptureError(code: "screenshot_empty"))
      }
      shotSem.signal()
    }

    let shotDeadline = Date().addingTimeInterval(5.0)
    while shotSem.wait(timeout: .now()) == .timedOut && Date() < shotDeadline {
      RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.005))
    }

    lastShotResult = shotBox.value
    if case .success = lastShotResult {
      return lastShotResult
    }
  }

  return lastShotResult
}

private let maxSandboxedImageBytes = 32 * 1024 * 1024

private func canonicalRealPath(_ rawPath: String) -> String? {
  var buf = [CChar](repeating: 0, count: Int(PATH_MAX))
  return buf.withUnsafeMutableBufferPointer { ptr in
    guard let base = ptr.baseAddress, let resolved = realpath(rawPath, base) else {
      return nil
    }
    return String(cString: resolved)
  }
}

private func isSymlinkPath(_ path: String) -> Bool {
  var st = stat()
  guard lstat(path, &st) == 0 else { return false }
  return (st.st_mode & S_IFMT) == S_IFLNK
}

/// Strictly confine helper file I/O to existing BetterMe temporary frame subdirectories
/// under the OS temp root with `.png` filenames and zero symlink traversal.
private func resolveSandboxedTempPngPath(_ rawPath: String) -> String? {
  if rawPath.isEmpty || rawPath.contains("\0") { return nil }
  let url = URL(fileURLWithPath: rawPath).standardizedFileURL
  if url.pathComponents.contains("..") { return nil }
  let fileName = url.lastPathComponent
  if fileName.isEmpty || fileName.hasPrefix(".") || !fileName.lowercased().hasSuffix(".png") {
    return nil
  }
  let parentUrl = url.deletingLastPathComponent()
  guard !isSymlinkPath(parentUrl.path),
        let canonicalParent = canonicalRealPath(parentUrl.path) else {
    return nil
  }
  let parentName = URL(fileURLWithPath: canonicalParent).lastPathComponent
  guard parentName.hasPrefix("betterme-phone-use-") || parentName.hasPrefix("betterme-mirror-") else {
    return nil
  }
  let grandParent = URL(fileURLWithPath: canonicalParent).deletingLastPathComponent().path
  let allowedRoots: Set<String> = Set([
    canonicalRealPath(NSTemporaryDirectory()),
    canonicalRealPath("/tmp"),
    canonicalRealPath("/private/tmp"),
  ].compactMap { $0 })
  guard allowedRoots.contains(grandParent) else {
    return nil
  }
  let candidate = URL(fileURLWithPath: canonicalParent).appendingPathComponent(fileName).path
  if isSymlinkPath(candidate) { return nil }
  return candidate
}

private func writeSandboxedPngData(_ data: Data, toPath rawPath: String) -> String? {
  guard let safePath = resolveSandboxedTempPngPath(rawPath) else { return nil }
  let fd = open(safePath, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
  guard fd >= 0 else { return nil }
  defer { close(fd) }
  var st = stat()
  guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else { return nil }
  let written: Bool = data.withUnsafeBytes { rawBuf in
    guard let base = rawBuf.baseAddress else { return false }
    var remaining = rawBuf.count
    var offset = 0
    while remaining > 0 {
      let n = Darwin.write(fd, base.advanced(by: offset), remaining)
      if n <= 0 { return false }
      offset += n
      remaining -= n
    }
    return true
  }
  return written ? safePath : nil
}

private func readSandboxedPngData(fromPath rawPath: String) -> (path: String, data: Data)? {
  guard let safePath = resolveSandboxedTempPngPath(rawPath) else { return nil }
  let fd = open(safePath, O_RDONLY | O_NOFOLLOW)
  guard fd >= 0 else { return nil }
  defer { close(fd) }
  var st = stat()
  guard fstat(fd, &st) == 0,
        (st.st_mode & S_IFMT) == S_IFREG,
        st.st_size > 0,
        st.st_size <= maxSandboxedImageBytes else {
    return nil
  }
  let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
  guard let fileData = try? handle.readToEnd(), !fileData.isEmpty else { return nil }
  return (safePath, fileData)
}

private func requestedWindowId(_ args: [String]) -> Int? {
  guard let flag = args.firstIndex(of: "--window-id"), flag + 1 < args.count else { return nil }
  return Int(args[flag + 1])
}

private func runSnapshotCommand(args: [String]) {
  var outPath: String?
  var maxDim = 2160
  var idx = 0
  while idx < args.count {
    let arg = args[idx]
    if arg == "--out", idx + 1 < args.count {
      outPath = args[idx + 1]
      idx += 2
    } else if arg == "--max-dim", idx + 1 < args.count, let parsed = Int(args[idx + 1]) {
      maxDim = min(max(parsed, 360), 4096)
      idx += 2
    } else {
      idx += 1
    }
  }

  if let outPath = outPath, !outPath.isEmpty, resolveSandboxedTempPngPath(outPath) == nil {
    emitRawJson(["ok": false, "error": "path_outside_sandbox"])
    exit(1)
  }

  let cgImage: CGImage
  switch captureLiveMirrorCgImage(maxDim: maxDim, windowId: requestedWindowId(args)) {
  case .success(let captured):
    cgImage = captured
  case .failure(let err):
    emitRawJson(["ok": false, "error": err.code])
    exit(1)
  }

  guard let pngData = encodeCgImageToPngData(cgImage), !pngData.isEmpty else {
    emitRawJson(["ok": false, "error": "png_encode_failed"])
    exit(1)
  }

  let hex = sha256LowercaseHex(pngData)
  let width = cgImage.width
  let height = cgImage.height

  if let outPath = outPath, !outPath.isEmpty {
    guard let safeWrittenPath = writeSandboxedPngData(pngData, toPath: outPath) else {
      emitRawJson(["ok": false, "error": "file_write_failed"])
      exit(1)
    }
    emitRawJson([
      "ok": true,
      "width": width,
      "height": height,
      "sha256": hex,
      "path": safeWrittenPath
    ])
  } else {
    emitRawJson([
      "ok": true,
      "width": width,
      "height": height,
      "sha256": hex,
      "pngBase64": pngData.base64EncodedString()
    ])
  }
}

private struct RawVisionBlock {
  let text: String
  let confidence: Double
  let x0: Double
  let y0: Double
  let x1: Double
  let y1: Double
  let cx: Double
  let cy: Double
}

private func performVisionOcr(
  windowId: Int?,
  inputPath: String?,
  outPath: String?,
  langs: String,
  fast: Bool,
  maxDim: Int = 2160
) -> [String: Any] {
  let startUptime = ProcessInfo.processInfo.systemUptime
  let splitLangs = langs
    .split(separator: ",")
    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
    .filter { !$0.isEmpty }
  let parsedLangs = splitLangs.isEmpty ? ["zh-Hans", "en-US"] : splitLangs

  let cgImage: CGImage
  let sha256Hex: String
  var resolvedImagePath: String?

  if let imgPath = inputPath, !imgPath.isEmpty {
    guard resolveSandboxedTempPngPath(imgPath) != nil else {
      return ["ok": false, "error": "path_outside_sandbox"]
    }
    guard let loadedFile = readSandboxedPngData(fromPath: imgPath),
          let source = CGImageSourceCreateWithData(loadedFile.data as CFData, nil),
          let loaded = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
      return ["ok": false, "error": "image_load_failed"]
    }
    cgImage = loaded
    sha256Hex = sha256LowercaseHex(loadedFile.data)
    resolvedImagePath = loadedFile.path
    if let outPath = outPath, !outPath.isEmpty, outPath != imgPath {
      guard resolveSandboxedTempPngPath(outPath) != nil else {
        return ["ok": false, "error": "path_outside_sandbox"]
      }
      if let pngData = encodeCgImageToPngData(loaded),
         let safeOut = writeSandboxedPngData(pngData, toPath: outPath) {
        resolvedImagePath = safeOut
      }
    }
  } else {
    if let outPath = outPath, !outPath.isEmpty, resolveSandboxedTempPngPath(outPath) == nil {
      return ["ok": false, "error": "path_outside_sandbox"]
    }
    switch captureLiveMirrorCgImage(maxDim: maxDim, windowId: windowId) {
    case .success(let captured):
      cgImage = captured
    case .failure(let err):
      return ["ok": false, "error": err.code]
    }
    guard let pngData = encodeCgImageToPngData(cgImage), !pngData.isEmpty else {
      return ["ok": false, "error": "png_encode_failed"]
    }
    sha256Hex = sha256LowercaseHex(pngData)
    if let outPath = outPath, !outPath.isEmpty {
      guard let safeOut = writeSandboxedPngData(pngData, toPath: outPath) else {
        return ["ok": false, "error": "file_write_failed"]
      }
      resolvedImagePath = safeOut
    }
  }

  let origWidth = cgImage.width
  let origHeight = cgImage.height
  var ocrCgImage = cgImage
  if origWidth > 0 && origHeight > 0 && origWidth < 360 {
    let scaleFactor = min(3, max(2, Int(ceil(420.0 / Double(origWidth)))))
    let upW = origWidth * scaleFactor
    let upH = origHeight * scaleFactor
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
    if let ctx = CGContext(
      data: nil,
      width: upW,
      height: upH,
      bitsPerComponent: 8,
      bytesPerRow: 0,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ) {
      ctx.interpolationQuality = .high
      ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: upW, height: upH))
      if let upscaled = ctx.makeImage() {
        ocrCgImage = upscaled
      }
    }
  }

  let request = VNRecognizeTextRequest()
  request.recognitionLevel = fast ? .fast : .accurate
  request.usesLanguageCorrection = true
  request.recognitionLanguages = parsedLangs

  let handler = VNImageRequestHandler(cgImage: ocrCgImage, orientation: .up, options: [:])
  do {
    try handler.perform([request])
  } catch {
    return ["ok": false, "error": "vision_ocr_failed: \(error.localizedDescription)"]
  }

  let observations = request.results ?? []
  var rawBlocks: [RawVisionBlock] = []
  rawBlocks.reserveCapacity(observations.count)

  for obs in observations {
    guard let top = obs.topCandidates(1).first else { continue }
    let cleaned = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.isEmpty { continue }
    let box = obs.boundingBox
    let x0 = min(max(Double(box.minX), 0.0), 1.0)
    let x1 = min(max(Double(box.maxX), 0.0), 1.0)
    // Convert Vision bottom-left coords to top-left normalized [x0, y0, x1, y1]
    let y0 = min(max(1.0 - Double(box.maxY), 0.0), 1.0)
    let y1 = min(max(1.0 - Double(box.minY), 0.0), 1.0)
    let cx = (x0 + x1) * 0.5
    let cy = (y0 + y1) * 0.5
    rawBlocks.append(
      RawVisionBlock(
        text: cleaned,
        confidence: Double(top.confidence),
        x0: x0,
        y0: y0,
        x1: x1,
        y1: y1,
        cx: cx,
        cy: cy
      )
    )
  }

  // Strictly transitive top-to-bottom sort + 0.012 row-band left-to-right ordering
  rawBlocks.sort { lhs, rhs in
    if lhs.y0 != rhs.y0 { return lhs.y0 < rhs.y0 }
    return lhs.x0 < rhs.x0
  }

  var orderedBlocks: [RawVisionBlock] = []
  orderedBlocks.reserveCapacity(rawBlocks.count)
  var rowStart = 0
  while rowStart < rawBlocks.count {
    let bandAnchorY0 = rawBlocks[rowStart].y0
    var rowEnd = rowStart + 1
    while rowEnd < rawBlocks.count && (rawBlocks[rowEnd].y0 - bandAnchorY0) <= 0.012 {
      rowEnd += 1
    }
    var band = Array(rawBlocks[rowStart..<rowEnd])
    band.sort { lhs, rhs in
      if lhs.x0 != rhs.x0 { return lhs.x0 < rhs.x0 }
      return lhs.y0 < rhs.y0
    }
    orderedBlocks.append(contentsOf: band)
    rowStart = rowEnd
  }

  let blockDicts: [[String: Any]] = orderedBlocks.enumerated().map { index, blk in
    [
      "id": index + 1,
      "text": blk.text,
      "confidence": roundCoord(blk.confidence),
      "bbox": [
        roundCoord(blk.x0),
        roundCoord(blk.y0),
        roundCoord(blk.x1),
        roundCoord(blk.y1)
      ],
      "center": [
        roundCoord(blk.cx),
        roundCoord(blk.cy)
      ]
    ]
  }

  let elapsedMs = max(1, Int(((ProcessInfo.processInfo.systemUptime - startUptime) * 1000.0).rounded()))
  var payload: [String: Any] = [
    "ok": true,
    "engine": "apple-vision",
    "elapsedMs": elapsedMs,
    "width": cgImage.width,
    "height": cgImage.height,
    "sha256": sha256Hex,
    "blocks": blockDicts
  ]
  if let resolvedImagePath = resolvedImagePath {
    payload["imagePath"] = resolvedImagePath
  }
  return payload
}

private func runVisionOcrCommand(args: [String]) {
  var inputImagePath: String?
  var outImagePath: String?
  var langs = "zh-Hans,en-US"
  var fast = false
  var maxDim = 2160

  var idx = 0
  while idx < args.count {
    let arg = args[idx]
    if arg == "--image", idx + 1 < args.count {
      inputImagePath = args[idx + 1]
      idx += 2
    } else if arg == "--out-image", idx + 1 < args.count {
      outImagePath = args[idx + 1]
      idx += 2
    } else if arg == "--lang", idx + 1 < args.count {
      langs = args[idx + 1]
      idx += 2
    } else if arg == "--fast" {
      fast = true
      idx += 1
    } else if arg == "--max-dim", idx + 1 < args.count, let parsed = Int(args[idx + 1]) {
      maxDim = min(max(parsed, 360), 4096)
      idx += 2
    } else {
      idx += 1
    }
  }

  let result = performVisionOcr(
    windowId: requestedWindowId(args),
    inputPath: inputImagePath,
    outPath: outImagePath,
    langs: langs,
    fast: fast,
    maxDim: maxDim
  )
  emitRawJson(result)
  if (result["ok"] as? Bool) != true {
    exit(1)
  }
}

private func runOcrDaemonCommand() {
  signal(SIGPIPE, SIG_IGN)
  setbuf(stdout, nil)

  while let rawLine = readLine(strippingNewline: true) {
    autoreleasepool {
      let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.isEmpty { return }
      guard let data = trimmed.data(using: .utf8),
            let parsed = try? JSONSerialization.jsonObject(with: data, options: []),
            let req = parsed as? [String: Any] else {
        emitRawJson(["ok": false, "error": "invalid_json"])
        return
      }

      let reqId = req["id"]
      let inputPath = (req["input"] as? String) ?? (req["image"] as? String)
      let outPath = (req["out"] as? String) ?? (req["outImage"] as? String)
      let langs: String
      if let langStr = req["langs"] as? String, !langStr.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        langs = langStr
      } else if let langArr = req["langs"] as? [String], !langArr.isEmpty {
        langs = langArr.joined(separator: ",")
      } else if let langStr = req["lang"] as? String, !langStr.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        langs = langStr
      } else {
        langs = "zh-Hans,en-US"
      }
      // Keep .accurate by default in ocr-daemon for full CJK fidelity.
      let fast = (req["fast"] as? Bool) ?? false
      let rawMaxDim = (req["maxDim"] as? NSNumber)?.intValue ?? 2160
      let maxDim = min(max(rawMaxDim, 360), 4096)

      var result = performVisionOcr(
        windowId: req["windowId"] as? Int,
        inputPath: inputPath,
        outPath: outPath,
        langs: langs,
        fast: fast,
        maxDim: maxDim
      )
      if let reqId = reqId, !(reqId is NSNull) {
        result["id"] = reqId
      }
      emitRawJson(result)
    }
  }
}

let arguments = Array(CommandLine.arguments.dropFirst())
let subcommand = arguments.first ?? "status"

switch subcommand {
case "status":
  let includeUsb = arguments.contains("--with-usb")
  emitJsonLine(buildStatusPayload(includeCmioUsb: includeUsb))
case "launch":
  runLaunchCommand()
case "hide-behind":
  runHideBehindCommand(args: Array(arguments.dropFirst()))
case "show-native":
  // Old clients used this during teardown. Never raise the capture source.
  emitRawJson(["ok": false, "error": "single_window_only"])
case "request-permission":
  let pane = arguments.count > 1 ? arguments[1] : ""
  runRequestPermissionCommand(pane: pane)
case "control-daemon":
  runControlDaemon()
case "stream-ios":
  runStreamIosCommand(args: Array(arguments.dropFirst()))
case "snapshot":
  runSnapshotCommand(args: Array(arguments.dropFirst()))
case "vision-ocr":
  runVisionOcrCommand(args: Array(arguments.dropFirst()))
case "ocr-daemon":
  runOcrDaemonCommand()
default:
  emitRawJson(["ok": false, "error": "unknown_subcommand"])
  exit(1)
}
