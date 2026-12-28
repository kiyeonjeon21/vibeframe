/**
 * Local inspection of a 3D model file (GLB): the Khronos glTF validator plus
 * the checks it does not make (files the model needs beside it, an empty
 * scene, a size in meters that looks like another unit, very heavy geometry).
 * Free, keyless and offline: a model's external references are reported,
 * never opened.
 *
 * The one executor behind `vibe inspect model`, the `inspect_model` tool and
 * the `model.inspect` operation.
 */

import { readFile, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import type { ValidatorMessage } from "gltf-validator";

import { executorFailure, notFoundError, usageError, type ExecutorFailure } from "../../output.js";
import { describeGlb, type Model3dFacts } from "./glb.js";
import { agentReviewAction, buildReviewReport, scoreIssues, statusFromIssues, type ReviewIssue, type ReviewReport, type ReviewSeverity } from "../review-report.js";

/** The largest file inspected; it is read into memory whole. */
export const MAX_MODEL_BYTES = 512 * 1024 * 1024;
/** Above this a model is slow to load and render in a browser. */
export const HEAVY_TRIANGLES = 1_000_000;
/** glTF is in meters. A model whose longest side is outside this range was probably exported in another unit. */
export const PLAUSIBLE_SIZE_M = { min: 0.01, max: 100 } as const;

const ISSUES_PER_PASS = 200;
const SEVERITIES: readonly ReviewSeverity[] = ["error", "warning", "info", "info"];

export interface ModelInspection extends Omit<ReviewReport, "project" | "mode"> {
  mode: "model";
  /** Absolute path of the inspected file. */
  file: string;
  bytes: number;
  /** What the file holds; null when its container or JSON cannot be read. */
  model: Model3dFacts | null;
}

interface FoundIssue {
  message: ValidatorMessage;
  count: number;
  /** True when the validator stopped counting this kind. */
  more: boolean;
}

/**
 * The validator's findings by code. It stops at a number of issues, and one
 * noisy warning can use them all up before an error is reached, so a pass
 * that was cut short is repeated without the codes already seen.
 */
async function validatorFindings(bytes: Uint8Array): Promise<FoundIssue[]> {
  const { default: validator } = await import("gltf-validator");
  const found = new Map<string, FoundIssue>();
  for (;;) {
    const { issues } = await validator.validateBytes(bytes, { maxIssues: ISSUES_PER_PASS, ignoredIssues: [...found.keys()] });
    const seen = found.size;
    for (const message of issues.messages) {
      const known = found.get(message.code);
      if (known) known.count += 1;
      else found.set(message.code, { message, count: 1, more: issues.truncated });
    }
    if (!issues.truncated || found.size === seen) return [...found.values()];
  }
}

function validatorIssue({ message, count, more }: FoundIssue, file: string): ReviewIssue {
  const where = message.pointer ? ` at ${message.pointer}` : message.offset !== undefined ? ` at byte ${message.offset}` : "";
  const times = count > 1 || more ? ` (${count}${more ? " or more" : ""} times; first${where})` : where ? ` (${where.trim()})` : "";
  return { severity: SEVERITIES[message.severity], code: `GLTF_${message.code}`, message: `${message.message}${times}`, file, fixOwner: "host-agent" };
}

const meters = (value: number): string => `${Number(value.toPrecision(3))} m`;

/** The checks beyond the glTF specification. */
function factIssues(model: Model3dFacts, file: string): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const add = (severity: ReviewSeverity, code: string, message: string, suggestedFix: string) =>
    issues.push({ severity, code, message, file, fixOwner: "host-agent", suggestedFix });

  if (model.externalUris.count > 0) {
    const names = model.externalUris.items.slice(0, 3).join(", ");
    const rest = model.externalUris.count > 3 ? ` and ${model.externalUris.count - 3} more` : "";
    add("error", "MODEL_EXTERNAL_FILES", `The model needs files beside it: ${names}${rest}.`, "Export it again as one GLB with its buffers and textures embedded.");
  }
  if (model.triangles === 0) {
    add("error", "MODEL_EMPTY", "The model's default scene draws no triangles.", "Export the meshes as triangles, in the default scene.");
  }
  if (model.bounds) {
    const longest = Math.max(...model.bounds.size);
    if (!Number.isFinite(longest)) {
      add("error", "MODEL_BOUNDS_INVALID", "The model's size is not a finite number: a node transform or a vertex range is broken.", "Apply or reset the transforms and export it again.");
    } else if (longest > PLAUSIBLE_SIZE_M.max || longest < PLAUSIBLE_SIZE_M.min) {
      add(
        "warning",
        "MODEL_SCALE",
        `The model's longest side is ${meters(longest)}. glTF is in meters, so it was probably exported in another unit.`,
        "Scale it to its real height: vibe edit model <file> --height <meters>.",
      );
    }
  }
  if (model.triangles > HEAVY_TRIANGLES) {
    add("warning", "MODEL_HEAVY", `The model draws ${model.triangles.toLocaleString("en-US")} triangles, which is slow to load and render.`, `Simplify it: vibe edit model <file> --max-triangles ${HEAVY_TRIANGLES}.`);
  }
  return issues;
}

/** Inspect a GLB file. Fails when there is no GLB to inspect; a broken GLB succeeds with a report of status `fail`. */
export async function executeInspectModel(options: { file: string }): Promise<{ success: true; inspection: ModelInspection } | ExecutorFailure> {
  const file = resolve(options.file);
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return executorFailure(notFoundError(options.file));
  if (info.size > MAX_MODEL_BYTES) {
    return executorFailure(usageError(`${options.file} is ${Math.round(info.size / 1024 / 1024)} MB; the limit is ${MAX_MODEL_BYTES / 1024 / 1024} MB.`, "Simplify the model or shrink its textures first."));
  }
  const bytes = await readFile(file);
  if (bytes.toString("latin1", 0, 4) !== "glTF") {
    return executorFailure(usageError(`${options.file} is not a GLB file.`, "Only GLB (binary glTF 2.0) is read. Export .gltf, .fbx, .obj or .blend as a single .glb with embedded textures."));
  }

  const name = basename(file);
  const model = describeGlb(bytes) ?? null;
  const issues = [...(await validatorFindings(bytes)).map((found) => validatorIssue(found, name)), ...(model ? factIssues(model, name) : [])];
  // The readers are separate: never report a file neither could describe as sound.
  if (!model && !issues.some((issue) => issue.severity === "error")) {
    issues.push({ severity: "error", code: "MODEL_UNREADABLE", message: "The model's glTF data cannot be read.", file: name, fixOwner: "host-agent", suggestedFix: "Export it again as glTF 2.0 binary." });
  }
  const order: ReviewSeverity[] = ["error", "warning", "info"];
  issues.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));

  // Validator warnings are mostly harmless on screen, so they are reported without asking anyone to redo the model.
  const toFix = issues.filter((issue) => issue.severity === "error" || (issue.severity === "warning" && issue.code.startsWith("MODEL_")));
  const report = buildReviewReport({ project: dirname(file), mode: "model", status: statusFromIssues(issues), score: scoreIssues(issues), issues, retryWith: [] });
  const inspection: ModelInspection = {
    schemaVersion: report.schemaVersion,
    kind: report.kind,
    mode: "model",
    status: report.status,
    score: report.score,
    issues: report.issues,
    summary: report.summary,
    retryWith: report.retryWith,
    sourceReports: report.sourceReports,
    nextActions:
      toFix.length > 0
        ? [
            agentReviewAction({
              label: "Fix the model",
              agentPrompt: `Fix these issues in ${file}, with \`vibe edit model\` for size and triangle count or a 3D tool such as Blender for the rest, export one GLB, and run \`vibe inspect model\` on it again: ${toFix.map((issue) => issue.code).join(", ")}`,
              reason: "The right height or triangle count, and any repair, depend on what the model is for.",
              sourceIssueCodes: toFix.map((issue) => issue.code),
            }),
          ]
        : [],
    file,
    bytes: bytes.length,
    model,
  };
  return { success: true, inspection };
}

/** The model in a few lines for people: geometry, size, textures, skeletons and clips. */
export function modelSummaryLines(model: Model3dFacts): string[] {
  const clips = model.animations.items.slice(0, 8).map((clip) => `${clip.name ?? "(unnamed)"} ${Number(clip.durationSec.toFixed(2))}s`);
  if (model.animations.count > clips.length) clips.push(`${model.animations.count - clips.length} more`);
  const sizes = [...new Set(model.textures.items.map((texture) => (texture.width && texture.height ? `${texture.width}x${texture.height}` : "unknown size")))].slice(0, 4);
  return [
    `Geometry: ${model.triangles.toLocaleString("en-US")} triangles, ${model.vertices.toLocaleString("en-US")} vertices, ${model.meshes} mesh(es)`,
    ...(model.bounds ? [`Size: ${model.bounds.size.map(meters).join(" x ")} (width x height x depth)`] : []),
    `Materials: ${model.materials}, textures: ${model.textures.count}${sizes.length > 0 ? ` (${sizes.join(", ")})` : ""}`,
    ...(model.skins.count > 0 ? [`Skeletons: ${model.skins.items.slice(0, 4).map((skin) => `${skin.joints} joints`).join(", ")}`] : []),
    ...(clips.length > 0 ? [`Animations: ${clips.join(", ")}`] : []),
  ];
}
