/**
 * @module generate/model
 * @description `vibe generate model` - a 3D model (GLB) from one image or several views, on fal.ai.
 */

import type { Command } from "commander";
import chalk from "chalk";
import { findModel, listModel3dChoices, listModels } from "@vibeframe/ai-providers";
import { hasConfiguredApiKey, requireApiKey } from "../../utils/api-key.js";
import { exitWithError, failureFromError, isJsonMode, outputSuccess, spinner as createSpinner, type ExecutorFailure } from "../output.js";
import { rejectControlChars, validateOutputPath } from "../validate.js";
import { checkModelRequest, executeGenerateModel, generatedModelData, type CheckedJob, type GenerateModelSuccess, type RunJobOptions } from "../_shared/model3d/generate.js";
import { modelSummaryLines } from "../_shared/model3d/inspect.js";
import { DEFAULT_MODEL3D_PROVIDER, MODEL3D_PROVIDER_ENV, MODEL3D_PROVIDER_LABELS } from "../_shared/model3d/jobs.js";

/** The models with their list price, for help text: "trellis $0.02 (default), tripo $0.4, ...". */
export function model3dChoices(): string {
  return listModel3dChoices()
    .map((m) => `${m.aliases?.[0] ?? m.id} $${m.price?.usd}${m.default ? " (default)" : ""}`)
    .join(", ");
}

/** The models that have a paid option, with what it adds, for help text: "meshy, +$0.2". */
export function model3dOptionChoices(option: "rig" | "detail"): string {
  return listModel3dChoices()
    .flatMap((m) => (m.price?.addOns?.[option] === undefined ? [] : [`${m.aliases?.[0] ?? m.id}, +$${m.price.addOns[option]}`]))
    .join("; ");
}

/** The model that takes several views and what it costs, for help text: "tripo, $0.4". */
export function viewsChoice(): string {
  return listModels({ kind: "model" })
    .flatMap((endpoint) => listModel3dChoices().filter((m) => m.id === endpoint.viewsOf).map((m) => `${m.aliases?.[0] ?? m.id}, $${endpoint.price?.usd}`))
    .join("; ");
}

/** What rigging a finished model costs, for help text: "$0.2". */
export const rigPrice = (): string => `$${findModel(DEFAULT_MODEL3D_PROVIDER, "rig")?.price?.usd}`;

export async function reportModel3dDryRun(command: string, startedAt: number, checked: CheckedJob, apiKey: string | undefined, data: Record<string, unknown>): Promise<void> {
  const envVar = MODEL3D_PROVIDER_ENV[checked.provider];
  const hasKey = await hasConfiguredApiKey(envVar, apiKey);
  outputSuccess({
    command,
    startedAt,
    dryRun: true,
    costUsd: checked.costUsd,
    warnings: hasKey ? [] : [`${envVar} is not set; the real run will fail until it is (vibe setup).`],
    data,
  });
}

export interface Model3dCommandRun {
  command: string;
  startedAt: number;
  checked: CheckedJob;
  /** The `--api-key` option. */
  apiKey?: string;
  text: { sending: string; working: string; done: string; failed: string };
  run: (job: Pick<RunJobOptions, "apiKey" | "take" | "onSubmitted" | "onProgress">) => Promise<GenerateModelSuccess | ExecutorFailure>;
}

/** Run a checked 3D request with a spinner, and report its result or exit with its failure. */
export async function runModel3dCommand({ command, startedAt, checked, apiKey, text, run }: Model3dCommandRun): Promise<void> {
  const { provider, spec } = checked;
  const key = await requireApiKey(MODEL3D_PROVIDER_ENV[provider], MODEL3D_PROVIDER_LABELS[provider], apiKey);
  const spinner = isJsonMode() ? null : createSpinner(`${text.sending} to ${spec.label}...`).start();
  const result = await run({
    apiKey: key,
    take: { via: "cli", command },
    onSubmitted: () => {
      if (spinner) spinner.text = `${spec.label} ${text.working} (this can take a few minutes)...`;
    },
    onProgress: (state) => {
      if (spinner && state.status === "completed") spinner.text = "Downloading the model...";
    },
  });
  if (!result.success) {
    spinner?.fail(text.failed);
    exitWithError(result.failure);
  }

  if (isJsonMode()) {
    outputSuccess({ command, startedAt, costUsd: result.costUsd, costEstimated: true, warnings: result.warnings, data: generatedModelData(result) });
    return;
  }
  if (result.status === "running") {
    spinner?.succeed(chalk.green(`${spec.label} accepted the job`));
    console.log(chalk.dim(`  Collect it with: ${result.statusCommand}`));
  } else {
    spinner?.succeed(chalk.green(text.done));
    if (result.inspection?.model) for (const line of modelSummaryLines(result.inspection.model)) console.log(line);
    console.log(chalk.green(`Output: ${result.outputPath}`));
    for (const clip of result.clips) console.log(chalk.green(`${clip.name}: ${clip.path}`));
  }
  for (const warning of result.warnings) console.log(chalk.yellow(warning));
}

export function registerModelCommand(parent: Command): void {
  parent
    .command("model")
    .description("Generate a 3D model (GLB) from an image, or from several views of one object, on fal.ai")
    .argument("<image>", "Image of one object or character, from the front when there are other views (PNG, JPEG, WebP, or a URL)")
    .option("-o, --output <path>", "Output file path (default: model.glb)")
    .option("--back <image>", `The same object from behind (${viewsChoice()} with any number of views)`)
    .option("--left <image>", "The same object's left side")
    .option("--right <image>", "The same object's right side")
    .option("-m, --model <model>", `Model: ${model3dChoices()}`)
    .option("--detail", `Ask for detailed geometry and textures (${model3dOptionChoices("detail")})`)
    .option("--rig", `Add a humanoid skeleton with walking and running clips (${model3dOptionChoices("rig")})`)
    .option("--no-wait", "Submit the job and return; collect it with vibe status job")
    .option("-k, --api-key <key>", "fal.ai API key (or set FAL_API_KEY env)")
    .option("--dry-run", "Check the request and show its price without running it")
    .action(async (image: string, options) => {
      const startedAt = Date.now();
      try {
        const { back, left, right } = options as { back?: string; left?: string; right?: string };
        for (const file of [image, back, left, right]) if (file !== undefined) rejectControlChars(file);
        if (options.output) validateOutputPath(options.output);
        const request = {
          image,
          back,
          left,
          right,
          output: options.output as string | undefined,
          model: options.model as string | undefined,
          rig: options.rig as boolean | undefined,
          detail: options.detail as boolean | undefined,
          cwd: process.cwd(),
        };
        const checked = await checkModelRequest(request);
        if (!checked.success) exitWithError(checked.failure);
        if (options.dryRun) {
          const { provider, spec, output, views } = checked;
          const params = { image: checked.image, views, provider, model: spec.id, rig: options.rig === true, detail: options.detail === true, output };
          await reportModel3dDryRun("generate model", startedAt, checked, options.apiKey, { params });
          return;
        }
        await runModel3dCommand({
          command: "generate model",
          startedAt,
          checked,
          apiKey: options.apiKey,
          text: {
            sending: checked.views ? "Sending the images" : "Sending the image",
            working: "is making the model",
            done: "3D model generated",
            failed: "3D generation failed",
          },
          run: (job) => executeGenerateModel({ ...request, ...job, output: checked.output, wait: options.wait }),
        });
      } catch (error) {
        exitWithError(failureFromError(error, "3D generation failed"));
      }
    });
}
