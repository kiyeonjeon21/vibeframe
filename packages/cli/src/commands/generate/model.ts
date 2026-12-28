/**
 * @module generate/model
 * @description `vibe generate model` - a 3D model (GLB) from one image, on fal.ai.
 */

import type { Command } from "commander";
import chalk from "chalk";
import { listModels } from "@vibeframe/ai-providers";
import { hasConfiguredApiKey, requireApiKey } from "../../utils/api-key.js";
import { exitWithError, failureFromError, isJsonMode, outputSuccess, spinner as createSpinner } from "../output.js";
import { rejectControlChars, validateOutputPath } from "../validate.js";
import { checkModelRequest, executeGenerateModel, generatedModelData } from "../_shared/model3d/generate.js";
import { modelSummaryLines } from "../_shared/model3d/inspect.js";
import { MODEL3D_PROVIDER_ENV, MODEL3D_PROVIDER_LABELS } from "../_shared/model3d/jobs.js";

/** The models with their list price, for help text: "trellis $0.02 (default), tripo $0.4, ...". */
export function model3dChoices(): string {
  return listModels({ kind: "model" })
    .map((m) => `${m.aliases?.[0] ?? m.id} $${m.price?.usd}${m.default ? " (default)" : ""}`)
    .join(", ");
}

export function registerModelCommand(parent: Command): void {
  parent
    .command("model")
    .description("Generate a 3D model (GLB) from an image, on fal.ai")
    .argument("<image>", "Image of one object or character (PNG, JPEG, WebP, or a URL)")
    .option("-o, --output <path>", "Output file path (default: model.glb)")
    .option("-m, --model <model>", `Model: ${model3dChoices()}`)
    .option("--rig", "Add a humanoid skeleton with walking and running clips (meshy, +$0.2)")
    .option("--no-wait", "Submit the job and return; collect it with vibe status job")
    .option("-k, --api-key <key>", "fal.ai API key (or set FAL_API_KEY env)")
    .option("--dry-run", "Check the request and show its price without running it")
    .action(async (image: string, options) => {
      const startedAt = Date.now();
      try {
        rejectControlChars(image);
        if (options.output) validateOutputPath(options.output);
        const request = { image, output: options.output as string | undefined, model: options.model as string | undefined, rig: options.rig as boolean | undefined, cwd: process.cwd() };
        const checked = await checkModelRequest(request);
        if (!checked.success) exitWithError(checked.failure);
        const { provider, spec, costUsd } = checked;
        const envVar = MODEL3D_PROVIDER_ENV[provider];
        if (options.dryRun) {
          const hasKey = await hasConfiguredApiKey(envVar, options.apiKey);
          outputSuccess({
            command: "generate model",
            startedAt,
            dryRun: true,
            costUsd,
            warnings: hasKey ? [] : [`${envVar} is not set; the real run will fail until it is (vibe setup).`],
            data: { params: { image: checked.image, provider, model: spec.id, rig: options.rig === true, output: checked.output } },
          });
          return;
        }

        const apiKey = await requireApiKey(envVar, MODEL3D_PROVIDER_LABELS[provider], options.apiKey);
        const spinner = isJsonMode() ? null : createSpinner(`Sending the image to ${spec.label}...`).start();
        const result = await executeGenerateModel({
          ...request,
          output: checked.output,
          wait: options.wait,
          apiKey,
          take: { via: "cli", command: "generate model" },
          onSubmitted: () => {
            if (spinner) spinner.text = `${spec.label} is making the model (this can take a few minutes)...`;
          },
          onProgress: (state) => {
            if (spinner && state.status === "completed") spinner.text = "Downloading the model...";
          },
        });
        if (!result.success) {
          spinner?.fail("3D generation failed");
          exitWithError(result.failure);
        }

        if (isJsonMode()) {
          outputSuccess({ command: "generate model", startedAt, costUsd: result.costUsd, costEstimated: true, warnings: result.warnings, data: generatedModelData(result) });
          return;
        }
        if (result.status === "running") {
          spinner?.succeed(chalk.green(`${spec.label} accepted the job`));
          console.log(chalk.dim(`  Collect it with: ${result.statusCommand}`));
        } else {
          spinner?.succeed(chalk.green("3D model generated"));
          if (result.inspection?.model) for (const line of modelSummaryLines(result.inspection.model)) console.log(line);
          console.log(chalk.green(`Output: ${result.outputPath}`));
          for (const clip of result.clips) console.log(chalk.green(`${clip.name}: ${clip.path}`));
        }
        for (const warning of result.warnings) console.log(chalk.yellow(warning));
      } catch (error) {
        exitWithError(failureFromError(error, "3D generation failed"));
      }
    });
}
