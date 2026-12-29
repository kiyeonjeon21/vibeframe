---
provider: whisper-local
checked: 2026-12-29
env: [VIBEFRAME_MODEL_DIR, VIBE_NO_MODEL_DOWNLOAD, VIBE_KOKORO_RUNTIME]
models_endpoint: none
models_in_use:
  - onnx-community/whisper-small_timestamped  # local transcription, q8
models_recommended: []
---

# Whisper (local)

VibeFrame transcribes with Whisper small on the user's computer: `--stt local`, and the `--stt auto` fallback when `ELEVENLABS_API_KEY` is not set.
There is no API key and no cost, and the audio is not sent anywhere.
It replaced OpenAI's `whisper-1`, which shuts down on 2027-02-26 and whose replacements return no word timestamps (`openai.md`).

## Models

| ID | Status | Price | Notes |
|---|---|---|---|
| `onnx-community/whisper-small_timestamped` | revision `65caa70f` | free, Apache 2.0 (base model `openai/whisper-small`) | **What we load.** `q8` encoder 92.2 MB and merged decoder 156.8 MB, 252 MB with the tokenizer (probe). |
| `onnx-community/whisper-base_timestamped` | not used | free | 76 MB and about twice as fast, but about twice the character errors in Korean (probe). |

The `_timestamped` exports carry the `alignment_heads` that word timestamps need.

## API shape

Local library, no HTTP API.

- Load: `pipeline("automatic-speech-recognition", <directory>, {dtype: "q8", device: "cpu"})` from the files we downloaded; the library's own downloads are off.
- Transcribe: `asr(samples, {language, task: "transcribe", return_timestamps: "word"})` with 16 kHz mono samples returns `{chunks: [{text, timestamp: [start, end]}]}`; the last end can be `null`.
- Language and no-speech: one call of `asr.model` with only the start token, read from the logits (probe).

## Runtime

- transformers.js 3.8.1, the copy `kokoro-js` depends on, so there is no extra package.
- It runs in a child process, because onnxruntime-node aborts a process that calls `process.exit()` (`kokoro.md`).
  Under Electron, and so in the Claude Desktop extension, there is no Node to spawn, so it runs on WASM in a worker thread, which keeps the MCP server responsive.
- Either one ends after 60 seconds without work, to give its memory (about 2 GB at peak) back.

## Measured

Apple M4, `q8`, `device: "cpu"`, synthesized speech with known word times (probe, 2026-12-29).

| | small | base |
|---|---|---|
| Character errors, English | 0-0.6% | 0.3-0.9% |
| Character errors, Korean | 3-5% | 8-10.5% |
| Word start error, median, speech without pauses | 55-116 ms | 93-134 ms |
| Sentence start error, median, after moving starts to the sound | 3-5 ms | 3-5 ms |
| Speed | 6-10x real time | 12-21x real time |
| Peak memory | 2.1 GB | 1.5 GB |

## Gotchas

- **Without a language transformers.js assumes English**, and writes Korean speech as English (probe).
  The model's first decoder step gives the language: 7 of 7 test files were right in English, Korean, Japanese and Spanish (probe).
- **It makes up text for noise.**
  The same first step gives the probability that nobody speaks: 0.56-0.84 for noise, tones and chords, at most 0.12 for clear speech, but 0.57 for a 0.6-second remark (probe).
  So a part is skipped only when that is above 0.6 and the best language is below 0.2.
- It hears 30 seconds at a time.
  Longer audio is cut at the quietest moment between 14 and 28 seconds; the library's own overlapping chunks were not better (probe).
- It starts many words inside the pause before them, so starts move forward to where the sound begins.
- **Sentences repeated word for word lose words**, also in short parts (120-132 of 182 words kept, probe).
- Sounds come back as tags such as `[BLANK_AUDIO]` or `(wind blowing)`, sometimes split over several words; they are dropped.
- Fillers are kept, but spelled freely (`Um,`, `Umm,`, and `ah` for "uh"), which matters to `edit jump-cut`.

## In our code

- `packages/ai-providers/src/whisper/LocalWhisperTranscriber.ts`: the transcription contract, and the corrections above.
- `packages/ai-providers/src/whisper/whisper-engine.ts`: the child's program, and where transformers.js is found.
- `packages/ai-providers/src/whisper/speech-audio.ts`: FFmpeg decoding, cutting, and moving starts.
- `packages/ai-providers/src/whisper/whisper-model.ts`: the pinned revision, sizes and SHA-256 of every file.
- `packages/ai-providers/src/local-model/model-files.ts`: the checked first-use download.
- `packages/cli/src/commands/_shared/transcription.ts`: `--stt` names, the `auto` order, and the download progress.

## Recommended changes

1. Check onnx-community for a newer timestamped export at the next review, and measure it with the same files before changing the pinned revision.
2. Report repeated sentences that lose words, if a check for them can be made reliable.

## Sources

All opened 2026-12-29.

- https://huggingface.co/onnx-community/whisper-small_timestamped (file list, sizes and hashes, probe)
- https://huggingface.co/openai/whisper-small (model card)
- `@huggingface/transformers` 3.8.1 from `node_modules` (installed package)
- Local benchmark with the approved model files in a scratch directory (probe)
