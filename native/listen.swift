// Harvey's speech-to-text helper: listens once on the default microphone with on-device
// SpeechAnalyzer (macOS 26+) and prints one JSON object per line on stdout:
//   {"type":"listening"}  {"type":"partial","text":…}  {"type":"final","text":…}  {"type":"error","message":…}
// With an audio file argument it transcribes that file instead of the microphone.
import AVFoundation
import Foundation
import Speech

let silenceAfterSpeech: TimeInterval = 1.0
let noSpeechTimeout: TimeInterval = 8
let maxUtterance: TimeInterval = 30
let micOff = "Microphone access is off. Turn on Electron in System Settings › Privacy & Security › Microphone, then try again."

func emit(_ fields: [String: String]) {
  let data = try! JSONSerialization.data(withJSONObject: fields)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}

func fail(_ message: String) -> Never {
  emit(["type": "error", "message": message])
  exit(1)
}

actor Transcript {
  private(set) var finished = ""
  private(set) var lastWord: Date?

  func update(_ text: String, isFinal: Bool) -> String {
    lastWord = Date()
    if isFinal {
      finished += text
      return finished
    }
    return finished + text
  }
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

if CommandLine.arguments.count > 1 {
  let path = CommandLine.arguments[1]
  do {
    let analyzer = try await SpeechAnalyzer(
      inputAudioFile: AVAudioFile(forReading: URL(fileURLWithPath: path)),
      modules: [transcriber],
      finishAfterFile: true)
    var text = ""
    for try await result in transcriber.results where result.isFinal {
      text += String(result.text.characters)
    }
    // The analyzer must outlive its results stream.
    withExtendedLifetime(analyzer) {}
    emit(["type": "final", "text": text.trimmingCharacters(in: .whitespaces)])
  } catch {
    fail("Could not transcribe \(path): \(error.localizedDescription)")
  }
  exit(0)
}

switch AVCaptureDevice.authorizationStatus(for: .audio) {
case .authorized:
  break
case .notDetermined:
  if !(await AVCaptureDevice.requestAccess(for: .audio)) { fail(micOff) }
default:
  fail(micOff)
}

let engine = AVAudioEngine()
let input = engine.inputNode
let inputFormat = input.outputFormat(forBus: 0)
guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
  fail("No microphone found. Choose an input in System Settings › Sound.")
}
guard let analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: inputFormat),
      let converter = AVAudioConverter(from: inputFormat, to: analyzerFormat) else {
  fail("The microphone's audio format is not supported for speech recognition.")
}

let (audio, audioInput) = AsyncStream<AnalyzerInput>.makeStream()
input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { buffer, _ in
  let capacity = AVAudioFrameCount(Double(buffer.frameLength) * analyzerFormat.sampleRate / inputFormat.sampleRate) + 1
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

let transcript = Transcript()
let reader = Task {
  for try await result in transcriber.results {
    let text = await transcript.update(String(result.text.characters), isFinal: result.isFinal)
    emit(["type": "partial", "text": text.trimmingCharacters(in: .whitespaces)])
  }
}

let analyzer = SpeechAnalyzer(modules: [transcriber])
do {
  try await analyzer.prepareToAnalyze(in: analyzerFormat)
  engine.prepare()
  try engine.start()
  try await analyzer.start(inputSequence: audio)
} catch {
  fail("Could not start listening: \(error.localizedDescription)")
}
emit(["type": "listening"])

let started = Date()
while true {
  try await Task.sleep(for: .milliseconds(100))
  let now = Date()
  if let lastWord = await transcript.lastWord {
    if now.timeIntervalSince(lastWord) > silenceAfterSpeech || now.timeIntervalSince(started) > maxUtterance { break }
  } else if now.timeIntervalSince(started) > noSpeechTimeout {
    break
  }
}

input.removeTap(onBus: 0)
engine.stop()
audioInput.finish()
do {
  try await analyzer.finalizeAndFinishThroughEndOfInput()
  try await reader.value
} catch {
  fail("Speech recognition failed: \(error.localizedDescription)")
}
emit(["type": "final", "text": await transcript.finished.trimmingCharacters(in: .whitespaces)])
