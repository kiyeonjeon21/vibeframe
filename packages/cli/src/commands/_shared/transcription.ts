/**
 * The CLI side of the transcription contract: pick a speech-to-text
 * provider, transcribe an audio file on disk, and get the result shape the
 * commands already use. Every command that needs a transcript (audio,
 * captions, highlights, jump-cut, speed-ramp, dub, scene narration) goes
 * through here.
 *
 * Providers:
 *   - **elevenlabs** - Scribe v3, word timestamps. First choice of `auto`
 *     whenever `ELEVENLABS_API_KEY` is set.
 *   - **local** - Whisper on this computer: no key, no cost, about 250 MB
 *     downloaded on first use. What `auto` falls back to.
 *
 * The `auto` order is the provider registry's `transcription` priority
 * (`getProvidersFor("transcription")`), not a list kept here. Keys are
 * looked up with `getConfiguredApiKey` so a project's own config.yaml and
 * .env count, which `resolveProvider()` (process-wide keys only) misses.
 */

import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  TRANSCRIBER_PROVIDERS,
  createTranscriber,
  findModel,
  getProvidersFor,
  isProviderError,
  megabytes,
  type ModelDownloadEvent,
  type ProviderErrorKind,
  type TranscriberProvider,
  type TranscriptGranularity,
  type TranscriptResult,
} from "@vibeframe/ai-providers";
import { ApiKeyError, getConfiguredApiKey, requireApiKey } from "../../utils/api-key.js";
import { exitWithError, printWarnings, showModelDownload, usageError, type StructuredError } from "../output.js";
import { retiringModelWarnings } from "../../utils/model-lifecycle.js";

/** `--stt` values. `"auto"` picks by configured keys, and always finds one. */
export const STT_PROVIDER_NAMES = ["auto", ...TRANSCRIBER_PROVIDERS] as const;
export type SttProviderName = (typeof STT_PROVIDER_NAMES)[number];
export type ResolvedSttProvider = TranscriberProvider;

/** A chosen transcription provider and the key to call it with. */
export interface SttResolution {
  provider: ResolvedSttProvider;
  /** Absent for a provider that runs on this computer. */
  apiKey?: string;
}

const STT_KEYS: Record<ResolvedSttProvider, { envVar: string; label: string } | null> = {
  elevenlabs: { envVar: "ELEVENLABS_API_KEY", label: "ElevenLabs" },
  local: null,
};

/** One-line help for `--stt` / `-p` on transcribing commands. */
export const STT_OPTION_HELP =
  "Transcription provider: auto (default: ElevenLabs Scribe if ELEVENLABS_API_KEY is set, else Whisper on this computer), elevenlabs, local (free, no key; downloads about 250 MB on first use)";

/** One-line help for `--api-key` on transcribing commands. */
export const STT_KEY_OPTION_HELP = "ElevenLabs API key; or set ELEVENLABS_API_KEY (local transcription needs none)";

/** Names that used to work, with what to do instead. */
const RETIRED_STT_PROVIDERS: Readonly<Record<string, string>> = {
  openai:
    "OpenAI's Whisper API shuts down on 2027-02-26, and its replacements return no word timings; " +
    "use local (Whisper on this computer, free) or elevenlabs (ELEVENLABS_API_KEY).",
};

function validSttProviders(value: string): string {
  const retired = RETIRED_STT_PROVIDERS[value.trim().toLowerCase()];
  return `Valid: ${STT_PROVIDER_NAMES.join(", ")}.${retired ? ` ${retired}` : ""}`;
}

/** The one wording for a transcription provider name VibeFrame cannot use, wherever it was written. */
export function unknownSttProviderMessage(value: string): string {
  return `Invalid transcription provider: ${value}. ${validSttProviders(value)}`;
}

function isSttProviderName(value: string): value is SttProviderName {
  return (STT_PROVIDER_NAMES as readonly string[]).includes(value);
}

function isResolvedSttProvider(value: string): value is ResolvedSttProvider {
  return (TRANSCRIBER_PROVIDERS as readonly string[]).includes(value);
}

/** Validate a free-form `--stt <value>`; empty means `"auto"`. */
export function parseSttProviderName(value: string | undefined): SttProviderName {
  if (!value) return "auto";
  if (isSttProviderName(value)) return value;
  throw new Error(unknownSttProviderMessage(value));
}

/** The usage error for an invalid `--stt <value>`, or `undefined` when it is valid (or empty). */
export function sttOptionError(value: string | undefined): StructuredError | undefined {
  if (!value || isSttProviderName(value)) return undefined;
  return usageError(`Invalid transcription provider: ${value}`, validSttProviders(value));
}

/** {@link parseSttProviderName} for a CLI option: an invalid value exits with a usage error. */
export function sttOptionOrExit(value: string | undefined): SttProviderName {
  const invalid = sttOptionError(value);
  if (invalid) exitWithError(invalid);
  return parseSttProviderName(value);
}

export interface ResolveSttOptions {
  /** Explicit ElevenLabs key. With `"auto"` it chooses ElevenLabs. */
  apiKey?: string;
  /** Directory whose config.yaml / .env supply keys. */
  cwd?: string;
}

/** With `"auto"`, `--api-key` used to mean an OpenAI key. Never send one to ElevenLabs. */
function refuseOpenAIKey(apiKey: string): void {
  if (!/^sk-/.test(apiKey)) return;
  throw new Error(`The --api-key given looks like an OpenAI key. ${RETIRED_STT_PROVIDERS.openai}`);
}

/**
 * Pick a transcription provider: the named one, or for `"auto"` the first in
 * registry order that needs no key or has one. `undefined` when the named
 * provider has no key.
 */
export async function findSttProvider(
  preferred: string | undefined = "auto",
  options: ResolveSttOptions = {}
): Promise<SttResolution | undefined> {
  const name = parseSttProviderName(preferred);
  if (options.apiKey && name !== "local") refuseOpenAIKey(options.apiKey);
  const candidates =
    name === "auto" ? getProvidersFor("transcription").map((p) => p.name).filter(isResolvedSttProvider) : [name];
  for (const provider of candidates) {
    const key = STT_KEYS[provider];
    if (!key) return { provider };
    const apiKey = await getConfiguredApiKey(key.envVar, options.apiKey, { cwd: options.cwd });
    if (apiKey) return { provider, apiKey };
  }
  return undefined;
}

/**
 * Like {@link findSttProvider}, but a missing key throws {@link ApiKeyError}
 * (`API_KEY_MISSING`) before any provider call. Never prompts, so the CLI,
 * MCP tools, and pipelines fail the same way.
 */
export async function resolveSttProvider(
  preferred: string | undefined = "auto",
  options: ResolveSttOptions = {}
): Promise<SttResolution> {
  const found = await findSttProvider(preferred, options);
  if (found) return found;
  const { envVar, label } = keyOf(preferred);
  throw new ApiKeyError(envVar, label);
}

/**
 * {@link resolveSttProvider} for interactive CLI commands: when a named
 * provider's key is missing, a TTY user is asked for it (like
 * `requireApiKey`).
 */
export async function requireSttProvider(
  preferred: string | undefined = "auto",
  options: ResolveSttOptions = {}
): Promise<SttResolution> {
  const found = await findSttProvider(preferred, options);
  if (found) return found;
  const { envVar, label } = keyOf(preferred);
  return { provider: "elevenlabs", apiKey: await requireApiKey(envVar, label, options.apiKey) };
}

/** The key a provider that was not found is missing. Only ElevenLabs needs one. */
function keyOf(preferred: string): { envVar: string; label: string } {
  const key = isResolvedSttProvider(preferred) ? STT_KEYS[preferred] : null;
  if (!key) throw new Error(unknownSttProviderMessage(preferred));
  return key;
}

/** Human name of the model family behind a resolved provider, for progress lines. */
export function sttLabel(provider: ResolvedSttProvider): string {
  return provider === "elevenlabs" ? "ElevenLabs Scribe" : "Whisper (local)";
}

export interface TranscribeFileOptions extends SttResolution {
  language?: string;
  granularity?: TranscriptGranularity;
}

/** Transcribe `path` with the resolved provider. Failures come back as `status: "failed"` with an error kind. */
export async function transcribeAudioFile(
  path: string,
  options: TranscribeFileOptions
): Promise<TranscriptResult & { errorKind?: ProviderErrorKind; warnings?: string[] }> {
  try {
    const transcriber = await createTranscriber(options.provider, options.apiKey);
    const audio = new Uint8Array(await readFile(path));
    const name = basename(path);
    let downloaded: ModelDownloadEvent | undefined;
    const request = {
      audio,
      // A real extension helps the provider; temp files without one are sniffed from the bytes.
      filename: /\.(mp3|wav|m4a|mp4|ogg|flac|webm|mpeg|mpga)$/i.test(name) ? name : undefined,
      language: options.language,
      granularity: options.granularity,
    };
    const transcript = await transcriber.transcribeAudio(request, {
      onDownload: (event) => {
        downloaded = event;
        showModelDownload(event);
      },
    });
    // A retiring model still works; say so on every command that transcribes,
    // on stderr in human mode and in `warnings` for callers that put it in
    // their envelope.
    const warnings = retiringModelWarnings(findModel(options.provider, "transcription"));
    printWarnings(warnings);
    if (downloaded) {
      warnings.push(`Downloaded ${downloaded.label} (${megabytes(downloaded.totalBytes)}) for local transcription. This happens once.`);
    }
    return {
      id: `transcript-${Date.now()}`,
      status: "completed",
      fullText: transcript.text,
      detectedLanguage: transcript.language,
      segments: transcript.segments,
      words: transcript.words,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (error) {
    return {
      id: "",
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
      errorKind: isProviderError(error) ? error.kind : undefined,
    };
  }
}
