// On-device speech to text for Evil Claude. Reads 16 kHz mono 16-bit samples on stdin and writes one JSON object per line.
// usage: dictate <locale>   |   dictate --locales
import AVFoundation
import Foundation
import Speech

func say(_ object: [String: Any]) {
  guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
  data.append(10)
  FileHandle.standardOutput.write(data)
}
func fail(_ message: String) -> Never { say(["type": "error", "message": message]); exit(1) }

@main struct Dictate {
  static func main() async {
    let argument = CommandLine.arguments.dropFirst().first ?? "en-US"
    if argument == "--locales" {
      let names = await SpeechTranscriber.supportedLocales.map { $0.identifier(.bcp47) }.sorted()
      say(["type": "locales", "locales": names])
      return
    }
    guard SpeechTranscriber.isAvailable else { fail("This Mac can’t transcribe speech on the device.") }
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: argument)) else { fail("macOS can’t transcribe that language on the device.") }
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
    do {
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        say(["type": "downloading"])
        try await request.downloadAndInstall()
      }
      guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]),
            let source = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
            let converter = AVAudioConverter(from: source, to: format) else { fail("The speech engine could not be set up.") }
      let analyzer = SpeechAnalyzer(modules: [transcriber])
      let (inputs, feed) = AsyncStream<AnalyzerInput>.makeStream()
      let results = Task {
        for try await result in transcriber.results { say(["type": result.isFinal ? "final" : "partial", "text": String(result.text.characters)]) }
      }
      try await analyzer.start(inputSequence: inputs)
      say(["type": "ready"])

      let reader = Task.detached {
        var rest = Data()
        while true {
          let data = FileHandle.standardInput.availableData
          if data.isEmpty { break }
          rest.append(data)
          let frames = rest.count / 2
          if frames == 0 { continue }
          let chunk = rest.prefix(frames * 2)
          rest = Data(rest.dropFirst(frames * 2))
          guard let buffer = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: AVAudioFrameCount(frames)) else { continue }
          buffer.frameLength = AVAudioFrameCount(frames)
          chunk.withUnsafeBytes { bytes in _ = memcpy(buffer.int16ChannelData![0], bytes.baseAddress!, frames * 2) }
          let capacity = AVAudioFrameCount(Double(frames) * format.sampleRate / source.sampleRate) + 64
          guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { continue }
          var given = false
          var problem: NSError?
          converter.convert(to: output, error: &problem) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true
            status.pointee = .haveData
            return buffer
          }
          if problem == nil && output.frameLength > 0 { feed.yield(AnalyzerInput(buffer: output)) }
        }
        feed.finish()
      }
      await reader.value
      try await analyzer.finalizeAndFinishThroughEndOfInput()
      try await results.value
      say(["type": "done"])
    } catch { fail(error.localizedDescription) }
  }
}
