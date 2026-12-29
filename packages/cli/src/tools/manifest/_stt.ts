/** The transcription-provider argument shared by every tool that transcribes. */

import { z } from "zod";
import { STT_OPTION_HELP, STT_PROVIDER_NAMES, unknownSttProviderMessage } from "../../commands/_shared/transcription.js";

/** `stt` (or `provider` on audio_transcribe): matches the CLI's `--stt`. */
export const sttSchema = z
  .enum(STT_PROVIDER_NAMES, { errorMap: (_issue, ctx) => ({ message: unknownSttProviderMessage(String(ctx.data)) }) })
  .optional()
  .describe(STT_OPTION_HELP);

/** Key requirement line for tool descriptions. */
export const STT_KEYS_TEXT = "Transcription uses ElevenLabs Scribe with ELEVENLABS_API_KEY, or Whisper on this computer with no key";
