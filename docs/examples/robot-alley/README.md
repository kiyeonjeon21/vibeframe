# The Robot in the Alley

Two short films of one 3D robot in one 3D alley: a 20-second walk home at dusk ([watch it](https://vibeframe.ai/media/vibeframe-alley-dusk.mp4)), and a 12-second clear morning in which it also runs ([watch it](https://vibeframe.ai/media/vibeframe-alley-morning.mp4)).
The first cost $1.29 to make.
The second cost nothing: it uses the same robot, alley and sounds, with other cameras and another light.

Both are [stages](../../stage.md), which are experimental.
A stage draws the same shot every time, so unlike the examples made of generated clips, these files give the same film again from the same models.

## Files

- `dusk.stage.json` is the first film: five shots, cut inside one stage.
- `morning.stage.json` is the second: three shots.
- `fetch-assets.mjs` downloads 21 [Poly Haven](https://polyhaven.com) assets (surfaces, plants, crates, poles and so on) and checks each file. They are 144 MB, so they are not in this repository.
- `build-alley.mjs` builds `alley.glb` from them: 855,000 triangles, 114 MB. The signs carry shapes and no words.
- `prompts/` holds the four prompts behind the robot.

## Make a film

Run these in this folder, in a clone of the repository after `pnpm install`.
FFmpeg must be installed.

```bash
node fetch-assets.mjs
node build-alley.mjs
```

The robot is not in the repository.
Make one as described below, or bring your own GLB files with walking and running clips.
Save them here as `hero-walking.glb` and `hero-running.glb`, with clips named `Walking` and `Running`, facing +Z and about 1.75 m tall.
Then:

```bash
vibe init morning --profile full
vibe scene add film --project morning --stage morning.stage.json
vibe render morning --gpu --fps 24 --quality high -o morning.mp4
```

For a quick look first, set `samples` in the stage file to 12, which takes 3 minutes instead of 14.
With only 4 the wet ground comes out darker than in the final film.

## The robot

Every paid step was priced with `--dry-run` first.
The costs are the ones `vibe take log` recorded: list prices for the pictures and the model, and metered use for the sound.

```bash
# Two pictures of the look: the robot walking, and its face. $0.068
vibe generate image "$(cat prompts/walk.txt)" -p gemini -r 16:9 -o walk.png
vibe generate image "$(cat prompts/close.txt)" -p gemini -r 16:9 -o close.png

# The robot from the front, then from behind, standing still with its limbs apart. $0.27
vibe edit image walk.png close.png "$(cat prompts/front.txt)" -m pro --ratio 3:4 --size 2K -o front.png
vibe edit image front.png "$(cat prompts/back.txt)" -m pro --ratio 3:4 --size 2K -o back.png

# The pictures to a model, in 302 s. $0.65
vibe generate model front.png --back back.png --detail -o robot-source.glb

# Smaller, facing +Z, and 1.75 m tall. Free
vibe edit model robot-source.glb --max-triangles 300000 --turn -90 --height 1.75 --origin ground -o robot.glb

# A skeleton, a walk and a run, in 149 s. $0.20
vibe generate rig robot.glb --fingers -o hero.glb
```

A new run gives a robot like this one, not the same one.

The robot in the films was also touched up by hand, outside VibeFrame, at no cost:

- The visor had a reflection baked over one eye, so the glass and the eyes were painted again and the glass was smoothed.
- The automatic skeleton bent the backpack by up to 77 mm, so the whole pack was tied to one bone.
- The underside of the pack mirrored the bright sky, so it was made rough.

Without that, expect small flaws in the close-ups.

### Fitting the walk to the ground

A clip walks on the spot, and the stage's `path` moves it.
The feet slide unless the two speeds agree.
This robot's walk fits 1.532 m/s and its run about 5.4 m/s, and it is lowered by 11 mm so that the soles touch the ground.
Another robot needs its own numbers in `path`.

## The sound

```bash
# $0.050, $0.040 and $0.012
vibe generate music "Warm, quiet lo-fi ambient for a lone delivery robot walking home through a wet alley at dusk. Soft felt piano, slow analog pad, gentle vinyl texture, light brushed beat, hopeful ending." -d 20 --instrumental -o music.mp3
vibe generate sound-effect "Quiet city alley at dusk just after rain: distant traffic hum, water dripping from gutters, faint neon buzz, no voices, no music" -d 20 -o alley.mp3
vibe generate sound-effect "Slow steady walk of a light robot in rubber-soled boots on wet asphalt, close microphone, separate clear footsteps with a tiny soft servo click and a little water, dry, no music, no voices" -d 6 -o steps.mp3
```

The single steps were cut out of `steps.mp3` and placed with FFmpeg where a foot lands: at 0.27 and 0.77 of each walking cycle, and at 0.29 and 0.79 of each running one.
The morning film has the steps and the alley, and no music.

## What it cost

| Step                                         | Cost      |
| -------------------------------------------- | --------- |
| Pictures                                     | $0.336    |
| 3D model                                     | $0.65     |
| Skeleton and clips                           | $0.20     |
| Music and sound                              | $0.102    |
| The alley, the second film, and every render | $0        |
| **Total**                                    | **$1.29** |

It needs `GOOGLE_API_KEY` (pictures), `FAL_API_KEY` (model and skeleton) and `ELEVENLABS_API_KEY` (sound).

Render times on an Apple M4 with `--gpu`, 1080p at 24 frames a second:

| Film          | Samples | Time       |
| ------------- | ------- | ---------- |
| Dusk, 20 s    | 8       | 5 minutes  |
| Dusk, 20 s    | 64      | 43 minutes |
| Morning, 12 s | 12      | 3 minutes  |
| Morning, 12 s | 64      | 14 minutes |

The face shot of the dusk film, 13 to 16 s, was rendered again at 96 samples and cut in, because its strong blur was still grainy.

## Licenses

The Poly Haven assets are [CC0](https://polyhaven.com/license).
`fetch-assets.mjs` lists them, and each has a page at `https://polyhaven.com/a/<name>`.
The scripts and stage files are under this repository's license.
What you generate is under the terms of the provider that made it.
