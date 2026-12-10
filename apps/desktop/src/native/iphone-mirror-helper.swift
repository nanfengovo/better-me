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
  // Instead, tuck iPhone Mirroring behind the user's host window and activate the host app
  // while continuing full 60fps Retina ScreenCaptureKit capture.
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

private func runShowNativeCommand() {
  let (_, mirrorWin) = inspectMirroringState()
  let runningContinuity = NSRunningApplication.runningApplications(withBundleIdentifier: iphoneMirroringBundleId)
    .first(where: { !$0.isTerminated })
    ?? mirrorWin.flatMap { NSRunningApplication(processIdentifier: $0.pid) }

  guard let continuityApp = runningContinuity, !continuityApp.isTerminated else {
    emitRawJson(["ok": false, "error": "mirror_app_not_running"])
    return
  }

  activateRunningApp(continuityApp)
  if AXIsProcessTrusted(), let mainWin = findMainMirrorAxWindow(pid: continuityApp.processIdentifier) {
    _ = AXUIElementPerformAction(mainWin.element, kAXRaiseAction as CFString)
  }
  emitRawJson(["ok": true])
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

private func activateContinuityIfNeeded(
  pid: pid_t,
  lastActivatedAt: inout TimeInterval,
  minInterval: TimeInterval = 0.2,
  waitUntilActive: Bool = true,
  postActiveSettleSec: TimeInterval = 0.010
) {
  guard let app = NSRunningApplication(processIdentifier: pid) else { return }
  let now = ProcessInfo.processInfo.systemUptime
  let wasAlreadyActive = app.isActive
  if wasAlreadyActive && (now - lastActivatedAt) < max(minInterval, 0.25) {
    return
  }
  if !wasAlreadyActive && (now - lastActivatedAt) < minInterval {
    return
  }
  lastActivatedAt = now
  if !wasAlreadyActive {
    activateRunningApp(app)
    if AXIsProcessTrusted(), let mainWin = findMainMirrorAxWindow(pid: pid) {
      _ = AXUIElementPerformAction(mainWin.element, kAXRaiseAction as CFString)
    }
  }
  if waitUntilActive {
    if !wasAlreadyActive {
      for _ in 0..<12 {
        if NSRunningApplication(processIdentifier: pid)?.isActive == true || app.isActive {
          break
        }
        Thread.sleep(forTimeInterval: 0.004)
      }
      if postActiveSettleSec > 0 {
        Thread.sleep(forTimeInterval: postActiveSettleSec)
      }
    }
  } else if !wasAlreadyActive {
    Thread.sleep(forTimeInterval: 0.010)
  }
}

private func postKeyStroke(
  source: CGEventSource?,
  pid: pid_t,
  keyCode: CGKeyCode,
  flags: CGEventFlags,
  lastActivatedAt: inout TimeInterval
) -> Bool {
  activateContinuityIfNeeded(pid: pid, lastActivatedAt: &lastActivatedAt)
  guard let keyDown = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true),
        let keyUp = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false) else {
    return false
  }
  keyDown.flags = flags
  keyUp.flags = flags
  if NSRunningApplication(processIdentifier: pid)?.isActive == true {
    keyDown.post(tap: .cghidEventTap)
    keyUp.post(tap: .cghidEventTap)
  } else {
    keyDown.postToPid(pid)
    keyUp.postToPid(pid)
  }
  return true
}

private func postKeyStrokeToPidOnly(
  source: CGEventSource?,
  pid: pid_t,
  keyCode: CGKeyCode,
  flags: CGEventFlags
) -> Bool {
  guard let keyDown = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true),
        let keyUp = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false) else {
    return false
  }
  keyDown.flags = flags
  keyUp.flags = flags
  keyDown.postToPid(pid)
  keyUp.postToPid(pid)
  return true
}

private struct MirrorAnchorRect {
  let screenX: Double
  let screenY: Double
  let width: Double
  let height: Double
}

private final class HostReturnCoordinator: @unchecked Sendable {
  enum InteractionMode {
    case pointer
    case wheel
  }

  private var timer: DispatchSourceTimer?
  private var returnHostPid: pid_t?
  private var activeMirrorRect: CGRect = .zero
  private var mode: InteractionMode = .pointer
  private var deadlineUptime: TimeInterval = 0
  private var armedAtUptime: TimeInterval = 0
  private var releaseGraceDeadline: TimeInterval?
  private var warpBackCursor: CGPoint?
  var onPhysicalPointerDragged: ((CGPoint) -> Void)?
  var onPhysicalButtonsReleased: (() -> Void)?
  var onBeforeReturnToHost: (() -> Void)?
  var onReturnedToHost: (() -> Void)?

  func disarm() {
    timer?.cancel()
    timer = nil
    returnHostPid = nil
    releaseGraceDeadline = nil
    warpBackCursor = nil
  }

  func armPointer(
    hostPid: pid_t?,
    mirrorRect: CGRect,
    warpBackCursor: CGPoint?
  ) {
    guard let hostPid = hostPid else { return }
    let now = ProcessInfo.processInfo.systemUptime
    self.returnHostPid = hostPid
    self.activeMirrorRect = mirrorRect
    self.mode = .pointer
    self.armedAtUptime = now
    self.releaseGraceDeadline = nil
    self.warpBackCursor = warpBackCursor
    ensureTimerStarted()
  }

  func notifyPointerDragActivity() {
    guard timer != nil, mode == .pointer else { return }
    releaseGraceDeadline = nil
  }

  func notifyPointerUp(alreadyWarpedCursor: Bool) {
    guard timer != nil, mode == .pointer else { return }
    let now = ProcessInfo.processInfo.systemUptime
    if alreadyWarpedCursor {
      warpBackCursor = nil
    }
    if !isPhysicalMouseButtonDown() {
      releaseGraceDeadline = now + 1.6
    }
  }

  func armWheel(
    hostPid: pid_t?,
    mirrorRect: CGRect,
    warpBackCursor: CGPoint?
  ) {
    guard let hostPid = hostPid else { return }
    let now = ProcessInfo.processInfo.systemUptime
    if timer != nil && mode == .pointer && isPhysicalMouseButtonDown() {
      return
    }
    self.returnHostPid = hostPid
    self.activeMirrorRect = mirrorRect
    self.mode = .wheel
    self.armedAtUptime = now
    self.deadlineUptime = now + 1.6
    self.releaseGraceDeadline = nil
    if warpBackCursor != nil {
      self.warpBackCursor = warpBackCursor
    }
    ensureTimerStarted()
  }

  private func isPhysicalMouseButtonDown() -> Bool {
    return CGEventSource.buttonState(.hidSystemState, button: .left)
      || CGEventSource.buttonState(.hidSystemState, button: .right)
  }

  private func isCursorInHoverZoneOrOutside(_ cursor: CGPoint, allowTopBarHandoff: Bool) -> Bool {
    if allowTopBarHandoff && activeMirrorRect.contains(cursor) && cursor.y <= activeMirrorRect.minY + 26.0 {
      return true
    }
    if !activeMirrorRect.insetBy(dx: -4.0, dy: -4.0).contains(cursor) {
      return true
    }
    return false
  }

  private func secondsSinceAnyMirrorActivity() -> Double {
    let s1 = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown)
    let s2 = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseUp)
    let s3 = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDragged)
    let s4 = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .rightMouseDown)
    let s5 = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .rightMouseUp)
    let s6 = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .scrollWheel)
    let s7 = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .mouseMoved)
    return min(s1, min(s2, min(s3, min(s4, min(s5, min(s6, s7))))))
  }

  private func ensureTimerStarted() {
    if timer != nil { return }
    let source = DispatchSource.makeTimerSource(queue: .main)
    source.schedule(deadline: .now() + .milliseconds(10), repeating: .milliseconds(10))
    source.setEventHandler { [weak self] in
      self?.tick()
    }
    timer = source
    source.resume()
  }

  private func tick() {
    guard let hostPid = returnHostPid else {
      disarm()
      return
    }
    let now = ProcessInfo.processInfo.systemUptime

    switch mode {
    case .pointer:
      if isPhysicalMouseButtonDown() {
        releaseGraceDeadline = nil
        if let cursor = CGEvent(source: nil)?.location {
          onPhysicalPointerDragged?(cursor)
        }
        return
      }
      if (now - armedAtUptime) < 0.030 {
        return
      }
      // Physical mouse button is now UP: immediately ensure any synthetic down sent to Continuity is released
      // so iOS never sees a lingering >350ms touch hold (Home Screen jiggle / app icon rearrange).
      onPhysicalButtonsReleased?()
      let allowTopHandoff = (now - armedAtUptime) >= 0.16
      if let cursor = CGEvent(source: nil)?.location,
         isCursorInHoverZoneOrOutside(cursor, allowTopBarHandoff: allowTopHandoff) {
        performReturnToHost(hostPid: hostPid)
        return
      }
      let minSecSinceActivity = secondsSinceAnyMirrorActivity()
      if releaseGraceDeadline == nil {
        releaseGraceDeadline = now + 1.6
      }
      if let graceDeadline = releaseGraceDeadline,
         now >= graceDeadline,
         minSecSinceActivity >= 1.5 {
        performReturnToHost(hostPid: hostPid)
      }

    case .wheel:
      if isPhysicalMouseButtonDown() {
        deadlineUptime = max(deadlineUptime, now + 1.6)
        return
      }
      let allowTopHandoff = (now - armedAtUptime) >= 0.14
      if let cursor = CGEvent(source: nil)?.location,
         isCursorInHoverZoneOrOutside(cursor, allowTopBarHandoff: allowTopHandoff) {
        performReturnToHost(hostPid: hostPid)
        return
      }
      let minSecSinceActivity = secondsSinceAnyMirrorActivity()
      if now >= deadlineUptime && minSecSinceActivity >= 1.5 {
        performReturnToHost(hostPid: hostPid)
      }
    }
  }

  private func performReturnToHost(hostPid: pid_t) {
    let warpTarget = warpBackCursor
    disarm()
    onBeforeReturnToHost?()
    if let warpTarget = warpTarget {
      CGWarpMouseCursorPosition(warpTarget)
    }
    let resolvedApp: NSRunningApplication?
    if let direct = NSRunningApplication(processIdentifier: hostPid), !direct.isTerminated {
      resolvedApp = direct
    } else {
      let (_, win) = inspectMirroringState()
      resolvedApp = resolveHostApplication(mirrorWindow: win, preferredPid: nil)?.app
    }
    if let app = resolvedApp {
      activateRunningApp(app)
    }
    onReturnedToHost?()
  }
}

private final class ControlDaemonContext: @unchecked Sendable {
  private struct VirtualWheelPanState {
    var scrollPt: CGPoint
    var mirrorRect: CGRect
    var targetPid: pid_t
    var hostPid: pid_t?
    var savedWheelCursor: CGPoint?
    var releaseWorkItem: DispatchWorkItem?
  }

  private let eventSource = CGEventSource(stateID: .hidSystemState)
  private let privateEventSource: CGEventSource? = {
    let s = CGEventSource(stateID: .privateState)
    s?.localEventsSuppressionInterval = 0.0
    return s
  }()
  private let hostReturnCoordinator = HostReturnCoordinator()

  private var singleWindowMode: Bool
  private var anchorRect: MirrorAnchorRect?
  private var lastHostPid: pid_t?
  private var savedScaledCursor: CGPoint?
  private var cachedWindow: MirrorWindowInfo?
  private var cachedWindowAt: TimeInterval = 0
  private var lastActivatedAt: TimeInterval = 0
  private var leftButtonDown = false
  private var rightButtonDown = false
  private var lastPointerPoint: CGPoint?
  private var activePointerTargetPid: pid_t?
  private var pointerDownSeq: UInt64 = 0
  private var wheelPanState: VirtualWheelPanState?
  private var pasteRestoreGeneration: UInt64 = 0
  private var originalClipboardBeforeBurst: String? = nil

  init(singleWindowMode: Bool) {
    self.singleWindowMode = singleWindowMode
    self.hostReturnCoordinator.onPhysicalPointerDragged = { [weak self] cursor in
      self?.forwardPhysicalPointerDragIfNeeded(cursor: cursor)
    }
    self.hostReturnCoordinator.onPhysicalButtonsReleased = { [weak self] in
      self?.releaseSyntheticPointerButtonsIfNeeded()
    }
    self.hostReturnCoordinator.onBeforeReturnToHost = { [weak self] in
      self?.releaseStuckSyntheticButtonsBeforeHostReturn()
    }
    self.hostReturnCoordinator.onReturnedToHost = { [weak self] in
      guard let self = self else { return }
      self.leftButtonDown = false
      self.rightButtonDown = false
      self.lastPointerPoint = nil
      self.activePointerTargetPid = nil
      self.savedScaledCursor = nil
      self.lastActivatedAt = 0
    }
  }

  private func forwardPhysicalPointerDragIfNeeded(cursor: CGPoint) {
    guard singleWindowMode, leftButtonDown || rightButtonDown else { return }
    guard let pid = activePointerTargetPid ?? cachedWindow?.pid,
          NSRunningApplication(processIdentifier: pid)?.isActive == true else {
      return
    }
    var clampedPt = cursor
    if let win = cachedWindow {
      let minX = CGFloat(win.x + 4.0)
      let maxX = CGFloat(max(win.x + 4.0, win.x + win.width - 4.0))
      let minY = CGFloat(win.y + 29.0)
      let maxY = CGFloat(max(win.y + 29.0, win.y + win.height - 4.0))
      clampedPt = CGPoint(
        x: min(max(cursor.x, minX), maxX),
        y: min(max(cursor.y, minY), maxY)
      )
    }
    if let lastPt = lastPointerPoint, hypot(clampedPt.x - lastPt.x, clampedPt.y - lastPt.y) < 1.5 {
      return
    }
    lastPointerPoint = clampedPt
    let isRight = rightButtonDown && !leftButtonDown
    let dragType: CGEventType = isRight ? .rightMouseDragged : .leftMouseDragged
    let dragButton: CGMouseButton = isRight ? .right : .left
    if let dragEv = CGEvent(
      mouseEventSource: eventSource,
      mouseType: dragType,
      mouseCursorPosition: clampedPt,
      mouseButton: dragButton
    ) {
      dragEv.post(tap: .cghidEventTap)
    }
  }

  @discardableResult
  private func postContinuousTrackpadWheel(
    wheelY: Int32,
    wheelX: Int32,
    phase: Int64,
    location: CGPoint,
    targetPid: pid_t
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
    ev.location = location
    ev.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
    ev.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
    if NSRunningApplication(processIdentifier: targetPid)?.isActive == true {
      ev.post(tap: .cghidEventTap)
    } else {
      ev.postToPid(targetPid)
    }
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
    let isRight = isTap && (command["button"] as? String) == "right"
    let button: CGMouseButton = isRight ? .right : .left
    func makeEvent(_ eventType: CGEventType, at point: CGPoint) -> CGEvent? {
      let event = CGEvent(
        mouseEventSource: privateEventSource, mouseType: eventType,
        mouseCursorPosition: point, mouseButton: button
      )
      event?.setIntegerValueField(.mouseEventClickState, value: 1)
      // Set the destination window explicitly for an occluded mirror.
      event?.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window.windowId))
      event?.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window.windowId))
      return event
    }
    guard let down = makeEvent(isRight ? .rightMouseDown : .leftMouseDown, at: start),
          let up = makeEvent(isRight ? .rightMouseUp : .leftMouseUp, at: end) else { return false }
    down.postToPid(window.pid)
    if isTap {
      Thread.sleep(forTimeInterval: 0.035)
    } else {
      let requestedDuration = (command["durationMs"] as? NSNumber)?.doubleValue ?? (isBack ? 100 : 320)
      let durationMs = min(max(requestedDuration.isFinite ? requestedDuration : 320, 80), 1200)
      let steps = max(6, Int(durationMs / 16))
      for step in 1...steps {
        Thread.sleep(forTimeInterval: durationMs / Double(steps) / 1000)
        let progress = Double(step) / Double(steps)
        let point = CGPoint(x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress)
        makeEvent(.leftMouseDragged, at: point)?.postToPid(window.pid)
      }
    }
    up.postToPid(window.pid)
    return true
  }

  private func postSyntheticMouseUp(isRight: Bool, point: CGPoint, targetPid: pid_t?) {
    let upType: CGEventType = isRight ? .rightMouseUp : .leftMouseUp
    let mouseButton: CGMouseButton = isRight ? .right : .left
    guard let upEv = CGEvent(
      mouseEventSource: eventSource,
      mouseType: upType,
      mouseCursorPosition: point,
      mouseButton: mouseButton
    ) else {
      return
    }
    upEv.setIntegerValueField(.mouseEventClickState, value: 1)
    if let pid = targetPid {
      if NSRunningApplication(processIdentifier: pid)?.isActive == true {
        upEv.post(tap: .cghidEventTap)
      } else {
        upEv.postToPid(pid)
      }
    } else {
      upEv.post(tap: .cghidEventTap)
    }
  }

  private func releaseSyntheticPointerButtonsIfNeeded() {
    let fallbackLoc = lastPointerPoint ?? CGEvent(source: nil)?.location ?? .zero
    let targetPid = activePointerTargetPid ?? cachedWindow?.pid
    if leftButtonDown {
      leftButtonDown = false
      postSyntheticMouseUp(isRight: false, point: fallbackLoc, targetPid: targetPid)
    }
    if rightButtonDown {
      rightButtonDown = false
      postSyntheticMouseUp(isRight: true, point: fallbackLoc, targetPid: targetPid)
    }
    lastPointerPoint = nil
  }

  private func releaseVirtualWheelPanImmediately(warpCursor: Bool, armHostReturn: Bool) {
    guard let pan = wheelPanState else { return }
    wheelPanState = nil
    pan.releaseWorkItem?.cancel()

    _ = postContinuousTrackpadWheel(
      wheelY: 0,
      wheelX: 0,
      phase: 4,
      location: pan.scrollPt,
      targetPid: pan.targetPid
    )

    if warpCursor, let savedCursor = pan.savedWheelCursor {
      CGWarpMouseCursorPosition(savedCursor)
    }

    if armHostReturn && singleWindowMode {
      let resolvedHostPid = pan.hostPid ?? lastHostPid
      hostReturnCoordinator.armWheel(
        hostPid: resolvedHostPid,
        mirrorRect: pan.mirrorRect,
        warpBackCursor: nil
      )
    }
  }

  private func releaseStuckSyntheticButtonsBeforeHostReturn() {
    if wheelPanState != nil {
      releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
    }
    releaseSyntheticPointerButtonsIfNeeded()
  }

  func shutdown() {
    releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
    hostReturnCoordinator.disarm()
    releaseStuckSyntheticButtonsBeforeHostReturn()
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

  @discardableResult
  private func refreshLastHostPid(mirrorWindow: MirrorWindowInfo?) -> pid_t? {
    if let front = NSWorkspace.shared.frontmostApplication,
       isEligibleHostApplication(front, continuityPid: mirrorWindow?.pid) {
      lastHostPid = front.processIdentifier
      return lastHostPid
    }
    if let existing = lastHostPid,
       let app = NSRunningApplication(processIdentifier: existing),
       isEligibleHostApplication(app, continuityPid: mirrorWindow?.pid) {
      return existing
    }
    if let resolved = resolveHostApplication(mirrorWindow: mirrorWindow, preferredPid: nil)?.app {
      lastHostPid = resolved.processIdentifier
      return lastHostPid
    }
    return nil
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

  private func alignMirrorForSingleWindowInteraction(
    window: MirrorWindowInfo,
    nxRaw: Any?,
    nyRaw: Any?,
    cropRaw: Any?,
    prevCursor: CGPoint?,
    avoidWindowTitlebarDrag: Bool = true
  ) -> MirrorWindowInfo {
    // Fast 1:1 bypass: in standard 1x mode, when iPhone Mirroring is already parked at anchorRect,
    // every point is already 1:1 aligned under the cursor — skip AX window-move IPC completely (0ms)!
    if let anchor = anchorRect,
       abs(window.width - anchor.width) <= 6.0,
       abs(window.height - anchor.height) <= 6.0,
       abs(window.x - anchor.screenX) <= 3.0,
       abs(window.y - anchor.screenY) <= 3.0 {
      return window
    }

    let offset = safeMirrorLocalOffset(
      window: window,
      nxRaw: nxRaw,
      nyRaw: nyRaw,
      cropRaw: cropRaw,
      avoidWindowTitlebarDrag: avoidWindowTitlebarDrag
    )

    let alignedTarget: CGPoint
    let displayProbe: CGPoint?

    if let cursor = prevCursor {
      let alignedX = (Double(cursor.x) - offset.dx).rounded()
      let alignedY = (Double(cursor.y) - offset.dy).rounded()
      alignedTarget = CGPoint(x: alignedX, y: alignedY)
      displayProbe = cursor
    } else if let anchor = anchorRect {
      let cx = (anchor.screenX + (anchor.width - window.width) * 0.5).rounded()
      let cy = (anchor.screenY + (anchor.height - window.height) * 0.5).rounded()
      alignedTarget = CGPoint(x: cx, y: cy)
      displayProbe = CGPoint(x: anchor.screenX + anchor.width * 0.5, y: anchor.screenY + anchor.height * 0.5)
    } else {
      return window
    }

    if abs(Double(alignedTarget.x) - window.x) <= 2.5 && abs(Double(alignedTarget.y) - window.y) <= 2.5 {
      return window
    }

    if let movedPos = moveMirrorWindow(pid: window.pid, to: alignedTarget, preferredDisplayPoint: displayProbe) {
      return updateCachedWindow(window, movedOrigin: movedPos)
    }
    return window
  }

  private func positionMirrorWindowForSingleWindowAction(
    window: MirrorWindowInfo,
    hostPid: pid_t?,
    prevCursor: CGPoint?
  ) -> MirrorWindowInfo {
    if let anchor = anchorRect {
      let targetX = (anchor.screenX + (anchor.width - window.width) * 0.5).rounded()
      let targetY = (anchor.screenY + (anchor.height - window.height) * 0.5).rounded()
      let centerPt = CGPoint(x: anchor.screenX + anchor.width * 0.5, y: anchor.screenY + anchor.height * 0.5)
      if let movedPos = moveMirrorWindow(
        pid: window.pid,
        to: CGPoint(x: targetX, y: targetY),
        preferredDisplayPoint: prevCursor ?? centerPt
      ) {
        return updateCachedWindow(window, movedOrigin: movedPos)
      }
      return window
    }

    if let hostBounds = resolveHostApplication(mirrorWindow: window, preferredPid: hostPid)?.windowBounds,
       hostBounds.width >= 100.0,
       hostBounds.height >= 100.0 {
      let targetX = (Double(hostBounds.minX) + (Double(hostBounds.width) - window.width) * 0.5).rounded()
      let targetY = (Double(hostBounds.minY) + (Double(hostBounds.height) - window.height) * 0.5).rounded()
      let hostCenter = CGPoint(x: hostBounds.midX, y: hostBounds.midY)
      if let movedPos = moveMirrorWindow(
        pid: window.pid,
        to: CGPoint(x: targetX, y: targetY),
        preferredDisplayPoint: hostCenter
      ) {
        return updateCachedWindow(window, movedOrigin: movedPos)
      }
    } else if let movedPos = moveMirrorWindow(
      pid: window.pid,
      to: CGPoint(x: window.x, y: window.y),
      preferredDisplayPoint: prevCursor
    ) {
      return updateCachedWindow(window, movedOrigin: movedPos)
    }
    return window
  }

  private func withTemporaryContinuityActivation(
    targetWindow: inout MirrorWindowInfo,
    holdAfterSec: TimeInterval,
    body: () -> Bool
  ) -> Bool {
    if wheelPanState != nil {
      releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
    }
    let hostPid = singleWindowMode ? refreshLastHostPid(mirrorWindow: targetWindow) : nil
    if singleWindowMode {
      hostReturnCoordinator.disarm()
    }

    activateContinuityIfNeeded(
      pid: targetWindow.pid,
      lastActivatedAt: &lastActivatedAt,
      minInterval: 0.01,
      waitUntilActive: false,
      postActiveSettleSec: 0
    )
    if NSRunningApplication(processIdentifier: targetWindow.pid)?.isActive != true {
      for _ in 0..<10 {
        Thread.sleep(forTimeInterval: 0.010)
        if NSRunningApplication(processIdentifier: targetWindow.pid)?.isActive == true {
          break
        }
      }
    }
    Thread.sleep(forTimeInterval: 0.085)

    let ok = body()

    if holdAfterSec > 0 {
      Thread.sleep(forTimeInterval: holdAfterSec)
    }

    if singleWindowMode {
      if let hostPid = hostPid,
         let hostApp = NSRunningApplication(processIdentifier: hostPid),
         !hostApp.isTerminated {
        activateRunningApp(hostApp)
        lastActivatedAt = 0
      }
    }
    return ok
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

  private func waitForPhysicalUserIdle(
    maxWaitSec: TimeInterval = 1.2,
    quietWindowSec: TimeInterval = 0.14
  ) {
    let monitoredTypes: [CGEventType] = [
      .keyDown,
      .flagsChanged,
      .leftMouseDown,
      .leftMouseDragged,
      .rightMouseDown,
      .scrollWheel,
    ]
    let deadline = ProcessInfo.processInfo.systemUptime + maxWaitSec
    while true {
      var minElapsed = Double.greatestFiniteMagnitude
      for evType in monitoredTypes {
        let elapsed = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: evType)
        if elapsed < minElapsed {
          minElapsed = elapsed
        }
      }
      if minElapsed >= quietWindowSec {
        break
      }
      if ProcessInfo.processInfo.systemUptime >= deadline {
        break
      }
      Thread.sleep(forTimeInterval: 0.015)
    }
  }

  private func postActiveHidKeyStroke(keyCode: CGKeyCode, flags: CGEventFlags) -> Bool {
    guard let keyDown = CGEvent(keyboardEventSource: eventSource, virtualKey: keyCode, keyDown: true),
          let keyUp = CGEvent(keyboardEventSource: eventSource, virtualKey: keyCode, keyDown: false) else {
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
        if let modDown = CGEvent(keyboardEventSource: eventSource, virtualKey: mod.keyCode, keyDown: true) {
          modDown.flags = activeFlags
          modDown.post(tap: .cghidEventTap)
        }
      }
      Thread.sleep(forTimeInterval: 0.020)
    }

    keyDown.flags = flags
    keyUp.flags = flags
    keyDown.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.022)
    keyUp.post(tap: .cghidEventTap)

    if !modifiers.isEmpty {
      Thread.sleep(forTimeInterval: 0.015)
      var remainingFlags = flags
      for mod in modifiers.reversed() {
        remainingFlags.remove(mod.flag)
        if let modUp = CGEvent(keyboardEventSource: eventSource, virtualKey: mod.keyCode, keyDown: false) {
          modUp.flags = remainingFlags
          modUp.post(tap: .cghidEventTap)
        }
      }
    }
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

    // Opportunistically track frontmost host app whenever it is not ScreenContinuity
    _ = refreshLastHostPid(mirrorWindow: cachedWindow)

    if type == "setSingleWindow" {
      guard let enabled = cmd["enabled"] as? Bool else {
        emitReply(["ok": false, "error": "invalid_enabled"])
        return
      }
      singleWindowMode = enabled
      if !enabled {
        releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
        hostReturnCoordinator.disarm()
        savedScaledCursor = nil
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
      let nextAnchor = MirrorAnchorRect(screenX: screenX, screenY: screenY, width: width, height: height)
      anchorRect = nextAnchor

      if singleWindowMode && AXIsProcessTrusted(), let win = resolveWindow(forceRefresh: true) {
        let isContinuityActive = NSRunningApplication(processIdentifier: win.pid)?.isActive ?? false
        if !isContinuityActive {
          let targetX = (nextAnchor.screenX + (nextAnchor.width - win.width) * 0.5).rounded()
          let targetY = (nextAnchor.screenY + (nextAnchor.height - win.height) * 0.5).rounded()
          let centerPt = CGPoint(
            x: nextAnchor.screenX + nextAnchor.width * 0.5,
            y: nextAnchor.screenY + nextAnchor.height * 0.5
          )
          if let movedPos = moveMirrorWindow(
            pid: win.pid,
            to: CGPoint(x: targetX, y: targetY),
            preferredDisplayPoint: centerPt
          ) {
            _ = updateCachedWindow(win, movedOrigin: movedPos)
          }
        }
      }
      emitReply(["ok": true])
      return
    }

    guard AXIsProcessTrusted() else {
      emitReply(["ok": false, "error": "accessibility_denied"])
      return
    }

    let forceRefresh = (type != "pointerMove")
    guard let initialWindow = resolveWindow(forceRefresh: forceRefresh) ?? resolveWindow(forceRefresh: true) else {
      emitReply(["ok": false, "error": "window_not_found"])
      return
    }
    let background = (cmd["background"] as? Bool) == true
    if background && (type == "tap" || type == "swipe" || (type == "action" && (cmd["action"] as? String) == "back")) {
      let ok = sendBackgroundGesture(type: type, command: cmd, window: initialWindow)
      emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
      return
    }
    var targetWindow = initialWindow

    switch type {
    case "pointerDown":
      if wheelPanState != nil {
        releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
      }
      // Ensure any prior stuck pointer down is cleanly released before beginning a new press
      if leftButtonDown || rightButtonDown {
        releaseSyntheticPointerButtonsIfNeeded()
      }
      let prevCursor = singleWindowMode ? CGEvent(source: nil)?.location : nil
      let hostPid = singleWindowMode ? refreshLastHostPid(mirrorWindow: targetWindow) : nil

      if singleWindowMode {
        targetWindow = alignMirrorForSingleWindowInteraction(
          window: targetWindow,
          nxRaw: cmd["nx"],
          nyRaw: cmd["ny"],
          cropRaw: cmd["crop"],
          prevCursor: prevCursor,
          avoidWindowTitlebarDrag: true
        )
        activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt, minInterval: 0.035)
      } else {
        activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt)
      }

      let point = safeMirrorInteractionPoint(
        window: targetWindow,
        nxRaw: cmd["nx"],
        nyRaw: cmd["ny"],
        cropRaw: cmd["crop"],
        avoidWindowTitlebarDrag: true
      )
      let cursorClamped = prevCursor.map { hypot(point.x - $0.x, point.y - $0.y) > 4.0 } ?? false
      savedScaledCursor = (singleWindowMode && cursorClamped) ? prevCursor : nil

      let isRight = (cmd["button"] as? String) == "right"
      let mouseButton: CGMouseButton = isRight ? .right : .left
      // Sample physical button state AFTER window alignment & Continuity activation so clicks released
      // during activation are detected as completed taps and NEVER left pressed on iOS!
      let physicalStillDownAtPost = CGEventSource.buttonState(.hidSystemState, button: mouseButton)

      pointerDownSeq &+= 1
      let currentDownSeq = pointerDownSeq
      activePointerTargetPid = targetWindow.pid
      lastPointerPoint = point
      if isRight {
        rightButtonDown = true
      } else {
        leftButtonDown = true
      }

      if !singleWindowMode || cursorClamped {
        if let moveEv = CGEvent(mouseEventSource: eventSource, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) {
          moveEv.post(tap: .cghidEventTap)
        }
      }

      let eventType: CGEventType = isRight ? .rightMouseDown : .leftMouseDown
      guard let ev = CGEvent(mouseEventSource: eventSource, mouseType: eventType, mouseCursorPosition: point, mouseButton: mouseButton) else {
        emitReply(["ok": false, "error": "event_creation_failed"])
        return
      }
      ev.setIntegerValueField(.mouseEventClickState, value: 1)
      ev.post(tap: .cghidEventTap)

      if singleWindowMode {
        let mirrorRect = CGRect(x: targetWindow.x, y: targetWindow.y, width: targetWindow.width, height: targetWindow.height)
        hostReturnCoordinator.armPointer(
          hostPid: hostPid,
          mirrorRect: mirrorRect,
          warpBackCursor: cursorClamped ? prevCursor : nil
        )
        if !physicalStillDownAtPost {
          let targetPid = targetWindow.pid
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.024) { [weak self] in
            guard let self = self, self.pointerDownSeq == currentDownSeq else { return }
            let stillMarkedDown = isRight ? self.rightButtonDown : self.leftButtonDown
            guard stillMarkedDown else { return }
            if isRight {
              self.rightButtonDown = false
            } else {
              self.leftButtonDown = false
            }
            self.lastPointerPoint = nil
            // Unconditionally release synthetic touch (via HID tap if active, else postToPid)
            // so iOS NEVER sees a stuck >350ms long-press that enters Home Screen jiggle mode!
            self.postSyntheticMouseUp(isRight: isRight, point: point, targetPid: targetPid)
            var warped = false
            if let restoreCursor = self.savedScaledCursor {
              self.savedScaledCursor = nil
              CGWarpMouseCursorPosition(restoreCursor)
              warped = true
            }
            self.hostReturnCoordinator.notifyPointerUp(alreadyWarpedCursor: warped)
          }
        }
      }
      emitReply(["ok": true])

    case "pointerMove":
      let buttonsMask = (cmd["buttons"] as? NSNumber)?.intValue
      if singleWindowMode {
        let isContinuityActive = NSRunningApplication(processIdentifier: targetWindow.pid)?.isActive ?? false
        if !isContinuityActive {
          releaseSyntheticPointerButtonsIfNeeded()
          emitReply(["ok": true])
          return
        }
        let physicalDown = CGEventSource.buttonState(.hidSystemState, button: .left)
          || CGEventSource.buttonState(.hidSystemState, button: .right)
        if buttonsMask == 0 || !physicalDown {
          releaseSyntheticPointerButtonsIfNeeded()
          emitReply(["ok": true])
          return
        }
      }

      let draggingLeft = buttonsMask != nil ? ((buttonsMask! & 1) != 0) : leftButtonDown
      let draggingRight = buttonsMask != nil ? ((buttonsMask! & 2) != 0) : rightButtonDown

      if singleWindowMode && !draggingLeft && !draggingRight {
        releaseSyntheticPointerButtonsIfNeeded()
        emitReply(["ok": true])
        return
      }

      let point = safeMirrorInteractionPoint(
        window: targetWindow,
        nxRaw: cmd["nx"],
        nyRaw: cmd["ny"],
        cropRaw: cmd["crop"],
        avoidWindowTitlebarDrag: draggingLeft || draggingRight
      )
      if draggingLeft || draggingRight {
        lastPointerPoint = point
        activePointerTargetPid = targetWindow.pid
      }
      let eventType: CGEventType
      let mouseButton: CGMouseButton
      if draggingLeft {
        eventType = .leftMouseDragged
        mouseButton = .left
      } else if draggingRight {
        eventType = .rightMouseDragged
        mouseButton = .right
      } else {
        eventType = .mouseMoved
        mouseButton = .left
      }
      guard let ev = CGEvent(mouseEventSource: eventSource, mouseType: eventType, mouseCursorPosition: point, mouseButton: mouseButton) else {
        emitReply(["ok": false, "error": "event_creation_failed"])
        return
      }
      ev.post(tap: .cghidEventTap)
      if singleWindowMode && (draggingLeft || draggingRight) {
        hostReturnCoordinator.notifyPointerDragActivity()
      }
      emitReply(["ok": true])

    case "pointerUp":
      let isRight = (cmd["button"] as? String) == "right"
      let wasMarkedDown = isRight ? rightButtonDown : leftButtonDown
      let point = safeMirrorInteractionPoint(
        window: targetWindow,
        nxRaw: cmd["nx"],
        nyRaw: cmd["ny"],
        cropRaw: cmd["crop"],
        avoidWindowTitlebarDrag: true
      )
      if isRight {
        rightButtonDown = false
      } else {
        leftButtonDown = false
      }
      lastPointerPoint = nil

      if singleWindowMode {
        let isContinuityActive = NSRunningApplication(processIdentifier: targetWindow.pid)?.isActive ?? false
        if !isContinuityActive {
          if wasMarkedDown {
            postSyntheticMouseUp(isRight: isRight, point: point, targetPid: targetWindow.pid)
          }
          savedScaledCursor = nil
          emitReply(["ok": true])
          return
        }
      }

      postSyntheticMouseUp(isRight: isRight, point: point, targetPid: targetWindow.pid)

      if singleWindowMode {
        var warped = false
        if let restoreCursor = savedScaledCursor {
          savedScaledCursor = nil
          CGWarpMouseCursorPosition(restoreCursor)
          warped = true
        }
        hostReturnCoordinator.notifyPointerUp(alreadyWarpedCursor: warped)
      }
      emitReply(["ok": true])

    case "wheel":
      let rawDxVal = (cmd["deltaX"] as? NSNumber)?.doubleValue ?? 0.0
      let rawDyVal = (cmd["deltaY"] as? NSNumber)?.doubleValue ?? 0.0
      let cleanDx = rawDxVal.isFinite ? rawDxVal : 0.0
      let cleanDy = rawDyVal.isFinite ? rawDyVal : 0.0
      let wheelX = Int32(min(max((-cleanDx * 1.0).rounded(), -240.0), 240.0))
      let wheelY = Int32(min(max((-cleanDy * 1.0).rounded(), -240.0), 240.0))

      if wheelX == 0 && wheelY == 0 {
        emitReply(["ok": true])
        return
      }

      // Native continuous pixel trackpad scroll (phase 1 began -> phase 2 changed -> phase 4 ended):
      // ZERO .leftMouseDown events are ever posted during scrolling, making it 100% impossible for
      // scrolling to trigger iOS 350ms long-press / Home Screen app-icon jiggle mode or drag windows!
      var scrollState: VirtualWheelPanState

      if var existingScroll = wheelPanState {
        existingScroll.releaseWorkItem?.cancel()
        existingScroll.releaseWorkItem = nil
        activateContinuityIfNeeded(
          pid: existingScroll.targetPid,
          lastActivatedAt: &lastActivatedAt,
          minInterval: 0.12,
          waitUntilActive: false,
          postActiveSettleSec: 0
        )
        _ = postContinuousTrackpadWheel(
          wheelY: wheelY,
          wheelX: wheelX,
          phase: 2,
          location: existingScroll.scrollPt,
          targetPid: existingScroll.targetPid
        )
        scrollState = existingScroll
      } else {
        let prevCursor = CGEvent(source: nil)?.location
        let hostPid = singleWindowMode ? refreshLastHostPid(mirrorWindow: targetWindow) : nil

        if singleWindowMode {
          hostReturnCoordinator.disarm()
          targetWindow = alignMirrorForSingleWindowInteraction(
            window: targetWindow,
            nxRaw: cmd["nx"],
            nyRaw: cmd["ny"],
            cropRaw: cmd["crop"],
            prevCursor: prevCursor,
            avoidWindowTitlebarDrag: true
          )
          activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt, minInterval: 0.035)
        } else {
          activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt)
        }

        let (top, bottom, left, right) = parseCropInsets(cmd["crop"])
        let contentRect = CGRect(
          x: targetWindow.x + targetWindow.width * left,
          y: targetWindow.y + targetWindow.height * top,
          width: max(1.0, targetWindow.width * max(0.1, 1.0 - left - right)),
          height: max(1.0, targetWindow.height * max(0.1, 1.0 - top - bottom))
        )
        let mirrorRect = CGRect(
          x: targetWindow.x,
          y: targetWindow.y,
          width: targetWindow.width,
          height: targetWindow.height
        )

        let rawPt = mapNormalizedPoint(
          window: targetWindow,
          nxRaw: cmd["nx"],
          nyRaw: cmd["ny"],
          cropRaw: cmd["crop"]
        )
        let safeMinX = Double(contentRect.minX + contentRect.width * 0.14)
        let safeMaxX = Double(contentRect.minX + contentRect.width * 0.86)
        let safeMinY = max(Double(targetWindow.y + 34.0), Double(contentRect.minY + contentRect.height * 0.16))
        let safeMaxY = Double(contentRect.minY + contentRect.height * 0.84)
        let scrollPt = CGPoint(
          x: min(max(Double(rawPt.x), safeMinX), safeMaxX),
          y: min(max(Double(rawPt.y), safeMinY), max(safeMinY, safeMaxY))
        )
        let cursorClamped = prevCursor.map { !mirrorRect.insetBy(dx: 8.0, dy: 8.0).contains($0) } ?? false

        // Always update Continuity's hover responder at scrollPt before starting a trackpad scroll phase!
        if let moveEv = CGEvent(
          mouseEventSource: privateEventSource,
          mouseType: .mouseMoved,
          mouseCursorPosition: scrollPt,
          mouseButton: .left
        ) {
          moveEv.post(tap: .cghidEventTap)
        }

        let beganY: Int32 = wheelY != 0 ? (abs(wheelY) > 4 ? Int32((Double(wheelY) * 0.4).rounded()) : wheelY) : 0
        let beganX: Int32 = wheelX != 0 ? (abs(wheelX) > 4 ? Int32((Double(wheelX) * 0.4).rounded()) : wheelX) : 0
        let remY: Int32 = wheelY - beganY
        let remX: Int32 = wheelX - beganX

        guard postContinuousTrackpadWheel(
          wheelY: beganY,
          wheelX: beganX,
          phase: 1,
          location: scrollPt,
          targetPid: targetWindow.pid
        ) else {
          emitReply(["ok": false, "error": "event_creation_failed"])
          return
        }
        if remY != 0 || remX != 0 {
          let targetPid = targetWindow.pid
          DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(4)) { [weak self] in
            guard let self = self, self.wheelPanState != nil else { return }
            _ = self.postContinuousTrackpadWheel(
              wheelY: remY,
              wheelX: remX,
              phase: 2,
              location: scrollPt,
              targetPid: targetPid
            )
          }
        }

        scrollState = VirtualWheelPanState(
          scrollPt: scrollPt,
          mirrorRect: mirrorRect,
          targetPid: targetWindow.pid,
          hostPid: hostPid,
          savedWheelCursor: (singleWindowMode && cursorClamped) ? prevCursor : nil,
          releaseWorkItem: nil
        )
      }

      let releaseWork = DispatchWorkItem { [weak self] in
        self?.releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: true)
      }
      scrollState.releaseWorkItem = releaseWork
      wheelPanState = scrollState
      DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(140), execute: releaseWork)

      emitReply(["ok": true])

    case "tap":
      if singleWindowMode {
        waitForPhysicalUserIdle()
      }
      if wheelPanState != nil {
        releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
      }
      let prevCursor = CGEvent(source: nil)?.location
      let hostPid = singleWindowMode ? refreshLastHostPid(mirrorWindow: targetWindow) : nil

      if singleWindowMode {
        hostReturnCoordinator.disarm()
        targetWindow = positionMirrorWindowForSingleWindowAction(
          window: targetWindow,
          hostPid: hostPid,
          prevCursor: prevCursor
        )
        activateContinuityIfNeeded(
          pid: targetWindow.pid,
          lastActivatedAt: &lastActivatedAt,
          minInterval: 0.02,
          waitUntilActive: true,
          postActiveSettleSec: 0.042
        )
      } else {
        activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt, minInterval: 0.05)
      }

      let tapPoint = mapNormalizedPoint(
        window: targetWindow,
        nxRaw: cmd["nx"],
        nyRaw: cmd["ny"],
        cropRaw: cmd["crop"]
      )
      let isRightTap = (cmd["button"] as? String) == "right"
      let tapButton: CGMouseButton = isRightTap ? .right : .left
      let downType: CGEventType = isRightTap ? .rightMouseDown : .leftMouseDown
      let upType: CGEventType = isRightTap ? .rightMouseUp : .leftMouseUp

      guard let moveEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .mouseMoved, mouseCursorPosition: tapPoint, mouseButton: .left),
            let downEv = CGEvent(mouseEventSource: privateEventSource, mouseType: downType, mouseCursorPosition: tapPoint, mouseButton: tapButton),
            let upEv = CGEvent(mouseEventSource: privateEventSource, mouseType: upType, mouseCursorPosition: tapPoint, mouseButton: tapButton) else {
        emitReply(["ok": false, "error": "event_creation_failed"])
        return
      }
      downEv.setIntegerValueField(.mouseEventClickState, value: 1)
      upEv.setIntegerValueField(.mouseEventClickState, value: 1)
      moveEv.post(tap: .cghidEventTap)
      downEv.post(tap: .cghidEventTap)
      Thread.sleep(forTimeInterval: 0.035)
      upEv.post(tap: .cghidEventTap)

      if let prevCursor = prevCursor {
        CGWarpMouseCursorPosition(prevCursor)
      }
      if singleWindowMode {
        Thread.sleep(forTimeInterval: 0.030)
        if let hostPid = hostPid,
           let hostApp = NSRunningApplication(processIdentifier: hostPid),
           !hostApp.isTerminated {
          activateRunningApp(hostApp)
          lastActivatedAt = 0
        }
      }
      emitReply(["ok": true])

    case "swipe":
      if singleWindowMode {
        waitForPhysicalUserIdle()
      }
      if wheelPanState != nil {
        releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
      }
      let prevCursor = CGEvent(source: nil)?.location
      let hostPid = singleWindowMode ? refreshLastHostPid(mirrorWindow: targetWindow) : nil

      if singleWindowMode {
        hostReturnCoordinator.disarm()
        targetWindow = positionMirrorWindowForSingleWindowAction(
          window: targetWindow,
          hostPid: hostPid,
          prevCursor: prevCursor
        )
        activateContinuityIfNeeded(
          pid: targetWindow.pid,
          lastActivatedAt: &lastActivatedAt,
          minInterval: 0.02,
          waitUntilActive: true,
          postActiveSettleSec: 0.042
        )
      } else {
        activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt, minInterval: 0.05)
      }

      let fromXRaw = cmd["fromX"] ?? NSNumber(value: 0.5)
      let fromYRaw = cmd["fromY"] ?? NSNumber(value: 0.74)
      let toXRaw = cmd["toX"] ?? NSNumber(value: 0.5)
      let toYRaw = cmd["toY"] ?? NSNumber(value: 0.26)
      let fromX = clampUnit((fromXRaw as? NSNumber)?.doubleValue ?? 0.5)
      let fromY = clampUnit((fromYRaw as? NSNumber)?.doubleValue ?? 0.74)
      let toY = clampUnit((toYRaw as? NSNumber)?.doubleValue ?? 0.26)
      let rawDurationMs = (cmd["durationMs"] as? NSNumber)?.doubleValue ?? 320.0
      let durationMs = min(max(rawDurationMs.isFinite ? rawDurationMs : 320.0, 80.0), 1200.0)

      var pStart = mapNormalizedPoint(window: targetWindow, nxRaw: fromXRaw, nyRaw: fromYRaw, cropRaw: cmd["crop"])
      var pEnd = mapNormalizedPoint(window: targetWindow, nxRaw: toXRaw, nyRaw: toYRaw, cropRaw: cmd["crop"])
      let rawDx = pEnd.x - pStart.x
      let rawDy = pEnd.y - pStart.y
      let isHorizontalSwipe = abs(rawDx) >= abs(rawDy)
      let isHomeSpotlightPullDown = (fromY < 0.45 && rawDy > 0 && !isHorizontalSwipe)

      // Vertical list scrolling uses zero-mouseDown continuous trackpad wheel1.
      // Note: Continuity does NOT map horizontal scrollWheel wheel2 to SpringBoard Home Screen page turns,
      // so horizontal page turns use an ultra-fast (<90ms) mouse flick strictly inside the icon-free
      // page-dots band (y ≈ 0.852, between Row 6 labels <=0.78 and Dock >=0.88) so NO icon is ever touched!
      let isVerticalTrackpadScroll = !isHorizontalSwipe && !isHomeSpotlightPullDown
      if isVerticalTrackpadScroll {
        let totalWheelY = rawDy * 1.25
        let centerPt = mapNormalizedPoint(
          window: targetWindow,
          nxRaw: NSNumber(value: 0.5),
          nyRaw: NSNumber(value: 0.52),
          cropRaw: cmd["crop"]
        )
        guard let moveEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .mouseMoved, mouseCursorPosition: centerPt, mouseButton: .left) else {
          emitReply(["ok": false, "error": "event_creation_failed"])
          return
        }
        moveEv.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.014)

        let beganY = Int32((totalWheelY * 0.12).rounded())
        guard postContinuousTrackpadWheel(
          wheelY: beganY,
          wheelX: 0,
          phase: 1,
          location: centerPt,
          targetPid: targetWindow.pid
        ) else {
          emitReply(["ok": false, "error": "event_creation_failed"])
          return
        }
        Thread.sleep(forTimeInterval: 0.012)

        let stepY = Int32((totalWheelY * 0.88 / 6.0).rounded())
        for _ in 0..<6 {
          guard postContinuousTrackpadWheel(
            wheelY: stepY,
            wheelX: 0,
            phase: 2,
            location: centerPt,
            targetPid: targetWindow.pid
          ) else {
            emitReply(["ok": false, "error": "event_creation_failed"])
            return
          }
          Thread.sleep(forTimeInterval: 0.012)
        }

        guard postContinuousTrackpadWheel(
          wheelY: 0,
          wheelX: 0,
          phase: 4,
          location: centerPt,
          targetPid: targetWindow.pid
        ) else {
          emitReply(["ok": false, "error": "event_creation_failed"])
          return
        }
      } else {
        // Safety clamp: for non-edge horizontal page swipes, steer Y into the icon-free gap (0.812)
        // between Row 6 labels (<= 0.775) and the UIPageControl dots (0.855)!
        let isEdgeBackSwipe = (fromX < 0.08 && rawDx > 0 && isHorizontalSwipe)
        if isHorizontalSwipe && !isEdgeBackSwipe && abs(fromY - toY) < 0.06 {
          let safeBandY = (fromY >= 0.79 && fromY <= 0.835) ? fromY : 0.812
          pStart = mapNormalizedPoint(window: targetWindow, nxRaw: fromXRaw, nyRaw: NSNumber(value: safeBandY), cropRaw: cmd["crop"])
          pEnd = mapNormalizedPoint(window: targetWindow, nxRaw: toXRaw, nyRaw: NSNumber(value: safeBandY), cropRaw: cmd["crop"])
        }

        guard let moveEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .mouseMoved, mouseCursorPosition: pStart, mouseButton: .left),
              let downEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .leftMouseDown, mouseCursorPosition: pStart, mouseButton: .left) else {
          emitReply(["ok": false, "error": "event_creation_failed"])
          return
        }
        downEv.setIntegerValueField(.mouseEventClickState, value: 1)
        moveEv.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.008)
        downEv.post(tap: .cghidEventTap)
        // Give ScreenContinuity 1 full 60Hz frame (18ms) to register touchesBegan at pStart before dragging!
        Thread.sleep(forTimeInterval: isHorizontalSwipe ? 0.018 : 0.022)

        let effectiveSteps = isHorizontalSwipe ? 9 : min(20, max(8, Int((durationMs / 18.0).rounded())))
        let stepSleepSec = isHorizontalSwipe ? 0.016 : ((durationMs / 1000.0) / Double(effectiveSteps))
        for step in 1...effectiveSteps {
          let t = Double(step) / Double(effectiveSteps)
          let eased = 1.0 - pow(1.0 - t, 2.2)
          let cur = CGPoint(
            x: pStart.x + (pEnd.x - pStart.x) * eased,
            y: pStart.y + (pEnd.y - pStart.y) * eased
          )
          if let dragEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .leftMouseDragged, mouseCursorPosition: cur, mouseButton: .left) {
            dragEv.post(tap: .cghidEventTap)
          }
          Thread.sleep(forTimeInterval: stepSleepSec)
        }
        if let upEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .leftMouseUp, mouseCursorPosition: pEnd, mouseButton: .left) {
          upEv.setIntegerValueField(.mouseEventClickState, value: 1)
          upEv.post(tap: .cghidEventTap)
        }
      }

      if let prevCursor = prevCursor {
        CGWarpMouseCursorPosition(prevCursor)
      }
      if singleWindowMode {
        Thread.sleep(forTimeInterval: isVerticalTrackpadScroll ? 0.035 : 0.045)
        if let hostPid = hostPid,
           let hostApp = NSRunningApplication(processIdentifier: hostPid),
           !hostApp.isTerminated {
          activateRunningApp(hostApp)
          lastActivatedAt = 0
        }
      }
      emitReply(["ok": true])

    case "text":
      guard let textValue = cmd["text"] as? String, !textValue.isEmpty else {
        emitReply(["ok": false, "error": "empty_text"])
        return
      }
      let mode = (cmd["mode"] as? String) ?? "paste"
      if background || mode == "unicode" {
        if background || singleWindowMode {
          let targetPid = targetWindow.pid
          let scalars = Array(textValue.unicodeScalars)
          var ok = true
          for (idx, scalar) in scalars.enumerated() {
            if let mapped = ansiHidKeyForAsciiScalar(scalar) {
              guard postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: mapped.keyCode, flags: mapped.flags) else {
                ok = false
                break
              }
            } else if scalar.value > 127 {
              guard postZeroFocusUnicodeToPid(pid: targetPid, utf16: Array(scalar.utf16)) else {
                ok = false
                break
              }
            }
            if idx + 1 < scalars.count {
              Thread.sleep(forTimeInterval: 0.024)
            }
          }
          emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
          return
        }

        let ok = withTemporaryContinuityActivation(targetWindow: &targetWindow, holdAfterSec: 0.06) {
          let scalars = Array(textValue.unicodeScalars)
          for (idx, scalar) in scalars.enumerated() {
            if let mapped = ansiHidKeyForAsciiScalar(scalar) {
              guard postActiveHidKeyStroke(keyCode: mapped.keyCode, flags: mapped.flags) else {
                return false
              }
            } else if scalar.value > 127 {
              var utf16 = Array(scalar.utf16)
              guard let keyDown = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: true),
                    let keyUp = CGEvent(keyboardEventSource: eventSource, virtualKey: 0, keyDown: false) else {
                return false
              }
              keyDown.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
              keyUp.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
              keyDown.post(tap: .cghidEventTap)
              keyUp.post(tap: .cghidEventTap)
            }
            if idx + 1 < scalars.count {
              Thread.sleep(forTimeInterval: 0.028)
            }
          }
          return true
        }
        emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
        return
      }

      if singleWindowMode {
        waitForPhysicalUserIdle()
      }

      let pasteboard = NSPasteboard.general
      if pasteRestoreGeneration == 0 {
        originalClipboardBeforeBurst = pasteboard.string(forType: .string)
      }
      pasteRestoreGeneration &+= 1
      if pasteRestoreGeneration == 0 {
        pasteRestoreGeneration = 1
      }
      let gen = pasteRestoreGeneration

      pasteboard.clearContents()
      guard pasteboard.setString(textValue, forType: .string) else {
        emitReply(["ok": false, "error": "pasteboard_write_failed"])
        return
      }
      let injectedChangeCount = pasteboard.changeCount
      let targetPid = targetWindow.pid
      let ok = withTemporaryContinuityActivation(targetWindow: &targetWindow, holdAfterSec: 0.18) {
        if pressContinuityMenuItem(pid: targetPid, cmdChar: "V", fallbackTitles: ["粘贴", "Paste"]) {
          return true
        }
        return postActiveHidKeyStroke(keyCode: 9, flags: .maskCommand)
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
        guard let self = self else { return }
        guard self.pasteRestoreGeneration == gen else { return }
        let pb = NSPasteboard.general
        let saved = self.originalClipboardBeforeBurst
        self.originalClipboardBeforeBurst = nil
        self.pasteRestoreGeneration = 0
        guard pb.changeCount == injectedChangeCount else { return }
        pb.clearContents()
        if let restore = saved {
          _ = pb.setString(restore, forType: .string)
        }
      }
      emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])

    case "action":
      let actionName = (cmd["action"] as? String) ?? ""
      if actionName == "clear" {
        if background || singleWindowMode {
          let targetPid = targetWindow.pid
          var ok = true
          for idx in 0..<18 {
            guard postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: 51, flags: []) else {
              ok = false
              break
            }
            if idx + 1 < 18 {
              Thread.sleep(forTimeInterval: 0.012)
            }
          }
          emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
          return
        }

        let ok = withTemporaryContinuityActivation(targetWindow: &targetWindow, holdAfterSec: 0.05) {
          for idx in 0..<18 {
            guard postActiveHidKeyStroke(keyCode: 51, flags: []) else {
              return false
            }
            if idx + 1 < 18 {
              Thread.sleep(forTimeInterval: 0.014)
            }
          }
          return true
        }
        emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
        return
      }

      if actionName == "back" {
        if singleWindowMode {
          waitForPhysicalUserIdle()
        }
        if wheelPanState != nil {
          releaseVirtualWheelPanImmediately(warpCursor: true, armHostReturn: false)
        }
        let prevCursor = singleWindowMode ? CGEvent(source: nil)?.location : nil
        let hostPid = singleWindowMode ? refreshLastHostPid(mirrorWindow: targetWindow) : nil

        if singleWindowMode {
          hostReturnCoordinator.disarm()
          targetWindow = positionMirrorWindowForSingleWindowAction(
            window: targetWindow,
            hostPid: hostPid,
            prevCursor: prevCursor
          )
          activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt, minInterval: 0.035)
        } else {
          activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt)
        }

        let pStart = mapNormalizedPoint(
          window: targetWindow,
          nxRaw: NSNumber(value: 0.03),
          nyRaw: NSNumber(value: 0.5),
          cropRaw: cmd["crop"]
        )
        let pEnd = mapNormalizedPoint(
          window: targetWindow,
          nxRaw: NSNumber(value: 0.65),
          nyRaw: NSNumber(value: 0.5),
          cropRaw: cmd["crop"]
        )
        guard let moveEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .mouseMoved, mouseCursorPosition: pStart, mouseButton: .left),
              let downEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .leftMouseDown, mouseCursorPosition: pStart, mouseButton: .left) else {
          emitReply(["ok": false, "error": "event_creation_failed"])
          return
        }
        downEv.setIntegerValueField(.mouseEventClickState, value: 1)
        moveEv.post(tap: .cghidEventTap)
        downEv.post(tap: .cghidEventTap)
        let steps = 8
        for step in 1...steps {
          Thread.sleep(forTimeInterval: 0.011)
          let ratio = Double(step) / Double(steps)
          let cur = CGPoint(
            x: pStart.x + (pEnd.x - pStart.x) * ratio,
            y: pStart.y + (pEnd.y - pStart.y) * ratio
          )
          if let dragEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .leftMouseDragged, mouseCursorPosition: cur, mouseButton: .left) {
            dragEv.post(tap: .cghidEventTap)
          }
        }
        Thread.sleep(forTimeInterval: 0.012)
        if let upEv = CGEvent(mouseEventSource: privateEventSource, mouseType: .leftMouseUp, mouseCursorPosition: pEnd, mouseButton: .left) {
          upEv.setIntegerValueField(.mouseEventClickState, value: 1)
          upEv.post(tap: .cghidEventTap)
        }

        if singleWindowMode {
          if let prevCursor = prevCursor {
            CGWarpMouseCursorPosition(prevCursor)
          }
          Thread.sleep(forTimeInterval: 0.04)
          if let hostPid = hostPid,
             let hostApp = NSRunningApplication(processIdentifier: hostPid),
             !hostApp.isTerminated {
            activateRunningApp(hostApp)
            lastActivatedAt = 0
          }
        }
        emitReply(["ok": true])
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
      let targetPid = targetWindow.pid
      if background || singleWindowMode {
        let ok: Bool
        if let axId = spec.toolbarAxId,
           pressContinuityToolbarButton(pid: targetPid, axIdentifier: axId) {
          ok = true
        } else if pressContinuityMenuItem(pid: targetPid, cmdChar: spec.cmdChar, fallbackTitles: spec.fallbackTitles) {
          ok = true
        } else {
          ok = postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: spec.keyCode, flags: .maskCommand)
        }
        emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
        return
      }

      let ok = withTemporaryContinuityActivation(targetWindow: &targetWindow, holdAfterSec: 0.065) {
        if pressContinuityMenuItem(pid: targetPid, cmdChar: spec.cmdChar, fallbackTitles: spec.fallbackTitles) {
          return true
        }
        return postActiveHidKeyStroke(keyCode: spec.keyCode, flags: .maskCommand)
      }
      emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])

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
          let targetPid = targetWindow.pid
          let forceActivate = (cmd["activate"] as? Bool) == true
          let ok: Bool
          if background || (singleWindowMode && !forceActivate) {
            ok = postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: mapped, flags: flags)
          } else if singleWindowMode && forceActivate {
            ok = withTemporaryContinuityActivation(targetWindow: &targetWindow, holdAfterSec: 0.045) {
              postActiveHidKeyStroke(keyCode: mapped, flags: flags)
            }
          } else {
            activateContinuityIfNeeded(pid: targetPid, lastActivatedAt: &lastActivatedAt)
            if lowerKey == "a" && flags.contains(.maskCommand),
               pressContinuityMenuItem(pid: targetPid, cmdChar: "A", fallbackTitles: ["全选", "Select All"]) {
              ok = true
            } else {
              ok = postActiveHidKeyStroke(keyCode: mapped, flags: flags)
            }
          }
          emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
          return
        }
      }

      let printable = text ?? (key.count == 1 ? key : nil)
      if let content = printable, !content.isEmpty {
        if background || singleWindowMode {
          let targetPid = targetWindow.pid
          let scalars = Array(content.unicodeScalars)
          var ok = true
          for (idx, scalar) in scalars.enumerated() {
            if let mapped = ansiHidKeyForAsciiScalar(scalar) {
              var strokeFlags = mapped.flags
              if flags.contains(.maskShift) {
                strokeFlags.insert(.maskShift)
              }
              if !postZeroFocusKeyStrokeToPid(pid: targetPid, keyCode: mapped.keyCode, flags: strokeFlags) {
                ok = false
                break
              }
            } else {
              let unicodeFlags: CGEventFlags = flags.contains(.maskShift) ? .maskShift : []
              if !postZeroFocusUnicodeToPid(pid: targetPid, utf16: Array(scalar.utf16), flags: unicodeFlags) {
                ok = false
                break
              }
            }
            if idx + 1 < scalars.count {
              Thread.sleep(forTimeInterval: 0.024)
            }
          }
          emitReply(ok ? ["ok": true] : ["ok": false, "error": "event_creation_failed"])
        } else {
          activateContinuityIfNeeded(pid: targetWindow.pid, lastActivatedAt: &lastActivatedAt)
          var utf16 = Array(content.utf16)
          guard let keyDown = CGEvent(keyboardEventSource: self.eventSource, virtualKey: 0, keyDown: true),
                let keyUp = CGEvent(keyboardEventSource: self.eventSource, virtualKey: 0, keyDown: false) else {
            emitReply(["ok": false, "error": "event_creation_failed"])
            return
          }
          if flags.contains(.maskShift) {
            keyDown.flags = .maskShift
            keyUp.flags = .maskShift
          }
          keyDown.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
          keyUp.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
          keyDown.post(tap: .cghidEventTap)
          Thread.sleep(forTimeInterval: 0.012)
          keyUp.post(tap: .cghidEventTap)
          emitReply(["ok": true])
        }
      } else {
        emitReply(["ok": true, "ignored": true])
      }

    default:
      emitReply(["ok": false, "error": "unknown_command_type"])
    }
  }
}

private func runControlDaemon(args: [String]) {
  setbuf(stdout, nil)
  let singleWindow = args.contains("--single-window")
  let context = ControlDaemonContext(singleWindowMode: singleWindow)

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
//   [0]      type: UInt8   (1 = JSON meta, 2 = video/image frame, 3 = JSON status/error)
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

  func emitImmediateLosslessPng() {
    pngQueue.async { [weak self] in
      guard let self = self else { return }
      self.stateLock.lock()
      if self.stopped {
        self.stateLock.unlock()
        return
      }
      guard let pixelBuffer = self.lastImageBuffer else {
        self.stateLock.unlock()
        return
      }
      self.stateLock.unlock()

      guard let pngData = encodePixelBufferToLosslessPng(pixelBuffer), !pngData.isEmpty else {
        return
      }

      self.stateLock.lock()
      if self.stopped {
        self.stateLock.unlock()
        return
      }
      let nowUptime = ProcessInfo.processInfo.systemUptime
      let rawMs = Int64(max(0.0, (nowUptime - self.startUptime) * 1000.0).rounded())
      let ptsMs = max(rawMs, self.lastPtsMs + 1)
      self.lastPtsMs = ptsMs
      self.lastSharpenedCount = self.encodedCount
      self.stateLock.unlock()

      let clampedPts = UInt32(truncatingIfNeeded: max(0, ptsMs))
      self.writer.writePacket(
        type: 2,
        flags: streamFlagLosslessPng,
        ptsMs: clampedPts,
        payload: pngData
      )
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

  // Watch stdin for on-demand "SNAP" PNG requests and EOF (so closing parent terminates helper immediately).
  DispatchQueue.global(qos: .utility).async {
    while true {
      let data = FileHandle.standardInput.availableData
      if data.isEmpty {
        streamer.stopAndExit(code: 0)
        break
      }
      if let text = String(data: data, encoding: .utf8),
         text.uppercased().contains("SNAP") {
        streamer.emitImmediateLosslessPng()
      }
    }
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

private func captureLiveMirrorCgImage(maxDim: Int) -> Result<CGImage, HelperCaptureError> {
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
  switch captureLiveMirrorCgImage(maxDim: maxDim) {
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
    switch captureLiveMirrorCgImage(maxDim: maxDim) {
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
  runShowNativeCommand()
case "request-permission":
  let pane = arguments.count > 1 ? arguments[1] : ""
  runRequestPermissionCommand(pane: pane)
case "control-daemon":
  runControlDaemon(args: Array(arguments.dropFirst()))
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
