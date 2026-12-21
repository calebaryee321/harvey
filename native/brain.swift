// Harvey's on-device brain: Apple's Foundation Models language model (macOS 26+) behind JSON lines.
// Harvey runs the tools; this process only decides and relays.
//   stdin:  {"type":"ask","id":1,"text":…}  {"type":"tool_result","call":"1-1","text":…}
//           {"type":"note","text":…,"reply":…}  {"type":"reset"}  {"type":"prewarm"}
//   stdout: {"type":"ready","available":true}  {"type":"ready","available":false,"message":…} (then exits)
//           {"type":"tool","id":1,"call":"1-1","name":…,"args":{…}}  {"type":"reply","id":1,"text":…}
//           {"type":"handoff","id":1}  {"type":"error","id":1,"kind":"timeout"|"context"|"failed","message":…}
import Foundation
import FoundationModels

let requestTimeout: Duration = .seconds(8)
let historyTurns = 6
let options = GenerationOptions(maximumResponseTokens: 200)
let instructions = [
  "You are Harvey, a personal macOS assistant running on this Mac.",
  "You can open apps with open_app, set or mute the volume with set_volume, and open one web page the user names with browser_open.",
  "Call hand_off for everything else: web searches, looking things up such as weather, news, prices or facts, reading, clicking or typing on web pages, tasks with several steps, and anything you are unsure about. Harvey's full agent then takes over.",
  "If the request also asks to write or send something, such as an email or a message, call hand_off right away without calling another tool first.",
  "If the request asks to do something inside an app, such as playing, pausing, finding or searching for something in it, call hand_off right away without calling another tool first.",
  "browser_open needs one full https:// URL.",
  "For relative volume changes, move 10 to 20 points up or down from the level the user gives or the last level set in this chat. If you don't know the current level, ask for it.",
  "Only report what the tools returned; never invent facts or page content.",
  "You cannot run shell commands, read the screen, or type passwords or card details.",
  "Reply in one or two short plain sentences that sound natural when spoken. No emoji, no markdown, no lists."
].joined(separator: " ")

let output = NSLock()

func emit(_ fields: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
  output.withLock { FileHandle.standardOutput.write(data + Data("\n".utf8)) }
}

/// One request's tool calls. Calls arriving after the request ended are refused, so a late call can't act.
final class Turn: @unchecked Sendable {
  private let lock = NSLock()
  private var id: Int?
  private var calls = 0
  private var waiting: [String: CheckedContinuation<String, Never>] = [:]

  func start(_ request: Int) { lock.withLock { id = request } }

  func finish() {
    let pending = lock.withLock {
      id = nil
      defer { waiting = [:] }
      return Array(waiting.values)
    }
    for continuation in pending { continuation.resume(returning: "Error: this request was cancelled.") }
  }

  /// Asks Harvey to run a tool and waits for its result text.
  func call(_ name: String, _ args: [String: Any]) async -> String {
    await withCheckedContinuation { continuation in
      lock.lock()
      guard let request = id else {
        lock.unlock()
        continuation.resume(returning: "Error: this request was cancelled.")
        return
      }
      calls += 1
      let call = "\(request)-\(calls)"
      waiting[call] = continuation
      lock.unlock()
      emit(["type": "tool", "id": request, "call": call, "name": name, "args": args])
    }
  }

  func resolve(_ call: String, _ text: String) {
    lock.withLock { waiting.removeValue(forKey: call) }?.resume(returning: text)
  }
}

// Generable conformances are written by hand: the @Generable macro plugin ships only with full Xcode.

struct OpenApp: Tool {
  let name = "open_app"
  let description = "Open a macOS application by name (for example Safari or Music)."
  let turn: Turn

  struct Arguments: Generable {
    var name: String
    static var generationSchema: GenerationSchema {
      GenerationSchema(type: Self.self, properties: [.init(name: "name", type: String.self)])
    }
    init(_ content: GeneratedContent) throws { name = try content.value(String.self, forProperty: "name") }
    var generatedContent: GeneratedContent { GeneratedContent(properties: ["name": name]) }
  }

  func call(arguments: Arguments) async -> String { await turn.call(name, ["name": arguments.name]) }
}

struct SetVolume: Tool {
  let name = "set_volume"
  let description = "Set system volume 0-100, or pass mute as the string \"mute\"."
  let turn: Turn

  struct Arguments: Generable {
    /// Digits for a level, or "mute".
    var level: String
    static var generationSchema: GenerationSchema {
      let level = DynamicGenerationSchema(name: "Level", anyOf: [
        DynamicGenerationSchema(type: Int.self, guides: [.range(0...100)]),
        DynamicGenerationSchema(name: "Mute", anyOf: ["mute"])
      ])
      let root = DynamicGenerationSchema(name: "SetVolumeArguments", properties: [
        .init(name: "level", description: "Integer 0-100, or the string \"mute\"", schema: level)
      ])
      do { return try GenerationSchema(root: root, dependencies: []) } catch { fatalError("set_volume schema: \(error)") }
    }
    init(_ content: GeneratedContent) throws {
      let raw = try content.value(GeneratedContent.self, forProperty: "level")
      switch raw.kind {
      case .number(let value): level = String(Int(value))
      case .string(let value): level = value
      default: throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "level must be 0-100 or \"mute\""))
      }
    }
    var generatedContent: GeneratedContent {
      GeneratedContent(properties: ["level": Int(level).map { GeneratedContent($0) } ?? GeneratedContent(level)])
    }
  }

  func call(arguments: Arguments) async -> String {
    await turn.call(name, ["level": Int(arguments.level).map { $0 as Any } ?? arguments.level])
  }
}

struct BrowserOpen: Tool {
  let name = "browser_open"
  let description = "Open an http or https URL in Harvey's Chrome window. Only for a site the user names; use hand_off for searches."
  let turn: Turn

  struct Arguments: Generable {
    var url: String
    static var generationSchema: GenerationSchema {
      GenerationSchema(type: Self.self, properties: [.init(name: "url", description: "http or https URL", type: String.self)])
    }
    init(_ content: GeneratedContent) throws { url = try content.value(String.self, forProperty: "url") }
    var generatedContent: GeneratedContent { GeneratedContent(properties: ["url": url]) }
  }

  func call(arguments: Arguments) async -> String { await turn.call(name, ["url": arguments.url]) }
}

struct HandOffSignal: Error {}

/// Throwing ends generation at once, which is what a hand-off wants.
struct HandOff: Tool {
  let name = "hand_off"
  let description = "Pass the request to Harvey's full agent, which can search the web, read and click pages, and do multi-step tasks. Use it for anything the other tools can't do."

  struct Arguments: Generable {
    static var generationSchema: GenerationSchema { GenerationSchema(type: Self.self, properties: []) }
    init(_ content: GeneratedContent) throws {}
    var generatedContent: GeneratedContent { GeneratedContent(properties: [:]) }
  }

  func call(arguments: Arguments) async throws -> String { throw HandOffSignal() }
}

func unavailableMessage(_ reason: SystemLanguageModel.Availability.UnavailableReason) -> String {
  switch reason {
  case .appleIntelligenceNotEnabled:
    return "Apple Intelligence is off, so Harvey uses Grok Build for everything. To use the on-device model, turn it on in System Settings › Apple Intelligence & Siri, let the model download, then restart Harvey."
  case .modelNotReady:
    return "Apple's on-device model is still downloading, so Harvey uses Grok Build for now. Restart Harvey when the download in System Settings › Apple Intelligence & Siri finishes."
  case .deviceNotEligible:
    return "This Mac can't run Apple's on-device model, so Harvey uses Grok Build for everything."
  @unknown default:
    return "Apple's on-device model is unavailable, so Harvey uses Grok Build for everything."
  }
}

var history: [(prompt: String, reply: String)] = []
var chat = 0

@MainActor func remember(_ prompt: String, _ reply: String) {
  history = Array((history + [(String(prompt.prefix(300)), String(reply.prefix(300)))]).suffix(historyTurns))
}

/// A fresh session holding the recent history, prewarmed for the next request.
@MainActor func prepare() -> (session: LanguageModelSession, turn: Turn) {
  let turn = Turn()
  let tools: [any Tool] = [OpenApp(turn: turn), SetVolume(turn: turn), BrowserOpen(turn: turn), HandOff()]
  var entries: [Transcript.Entry] = [.instructions(Transcript.Instructions(
    segments: [.text(.init(content: instructions))],
    toolDefinitions: tools.map { Transcript.ToolDefinition(tool: $0) }))]
  for item in history {
    entries.append(.prompt(Transcript.Prompt(segments: [.text(.init(content: item.prompt))])))
    entries.append(.response(Transcript.Response(assetIDs: [], segments: [.text(.init(content: item.reply))])))
  }
  let session = LanguageModelSession(tools: tools, transcript: Transcript(entries: entries))
  session.prewarm()
  return (session, turn)
}

enum Outcome {
  case reply(String)
  case failed(any Error)
  case timedOut
}

final class Race: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Outcome, Never>?

  init(_ continuation: CheckedContinuation<Outcome, Never>) { self.continuation = continuation }

  func finish(_ outcome: Outcome) {
    lock.withLock {
      defer { continuation = nil }
      return continuation
    }?.resume(returning: outcome)
  }
}

/// Returns at the timeout even if generation ignores cancellation.
func respond(_ session: LanguageModelSession, to text: String) async -> Outcome {
  await withCheckedContinuation { continuation in
    let race = Race(continuation)
    let work = Task {
      do {
        race.finish(.reply(try await session.respond(to: text, options: options).content))
      } catch {
        race.finish(.failed(error))
      }
    }
    Task {
      try? await Task.sleep(for: requestTimeout)
      work.cancel()
      race.finish(.timedOut)
    }
  }
}

switch SystemLanguageModel.default.availability {
case .available:
  break
case .unavailable(let reason):
  emit(["type": "ready", "available": false, "message": unavailableMessage(reason)])
  exit(0)
}

var ready = prepare()
var live: Turn?
var busy = false
emit(["type": "ready", "available": true])

@MainActor func ask(_ id: Int, _ text: String) async {
  let (session, turn) = ready
  let started = chat
  live = turn
  turn.start(id)
  let outcome = await respond(session, to: text)
  turn.finish()
  live = nil
  switch outcome {
  case .reply(let reply):
    if chat == started { remember(text, reply) }
    emit(["type": "reply", "id": id, "text": reply])
  case .timedOut:
    emit(["type": "error", "id": id, "kind": "timeout", "message": "The on-device model took longer than 8 seconds."])
  case .failed(let error):
    if let call = error as? LanguageModelSession.ToolCallError, call.underlyingError is HandOffSignal {
      emit(["type": "handoff", "id": id])
    } else if let generation = error as? LanguageModelSession.GenerationError, case .exceededContextWindowSize = generation {
      history.removeAll()
      emit(["type": "error", "id": id, "kind": "context", "message": "The on-device chat is full."])
    } else {
      emit(["type": "error", "id": id, "kind": "failed", "message": error.localizedDescription])
    }
  }
  ready = prepare()
}

for try await line in FileHandle.standardInput.bytes.lines {
  guard let message = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { continue }
  switch message["type"] as? String {
  case "ask":
    guard let id = message["id"] as? Int, let text = message["text"] as? String else { continue }
    if busy {
      emit(["type": "error", "id": id, "kind": "failed", "message": "The on-device model is busy."])
      continue
    }
    busy = true
    Task {
      await ask(id, text)
      busy = false
    }
  case "tool_result":
    if let call = message["call"] as? String, let text = message["text"] as? String { live?.resolve(call, text) }
  case "note":
    if let text = message["text"] as? String, let reply = message["reply"] as? String {
      remember(text, reply)
      ready = prepare()
    }
  case "reset":
    chat += 1
    history.removeAll()
    ready = prepare()
  case "prewarm":
    ready.session.prewarm()
  default:
    continue
  }
}
