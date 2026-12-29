/** The narration provider argument every MCP tool shares, so a retired name is explained the same way as on the CLI. */

import { z } from "zod";
import { TTS_PROVIDER_NAMES, unknownTtsProviderMessage } from "../../commands/_shared/tts-providers.js";

export const ttsProviderSchema = z.enum(TTS_PROVIDER_NAMES, {
  error: (issue) => unknownTtsProviderMessage(String(issue.input)),
});
