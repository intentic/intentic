import { t } from "@intentic/ui/i18n";

// WHAT A REBUILD IS DOING, READ OFF A TAIL. `dev-rebuild-log` hands back the last 80 lines of a log that runs to
// hundreds of thousands, so nothing here may depend on having seen the log's first line: each stage is recognised by
// output that stage keeps producing. The caller holds the answer monotonic across polls, because a marker scrolling out
// of the tail is not a build going backwards.

/** The three things `pnpm rebuild:sandbox` does, in the order it does them. */
export type DevRebuildStage = "compile" | "image" | "swap";

const DEV_REBUILD_STAGES = ["compile", "image", "swap"] as const;

export interface DevRebuildStep {
    readonly key: DevRebuildStage;
    readonly label: string;
    /** What the sandbox is doing meanwhile, said once per step rather than as a paragraph under the card. */
    readonly note: string;
    /** Share of the whole rebuild, so the bar's segments are sized by time rather than by count. */
    readonly weight: number;
}

// Weights are this repo's own rebuild: a warm turbo compile and the prune are minutes, the image build is most of it,
// and the container swap is the ~30s the sandbox is actually away.
// Words are getters, so each read says them in the language active at that moment.
export const DEV_REBUILD_STEPS: readonly DevRebuildStep[] = [
    {
        key: `compile`,
        get label() {
            return t(`sandbox.devRebuildStages.compileLabel`);
        },
        get note() {
            return t(`sandbox.devRebuildStages.compileNote`);
        },
        weight: 0.3,
    },
    {
        key: `image`,
        get label() {
            return t(`sandbox.devRebuildStages.imageLabel`);
        },
        get note() {
            return t(`sandbox.devRebuildStages.imageNote`);
        },
        weight: 0.6,
    },
    {
        key: `swap`,
        get label() {
            return t(`sandbox.devRebuildStages.swapLabel`);
        },
        get note() {
            return t(`sandbox.devRebuildStages.swapNote`);
        },
        weight: 0.1,
    },
];

const rank = (stage: DevRebuildStage): number => DEV_REBUILD_STAGES.indexOf(stage);

/** Where a step's segment of the bar starts, so a finished step reads as finished however the next one is going. */
export const stageStart = (stage: DevRebuildStage): number =>
    DEV_REBUILD_STEPS.filter((step) => rank(step.key) < rank(stage)).reduce((sum, step) => sum + step.weight, 0);

const weightOf = (stage: DevRebuildStage): number => DEV_REBUILD_STEPS.find((step) => step.key === stage)?.weight ?? 0;

// Every line of a BuildKit build in a pipe opens with its step number; `=> ` is the classic renderer's form.
const IMAGE_LINE = /^(?:#\d+(?:\s|$)|\s*=>[ >])/;
// ic, recreate.sh and dev-sandbox.sh all narrate under this one prefix, and most of what they say there comes before the
// restart: the compiled trees mounted, the checkout's ic built, the environment's overlay built on the image for minutes,
// and any caution on the way. So a line under it is the image step's, unless it is one that opens the restart.
const NARRATION = /^intentic: /;
// WHAT IC SAYS ONCE NOTHING IS LEFT TO BUILD (recreate.rs, preflight.rs, past the swap gate), named one by one. Read the
// other way round, every sentence nobody had listed was the restart: a caution that the environment was built from its
// current recipe drew "Restarting onto it, longer than usual" over fourteen minutes of docker, with the build's cancel and
// its choice of when to restart both gone (rog, 2026-12-24). A sentence missing here costs nothing: the gate's own mark
// (dev-rebuild-log.ts) says the restart too, and so does the daemon going quiet.
const SWAP_LINE =
    /^intentic: (?:pre-flighting |skipping the state-conversion pre-flight|backed up |recreating the sandbox |copying the new release's files |updating the running sandbox |putting the new release's files |restarting the sandbox's |the agents' turns this restart cuts|waiting for the sandbox daemon|sandbox is live on |the previous sandbox container was restored)/;
// The prepare script's last word: the only marker for the gap between the compile ending and docker's first line.
const TREES_READY = /image trees ready in/;
// BuildKit's own step counter — the one honest fraction anything in this build reports.
const LAYER = /\[[^[\]]*?(\d+)\/(\d+)\]/;
// Turbo prefixes each task's output with the package it is building.
const TURBO_TASK = /^(@[^\s:]+):[\w-]+:/;

export interface DevRebuildLayers {
    readonly done: number;
    readonly total: number;
}

export interface DevRebuildProgress {
    readonly stage: DevRebuildStage;
    /** The package turbo is on, the one thing a tool says that fits under a step; absent in every other stage. */
    readonly detail: string | undefined;
    readonly layers: DevRebuildLayers | undefined;
}

const layersIn = (line: string): DevRebuildLayers | undefined => {
    const match = LAYER.exec(line);
    if (match === null) {
        return undefined;
    }
    const done = Number(match[1]);
    const total = Number(match[2]);
    return total > 0 && done <= total ? { done, total } : undefined;
};

const classify = (line: string): DevRebuildProgress | undefined => {
    // Never with its words as the detail: they are a log's sentences, an image's name and an error in them, and the line
    // under a step holds a few words. Cut there, "…could not compose thi…" read as a fault nobody could act on.
    if (NARRATION.test(line)) {
        return { stage: SWAP_LINE.test(line) ? `swap` : `image`, detail: undefined, layers: undefined };
    }
    if (IMAGE_LINE.test(line)) {
        return { stage: `image`, detail: undefined, layers: layersIn(line) };
    }
    if (TREES_READY.test(line)) {
        return { stage: `image`, detail: undefined, layers: undefined };
    }
    const turbo = TURBO_TASK.exec(line);
    return turbo === null ? undefined : { stage: `compile`, detail: turbo[1], layers: undefined };
};

/**
 * The furthest stage this tail is evidence of, with the latest detail that stage printed. Undefined when the tail says
 * nothing recognisable, which is a read to ignore rather than a stage to report.
 */
export const readRebuildProgress = (lines: readonly string[]): DevRebuildProgress | undefined => {
    let stage: DevRebuildStage | undefined;
    let detail: string | undefined;
    let layers: DevRebuildLayers | undefined;
    for (const line of lines) {
        const found = classify(line);
        // A lower stage inside the tail is the swap's own docker work, never the build returning to it.
        if (found === undefined || (stage !== undefined && rank(found.stage) < rank(stage))) {
            continue;
        }
        if (stage === undefined || rank(found.stage) > rank(stage)) {
            stage = found.stage;
            detail = undefined;
            layers = undefined;
        }
        detail = found.detail ?? detail;
        layers = found.layers ?? layers;
    }
    return stage === undefined ? undefined : { stage, detail, layers };
};

/** How far along the whole rebuild is, 0–1: completed stages in full, plus docker's own layer count inside the image. */
export const rebuildFraction = (progress: DevRebuildProgress): number => {
    const within = progress.stage === `image` && progress.layers !== undefined ? progress.layers.done / progress.layers.total : 0;
    return Math.min(1, stageStart(progress.stage) + weightOf(progress.stage) * within);
};

/** How far along the compile is, 0–1 of the whole rebuild, from turbo's own count of the tasks it has started. */
export const compileFraction = (started: number, total: number): number => (total > 0 ? weightOf(`compile`) * Math.min(1, started / total) : 0);

/**
 * The run's fraction, which is kept in this file's fixed shares, redrawn in another set of shares (the last run's own
 * lengths): the same place inside the same step, so a bar cut by different weights still fills the step it is on.
 */
export const reweigh = (fraction: number, stage: DevRebuildStage, weights: Readonly<Record<DevRebuildStage, number>>): number => {
    const own = weightOf(stage);
    const within = own > 0 ? Math.min(1, Math.max(0, (fraction - stageStart(stage)) / own)) : 0;
    const before = DEV_REBUILD_STAGES.slice(0, rank(stage)).reduce((sum, key) => sum + weights[key], 0);
    const whole = DEV_REBUILD_STAGES.reduce((sum, key) => sum + weights[key], 0);
    return whole > 0 ? Math.min(1, (before + weights[stage] * within) / whole) : fraction;
};
