---
type: Guide
title: "3D Stages"
description: "Describing a 3D shot as a .stage.json file (GLB models, camera keys, lights) and rendering it as a scene of a VibeFrame project."
tags: [3d, stage, scene, render]
---

# 3D Stages

A stage is one 3D shot written as a JSON file: which models are in it, where they stand, how the camera moves, and the lights.
`vibe scene add --stage` turns it into a scene of a project, and `vibe render` draws it with the other scenes.
It is free, needs no key, and works offline after the project is set up.

This is experimental: the file format can change while its `version` is `"0"`.

## From a model to a video

```bash
vibe inspect model robot.glb                    # its size, and the names of its clips
vibe edit model robot.glb -o robot-stage.glb --height 1.8 --origin ground
vibe init demo --profile full
vibe scene add hero --project demo --stage hero.stage.json --headline "Meet the robot"
vibe render demo --gpu
vibe inspect render demo --cheap
```

With `hero.stage.json` beside the model:

```json
{
  "version": "0",
  "duration": 5,
  "background": "#0d1420",
  "ground": { "color": "#2b3648" },
  "models": [{ "src": "robot-stage.glb", "clip": { "name": "walk" } }],
  "camera": [
    { "time": 0, "position": [-3, 1.4, 4.5], "target": [0, 0.9, 0] },
    { "time": 5, "position": [3, 1.8, 4.5], "target": [0, 0.9, 0] }
  ],
  "lights": [{ "type": "directional", "position": [3, 5, 3], "color": "#ffe2b8", "intensity": 4, "shadow": true }]
}
```

For a second shot of the same robot, write another stage file with another camera and add it as another scene.
The model is copied into the project once.
After you change a stage file, run the same `scene add` with `--force`.

## The file

Positions are in meters with +Y up, as in glTF, and angles are in degrees.
Colors are written `#rrggbb`.
An unknown member is refused.

| Member | Meaning |
| --- | --- |
| `version` | `"0"`. |
| `duration` | The shot's length in seconds. `--duration` or a longer narration can make the scene longer; the last camera key then holds. |
| `background` | The color behind everything. |
| `ambient` | The strength of a soft light from all around. Default 0.4. |
| `ground` | A flat floor at y = 0 that shows shadows, with a `color` and a `radius` (default 50). No floor without it. |
| `models` | One to 100 models. |
| `camera` | One or more camera keys. |
| `lights` | Up to 16 lights. Default: one directional light with a shadow. |

### Models

| Member | Meaning |
| --- | --- |
| `src` | The `.glb` file, relative to the stage file. |
| `position`, `rotation`, `scale` | Where it stands, its turn about x, y and z, and one scale for all axes. |
| `path` | Movement instead of `position` and `rotation`: keys with a `time`, a `position`, and optionally a `rotation` and an `ease`. |
| `clip` | The animation clip to play: `name`, and optionally `offset` (seconds into the clip), `speed`, and `loop` (default true). |
| `sha256` | Optional. The file must have exactly these bytes. |

A walk clip usually walks on the spot, so give the model a `path` to move it.

### Camera

Each key has a `time`, a `position`, a `target` to look at, and optionally `fov` (vertical, in degrees, default 35) and `ease`.
The camera moves from one key to the next and holds the first and the last.
`ease` shapes the way to its key: `linear`, `in`, `out`, or `in-out` (the default).

### Lights

- `directional`: light from one side, like the sun. Only the direction of `position` matters. `shadow: true` makes the models cast shadows.
- `point`: a lamp at `position`, which gets weaker with distance and casts no shadow.

Both take a `color` and an `intensity`.

## Rendering

- Without `--gpu` the frames are drawn in software, which gives the same frames each time on one computer and is slow for 3D.
- `vibe render --gpu` uses this computer's GPU when Chrome can. On an Apple M4 it made a 4 second 1080p project in 10 seconds instead of 47. The pixels differ slightly from the software ones.
- A render fails when a stage cannot load, instead of giving a video with a blank scene.
- Chrome keeps at most 16 3D canvases, so keep a project to 16 stage scenes.
- A stage fills the scene. It replaces the style preset, and cannot be combined with `--visuals` or `--lottie`. `--headline`, `--kicker` and narration work.

Models compressed with Draco or with KTX2 textures are refused; meshopt works.
Check a model first with [`vibe inspect model`](models-3d.md).
