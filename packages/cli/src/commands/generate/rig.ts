/**
 * @module generate/rig
 * @description `vibe generate rig` - a humanoid skeleton with walking and running clips for a 3D model (GLB), on fal.ai.
 */

import type { Command } from "commander";
import { exitWithError, failureFromError } from "../output.js";
import { rejectControlChars, validateOutputPath } from "../validate.js";
import { rigPrice } from "../_shared/model3d/choices.js";
import { model3dClipPaths } from "../_shared/model3d/jobs.js";
import { checkRigRequest, executeGenerateRig, RIG_HEIGHT_M, RIG_NOTE } from "../_shared/model3d/rig.js";
import { reportModel3dDryRun, runModel3dCommand } from "./model.js";

export function registerRigCommand(parent: Command): void {
  parent
    .command("rig")
    .description(`Add a humanoid skeleton with walking and running clips to a 3D model (GLB), on fal.ai (${rigPrice()})`)
    .argument("<model>", "3D model file of a character without a skeleton (.glb)")
    .option("-o, --output <path>", "Output file path (default: <name>-rigged.glb); its clips are saved beside it, with -walking and -running added to the name")
    .option("--height <meters>", `How tall the character is (default: the model's own height, when it is ${RIG_HEIGHT_M.min} to ${RIG_HEIGHT_M.max} m)`)
    .option("--fingers", "Give the hands finger bones")
    .option("--no-wait", "Submit the job and return; collect it with vibe status job")
    .option("-k, --api-key <key>", "fal.ai API key (or set FAL_API_KEY env)")
    .option("--dry-run", "Check the request and show its price without running it")
    .addHelpText("after", `\n${RIG_NOTE}\n`)
    .action(async (model: string, options) => {
      const startedAt = Date.now();
      try {
        rejectControlChars(model);
        if (options.output) validateOutputPath(options.output);
        const request = {
          model,
          output: options.output as string | undefined,
          height: options.height === undefined ? undefined : Number(options.height),
          fingers: options.fingers === true,
          cwd: process.cwd(),
        };
        const checked = await checkRigRequest(request);
        if (!checked.success) exitWithError(checked.failure);
        const { provider, spec, source, output, height } = checked;
        if (options.dryRun) {
          const params = { source, provider, model: spec.id, height, fingers: request.fingers, output, clips: model3dClipPaths(output) };
          await reportModel3dDryRun("generate rig", startedAt, checked, options.apiKey, { params, note: RIG_NOTE });
          return;
        }
        await runModel3dCommand({
          command: "generate rig",
          startedAt,
          checked,
          apiKey: options.apiKey,
          text: { sending: "Sending the model", working: "is rigging the model", done: "3D model rigged", failed: "Rigging failed" },
          run: (job) => executeGenerateRig({ ...request, ...job, output, wait: options.wait }),
        });
      } catch (error) {
        exitWithError(failureFromError(error, "Rigging failed"));
      }
    });
}
