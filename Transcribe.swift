import CoreML
import Foundation

struct RecognitionError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

extension MLModel {

  func predict(_ inputs: [String: MLMultiArray]) throws -> MLFeatureProvider {
    try prediction(from: MLDictionaryFeatureProvider(dictionary: inputs))
  }
}

extension MLFeatureProvider {
  func tensor(_ name: String) throws -> MLMultiArray {
    guard let value = featureValue(for: name)?.multiArrayValue else {
      throw RecognitionError(message: "Missing model output: \(name)")
    }
    return value
  }
}

func integer(_ value: Int, shape: [NSNumber] = [1]) throws -> MLMultiArray {
  let tensor = try MLMultiArray(shape: shape, dataType: .int32)
  tensor[0] = NSNumber(value: value)
  return tensor
}

final class Parakeet {
  let preprocessor: MLModel
  let encoder: MLModel
  let decoder: MLModel
  let decision: MLModel
  let vocabulary: [String: String]

  init() throws {
    let folder = URL.applicationSupportDirectory.appending(path: "FluidAudio/Models/parakeet-ultra")
    func load(_ name: String, units: MLComputeUnits = .cpuOnly) throws -> MLModel {
      let config = MLModelConfiguration()
      config.computeUnits = units
      return try MLModel(
        contentsOf: folder.appending(path: name + ".mlmodelc"), configuration: config)
    }
    preprocessor = try load("Preprocessor")
    encoder = try load("Encoder", units: .cpuAndNeuralEngine)
    decoder = try load("Decoder")
    decision = try load("JointDecisionv3")
    vocabulary = try JSONDecoder().decode(
      [String: String].self,
      from: Data(contentsOf: folder.appending(path: "parakeet_v3_vocab.json")))
  }

  func transcribe(_ audio: [Float]) throws -> String {
    guard !audio.isEmpty, audio.count <= 240000 else {
      throw RecognitionError(message: "Invalid audio length")
    }
    let signal = try MLMultiArray(shape: [1, 240000], dataType: .float32)
    let samples = signal.dataPointer.assumingMemoryBound(to: Float.self)
    samples.initialize(repeating: 0, count: signal.count)
    samples.update(from: audio, count: audio.count)
    let mel = try preprocessor.predict([
      "audio_signal": signal, "audio_length": integer(audio.count),
    ])
    let encoded = try encoder.predict([
      "mel": mel.tensor("mel"), "mel_length": mel.tensor("mel_length"),
    ])
    let frames = try encoded.tensor("encoder")
    let count = try encoded.tensor("encoder_length")[0].intValue
    let frame = try MLMultiArray(shape: [1, 1024, 1], dataType: .float32)
    let blank = vocabulary.count
    func decode(_ token: Int, previous: MLFeatureProvider?) throws -> MLFeatureProvider {
      func state(_ key: String) throws -> MLMultiArray {
        if let previous { return try previous.tensor(key) }
        let empty = try MLMultiArray(shape: [2, 1, 640], dataType: .float32)
        memset(empty.dataPointer, 0, empty.count * 4)
        return empty
      }
      return try decoder.predict([
        "targets": integer(token, shape: [1, 1]), "target_length": integer(1),
        "c_in": state("c_out"), "h_in": state("h_out"),
      ])
    }
    var decoded = try decode(blank, previous: nil)
    var index = 0
    var repeats = 0
    var text = ""
    let source = frames.dataPointer.assumingMemoryBound(to: Float.self)
    let destination = frame.dataPointer.assumingMemoryBound(to: Float.self)
    let stride = frames.strides[1].intValue
    while index < min(count, frames.shape[2].intValue) {
      for channel in 0..<1024 { destination[channel] = source[channel * stride + index] }
      let output = try decision.predict([
        "encoder_step": frame, "decoder_step": decoded.tensor("decoder"),
      ])
      let token = try output.tensor("token_id")[0].intValue
      let duration = try output.tensor("duration")[0].intValue
      if token != blank {
        text += vocabulary[String(token)] ?? ""
        decoded = try decode(token, previous: decoded)
      }
      repeats += 1
      if duration > 0 || token == blank || repeats >= 10 {
        index += max(1, duration)
        repeats = 0
      }
    }
    return text.replacingOccurrences(of: "▁", with: " ").trimmingCharacters(
      in: .whitespacesAndNewlines)
  }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
let samples = input.withUnsafeBytes { bytes in
  bytes.bindMemory(to: Int16.self).map { Float($0) / 32768 }
}
let model = try Parakeet()
print(try model.transcribe(samples))
