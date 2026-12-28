---
type: Guide
title: "3D Models"
description: "Checking and editing a 3D model file (GLB) with vibe inspect model and vibe edit model: what they report, what each issue means, and what they do not do."
tags: [3d, inspect, edit]
---

# 3D Models

`vibe inspect model` checks a 3D model file on your machine, and `vibe edit model` makes a smaller or resized copy of it.
Both are free, need no key, and open nothing but the file you name.

```bash
vibe inspect model robot.glb          # a summary
vibe inspect model robot.glb --json   # the full report
vibe edit model robot.glb -o robot-stage.glb --height 1.8 --origin ground
```

This is the first part of 3D support, and it is experimental.
To put a model in a video, describe the shot as a [stage](stage.md).
VibeFrame does not generate or repair 3D models today.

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

## From agents and workflows

The same commands are the `inspect_model` and `edit_model` MCP tools, and the `model.inspect` and `model.edit` operations of the [execution layer](execution-layer.md).
`model.edit` refuses an output that already exists.
Neither operation needs FFmpeg.
`model.inspect` completes even when the model has errors: read `result.status` for the verdict.
