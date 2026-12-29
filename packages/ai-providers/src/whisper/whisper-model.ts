import type { PinnedModel } from "../local-model/model-files.js";
import { defaultModel } from "../catalog/catalog.js";

/**
 * Whisper small with word alignment, 8-bit. The base model is half the size
 * and twice as fast, but makes about twice the errors in Korean.
 */
export const WHISPER_MODEL: PinnedModel = {
  provider: "local",
  label: "Whisper small",
  repo: defaultModel("local", "transcription").id,
  revision: "65caa70f294b46e1c33ff820aae6b16d048ab818",
  files: [
    { path: "config.json", bytes: 2227, sha256: "457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18" },
    { path: "generation_config.json", bytes: 3893, sha256: "f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0" },
    { path: "preprocessor_config.json", bytes: 339, sha256: "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d" },
    { path: "tokenizer.json", bytes: 2480466, sha256: "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566" },
    { path: "tokenizer_config.json", bytes: 282683, sha256: "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce" },
    { path: "onnx/encoder_model_quantized.onnx", bytes: 92240498, sha256: "9f5635b596e6084045c7426ca6f6f99db8ce606ea895397c3b4a3c0aa3f9b070" },
    { path: "onnx/decoder_model_merged_quantized.onnx", bytes: 156795750, sha256: "c831996a6d5a535cf17447b0d7ecc36da6b72696e6fb906852ba6136b9199abb" },
  ],
};
