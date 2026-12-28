---
type: Guide
title: "3D Stages"
description: "Describing a 3D shot as a .stage.json file (GLB models, camera keys, lights, sky and film look) and rendering it as a scene of a VibeFrame project."
tags: [3d, stage, scene, render]
---

# 3D Stages

A stage is one 3D shot written as a JSON file: which models are in it, where they stand, how the camera moves, the lights, what is around them, and how it is filmed.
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
[The robot in the alley](examples/robot-alley/README.md) has two longer stage files, with several shots in each.

A character without a clip gets one from [`vibe generate rig`](models-3d.md#rigging), which costs $0.20 and needs a humanoid that faces +Z.
It saves the walking character as its own file, so name that file as `src`, and as `clip` the name `vibe inspect model` shows for it:

```bash
vibe generate rig robot-stage.glb -o robot-rigged.glb
vibe inspect model robot-rigged-walking.glb     # the name of the walking clip
```

## The file

Positions are in meters with +Y up, as in glTF, and angles are in degrees.
Colors are written `#rrggbb`.
An unknown member is refused.

| Member | Meaning |
| --- | --- |
| `version` | `"0"`. |
| `duration` | The shot's length in seconds. `--duration` or a longer narration can make the scene longer; the last camera key then holds. |
| `background` | The color behind everything. With an `environment`, it is shown instead of the sky, which still gives the light. |
| `ambient` | The strength of a soft light from all around, for a stage without an `environment`. Default 0.4. |
| `environment` | A sky or a panorama around everything. See below. |
| `fog` | Air that hides what is far away: `density` (0.01 to 0.05 suits a street) and optionally a `color`, by default the horizon's. |
| `look` | How the shot is filmed. See below. |
| `ground` | A flat floor at y = 0 that shows shadows, dry or wet. See below. No floor without it. |
| `models` | One to 100 models. |
| `camera` | One or more camera keys. |
| `lights` | Up to 16 lights. Default: one directional light with a shadow, or none when there is an `environment`. |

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

- `spot`: a lamp at `position` that shines a cone at the point `target`. `angle` is the width of the cone in degrees (default 40), and `softness` is how much of it fades out at the edge, 0 to 1 (default 0.5). `shadow: true` as above.

All take a `color` and an `intensity`.
A directional light also takes an `angle`, its width in the sky in degrees: a wider light has softer shadows.
It needs an `environment` or a `look`.

### Ground

| Member | Meaning |
| --- | --- |
| `color` | The floor's color. With a `tile.color` picture, it tints the picture. |
| `radius` | Meters from the middle to the edge. Default 50. |
| `tile` | Pictures of a surface: `color`, `normal` (OpenGL style, as in glTF) and `roughness`, each optional, repeated every `size` meters (default 2). PNG, JPEG or WebP, relative to the stage file. |
| `wetness` | 0 is dry, 0.5 is a street with puddles after rain, 1 is under water. The floor then mirrors the scene. It needs an `environment` or a `look`. |

Leave out a floor that a model already has at y = 0, or remove that part of the model: two surfaces in one place flicker.

### Environment

The environment is the backdrop, what surfaces mirror, and the light from all sides, in one.
Its light casts shadows, so a narrow street or the space under a table is dark by itself.

| Member | Meaning |
| --- | --- |
| `sky` | A gradient: `top` and `horizon` colors, and optionally a `glow` color around the direction `toward` (default `[0, 0.1, -1]`). |
| `src` | Instead of `sky`: an equirectangular `.hdr` picture, relative to the stage file. [Poly Haven](https://polyhaven.com/hdris) has many that are free to use. |
| `rotation` | Degrees the picture is turned. |
| `intensity` | The strength of its light. Default 1. |
| `reflections` | How much of it surfaces mirror, 0 to 1. Default 1. Lower it for a place where buildings hide most of the sky. |

### Look

With a `look` or an `environment`, each frame is drawn many times and averaged, as a film camera gathers light.
Smooth edges, soft shadows, a blurred background and motion blur all come from that.

| Member | Meaning |
| --- | --- |
| `samples` | How many times each frame is drawn, 1 to 256. Default 32. Strong blur needs 64 or more. |
| `exposure` | Brightness. Default 1. |
| `contrast` | 0 to 1. Default 0.5. |
| `focus` | Blurs what is nearer or farther than `distance` meters, by default the distance to the camera's `target`. `aperture` is the width of the lens in meters: 0.01 is slight, 0.05 is strong. |
| `shutter` | Seconds the shutter is open. 0.02 is the blur of a film camera at 24 frames a second. |
| `bloom`, `vignette`, `grain` | Glow around bright things, darker corners, and film grain, 0 to 1. Default 0. |

An evening street:

```json
{
  "environment": {
    "sky": { "top": "#26345a", "horizon": "#6d5a7c", "glow": "#e08850", "toward": [0, 0.1, -1] },
    "intensity": 2,
    "reflections": 0.3
  },
  "fog": { "density": 0.012 },
  "look": { "samples": 64, "exposure": 1.8, "bloom": 0.2, "focus": { "aperture": 0.02 }, "shutter": 0.02 }
}
```

The same street after rain:

```json
{ "ground": { "color": "#8a8a90", "wetness": 0.5 } }
```

## Rendering

- Without `--gpu` the frames are drawn in software, which gives the same frames each time on one computer and is slow for 3D.
- `vibe render --gpu` uses this computer's GPU when Chrome can. On an Apple M4 it made a 4 second 1080p project in 10 seconds instead of 47. The pixels differ slightly from the software ones.
- `samples` sets the time of a render. On an Apple M4 with `--gpu`, one second (30 frames, 1080p) of a street with 360,000 triangles took 4 seconds at 1 sample, 22 at 32 and 43 at 64. A wet floor draws the scene twice and adds about a quarter. Use `--gpu` for these stages.
- The preview draws at most 8 samples, so it is rougher than the render.
- A render fails when a stage cannot load, instead of giving a video with a blank scene.
- Chrome keeps at most 16 3D canvases, so keep a project to 16 stage scenes.
- A stage fills the scene. It replaces the style preset, and cannot be combined with `--visuals` or `--lottie`. `--headline`, `--kicker` and narration work.

Models compressed with Draco or with KTX2 textures are refused; meshopt works.
Check a model first with [`vibe inspect model`](models-3d.md).
