---
provider: fal
checked: 2026-12-28
env: [FAL_API_KEY, FAL_KEY]
models_endpoint: none
models_in_use:
  - seedance-2.0                # our variant name, default video provider
  - seedance-2.0-fast           # our variant name, `--seedance-model fast`
  - bytedance/seedance-2.0/image-to-video
  - bytedance/seedance-2.0/text-to-video
  - bytedance/seedance-2.0/reference-to-video
  - bytedance/seedance-2.0/fast/image-to-video
  - bytedance/seedance-2.0/fast/text-to-video
  - bytedance/seedance-2.0/fast/reference-to-video
  - seedance-2.5                # our variant name, `--seedance-model 2.5`
  - bytedance/seedance-2.5/image-to-video
  - bytedance/seedance-2.5/text-to-video
  - bytedance/seedance-2.5/reference-to-video
  - seedance-2.5-flash          # our variant name, `--seedance-model 2.5-flash`
  - bytedance/seedance-2.5/flash/image-to-video
  - bytedance/seedance-2.5/flash/text-to-video
  - bytedance/seedance-2.5/flash/reference-to-video
  - fal-ai/trellis              # `generate model`, the default
  - tripo3d/h3.5/image-to-3d
  - tripo3d/h3.5/multiview-to-3d  # `generate model` with more than one view
  - meshy/v7.5/image-to-3d
  - fal-ai/meshy/rigging        # `generate rig`
models_recommended: []
---

# fal.ai

VibeFrame uses fal.ai as the gateway to ByteDance Seedance, the default video provider (`-p seedance`) when `FAL_API_KEY` is set.
We call Seedance 2.0 text-to-video, image-to-video, and reference-to-video through our own queue client (`FalQueue`); only file uploads use the `@fal-ai/client` SDK.

## Models

Seedance bills per token: `tokens = height * width * duration * 24 / 1024` (input video seconds are added for reference video) (docs).
Per-second figures below are fal's own 16:9 approximations.

| ID | Kind | Status | Price | Notes |
|---|---|---|---|---|
| `bytedance/seedance-2.5/{text,image,reference}-to-video` | video | GA | $0.0214 / 1k tokens at 480p/720p, $0.0234 at 1080p; ~$0.2205/s 480p, ~$0.4730/s 720p, ~$1.164/s 1080p | 4-30s or `auto`; `draft` mode; `end_image_url` on i2v; up to 50 references; `task` reference / editing / extension on r2v (docs) |
| `bytedance/seedance-2.5/draft/complete` | video | GA | ~$1.164/s (1080p) | Completes a `draft_id` at 1080p; valid 7 days, same account only (docs) |
| `bytedance/seedance-2.0/{text,image,reference}-to-video` | video | GA | $0.014 / 1k tokens (480p-1080p), $0.008 / 1k at 4k; ~$0.3034/s 720p, ~$0.682/s 1080p | 4-15s or `auto`; 480p / 720p / 1080p / 4k; we use these (docs) |
| `bytedance/seedance-2.0/fast/...` | video | GA | $0.0112 / 1k tokens; ~$0.2419/s 720p | 480p / 720p only (docs) |
| `bytedance/seedance-2.0/mini/...` | video | GA | $0.007 / 1k tokens; ~$0.0721/s 480p, ~$0.1547/s 720p | Cheapest Seedance tier (docs) |
| `bytedance/seedance-2.{0,5}/us/...` | video | GA | not checked | US-hosted variants exist in the listing (probe) |
| `bytedance/seedance-2.5/flash/{text,image,reference}-to-video` | video | GA, tagged new (Runway lists 2026-11-16) | $0.014 / 1k tokens; ~$0.1345/s 480p, ~$0.3024/s 720p | **In use** (`--seedance-model 2.5-flash`). The fast tier of 2.5: 4-30 s or `auto`, 480p / 720p, `generate_audio`, `end_image_url` on i2v; no `seed` or `negative_prompt` (docs, 2026-12-13) |
| `bytedance/seedance-2.5/fast/...` | - | does not exist | - | The fast tier is named `flash`, not `fast` (probe, docs) |
| `fal-ai/bytedance/seedance/v1*/...` | video | v1 lite deprecated, v1 pro / v1.5 pro active | not checked | Older generation (probe) |
| `bytedance/seedream/v5/{pro,lite,flash}/...`, `fal-ai/bytedance/seedream/v4.5/...` | image | active (v3 deprecated) | not checked | Text-to-image, edit, layerize (probe) |
| `fal-ai/flux-2`, `fal-ai/flux-2/klein/...` | image | active | not checked | FLUX.2 base plus klein 4b / 9b LoRA variants (probe) |

### 3D models

TRELLIS, Tripo image-to-3d and Meshy image-to-3d are `active` with `license_type: commercial` and no `retires_at` (probe, 2026-12-28).
The multiview and rigging rows are from their docs pages (docs, 2026-12-28).
VibeFrame's catalog ID is the endpoint.

| ID | Price per generation | Input we send | Output |
|---|---|---|---|
| `fal-ai/trellis` | $0.02 | `image_url` | `model_mesh` (GLB) |
| `tripo3d/h3.5/image-to-3d` | $0.40 with standard textures (the default); $0.30 untextured, $0.50 detailed, $0.60 extreme, detailed geometry +$0.15 | `image_url`; for `--detail` also `geometry_quality: "detailed"` and `texture_quality: "detailed"` | `model_urls.glb` or `.pbr_model`; `model_mesh` may be a GLB or an FBX |
| `tripo3d/h3.5/multiview-to-3d` | $0.40 with standard textures (the default), for 2 to 4 views; $0.50 detailed, detailed geometry +$0.15 | `image_urls`; for `--detail` the same two members | `model_urls` and `model_mesh`, as above |
| `meshy/v7.5/image-to-3d` | $1.20 with 2K or 4K textures (the default); $0.80 untextured, $1.40 with 8K; rigging +$0.20, animation +$0.12 | `image_url`, `target_formats: ["glb"]`; for `--rig` also `enable_rigging`, `should_remesh` (rigging requires it) and `pose_mode: "a-pose"` | `model_glb`; rigged: `rigged_character_glb` and `basic_animations.walking_glb`, `.running_glb` |
| `fal-ai/meshy/rigging` | $0.20; animation +$0.12 | `model_url` (a GLB, required), `height_meters` (default 1.7), `include_fingers` (default false) | `rigged_character_glb`, `basic_animations.walking_glb` and `.running_glb`, `rig_task_id` |

`--detail` is detailed textures ($0.50) plus detailed geometry ($0.15), so $0.65 on both Tripo endpoints.
On both, `texture_quality` is `standard`, `detailed` or `extreme`, and `geometry_quality` is `standard` or `detailed` (docs).
`image_urls` takes 2 to 4 URLs in the order front, left, back, right, and the front is required (docs).
How to mark a missing middle view is not documented; the page's own example sends only a front and a back.
We send the given views in that order without gaps.
A front and a back are read as such (probe, 2026-12-28); a gap before a right view is unverified.
We never send `enable_animation` to the rigging endpoint, because it costs extra.
A model that cannot be rigged fails with a 422 (docs).

`meshy/v7/*` retires 2026-12-31; use 7.5 (docs).

One TRELLIS run through `vibe generate model` took 66 s from start to saved file, and gave a 1.3 MB GLB with 9,586 triangles, one 1024 px texture, and a longest side of about 1 unit (probe, 2026-12-28).
One multiview run with a front, a back and `--detail` took 302 s, and gave a 166 MB GLB with 4,997,470 triangles, one material with three 4096 px textures, a height of about 1 unit, and a front that faces +X (probe, 2026-12-28).
One rigging run with `include_fingers` on a 22 MB GLB took 149 s, and gave 52 joints and the clips `Walking` (1.033 s) and `Running` (0.633 s) (probe, 2026-12-28).
It bound a hard backpack to several bones, which bent it by up to 77 mm.
Tripo with one image and Meshy image-to-3d were not run: their inputs, output fields and prices are from the docs, and our code for them was only tested against a fake network.

## API shape

- Auth header is `Authorization: Key <key>` (not `Bearer`); SDKs read `FAL_KEY`; we read `FAL_API_KEY`, then `FAL_KEY` (docs).
- Sync: `POST https://fal.run/<endpoint_id>` blocks until the result (docs).
- Queue (recommended): `POST https://queue.fal.run/<endpoint_id>` returns `request_id`, `status_url`, `response_url`, `cancel_url` (docs).
- Poll `status_url` (add `?logs=1` for logs): `IN_QUEUE` (with `queue_position`), `IN_PROGRESS`, `COMPLETED` (docs).
- A `COMPLETED` status can still be a failure; check `error` and `error_type` before fetching `response_url` (docs).
- Cancel: `PUT .../requests/{id}/cancel` returns 202 `CANCELLATION_REQUESTED` or 400 `ALREADY_COMPLETED`; in-progress jobs may still finish (docs).
- fal retries a queued request itself after a 503, 504 or connection error, up to 10 attempts under the same request ID; `X-Fal-No-Retry: 1` turns that off (docs, 2026-12-28).
  The docs do not say whether a failed attempt is billed; we send no such header (unverified).
- `X-Fal-Request-Timeout` sets an absolute server-side deadline (docs).
- The JS SDK wraps this as `fal.queue.submit/status/result/cancel`, or `fal.subscribe` which submits and polls (docs).
  We use the queue calls, so a job keeps its request ID from submission; a rejected job (the likeness 422) surfaces when its result is read (probe, 2026-10-04).
- SDK 1.10 calls: `POST queue.fal.run/<endpoint>`, `GET queue.fal.run/<owner>/<app>/requests/{id}/status?logs=0`, `GET .../requests/{id}`, `PUT .../requests/{id}/cancel`; storage uploads `POST rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3`, then `PUT` to the returned URL (probe).
- Seedance output: `{ video: { url, content_type, file_name, file_size }, seed }`, plus `draft_id` on 2.5 (docs).
- Seedance 2.0 inputs: `prompt`, `image_url` (i2v, required), `end_image_url` (i2v), `image_urls` / `video_urls` / `audio_urls` (r2v), `resolution`, `duration`, `aspect_ratio` (auto, 21:9, 16:9, 4:3, 1:1, 3:4, 9:16), `generate_audio` (default true, same price), `bitrate_mode`, `codec`, `end_user_id` (docs).
- `duration` and `resolution` are string enums in the schema (`"auto"`, `"4"`..`"15"`) (docs).
- Errors: HTTP 422 with `detail: [{ loc, msg, type, url, ctx?, input? }]` and an `X-Fal-Needs-Retry` header; branch on `type`, not `msg` (docs).
- Platform model search: `GET https://api.fal.ai/v1/models?q=<text>` returns `endpoint_id` and `status` (probe, no key needed).

## Gotchas

- ByteDance rejects image-to-video inputs that show a recognizable face with a deterministic 422: "The images or videos provided may contain likenesses of real people." (probe, observed 2026-07-26 on `seedance-2.0`, recorded in MODELS.md and #319).
- The likeness filter also fires on AI-generated photoreal faces; hands-only and back-of-head shots pass; retrying never helps (probe, 2026-07-26).
- Runway accepted the same face keyframes (probe, 2026-07-26, #325).
- fal documents `content_policy_violation` as a 422, non-retryable, raised by fal's or a partner's filter with partner-specific sensitivity (docs).
- Whether the likeness 422 carries `type: content_policy_violation` was not captured; our detector matches the message text, which fal says not to parse (unverified).
- Seedance 2.0 schemas list no `seed` and no `negative_prompt` input; we send both when set (docs, effect not probed).
- Seedance 2.0 now accepts `4k`; our code maps `4k` to `1080p` (docs).
- `fast` tops out at 720p (docs).
- fal accepts base64 data URIs for file inputs but warns they bloat requests beyond a few KB; the recommended path is a fal CDN upload (`fal.storage.upload`) or any public URL that needs no cookies or auth (docs).
- Our code comment says Seedance i2v rejects data URIs; that contradicts the general fal docs and was not re-probed (unverified).
- Image inputs: 2.0 i2v takes JPEG / PNG / WebP up to 30 MB; 2.5 i2v also takes gif and avif; r2v images up to 30 MB each, 30 images max (docs).
- 2.5 r2v reference videos must be 1.8-30.2s, at most 200 MB, 300-6000 px per side, 24-60 fps, combined at most 30.2s (docs).
- Reference video inputs lower the rate, but the input video seconds are billed along with the output (docs, 2026-12-29):
  $0.0086016 per 1K tokens on 2.0, 0.6x on 2.0 fast, $0.0128 on 2.5 at 480p/720p and $0.0140 at 1080p, 0.6144x on 2.5 flash.
  The estimate reads the length of local files; for a URL it assumes the combined limit, 15 s on 2.0 and 30.2 s on 2.5.
- Seedance 2.5 i2v page says resolution is 480p or 720p, while t2v / r2v schemas and the pricing blurb include 1080p (docs, conflicting).
- `aspect_ratio: auto` makes cost unpredictable because frame area drives tokens (docs).

## In our code

- `packages/ai-providers/src/fal/queue.ts` - `FalQueue`: submit, poll, cancel, uploads and errors, for every fal model.
- `packages/ai-providers/src/fal/FalProvider.ts` - Seedance: endpoints, input fields, limits, output, and `estimateSeedanceVideoCostUsd`.
- `packages/ai-providers/src/fal/FalModel3dProvider.ts` - 3D models: each endpoint's input and where its files are.
- `packages/ai-providers/src/fal/index.ts` - the registry entries (`seedance`, `fal`).
- `packages/cli/src/commands/_shared/video-jobs.ts` - the video job path shared by the CLI, builds and MCP.
- `packages/cli/src/testing/fake-provider-network.ts` - the fake queue and storage the tests use.

## Recommended changes

1. Make `isLikenessRejection` also match `type: content_policy_violation` with `loc` on an image field, and keep the text match as a fallback, after capturing one real 422 body.
2. Stop sending `negative_prompt` and `seed` to Seedance 2.0, or probe once that they are ignored rather than rejected.
3. Allow `4k` on 2.0 instead of silently downgrading to 1080p.

## Sources

- https://fal.ai/models/fal-ai/trellis/llms.txt, https://fal.ai/models/tripo3d/h3.5/image-to-3d/llms.txt, https://fal.ai/models/meshy/v7.5/image-to-3d/llms.txt (2026-12-28)
- https://fal.ai/models/tripo3d/h3.5/multiview-to-3d/llms.txt, https://fal.ai/models/fal-ai/meshy/rigging/llms.txt (2026-12-28)
- Live probe, 2026-10-04: `GET https://api.fal.ai/v1/models?q=seedance`, `?q=seedream`, `?q=flux-2`.
- Likeness 422 observation, 2026-07-26: MODELS.md, commits 068af98 (#319) and 66f383e (#325).
- https://fal.ai/models/bytedance/seedance-2.0/text-to-video/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.0/image-to-video/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.0/reference-to-video/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.0/fast/text-to-video/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.0/mini/image-to-video/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.5/text-to-video/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.5/reference-to-video/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.5/draft/complete/llms.txt (2026-10-04)
- https://fal.ai/models/bytedance/seedance-2.5/image-to-video (saved HTML, 2026-10-04)
- https://fal.ai/docs/documentation/model-apis/inference/queue.md (2026-10-04)
- https://fal.ai/docs/documentation/model-apis/authentication.md (2026-10-04)
- https://fal.ai/docs/documentation/model-apis/fal-cdn.md (2026-10-04)
- https://fal.ai/docs/documentation/model-apis/errors.md (2026-10-04)
