import { isRecord } from "@intentic/base/escape";
import { z } from "zod";

/* The Docker upkeep's settings in /etc/intentic-ci/fleet.json (`prune`). ON WHEREVER THE FLEET SERVICE RUNS (2026-12-22):
   until then it was off unless `ci-fleet install --prune` turned it on, because omen's Docker was wsl-maintenance.ps1's
   to prune from Windows. That task ran only while somebody was signed in, so for thirteen days nothing pruned it, and
   every installed fleet.json carried `"enabled": false` as if somebody had chosen it. So that key is not read as an off
   switch any more (`run` is), and a file that says `"enabled": true` is one whose owner handed the whole Docker over,
   which `wholeDocker` now says. */

// What a file from before 2026-12-22 says in this one's words.
const fromBefore = (raw: unknown): unknown =>
    isRecord(raw) && raw["enabled"] === true && raw["wholeDocker"] === undefined ? { ...raw, wholeDocker: true } : raw;

export const PruneConfigSchema = z.preprocess(
    fromBefore,
    z.object({
        run: z.boolean().default(true),
        // Everything unused in this Docker counts as a leftover, not only what is identifiably CI's: a stopped container no
        // deployment owns, an image built here. For a computer handed over whole (z440, `ci-fleet install --prune`); off
        // where the owner's own containers share the engine.
        wholeDocker: z.boolean().default(false),
        // Where setup-linux-runner.sh keeps the runner tarballs it downloads.
        runnerCache: z.string().default("/var/cache/intentic-ci"),
        // An image nothing was made from in this long goes, counted from when it was last pulled or tagged.
        imageAgeHours: z.number().positive().default(48),
        // One pulled or tagged this recently stays whatever else holds: a job pulls its image, then makes its container.
        imageGraceHours: z.number().positive().default(2),
        // Per ghcr.io/intentic repository, how many of the newest release images stay before they are that old. CI pulls and
        // publishes several a day, about 12 GB each for a sandbox: on 2026-10-18 omen's Docker held 140 GB while every prune
        // by age freed nothing.
        keepReleases: z.number().int().nonnegative().default(3),
        // The default builder's cache above this is pruned, least recently used first.
        buildCacheMax: z.string().default("40GB"),
        // With less than this share of the drive free, a pass takes everything a job can fetch or build again. Above the
        // tenth the host's reserve keeps (host-reserve.ts), which rejects runner sandboxes, and three times what the
        // runners are held down at (keeper-config.ts).
        shortPercent: z.number().min(1).max(90).default(15),
    }),
);
export type PruneConfig = z.infer<typeof PruneConfigSchema>;
