import type { AppFact, AppVerdict } from "@intentic/sandbox-contract/schemas/native-apps";

import { CRAFT_CHECKS } from "./craft-apps.js";
import { AUDACITY_SHOT, GIMP_SHOT, INKSCAPE_SHOT, KEEPASSXC_SHOT } from "./shots.js";

/* WHAT A RUN ON A SANDBOX'S DESKTOP SHOWED (2026-12-21): the Linux apps that were installed with this source and
   opened on a sandbox's own desktop while it was built, on Debian trixie with the CPU renderer every sandbox without
   a GPU draws with. A listing not here was never opened by anyone, and says `untested`. Each record says what was
   seen, never more: a feature nobody tried stays `untested`. */

export interface SandboxCheck {
    // `blocked` is an app the run saw refuse to start here, with no press that changes it: the note says why.
    readonly verdict: Exclude<AppVerdict, "untested">;
    // The day of the run.
    readonly at: string;
    readonly note?: string;
    readonly facts: readonly AppFact[];
    // What its window looked like, as small JPEG data: URLs (shots.ts).
    readonly shots: readonly string[];
}

const RUN_DAY = "2026-12-21";

export const SANDBOX_CHECKS: Readonly<Record<string, SandboxCheck>> = {
    gimp: {
        verdict: "works",
        at: RUN_DAY,
        facts: [
            { label: "Opens its window", state: "works" },
            { label: "Paints on a new image", state: "works" },
        ],
        shots: [GIMP_SHOT],
    },
    inkscape: {
        verdict: "works",
        at: RUN_DAY,
        note: "Its first start shows a welcome dialog before the drawing window.",
        facts: [
            { label: "Opens its window", state: "works" },
            { label: "Draws and fills a shape", state: "works" },
        ],
        shots: [INKSCAPE_SHOT],
    },
    keepassxc: {
        verdict: "works",
        at: RUN_DAY,
        facts: [
            { label: "Opens its window", state: "works" },
            { label: "Generates a password", state: "works" },
            { label: "Creates a database", state: "untested" },
        ],
        shots: [KEEPASSXC_SHOT],
    },
    audacity: {
        verdict: "issues",
        at: RUN_DAY,
        note: "Edits audio, but a sandbox has no sound device: pressing Play says it cannot open one.",
        facts: [
            { label: "Opens its window", state: "works" },
            { label: "Generates and edits audio", state: "works" },
            { label: "Plays sound", state: "broken" },
        ],
        shots: [AUDACITY_SHOT],
    },
    vlc: {
        verdict: "blocked",
        at: RUN_DAY,
        note: "VLC refuses to run as root, and every app in a sandbox runs as root: it ends as it starts.",
        facts: [{ label: "Opens its window", state: "broken" }],
        shots: [],
    },
    // ArtCraft's suite, opened together on a later day.
    ...CRAFT_CHECKS,
};
