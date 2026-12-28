import { Box, Film, LayoutGrid, PlayCircle } from "lucide-react";

/**
 * Served from this site, not from a GitHub release: GitHub sends release
 * assets as `application/octet-stream` with `Content-Disposition:
 * attachment`, and Safari refuses to play that in a <video> element. The
 * site's host serves `public/` as `video/mp4` with range requests.
 *
 * The film is the 1080p render re-encoded for the web; its clips are 720p:
 *   ffmpeg -i renders/receipt.mp4 -vf scale=1280:720:flags=lanczos -c:v libx264 \
 *     -preset slow -crf 23 -pix_fmt yuv420p -movflags +faststart -c:a copy \
 *     apps/web/public/media/vibeframe-receipt.mp4
 * The project that made it is in docs/examples/launch-receipt.
 */
export const FLAGSHIP_VIDEO = "/media/vibeframe-receipt.mp4";

/** Frame at t=10.2s: the first shot, with its label and the budget bar. */
const FLAGSHIP_POSTER = "/receipt-poster.jpg";

/**
 * `vibe take sheet --beat swell` for the same film: one row per take, three
 * frames each, the take in the slot outlined in green.
 */
const SWELL_SHEET = "/paper-boat-swell-takes.jpg";

const SWELL_TAKES = [
  { take: "Draft", settings: "Grok 1.5 Lite, 480p", cost: "$0.11", note: "first try" },
  { take: "Draft", settings: "Grok 1.5 Lite, 480p", cost: "$0.11", note: "second try, same keyframe" },
  { take: "Final", settings: "Grok 1.5, 720p", cost: "$0.71", note: "the boat leaps out of the water; not used" },
  { take: "Final", settings: "Grok 1.5, 720p", cost: "$0.71", note: "cue revised to stay on the swell; in the film" },
];

/**
 * Two films from the same 3D models, encoded like the flagship film from the
 * 1080p renders. The project is in docs/examples/robot-alley.
 */
const ALLEY_MORNING = { video: "/media/vibeframe-alley-morning.mp4", poster: "/alley-morning-poster.jpg" };
const ALLEY_DUSK = { video: "/media/vibeframe-alley-dusk.mp4", poster: "/alley-dusk-poster.jpg" };

/** Two films of one 3D robot, the film with its costs on screen, and how one shot was chosen. */
export function DemoShowcase() {
  return (
    <div className="grid gap-6">
      <AlleyCard />
      <FlagshipCard />
      <TakeSheetCard />
    </div>
  );
}

export function FlagshipCard() {
  return (
    <article className="overflow-hidden rounded-xl border border-border/60 bg-secondary/35 shadow-xl">
      <div className="relative bg-black">
        <video
          src={FLAGSHIP_VIDEO}
          poster={FLAGSHIP_POSTER}
          controls
          playsInline
          preload="metadata"
          className="aspect-video w-full bg-black object-contain"
        />
        <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded-full border border-white/15 bg-black/55 px-3 py-1 text-xs font-medium text-white/85 backdrop-blur">
          <Film className="w-3.5 h-3.5" />
          Generated film, with sound
        </div>
      </div>
      <div className="p-5">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
          <PlayCircle className="w-4 h-4" />
          Four shots, one ceiling
        </div>
        <h3 className="text-xl font-semibold text-foreground">The Receipt</h3>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          An agent was asked for a short launch film under <code>--max-cost 5</code>. The first
          plan was refused at $6.21; every shot was then drafted twice at the cheapest tier and
          finished once. Each shot shows its model, take, and price, and the film ends on the
          receipt: $4.043 by the take record. Every number on screen comes from that record.{" "}
          <a
            href="https://github.com/kiyeonjeon21/vibeframe/tree/main/docs/examples/launch-receipt"
            target="_blank"
            rel="noreferrer"
            className="text-primary hover:underline"
          >
            The project and every command
          </a>
          .
        </p>
      </div>
    </article>
  );
}

export function AlleyCard() {
  return (
    <article className="overflow-hidden rounded-xl border border-border/60 bg-secondary/35 shadow-xl">
      <video
        src={ALLEY_MORNING.video}
        poster={ALLEY_MORNING.poster}
        aria-label="A clear morning after rain: an orange robot walks down an alley, passes the camera, and runs toward it"
        controls
        playsInline
        preload="metadata"
        className="aspect-video w-full bg-black object-contain"
      />
      <div className="grid gap-5 p-5 md:grid-cols-2">
        <div>
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
            <Box className="w-4 h-4" />
            3D stages, experimental
          </div>
          <h3 className="text-xl font-semibold text-foreground">One robot, one alley, two films</h3>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            The robot was made from two pictures, given a skeleton with a walk and a run, and touched
            up by hand. The film at dusk came first and cost $1.29 to generate, sound included. The
            one in the morning uses the same models with other cameras and another light, and cost
            nothing more. Both are rendered on your own computer from a file you can edit.{" "}
            <a
              href="https://github.com/kiyeonjeon21/vibeframe/tree/main/docs/examples/robot-alley"
              target="_blank"
              rel="noreferrer"
              className="text-primary hover:underline"
            >
              The files, commands and costs
            </a>
            .
          </p>
        </div>
        <figure>
          <video
            src={ALLEY_DUSK.video}
            poster={ALLEY_DUSK.poster}
            aria-label="Dusk after rain: the same robot walks home through the same alley"
            controls
            playsInline
            preload="none"
            className="aspect-video w-full rounded-lg bg-black object-contain"
          />
          <figcaption className="mt-2 text-xs text-muted-foreground">
            The first film: the walk home at dusk, 20 seconds.
          </figcaption>
        </figure>
      </div>
    </article>
  );
}

function TakeSheetCard() {
  return (
    <article className="overflow-hidden rounded-xl border border-border/60 bg-secondary/35 shadow-xl md:grid md:grid-cols-[1fr_1fr]">
      <div className="bg-black p-3 flex items-center justify-center">
        <img
          src={SWELL_SHEET}
          width={984}
          height={752}
          alt="Four takes of the swell shot, three frames each: two drafts, a final where the boat leaps out of the water, and the final used in the film, outlined in green"
          className="h-auto w-full"
          loading="lazy"
        />
      </div>
      <div className="p-5">
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
          <LayoutGrid className="w-4 h-4" />
          One shot, four takes
        </div>
        <h3 className="text-xl font-semibold text-foreground">Draft cheap, look, then finish</h3>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          <code>vibe take sheet</code> lays every take of a shot side by side. These are the takes of
          the seventh shot, top to bottom:
        </p>
        <ol className="mt-3 space-y-1.5 text-sm text-muted-foreground">
          {SWELL_TAKES.map((row, i) => (
            <li key={i} className="flex gap-2">
              <span className="w-4 shrink-0 text-right font-mono text-xs leading-6 text-foreground/70">{i + 1}</span>
              <span className="leading-6">
                <span className="text-foreground">{row.take}</span>, {row.settings}, {row.cost}: {row.note}
              </span>
            </li>
          ))}
        </ol>
        <pre className="mt-4 overflow-x-auto rounded-lg border border-border/50 bg-background/60 p-3 text-xs text-muted-foreground">
          <code>
            {"vibe build film --tier draft\n"}
            {"vibe take sheet --beat swell\n"}
            {"vibe build film --tier final --max-cost 7.5"}
          </code>
        </pre>
      </div>
    </article>
  );
}
