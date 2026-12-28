---
type: Guide
title: "3D Models"
description: "Generating a 3D model (GLB) from one or several images, checking, turning and editing it, and giving a character a skeleton: what each command does, what it costs, and what each issue means."
tags: [3d, generate, rig, inspect, edit]
---

# 3D Models

`vibe generate model` makes a 3D model from one or several images on fal.ai, and `vibe generate rig` gives a character a skeleton with walking and running clips.
Both cost money.
`vibe inspect model` checks a 3D model file on your machine, and `vibe edit model` makes a smaller, turned or resized copy of it.
Those two are free, need no key, and open nothing but the file you name.

```bash
vibe generate model robot.png -o robot.glb --dry-run   # the price, nothing sent
vibe generate model robot.png -o robot.glb
vibe inspect model robot.glb          # a summary
vibe inspect model robot.glb --json   # the full report
vibe edit model robot.glb -o robot-stage.glb --height 1.8 --origin ground
```

This is the first part of 3D support, and it is experimental.
To put a model in a video, describe the shot as a [stage](stage.md).
VibeFrame does not repair 3D models.

## From pictures to a walking character

```bash
# 1. Pictures to a model: $0.40
vibe generate model front.png --back back.png --left left.png -o hero.glb

# 2. Turn it to face +Z, and give it a real height: free
vibe edit model hero.glb --turn -90 --height 1.7 --origin ground -o hero-front.glb

# 3. A skeleton with clips: $0.20
vibe generate rig hero-front.glb -o hero-rigged.glb

# 4. The name of the walking clip, for the stage file: free
vibe inspect model hero-rigged-walking.glb

# 5. The shot: free
vibe scene add hero --project demo --stage hero.stage.json
```

The turn in step 2 is for a model that faces +X; see [turning](#turning) for the others.
Add `--dry-run` to steps 1 and 3 to see the price first.
In step 5, the [stage](stage.md) names `hero-rigged-walking.glb` and the clip from step 4.

With `--detail`, Tripo makes far more triangles than a video needs: a humanoid robot from a front and a back came as 5 million triangles in a 166 MB file.
Give step 2 `--max-triangles 300000` as well; the same robot then was 24 MB and kept its details.

### What was tried with the real provider

`trellis`, `tripo` with a front, a back and `--detail`, and `vibe generate rig` with `--fingers` were run on fal.
These parts were only tested against a fake network:

- left and right views
- `tripo` and `meshy` with one image, and `meshy` with `--rig`

fal's page gives the order of the views as front, left, back, right, but not how to mark one that is missing.
VibeFrame sends the views you give in that order without gaps, so whether a front, a back and a right are read as such is not known.
Giving all four avoids the question.

The rigging run took 149 s and gave a skeleton of 52 joints, with the clips `Walking` (1.03 s) and `Running` (0.63 s).
The robot in it wore a backpack, which the skeleton bent by up to 77 mm while it walked: hard parts that hang on a body can bend with it.
[The robot in the alley](examples/robot-alley/README.md) shows the whole path, with its costs.

## Generating

`vibe generate model` takes an image of a single object or character: a PNG, JPEG or WebP file, or a URL.
To start from words, make the image first with `vibe generate image`.
It needs `FAL_API_KEY`.

| `--model` | What it is for | List price |
| --- | --- | --- |
| `trellis` (default) | A quick draft | $0.02 |
| `tripo` | Several views, and with `--detail` detailed geometry and textures | $0.40, with `--detail` $0.65 |
| `meshy` | A textured model, and with `--rig` a character that can move | $1.20, with `--rig` $1.40 |

- `--back`, `--left` and `--right` are pictures of the same object from its other sides; the first image is then its front.
  Give any of them, for the same $0.40 whatever the count.
  Only `tripo` takes them, and it is chosen when you name no model.
- `--detail` asks for detailed geometry and textures, for $0.65 with one image or several.
  It is also `tripo` only, and chooses it the same way.
- A model that cannot do what you ask is refused before anything is sent, and the error names one that can.
- `--rig` adds a humanoid skeleton, and saves two more files beside the model: `<name>-walking.glb` and `<name>-running.glb`.
  It works for figures that look like a person standing, not for animals or objects.
  It is for `meshy`; to add a skeleton to a model you already have, use [`vibe generate rig`](#rigging).
- A local image is uploaded to fal's storage; see [privacy](privacy.md).
- The finished file is inspected, and `--json` has that report under `inspection`.
- Every run leaves a [take](take-graph.md) with its price, which is the catalog's list price: fal does not report the charge on the job.
- The job is recorded in `.vibeframe/jobs` before the wait begins.
  With `--no-wait`, or when the wait is cut short, collect the model with the `vibe status job` command it prints, at no further cost.
- Generated models have no real size, so set one: `vibe edit model robot.glb --height 1.8 --origin ground`.

## Rigging

`vibe generate rig` adds a humanoid skeleton with walking and running clips to a GLB you already have, for $0.20.
It runs Meshy's rigging on fal, and needs `FAL_API_KEY`.

```bash
vibe generate rig hero-front.glb --dry-run   # the checks and the price, nothing sent
vibe generate rig hero-front.glb -o hero-rigged.glb
```

It saves three files:

| File | What it holds |
| --- | --- |
| `hero-rigged.glb` | The character with its skeleton. |
| `hero-rigged-walking.glb` | The same character with a walking clip. |
| `hero-rigged-running.glb` | The same character with a running clip. |

Without `-o` the first is `<name>-rigged.glb` beside the source.
Read the name of a clip with `vibe inspect model hero-rigged-walking.glb` before you use it in a stage.

Two things are not checked, so look at the model first:

- The character must face +Z, or its legs bend sideways. [Turn it](#turning) if it faces elsewhere.
- It must be a humanoid with separate arms and legs, or the provider refuses it.

These are refused before anything is sent:

- a file that is not a GLB, or one in which `vibe inspect model` finds errors
- a model that already has a skeleton
- a model with no height
- a model that is not 0.5 to 3 m high, unless you give the character's height with `--height`

Inside that range the model's own height is sent.
A generated model has no real size and can fall inside that range by chance, so set its height with `vibe edit model` first, or give `--height`.
`--fingers` also gives the hands finger bones.

The GLB is uploaded to fal's storage; see [privacy](privacy.md).
The job is recorded, waited for and collected like that of `vibe generate model`, `--no-wait` included, and its [take](take-graph.md) names the source model.
A job the provider reports as failed is recorded with a cost of 0.

## The format

Only GLB (binary glTF 2.0) is read, because it holds the geometry, textures, skeletons and clips in one file.
Export `.gltf`, `.fbx`, `.obj` or `.blend` files as one `.glb` with embedded textures first.
glTF measures in meters, with +Y up.

## What it reports

The `model` part of the report describes the default scene:

| Field | Meaning |
| --- | --- |
| `meshes`, `triangles`, `vertices` | What is drawn, each instance counted. |
| `bounds` | The box around the scene in meters, at rest. For a skinned model it assumes the rest pose is the bind pose. |
| `materials`, `textures` | The count, and each texture's type and size in pixels. |
| `skins` | Each skeleton and its number of joints. |
| `animations` | Each clip's name and length in seconds. |
| `extensionsUsed`, `extensionsRequired` | The glTF extensions a viewer meets, or must support. |
| `externalUris` | Files the model needs beside it. |

The lists show at most 100 entries; the counts are complete.

## The issues

| Code | Severity | Meaning |
| --- | --- | --- |
| `GLTF_*` | error, warning or info | A finding of the [Khronos glTF validator](https://github.com/KhronosGroup/glTF-Validator), with its own code, counted once per code. |
| `MODEL_EXTERNAL_FILES` | error | Buffers or textures are outside the file. They are named, never opened. |
| `MODEL_EMPTY` | error | The default scene draws no triangles. |
| `MODEL_BOUNDS_INVALID` | error | A transform or vertex range is not a finite number. |
| `MODEL_UNREADABLE` | error | The glTF data cannot be read. |
| `MODEL_SCALE` | warning | The longest side is under 1 cm or over 100 m, which usually means another unit. |
| `MODEL_HEAVY` | warning | More than 1,000,000 triangles. |

`status` is `fail` with any error, `warn` with any warning, else `pass`, and the command exits with 1 on `fail`.
A validator error does not always show on screen: it means the file breaks the specification, and another tool may refuse it.

## Editing

`vibe edit model` writes a new GLB and never changes the source.
Give at least one of these:

| Option | What it does |
| --- | --- |
| `--max-triangles <count>` | Simplifies the geometry until about that many triangles are drawn, and stops earlier, with a warning, when a surface would move by more than 5% of its mesh. A model already below it keeps its geometry. |
| `--turn <degrees>` | Turns the model about the vertical axis, skeleton and clips included. See below. |
| `--height <meters>` | Scales the whole model, skeleton and clips included, to that height. |
| `--origin ground` or `center` | Centers the model, standing on y = 0 or with its middle at the origin. |

The new file is inspected, and `--json` has that report under `inspection` beside the sizes `before` and `after`.
Without `-o` the result is `<name>-edited.glb` beside the source.
An existing file of that name is replaced.

- The more triangles you remove, the more the shape changes, so look at the result.
- A model compressed with meshopt is written uncompressed. Draco compression is refused.
- Textures are not touched.
- Data of glTF extensions the command does not know is left out, with a warning.
- The height is the one at rest. A clip can move a character out of its box.

### Turning

`--turn` takes any number of degrees.
A positive turn is counterclockwise seen from above.
Take a model 3 m wide (X) and 1 m deep (Z), with a nose that points to +X:

| Command | The nose points to | Size in X and Z |
| --- | --- | --- |
| before | +X | 3 m and 1 m |
| `--turn 90` | -Z | 1 m and 3 m |
| `--turn -90` | +Z | 1 m and 3 m |
| `--turn 180` | -X | 3 m and 1 m |

To make a character face +Z for rigging:

| It faces | Use |
| --- | --- |
| +X | `--turn -90` |
| -X | `--turn 90` |
| -Z | `--turn 180` |

- `--height` and `--origin` apply to the turned model, so it is centered by the box it has after the turn.
- With a skeleton, the drawn figure turns, at rest and in its clips.
  The command measures the new file before it saves it: a model that would not be drawn turned is refused, and nothing is written.

## From agents and workflows

The same commands are the `generate_model`, `generate_rig`, `inspect_model` and `edit_model` MCP tools, and the `model.generate`, `model.rig`, `model.inspect` and `model.edit` operations of the experimental [execution layer](execution-layer.md).
`model.generate` and `model.rig` run only as durable jobs, behind the policy and the budget; the clips of a rigged model stay in the job's artifact store.
`model.edit` refuses an output that already exists.
None of these operations needs FFmpeg.
`model.inspect` completes even when the model has errors: read `result.status` for the verdict.
