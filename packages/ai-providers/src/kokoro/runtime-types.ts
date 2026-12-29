/**
 * Internal contract for the Kokoro model instance - narrowed to what we use
 * so the provider stays unit-testable without pulling the full transformers.js
 * type graph into the dependency surface.
 */
export interface KokoroModel {
  generate(
    text: string,
    options: { voice?: string; speed?: number },
  ): Promise<{ toWav(): ArrayBuffer; audio?: Float32Array; sampling_rate?: number }>;
}

export interface KokoroLoadOptions {
  dtype?: "fp32" | "fp16" | "q8" | "q4" | "q4f16";
  device?: "wasm" | "webgpu" | "cpu" | null;
  progress_callback?: (event: unknown) => void;
}

export interface KokoroFactory {
  from_pretrained(
    modelId: string,
    options?: KokoroLoadOptions,
  ): Promise<KokoroModel>;
}
