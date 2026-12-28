---
type: Guide
title: "3D Models"
description: "Checking a 3D model file (GLB) with vibe inspect model: what it reports, what each issue means, and what it does not do."
tags: [3d, inspect]
---

# 3D Models

`vibe inspect model` checks a 3D model file on your machine.
It is free, needs no key, and opens nothing but the file you name.

```bash
vibe inspect model robot.glb          # a summary
vibe inspect model robot.glb --json   # the full report
```

This is the first part of 3D support, and it is experimental.
VibeFrame does not generate, repair or render 3D models today.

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

## From agents and workflows

The same check is the `inspect_model` MCP tool and the `model.inspect` operation of the [execution layer](execution-layer.md).
The operation needs no FFmpeg, and completes even when the model has errors: read `result.status` for the verdict.
