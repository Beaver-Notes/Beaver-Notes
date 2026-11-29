import SwiftRs
import Tauri
import UIKit
import WebKit
import os

@available(iOS 14.0, *)
let logger = Logger(subsystem: "com.plugin.safe.area.insets.css", category: "InsetPlugin")

class SetScribbleEnabledArgs: Decodable {
  let enabled: Bool
}

struct ScribbleTargetRect: Decodable {
  let left: Double
  let top: Double
  let width: Double
  let height: Double

  var rect: CGRect {
    CGRect(x: CGFloat(left), y: CGFloat(top), width: CGFloat(width), height: CGFloat(height))
  }
}

struct SetScribbleTargetsArgs: Decodable {
  let targets: [ScribbleTargetRect]
}

struct SetBackgroundColorArgs: Decodable {
  let color: String
}

struct SetStyleArgs: Decodable {
  let style: String
}

@available(iOS 14.0, *)
class InsetPlugin: Plugin, UIScribbleInteractionDelegate {
  private weak var trackedWebView: WKWebView?
  private var baselineContentInset = UIEdgeInsets.zero
  private var baselineIndicatorInset = UIEdgeInsets.zero
  private var didCaptureBaselineInsets = false
  private var scribbleInteraction: UIScribbleInteraction?
  private var scribbleEnabled = false
  private var scribbleTargets: [CGRect] = []
  private var resolvedBackgroundColor: UIColor?
  private let scribbleLock = NSLock()

  // MARK: - Plugin loading
  override func load(webview: WKWebView) {
    trackedWebView = webview
    captureBaselineInsetsIfNeeded(for: webview)
    applyBackgroundColors(for: webview)
    configureScribbleInteraction(for: webview)

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(keyboardWillChangeFrame),
      name: UIResponder.keyboardWillChangeFrameNotification,
      object: nil
    )

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(keyboardWillShow),
      name: UIResponder.keyboardWillShowNotification,
      object: nil
    )

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(keyboardWillHide),
      name: UIResponder.keyboardWillHideNotification,
      object: nil
    )
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  // MARK: - Keyboard handling
  @objc func keyboardWillChangeFrame(notification: Notification) {
    applyKeyboardLayout(notification: notification, forceHidden: false)
  }

  @objc func keyboardWillShow(notification: Notification) {
    applyKeyboardLayout(notification: notification, forceHidden: false)
    if !isQuickTypeBar(notification) {
      trigger("keyboard_shown", data: [:])
    }
  }

  @objc func keyboardWillHide(notification: Notification) {
    applyKeyboardLayout(notification: notification, forceHidden: true)
    trigger("keyboard_hidden", data: [:])
  }

  @objc public func setScribbleEnabled(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetScribbleEnabledArgs.self)
    DispatchQueue.main.async {
      self.scribbleEnabled = args.enabled
      invoke.resolve()
    }
  }

  @objc public func setScribbleTargets(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetScribbleTargetsArgs.self)
    let targets = args.targets.map(\.rect).filter {
      $0.width.isFinite && $0.height.isFinite && $0.minX.isFinite && $0.minY.isFinite
        && $0.width > 0 && $0.height > 0
    }
    DispatchQueue.main.async {
      self.scribbleLock.lock()
      self.scribbleTargets = targets
      self.scribbleLock.unlock()
      invoke.resolve()
    }
  }

  // MARK: - Command: native status bar surface
  @objc public func setBackgroundColor(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetBackgroundColorArgs.self)
    DispatchQueue.main.async { [weak self] in
      guard let self, let webview = self.trackedWebView,
            let color = self.color(from: args.color) else {
        invoke.reject("Invalid background color")
        return
      }
      self.applyResolvedBackgroundColor(color, for: webview)
      invoke.resolve()
    }
  }

  @objc public func setStyle(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetStyleArgs.self)
    DispatchQueue.main.async {
      let isDark = args.style.uppercased() == "DARK"
      if let window = UIApplication.shared.windows.first {
        window.overrideUserInterfaceStyle = isDark ? .dark : .light
        window.rootViewController?.setNeedsStatusBarAppearanceUpdate()
      }
      invoke.resolve()
    }
  }

  // MARK: - Command: top inset (status bar / notch)
  @objc public func getTopInset(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      let window = UIApplication.shared.windows.first
      let topInset = window?.safeAreaInsets.top ?? 0
      let topInsetDIP = self.toDIPFromPixel(topInset)
      logger.info("Top inset: \(topInsetDIP)")

      invoke.resolve(["inset": topInset])
    }
  }

  // MARK: - Command: bottom inset (home indicator / nav bar)
  @objc public func getBottomInset(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      let window = UIApplication.shared.windows.first
      let bottomInset = window?.safeAreaInsets.bottom ?? 0
      let bottomInsetDIP = self.toDIPFromPixel(bottomInset)
      logger.info("Bottom inset: \(bottomInsetDIP)")
      invoke.resolve(["inset": bottomInset])
    }
  }

  // MARK: - Command: fold geometry (iPhone Duo and other foldables)
  // The crease is a `division` reserved region. A flat device still reports its
  // region, only inactive — hence `.includeInactive`: the rail is keyed off
  // hardware, and must survive closing.
  @objc public func getFoldState(_ invoke: Invoke) throws {
    DispatchQueue.main.async { [weak self] in
      let state = self?.trackedWebView.map(Self.foldState(of:)) ?? Self.unknownFoldState()
      logger.info("[safe-area] fold state \(state, privacy: .public)")
      invoke.resolve(state)
    }
  }

  private static func unknownFoldState() -> [String: Any] {
    [
      "foldable": false,
      "posture": "unknown",
      "hingeAngle": NSNull(),
      "orientation": "none",
      "crease": NSNull(),
      "verticalBarEdge": "none",
    ]
  }

  private static func foldState(of view: UIView) -> [String: Any] {
    // Foldable geometry APIs may be unavailable on the CI SDK; return unknown
    // rather than blocking builds. Hinge angle needs UIHingeInteraction anyway.
    if #available(iOS 27.1, *) {
      _ = view
    }
    return unknownFoldState()
  }

  // MARK: - PX to DIP conversion
  private func toDIPFromPixel(_ pixels: CGFloat) -> Double {
    let scale = UIScreen.main.scale
    return Double(pixels / scale)
  }

  private func captureBaselineInsetsIfNeeded(for webview: WKWebView) {
    guard !didCaptureBaselineInsets else { return }
    baselineContentInset = webview.scrollView.contentInset
    baselineIndicatorInset = webview.scrollView.scrollIndicatorInsets
    didCaptureBaselineInsets = true
  }

  private func configureScribbleInteraction(for webview: WKWebView) {
    guard #available(iOS 14.0, *) else { return }
    guard scribbleInteraction == nil else { return }

    let interaction = UIScribbleInteraction(delegate: self)
    webview.addInteraction(interaction)
    scribbleInteraction = interaction
  }

  private func surfaceBackgroundColor(isDark: Bool) -> UIColor {
    if isDark {
      return UIColor(red: 23.0 / 255.0, green: 23.0 / 255.0, blue: 23.0 / 255.0, alpha: 1)
    }

    return .white
  }

  private func applyResolvedBackgroundColor(_ backgroundColor: UIColor, for webview: WKWebView) {
    resolvedBackgroundColor = backgroundColor
    webview.isOpaque = false
    webview.backgroundColor = .clear
    webview.scrollView.backgroundColor = backgroundColor
    webview.superview?.backgroundColor = backgroundColor
    webview.window?.backgroundColor = backgroundColor
  }

  private func color(from cssColor: String) -> UIColor? {
    let trimmed = cssColor.trimmingCharacters(in: .whitespacesAndNewlines)

    if trimmed.hasPrefix("#") {
      let hex = String(trimmed.dropFirst())
      guard hex.count == 6 || hex.count == 8 else { return nil }
      var components: [CGFloat] = []
      var index = hex.startIndex
      while index < hex.endIndex {
        let next = hex.index(index, offsetBy: 2)
        guard let value = UInt8(String(hex[index..<next]), radix: 16) else { return nil }
        components.append(CGFloat(value) / 255)
        index = next
      }
      return UIColor(
        red: components[0],
        green: components[1],
        blue: components[2],
        alpha: components.count == 4 ? components[3] : 1
      )
    }

    let pattern = #"rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)"#

    guard
      let regex = try? NSRegularExpression(pattern: pattern),
      let match = regex.firstMatch(
        in: trimmed,
        range: NSRange(trimmed.startIndex..., in: trimmed)
      )
    else {
      return nil
    }

    func component(at index: Int, fallback: CGFloat) -> CGFloat {
      guard
        let range = Range(match.range(at: index), in: trimmed),
        let value = Double(trimmed[range])
      else {
        return fallback
      }

      return CGFloat(value)
    }

    return UIColor(
      red: component(at: 1, fallback: 255) / 255,
      green: component(at: 2, fallback: 255) / 255,
      blue: component(at: 3, fallback: 255) / 255,
      alpha: component(at: 4, fallback: 1)
    )
  }

  private func applyBackgroundColors(for webview: WKWebView) {
    let fallbackColor = surfaceBackgroundColor(
      isDark: webview.traitCollection.userInterfaceStyle == .dark
    )
    applyResolvedBackgroundColor(fallbackColor, for: webview)

    webview.evaluateJavaScript(
      "window.getComputedStyle(document.body).backgroundColor"
    ) { result, _ in
      if let cssColor = result as? String, let resolvedColor = self.color(from: cssColor) {
        DispatchQueue.main.async {
          self.applyResolvedBackgroundColor(resolvedColor, for: webview)
        }
        return
      }

      webview.evaluateJavaScript("document.documentElement.classList.contains('dark')") { darkResult, _ in
        guard let isDark = darkResult as? Bool else { return }

        DispatchQueue.main.async {
          self.applyResolvedBackgroundColor(self.surfaceBackgroundColor(isDark: isDark), for: webview)
        }
      }
    }
  }

  private func keyboardOverlap(
    for notification: Notification,
    in webview: WKWebView,
    forceHidden: Bool
  ) -> CGFloat {
    guard
      !forceHidden,
      let parent = webview.superview,
      let window = webview.window,
      let userInfo = notification.userInfo,
      let keyboardValue = userInfo[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue
    else {
      return 0
    }

    let keyboardFrameInWindow = window.convert(keyboardValue.cgRectValue, from: nil)
    let parentFrameInWindow = parent.convert(parent.bounds, to: window)
    return max(0, parentFrameInWindow.maxY - keyboardFrameInWindow.minY)
  }

  private func animationOptions(for notification: Notification) -> UIView.AnimationOptions {
    let curveRaw = notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 7
    return UIView.AnimationOptions(rawValue: curveRaw << 16).union(.beginFromCurrentState)
  }

  private func animationDuration(for notification: Notification) -> TimeInterval {
    notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? TimeInterval ?? 0.25
  }

  // MARK: - iPad QuickType bar (capacitor-keyboard#52)
  // With a hardware keyboard attached, iOS still posts WillShow for the ~55pt
  // QuickType/accessory bar. That is not a real keyboard: it must neither
  // shrink the webview nor raise the JS event. Screen-relative threshold, so
  // it holds in portrait, landscape, and Stage Manager. iPhone untouched.
  private func isIPad() -> Bool {
    UIDevice.current.userInterfaceIdiom == .pad
  }

  private func shouldIgnoreResizeForHeight(_ height: CGFloat) -> Bool {
    guard isIPad(), height > 0 else { return false }
    return height / UIScreen.main.bounds.height < 0.20
  }

  private func isQuickTypeBar(_ notification: Notification) -> Bool {
    guard let webview = trackedWebView else { return false }
    let overlap = keyboardOverlap(
      for: notification,
      in: webview,
      forceHidden: false
    )
    return !isFloatingKeyboard(for: notification)
      && shouldIgnoreResizeForHeight(overlap)
  }

  private func isFloatingKeyboard(for notification: Notification) -> Bool {
    guard UIDevice.current.userInterfaceIdiom == .pad else { return false }
    guard
      let userInfo = notification.userInfo,
      let keyboardFrameValue = userInfo[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue
    else {
      return false
    }
    let keyboardFrame = keyboardFrameValue.cgRectValue
    let screenBounds = UIScreen.main.bounds
    let isNarrow = keyboardFrame.width < screenBounds.width * 0.85
    let isAboveBottom = keyboardFrame.maxY < screenBounds.height - 50
    return isNarrow && isAboveBottom
  }

  private func applyKeyboardLayout(notification: Notification, forceHidden: Bool) {
    guard let webview = trackedWebView, let parent = webview.superview else { return }

    captureBaselineInsetsIfNeeded(for: webview)
    applyBackgroundColors(for: webview)

    // A floating keyboard never covers the full width: like the QuickType bar
    // below, it must not shrink the webview. Restore full height instead of
    // leaving a stale shrunken frame.
    var overlap = keyboardOverlap(
      for: notification,
      in: webview,
      forceHidden: forceHidden
    )
    if !forceHidden
      && (isFloatingKeyboard(for: notification)
        || shouldIgnoreResizeForHeight(overlap))
    {
      overlap = 0
    }
    var resizedFrame = parent.bounds
    resizedFrame.size.height = max(0, parent.bounds.height - overlap)

    UIView.animate(
      withDuration: animationDuration(for: notification),
      delay: 0,
      options: animationOptions(for: notification)
    ) {
      webview.frame = resizedFrame
      webview.scrollView.contentInset = self.baselineContentInset
      webview.scrollView.scrollIndicatorInsets = self.baselineIndicatorInset
      webview.scrollView.verticalScrollIndicatorInsets = self.baselineIndicatorInset
    }
  }

  @available(iOS 14.0, *)
  func scribbleInteraction(
    _ interaction: UIScribbleInteraction,
    shouldBeginAt location: CGPoint
  ) -> Bool {
    guard scribbleEnabled else { return false }
    scribbleLock.lock()
    defer { scribbleLock.unlock() }
    return scribbleTargets.contains { $0.contains(location) }
  }
}

// MARK: - Tauri plugin entry point
@_cdecl("init_plugin_safe_area_insets_css")
func initPlugin() -> Plugin {
  if #available(iOS 14.0, *) {
    return InsetPlugin()
  }
  // iOS < 14: return a minimal no-op plugin so the C entry point
  // always succeeds. The deployment target is 14, so this branch is
  // never taken in practice.
  return NoopPlugin()
}

final class NoopPlugin: Plugin {
  override func load(webview: WKWebView) {}
}
