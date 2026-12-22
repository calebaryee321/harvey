// Harvey's app-control helper: reads and acts on allowlisted Mac apps through the Accessibility API.
// One request per process, as a JSON argument; one JSON reply on stdout:
//   {"command":"snapshot","app":"Music","includeText":false}
//     → {"app":"Music","window":"Music","elements":[{"path":[0,2],"role":"AXButton","label":"Play","enabled":true}],"text":…}
//   {"command":"press","app":…,"window":…,"path":[0,2],"role":"AXButton","label":"Play"}        → {"done":true}
//   {"command":"type", …same target…, "text":"psalms","submit":false}                          → {"done":true}
//   {"command":"key","app":"JW Library","key":"space"|"escape"}                                → {"done":true}
//   Any failure: {"error":"message for the model"} and exit status 1.
// Elements are child-index paths from the app's focused window. Before acting, the path is walked again and
// the window title, role and label must still match, otherwise the reply asks for a new snapshot.
// It only uses AXPress, AXOpen on sidebar rows, AXSelected, AXValue, and Return, Space or Escape sent to the app's
// process: never screen coordinates or the mouse.
import AppKit
import ApplicationServices

let allowed = ["JW Library": "org.jw.jwlibrary", "Music": "com.apple.Music", "Finder": "com.apple.finder"]
let maxElements = 100
let maxNodes = 4000
let maxDepth = 40
let textLimit = 3000
let labelLimit = 80
let windowWait: TimeInterval = 10
let textRoles: Set = ["AXTextField", "AXTextArea", "AXComboBox", "AXSecureTextField"]
let stale = "The app changed since the last app_snapshot. Call app_snapshot again and use the new refs."

func reply(_ fields: [String: Any], status: Int32 = 0) -> Never {
  let data = try! JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
  FileHandle.standardOutput.write(data + Data("\n".utf8))
  exit(status)
}

func fail(_ message: String) -> Never { reply(["error": message], status: 1) }

// MARK: Accessibility reads

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func string(_ element: AXUIElement, _ name: String) -> String? {
  let text: String?
  switch attribute(element, name) {
  case let value as String: text = value
  case let value as NSNumber: text = value.stringValue
  default: text = nil
  }
  let trimmed = text?.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  return trimmed?.isEmpty == false ? trimmed : nil
}

func child(_ element: AXUIElement, _ name: String) -> AXUIElement? {
  guard let value = attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
  return (value as! AXUIElement)
}

func list(_ element: AXUIElement, _ name: String) -> [AXUIElement] {
  attribute(element, name) as? [AXUIElement] ?? []
}

func actions(_ element: AXUIElement) -> [String] {
  var names: CFArray?
  guard AXUIElementCopyActionNames(element, &names) == .success else { return [] }
  return names as? [String] ?? []
}

func settable(_ element: AXUIElement, _ name: String) -> Bool {
  var result = DarwinBoolean(false)
  return AXUIElementIsAttributeSettable(element, name as CFString, &result) == .success && result.boolValue
}

func clip(_ text: String, _ limit: Int = labelLimit) -> String {
  text.count > limit ? String(text.prefix(limit - 1)) + "…" : text
}

/// Secure text fields report AXTextField with a subrole; Harvey treats them as their own role.
func role(_ element: AXUIElement) -> String {
  string(element, kAXSubroleAttribute) == "AXSecureTextField" ? "AXSecureTextField" : string(element, kAXRoleAttribute) ?? "AXUnknown"
}

/// Tables list every row, even thousands scrolled out of view; only the visible ones matter.
func children(_ element: AXUIElement, role: String) -> [AXUIElement] {
  if role == "AXTable" || role == "AXOutline" {
    let rows = list(element, kAXVisibleRowsAttribute)
    if !rows.isEmpty { return rows }
  }
  return list(element, kAXChildrenAttribute)
}

/// Static text, and text fields that can't be edited (Music's song cells, Finder's file names), read as text.
func readOnlyText(_ element: AXUIElement, role: String) -> String? {
  guard role == "AXStaticText" || (role == "AXTextField" && !settable(element, kAXValueAttribute)) else { return nil }
  return string(element, kAXValueAttribute) ?? string(element, kAXDescriptionAttribute)
}

func descendantText(_ element: AXUIElement, depth: Int, into parts: inout [String]) {
  guard depth < 4, parts.count < 3 else { return }
  for kid in children(element, role: role(element)) {
    guard attribute(kid, "AXHidden") as? Bool != true else { continue }
    let kind = role(kid)
    if let text = readOnlyText(kid, role: kind) {
      parts.append(text)
      if parts.count == 3 { return }
    } else if !textRoles.contains(kind) {
      descendantText(kid, depth: depth + 1, into: &parts)
    }
  }
}

/// What the model sees and what is re-checked before acting. Never the value, which typing changes.
func label(_ element: AXUIElement, role: String) -> String {
  if let title = string(element, kAXTitleAttribute) { return clip(title) }
  if textRoles.contains(role) {
    return clip(string(element, kAXPlaceholderValueAttribute) ?? string(element, kAXDescriptionAttribute) ?? "")
  }
  if let description = string(element, kAXDescriptionAttribute) { return clip(description) }
  var parts: [String] = []
  descendantText(element, depth: 0, into: &parts)
  if !parts.isEmpty { return clip(parts.joined(separator: ", ")) }
  if let text = string(element, kAXHelpAttribute) ?? string(element, kAXIdentifierAttribute) { return clip(text) }
  // Window buttons have no title, only a subrole; their role description reads "close button" and so on.
  return string(element, kAXSubroleAttribute) == nil ? "" : clip(string(element, kAXRoleDescriptionAttribute) ?? "")
}

func enabled(_ element: AXUIElement) -> Bool {
  (attribute(element, kAXEnabledAttribute) as? Bool) ?? true
}

/// Finder's sidebar rows go to their location with AXOpen on the row's cell. Only sidebar rows are opened, never
/// files in a window, so a press can't launch an app or run a script.
func sidebarCell(_ row: AXUIElement) -> AXUIElement? {
  guard let outline = child(row, kAXParentAttribute), role(outline) == "AXOutline",
        string(outline, kAXDescriptionAttribute)?.lowercased() == "sidebar"
  else { return nil }
  return list(row, kAXChildrenAttribute).first { actions($0).contains("AXOpen") }
}

/// Rows without AXPress are selected instead; in Music's sidebar that navigates. Static text stays text even when
/// it accepts AXPress (Music's cloud status column, screen titles).
func pressable(_ element: AXUIElement, role: String) -> Bool {
  guard role != "AXStaticText" else { return false }
  return actions(element).contains(kAXPressAction)
    || (role == "AXRow" && (sidebarCell(element) != nil || settable(element, kAXSelectedAttribute)))
}

func typeable(_ element: AXUIElement, role: String) -> Bool {
  role == "AXSecureTextField" || (textRoles.contains(role) && settable(element, kAXValueAttribute))
}

// MARK: Apps and windows

func bundle(_ request: [String: Any]) -> (name: String, id: String) {
  guard let name = request["app"] as? String, let id = allowed[name] else {
    fail("Harvey may only control " + allowed.keys.sorted().joined(separator: ", ") + ".")
  }
  return (name, id)
}

func trusted() -> Bool {
  AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
}

/// iPhone and iPad apps report their menu bar as the focused window when no window is on the current Space.
func frontWindow(_ app: AXUIElement) -> AXUIElement? {
  [child(app, kAXFocusedWindowAttribute), child(app, kAXMainWindowAttribute), list(app, kAXWindowsAttribute).first]
    .compactMap { $0 }
    .first { role($0) == "AXWindow" }
}

/// Launches or activates the app (like `open -a`, which also makes Finder open a window) and waits for a window.
func bringToFront(_ app: (name: String, id: String)) async -> (pid: pid_t, window: AXUIElement) {
  guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: app.id) else {
    fail(app.name + " is not installed on this Mac.")
  }
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.activates = true
  let running: NSRunningApplication
  do {
    running = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
  } catch {
    fail("Could not open " + app.name + ": " + error.localizedDescription)
  }
  let element = AXUIElementCreateApplication(running.processIdentifier)
  let deadline = Date().addingTimeInterval(windowWait)
  while Date() < deadline {
    if running.isActive, let window = frontWindow(element) { return (running.processIdentifier, window) }
    try? await Task.sleep(for: .milliseconds(200))
  }
  if let window = frontWindow(element) { return (running.processIdentifier, window) }
  fail(app.name + " has no open window. Try app_snapshot again in a moment.")
}

// MARK: Commands

func defaultButton(_ window: AXUIElement) -> String {
  guard let button = child(window, kAXDefaultButtonAttribute) else { return "" }
  return label(button, role: role(button))
}

/// Controls, and only on request, visible read-only text of a window in tree order.
func read(_ window: AXUIElement, includeText: Bool) -> (elements: [[String: Any]], text: String) {
  var elements: [[String: Any]] = []
  var text: [String] = []
  var textLength = 0
  var visited = 0

  func walk(_ element: AXUIElement, _ path: [Int]) {
    visited += 1
    guard visited <= maxNodes, attribute(element, "AXHidden") as? Bool != true else { return }
    let kind = role(element)
    if elements.count < maxElements, typeable(element, role: kind) || pressable(element, role: kind) {
      elements.append(["path": path, "role": kind, "label": label(element, role: kind), "enabled": enabled(element)])
    }
    if includeText, textLength < textLimit, let value = readOnlyText(element, role: kind) {
      text.append(value)
      textLength += value.count + 1
    }
    guard path.count < maxDepth, !textRoles.contains(kind) else { return }
    for (index, kid) in children(element, role: kind).enumerated() { walk(kid, path + [index]) }
  }

  walk(window, [])
  return (elements, clip(text.joined(separator: " "), textLimit))
}

func snapshot(_ app: (name: String, id: String), includeText: Bool) async -> Never {
  let launching = NSRunningApplication.runningApplications(withBundleIdentifier: app.id).isEmpty
  let (_, window) = await bringToFront(app)
  var contents = read(window, includeText: includeText)
  // After a launch, JW Library shows its window seconds before its content; until then only the window's own
  // buttons (direct children) are there.
  let deadline = Date().addingTimeInterval(windowWait)
  while launching, Date() < deadline, contents.elements.allSatisfy({ ($0["path"] as? [Int])?.count == 1 }) {
    try? await Task.sleep(for: .milliseconds(500))
    contents = read(window, includeText: includeText)
  }
  reply([
    "app": app.name,
    "window": string(window, kAXTitleAttribute) ?? "",
    "defaultButton": defaultButton(window),
    "elements": contents.elements,
    "text": contents.text
  ])
}

/// Walks the snapshot path again; the window title, role and label must still match.
func resolve(_ request: [String: Any], _ app: (name: String, id: String)) -> (pid: pid_t, element: AXUIElement, role: String) {
  guard
    let window = request["window"] as? String,
    let path = request["path"] as? [Int],
    let expectedRole = request["role"] as? String,
    let expectedLabel = request["label"] as? String
  else { fail("The request is missing window, path, role or label.") }
  guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: app.id).first else {
    fail(app.name + " is not open. Call app_snapshot again.")
  }
  guard let front = frontWindow(AXUIElementCreateApplication(running.processIdentifier)),
        (string(front, kAXTitleAttribute) ?? "") == window,
        defaultButton(front) == request["defaultButton"] as? String
  else { fail(stale) }
  var element = front
  for index in path {
    let kids = children(element, role: role(element))
    guard kids.indices.contains(index) else { fail(stale) }
    element = kids[index]
  }
  let kind = role(element)
  guard kind == expectedRole, label(element, role: kind) == expectedLabel else { fail(stale) }
  return (running.processIdentifier, element, kind)
}

func press(_ request: [String: Any], _ app: (name: String, id: String)) -> Never {
  let (_, element, kind) = resolve(request, app)
  guard enabled(element) else { fail("That control is disabled right now.") }
  if actions(element).contains(kAXPressAction) {
    let result = AXUIElementPerformAction(element, kAXPressAction as CFString)
    guard result == .success else { fail("Pressing failed (accessibility error \(result.rawValue)). Call app_snapshot again.") }
  } else if kind == "AXRow", let cell = sidebarCell(element) {
    // Finder goes to the location but reports attributeUnsupported.
    let result = AXUIElementPerformAction(cell, "AXOpen" as CFString)
    guard result == .success || result == .attributeUnsupported else {
      fail("Opening that sidebar item failed (accessibility error \(result.rawValue)).")
    }
  } else if kind == "AXRow", settable(element, kAXSelectedAttribute) {
    let result = AXUIElementSetAttributeValue(element, kAXSelectedAttribute as CFString, kCFBooleanTrue)
    guard result == .success else { fail("Selecting the row failed (accessibility error \(result.rawValue)).") }
  } else {
    fail("That element can't be pressed.")
  }
  reply(["done": true])
}

func type(_ request: [String: Any], _ app: (name: String, id: String)) -> Never {
  guard let text = request["text"] as? String else { fail("The request is missing text.") }
  let (pid, element, kind) = resolve(request, app)
  guard kind != "AXSecureTextField" else { fail("Refusing to type into a password field.") }
  guard typeable(element, role: kind) else { fail("That element is not a text field Harvey can type into.") }
  guard enabled(element) else { fail("That field is disabled right now.") }
  _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
  let result = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString)
  guard result == .success else { fail("Typing failed (accessibility error \(result.rawValue)).") }
  if request["submit"] as? Bool == true {
    let current = resolve(request, app)
    guard current.pid == pid, CFEqual(current.element, element) else { fail(stale) }
    if actions(element).contains(kAXConfirmAction) {
      let confirmed = AXUIElementPerformAction(element, kAXConfirmAction as CFString)
      guard confirmed == .success else { fail("Typed, but pressing Enter failed (accessibility error \(confirmed.rawValue)).") }
    } else {
      // Return goes to whatever has focus, which could be a dialog's default button.
      guard (attribute(element, kAXFocusedAttribute) as? Bool) == true else {
        fail("Typed, but the field doesn't have focus, so Harvey didn't press Enter.")
      }
      let returnKey: CGKeyCode = 36
      for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: returnKey, keyDown: down)?.postToPid(pid) }
    }
  }
  reply(["done": true])
}

/// Space plays or pauses a video or song; Escape closes a player or cancels. JW Library's video player shows no
/// accessible controls, so these keys are the only way to pause it. Space would also press a focused button or type
/// into a field, which must go through press (and the confirmation gate) or type instead.
func key(_ request: [String: Any], _ app: (name: String, id: String)) -> Never {
  let codes: [String: CGKeyCode] = ["space": 49, "escape": 53]
  guard let name = request["key"] as? String, let code = codes[name] else { fail("Harvey can only send space or escape.") }
  guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: app.id).first else {
    fail(app.name + " is not open. Call app_snapshot first.")
  }
  let pid = running.processIdentifier
  if name == "space", let focused = child(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute) {
    let kind = role(focused)
    if pressable(focused, role: kind) || typeable(focused, role: kind) {
      fail("Space would press or type into the focused control. Use app_press or app_type with its ref instead.")
    }
  }
  for down in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)?.postToPid(pid) }
  reply(["done": true])
}

guard
  CommandLine.arguments.count == 2,
  let request = (try? JSONSerialization.jsonObject(with: Data(CommandLine.arguments[1].utf8))) as? [String: Any]
else { fail("Usage: harvey-apps '{\"command\":\"snapshot\",\"app\":\"Music\"}'") }
let app = bundle(request)
guard trusted() else {
  fail("Harvey can't control apps yet: turn on Harvey (Electron when started with npm start) in System Settings › Privacy & Security › Accessibility, then try again.")
}
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 3)
switch request["command"] as? String {
case "snapshot": await snapshot(app, includeText: request["includeText"] as? Bool == true)
case "press": press(request, app)
case "type": type(request, app)
case "key": key(request, app)
default: fail("Unknown command. Use snapshot, press, type or key.")
}
