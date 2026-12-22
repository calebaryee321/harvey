// Harvey's speech-to-text helper: listens on the default microphone with on-device SpeechAnalyzer
// (macOS 26+) until Harvey closes stdin, then finalizes and exits. Prints one JSON object per line:
//   {"type":"listening"}                          once real sound arrives (Bluetooth inputs start silent)
//   {"type":"result","text":…,"final":true|false} every recognizer result, in order
//   {"type":"error","message":…}
// Harvey joins the results and decides when speech has ended (src/listen.ts).
// With an audio file argument it plays that file through the same path in real time instead of the microphone.
import AVFoundation
import Foundation
import Speech

let hardLimit: TimeInterval = 90
let noSoundTimeout: TimeInterval = 6
let liveSoundNeeded: TimeInterval = 0.25
let micOff = "Microphone access is off. Turn on Harvey (Electron when started with npm start) in System Settings › Privacy & Security › Microphone, then try again."

let output = NSLock()

func emit(_ fields: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: fields)
  output.withLock { FileHandle.standardOutput.write(data + Data("\n".utf8)) }
}

func fail(_ message: String) -> Never {
  emit(["type": "error", "message": message])
  exit(1)
}

/// Shared between the audio thread, the stdin watcher and the main loop.
final class Session: @unchecked Sendable {
  private let lock = NSLock()
  private var soundSeconds: TimeInterval = 0
  private var live = false
  private var finishing = false

  /// True once, when the input has carried uninterrupted non-silent audio long enough.
  func hear(_ buffer: AVAudioPCMBuffer) -> Bool {
    let sound = hasSound(buffer)
    return lock.withLock {
      if live { return false }
      soundSeconds = sound ? soundSeconds + Double(buffer.frameLength) / buffer.format.sampleRate : 0
      live = soundSeconds >= liveSoundNeeded
      return live
    }
  }

  func markLive() { lock.withLock { live = true } }
  var isLive: Bool { lock.withLock { live } }
  func requestFinish() { lock.withLock { finishing = true } }
  var shouldFinish: Bool { lock.withLock { finishing } }
}

func hasSound(_ buffer: AVAudioPCMBuffer) -> Bool {
  guard let channels = buffer.floatChannelData else { return true }
  return UnsafeBufferPointer(start: channels[0], count: Int(buffer.frameLength)).contains { $0 != 0 }
}

guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale.current) else {
  fail("On-device speech recognition does not support \(Locale.current.identifier).")
}
let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
if await AssetInventory.status(forModules: [transcriber]) != .installed {
  do {
    try await AssetInventory.assetInstallationRequest(supporting: [transcriber])?.downloadAndInstall()
  } catch {
    fail("Could not download the speech model: \(error.localizedDescription)")
  }
}

let file: AVAudioFile?
if CommandLine.arguments.count > 1 {
  let path = CommandLine.arguments[1]
  do {
    file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
  } catch {
    fail("Could not open \(path): \(error.localizedDescription)")
  }
} else {
  file = nil
  switch AVCaptureDevice.authorizationStatus(for: .audio) {
  case .authorized:
    break
  case .notDetermined:
    if !(await AVCaptureDevice.requestAccess(for: .audio)) { fail(micOff) }
  default:
    fail(micOff)
  }
}

let engine = AVAudioEngine()
let sourceFormat = file?.processingFormat ?? engine.inputNode.outputFormat(forBus: 0)
guard sourceFormat.sampleRate > 0, sourceFormat.channelCount > 0 else {
  fail("No microphone found. Choose an input in System Settings › Sound.")
}
guard let analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: sourceFormat),
      let converter = AVAudioConverter(from: sourceFormat, to: analyzerFormat) else {
  fail("The microphone's audio format is not supported for speech recognition.")
}

let session = Session()
let (audio, audioInput) = AsyncStream<AnalyzerInput>.makeStream()

/// Converts and queues every buffer, including any captured before "listening" was announced.
func feed(_ buffer: AVAudioPCMBuffer) {
  let capacity = AVAudioFrameCount(Double(buffer.frameLength) * analyzerFormat.sampleRate / sourceFormat.sampleRate) + 1
  guard let converted = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: capacity) else { return }
  var consumed = false
  var error: NSError?
  converter.convert(to: converted, error: &error) { _, status in
    if consumed {
      status.pointee = .noDataNow
      return nil
    }
    consumed = true
    status.pointee = .haveData
    return buffer
  }
  if error == nil { audioInput.yield(AnalyzerInput(buffer: converted)) }
}

let reader = Task {
  for try await result in transcriber.results {
    emit(["type": "result", "text": String(result.text.characters), "final": result.isFinal])
  }
}

let analyzer = SpeechAnalyzer(modules: [transcriber])
do {
  try await analyzer.prepareToAnalyze(in: analyzerFormat)
  try await analyzer.start(inputSequence: audio)
} catch {
  fail("Could not start speech recognition: \(error.localizedDescription)")
}

var player: Task<Void, Never>?
if let file {
  session.markLive()
  emit(["type": "listening"])
  player = Task {
    // The file, then silence, at real-time pace, like a microphone.
    let frames: AVAudioFrameCount = 4096
    while !session.shouldFinish, let buffer = AVAudioPCMBuffer(pcmFormat: sourceFormat, frameCapacity: frames) {
      if file.framePosition < file.length {
        do { try file.read(into: buffer, frameCount: frames) } catch { fail("Could not read the audio file: \(error.localizedDescription)") }
      } else {
        buffer.frameLength = frames
        for channel in 0..<Int(sourceFormat.channelCount) { buffer.floatChannelData?[channel].update(repeating: 0, count: Int(frames)) }
      }
      feed(buffer)
      try? await Task.sleep(for: .seconds(Double(buffer.frameLength) / sourceFormat.sampleRate))
    }
  }
} else {
  engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: sourceFormat) { buffer, _ in
    if session.hear(buffer) { emit(["type": "listening"]) }
    feed(buffer)
  }
  do {
    engine.prepare()
    try engine.start()
  } catch {
    fail("Could not start the microphone: \(error.localizedDescription)")
  }
}

Task.detached {
  // End of stdin means Harvey wants the result now, or Harvey has quit; a read error means the same.
  do { for try await _ in FileHandle.standardInput.bytes {} } catch {}
  session.requestFinish()
}

let started = Date()
while !session.shouldFinish && Date().timeIntervalSince(started) < hardLimit {
  try await Task.sleep(for: .milliseconds(50))
  if !session.isLive && Date().timeIntervalSince(started) > noSoundTimeout {
    fail("The microphone isn't sending any sound. Check the input in System Settings › Sound, then try again.")
  }
}

session.requestFinish()
await player?.value
if file == nil {
  engine.inputNode.removeTap(onBus: 0)
  engine.stop()
}
audioInput.finish()
do {
  try await analyzer.finalizeAndFinishThroughEndOfInput()
  try await reader.value
} catch {
  fail("Speech recognition failed: \(error.localizedDescription)")
}
