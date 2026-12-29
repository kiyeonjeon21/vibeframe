export { LocalWhisperTranscriber, __setWhisperEngineForTests } from "./LocalWhisperTranscriber.js";
export type { WhisperChunk, WhisperEngine, WhisperImpression } from "./whisper-engine.js";
export { WHISPER_MODEL } from "./whisper-model.js";

import { defineProvider } from "../define-provider.js";

// Whisper runs locally with no API key: the transcription that is always
// there when ElevenLabs Scribe has no key.
defineProvider({
  id: "local",
  label: "Whisper (local)",
  apiKey: null,
  kinds: ["transcription"],
  resolverPriority: { transcription: 2 },
});
