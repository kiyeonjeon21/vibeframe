/**
 * The Hyperframes renderer, loaded when a command first needs it. Loading it
 * takes a tenth of a second, and an install without optional packages may lack
 * part of it; neither should touch commands that do not render or lint.
 */

import type * as Producer from "@hyperframes/producer";

export type { PreparedHyperframeLintInput, RenderConfigInput, RenderJob } from "@hyperframes/producer";

export async function loadHyperframes(): Promise<typeof Producer> {
  try {
    return await import("@hyperframes/producer");
  } catch (error) {
    throw describeLoadError(error);
  }
}

export function describeLoadError(error: unknown): unknown {
  const missing =
    error instanceof Error && (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND"
      ? /Cannot find (?:package|module) '([^']+)'/.exec(error.message)?.[1]
      : undefined;
  if (!missing) return error;
  return new Error(
    `The renderer (Hyperframes) is not completely installed: "${missing}" is missing. Reinstall the CLI: npm install -g @vibeframe/cli`,
    { cause: error }
  );
}
