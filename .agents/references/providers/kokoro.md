---
provider: kokoro
checked: 2026-12-30
env: [VIBEFRAME_MODEL_DIR, VIBE_NO_MODEL_DOWNLOAD, VIBE_KOKORO_RUNTIME]
models_endpoint: none
models_in_use:
  - onnx-community/Kokoro-82M-v1.0-ONNX  # local TTS, q8
models_recommended: []
---

# Kokoro

VibeFrame uses Kokoro-82M as the free, local narration voice: `--tts kokoro`, and the `--tts auto` fallback when neither `ELEVENLABS_API_KEY` nor `GOOGLE_API_KEY` is set.
It runs locally on transformers.js (onnxruntime-node) in a child process, with no API key and no network after the first model download.
The `kokoro-js` package is not used: its last version (1.2.1, 2025-05-03) holds transformers.js at v3, whose `onnxruntime-node` and `sharp` have known vulnerabilities.

## Models

| ID | Kind | Status | Price | Notes |
|---|---|---|---|---|
| `hexgrad/Kokoro-82M` v1.0 | TTS, 82M params | released 2025-01-27, card updated 2025-04-10 | free, Apache 2.0 | StyleTTS 2 + ISTFTNet decoder, 8 languages and 54 voices (docs). |
| `onnx-community/Kokoro-82M-v1.0-ONNX` | ONNX export of v1.0 | last modified 2025-02-08 | free, Apache 2.0 | **What we load.** `q8` resolves to `onnx/model_quantized.onnx`, 92.4 MB; fp32 is 325.5 MB, fp16 163.2 MB, q8f16 86.0 MB (probe). |
| `hexgrad/Kokoro-82M-v1.1-zh` | TTS | released early 2025 (card modified 2025-03-04) | free, Apache 2.0 | Adds 100 Chinese speakers plus 3 synthetic English voices, but drops many v1.0 voices; the author says it is not a strict upgrade (docs). |
| `onnx-community/Kokoro-82M-v1.1-zh-ONNX` | ONNX export of v1.1-zh | modified 2025-07-05 | free | Not used. |

There is no newer Kokoro release than v1.0 / v1.1-zh on the Hub as of 2026-10-04 (probe).

## API shape

Local library, no HTTP API.

- Packages: `@huggingface/transformers` 4.3.2, pinned exactly because Whisper corrects the word times of that version (`whisper-local.md`), and `phonemizer` 1.2.1 (eSpeak NG as WASM).
- Files: `config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/model_quantized.onnx` and one `voices/<name>.bin`, at revision `1939ad2a` with pinned SHA-256; the library's own downloads are off.
- Text to phonemes: normalize the text, cut it at punctuation, eSpeak (`en-us` for `a*` voices, `en` for `b*`), then a few replacements.
  `phonemize.ts` is a port of kokoro.js, and its tests hold the output of `kokoro-js` 1.2.1.
- Speech: `StyleTextToSpeech2Model` (`dtype: "q8"`) takes `input_ids`, `style` and `speed`, and returns a waveform at 24 kHz.
  `style` is row `tokens - 2` (at most 509) of the voice file, which holds 510 rows of 256 numbers.

## Gotchas

- `onnxruntime-node` before 1.30 aborted every process that called `process.exit()` (exit code 134, `mutex lock failed`; probe, 2026-12-29).
  1.30.0 ends cleanly (probe, 2026-12-30), but the model still runs in a child process (`local-model/model-host.ts`), for the next reason and to give its memory back.
- `phonemizer` 1.2.1 installs process-wide `uncaughtException` and `unhandledRejection` handlers that rethrow, which prints its 1.3 MB one-line source above the error (probe, 2026-12-29).
  The child process contains this too.
- **The model hears at most 510 tokens and drops the rest without an error.**
  A 1,247-character input produced only 26.4 s of audio, about a third of the expected length (probe).
  So the provider speaks chunks of at most 300 characters and joins them.
- **English only.**
  The Hub has 54 voices, but the text is read with English phonemes, so only the 28 American (`af_*`, `am_*`) and British (`bf_*`, `bm_*`) voices are offered.
- Voice quality varies a lot; the model card grades `af_heart` A and `af_bella` A-, while voices like `am_adam` are graded F+ (docs).
  Our default `af_heart` is the best graded one.
- The first call downloads 93 MB from `huggingface.co`, and each new voice 0.5 MB; later calls are offline.
- Performance on an Apple M4 (probe, 2026-12-30): a short sentence takes about 0.6 s once the model is loaded, about 3 times faster than with `kokoro-js` (1.6 s).
  On WASM in the Claude Desktop extension, 3.7 s of speech takes 3.4 s.
- The speech is not sample for sample that of `kokoro-js`, because the engine is newer: same length and loudness, a smaller spectral difference than adding a comma makes, and Whisper hears the same words (probe).
- The model card warns that websites with "kokoro" in the domain are not affiliated with the model (docs).

## In our code

- `packages/ai-providers/src/kokoro/KokoroProvider.ts`: the speech contract; checks the voice, cuts long text, returns a WAV.
- `packages/ai-providers/src/kokoro/kokoro-engine.ts`: the child's program.
- `packages/ai-providers/src/kokoro/phonemize.ts`: text to phonemes.
- `packages/ai-providers/src/kokoro/kokoro-model.ts`: the pinned revision, and the size and SHA-256 of every file.
- `packages/ai-providers/src/local-model/`: shared with Whisper: the checked download, the child process or worker thread, and finding transformers.js (this install, the workspace, then the extension's `VIBE_KOKORO_RUNTIME`).
- `packages/cli/src/commands/_shared/tts-resolve.ts`: the `auto` order and the download progress.

## Recommended changes

1. Keep `q8`; `q8f16` (86 MB) is slightly smaller but was not tested for quality or Node support.
2. Re-check the Hub for a Kokoro release newer than v1.0 at the next review.

## Sources

Opened 2026-10-04, the files and packages again on 2026-12-30.

- https://huggingface.co/hexgrad/Kokoro-82M (model card README)
- https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh (model card README)
- https://huggingface.co/api/models/onnx-community/Kokoro-82M-v1.0-ONNX?blobs=true (file sizes, probe)
- https://huggingface.co/api/models/onnx-community/Kokoro-82M-v1.1-zh-ONNX (probe)
- https://registry.npmjs.org/kokoro-js (versions, dates and dependencies, probe)
- https://github.com/hexgrad/kokoro/tree/main/kokoro.js (`src/phonemize.js`, Apache 2.0)
- Local comparison of `kokoro-js` 1.2.1 and transformers.js 4.3.2 in a scratch directory (probe)
