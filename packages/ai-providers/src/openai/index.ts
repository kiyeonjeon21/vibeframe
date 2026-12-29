export { OpenAIProvider, openaiProvider } from "./OpenAIProvider.js";

import { defineProvider } from "../define-provider.js";

// "openai" is the user-facing provider id (`-p openai`). Internally two
// classes back this single id: OpenAIProvider (chat/LLM) and OpenAIImageProvider
// (gpt-image-2.5). The metadata layer stays user-facing;
// the class wiring is in commands/_shared/*.
defineProvider({
  id: "openai",
  label: "OpenAI",
  apiKey: "openai",
  kinds: ["llm", "image"],
  resolverPriority: { image: 1 },
  commandsUnlocked: [
    "generate image -p openai",
    "edit image -p openai",
  ],
});
