import type { BootProgress } from "@intentic/sandbox-contract/events/system-events";
import { t } from "@intentic/ui/i18n";
import { estimatedShare, overdue, type Progress, progressShare, spanWords } from "../../../../components/progress/progress";
import type { Awaits } from "../../diagnosis/presentation";
import type { WakePace } from "./wakePace";

// WHAT A WAIT FOR A SANDBOX SAYS AND HOW FAR ALONG IT IS, pure (waitReading.test.ts). The gate draws it as a scene
// (SandboxWait.vue) and the notification lane as a card (OutageWait.vue), so the two never tell one wait differently.
//
// ONE WAIT, ONE TITLE, ONE RING (2026-12-23). Opening a sleeping sandbox passes through four machineries: the first dial,
// the machine starting it, its daemon's boot and the first roster. Each used to have a page of its own, so a five-second
// wake read as a card with a paragraph and a clock, then another title over twenty-one boot steps that finished before
// anyone could read one, then the workspace. The reader asked for one thing, so they are told one thing, "Waking acme",
// and one ring carries it from the click to the page and never turns back. Everything else (the steps, the links to the
// sandbox, the probes) is there to open once the wait is late, which is the first moment anyone wants it.

type BootSteps = BootProgress["steps"];

export interface WaitWords {
    readonly title: string;
    /** Why it waits, when that is worth a line; absent for a wait with nothing to tell but itself. */
    readonly body?: string | undefined;
    readonly waiting: boolean;
    readonly wait?: Progress | undefined;
    /** What it waits for (diagnosis/presentation.ts `Awaits`); absent where only the connection's own word is known. */
    readonly awaits?: Awaits | undefined;
}

export interface WaitInput {
    /** What the diagnosis, or the gate's own notice, says of this silence; undefined while neither has anything. */
    readonly words: WaitWords | undefined;
    readonly name: string;
    /** The wait began as a wake: the sandbox was known to sleep, or this page asked for it to be started. */
    readonly wake: boolean;
    /** That wake is still expected (its patience has not run out and nobody refused it). */
    readonly expected: boolean;
    /** The stream is open and the daemon says it is not ready yet. */
    readonly booting: boolean;
    /** What a boot stuck on one step says (stuckWords.ts); undefined while every step is within its time. */
    readonly stuck?: string | undefined;
    readonly steps: BootSteps;
    /** How long since the reader began to wait. */
    readonly elapsedMs: number;
    readonly pace: WakePace;
}

export interface WaitReading {
    readonly title: string;
    readonly line: string | undefined;
    /** 0 to 1; undefined where nothing says how long it takes. */
    readonly share: number | undefined;
    /** It has gone on longer than it should, so what is behind it is worth offering. */
    readonly late: boolean;
    /** The sandbox is waking or booting, as against a wait on anything else. */
    readonly waking: boolean;
}

// Where the ring stands once the sandbox answers, and at the end of its boot: the start of the machine is most of a wake,
// and the page appearing is what closes the ring.
const ANSWERED_AT = 0.7;
const BOOTED_AT = 0.97;
// A wake shorter than this needs no figure: it is over before the line is read.
const WORTH_A_TIME_MS = 10_000;
// A wait nothing can put a length on is late once it has outlasted a blip.
const UNTIMED_LATE_MS = 12_000;

const bootedShare = (steps: BootSteps): number =>
    steps.length === 0 ? 0 : steps.filter((step) => step.state === `done` || step.state === `failed`).length / steps.length;

/** How far a wake has got: the time it usually takes, and never behind what the sandbox has already answered. */
export const wakeShare = (input: Pick<WaitInput, `booting` | `steps` | `elapsedMs` | `pace`>): number => {
    const estimate = estimatedShare({ elapsedMs: input.elapsedMs, expectedMs: input.pace.expectedMs }) ?? 0;
    const answered = input.booting ? ANSWERED_AT + (BOOTED_AT - ANSWERED_AT) * bootedShare(input.steps) : 0;
    return Math.max(estimate, answered);
};

const wakeReading = (input: WaitInput, title: string): WaitReading => {
    const stuck = input.booting ? input.stuck : undefined;
    const late = stuck !== undefined || input.elapsedMs >= input.pace.lateMs;
    const timed = input.pace.expectedMs >= WORTH_A_TIME_MS;
    return {
        title,
        line: stuck !== undefined ? stuck : late ? t(`sandbox.wait.late`) : timed ? t(`sandbox.wait.usual`, { usual: spanWords(input.pace.expectedMs) }) : undefined,
        share: wakeShare(input),
        late,
        waking: true,
    };
};

/** The wait as the reader sees it; undefined once it has stopped being one, and what is wrong is another surface's to say. */
export const waitReading = (input: WaitInput): WaitReading | undefined => {
    const { words } = input;
    const found = words?.awaits === `wake`;
    const opening = input.wake || found ? t(`sandbox.diagnosis.asleepTitle`, { name: input.name }) : (words?.title ?? t(`sandbox.wait.opening`, { name: input.name }));
    if (input.booting) {
        return wakeReading(input, opening);
    }
    if (found || (input.wake && input.expected && (words === undefined || (words.waiting && words.awaits !== `cause`)))) {
        return wakeReading(input, opening);
    }
    if (words === undefined || !words.waiting) {
        return undefined;
    }
    const late = words.wait?.expectedMs === undefined ? input.elapsedMs >= UNTIMED_LATE_MS : overdue(words.wait);
    return {
        title: words.title,
        line: words.body ?? (late ? t(`sandbox.wait.late`) : undefined),
        share: words.wait === undefined ? undefined : progressShare(words.wait),
        late,
        waking: false,
    };
};

/** The boot as lines behind "Details": the daemon's own steps, each with how long it took, down to the one running. */
export const bootLines = (steps: BootSteps): string[] =>
    steps
        .filter((step) => step.state !== `pending`)
        .map((step) => `${step.label}: ${step.ms === undefined ? step.state : `${(step.ms / 1000).toFixed(1)}s`}${step.state === `failed` ? ` (failed)` : ``}`);
