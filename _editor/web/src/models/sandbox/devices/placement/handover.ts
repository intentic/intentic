import { formatBinaryBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { MoveProgress } from "./moveSteps";

// MOVING THE SANDBOX THIS PAGE RUNS IN (2026-12-10). Its move's stream ends at the daemon's `handover` (schemas/device-move.ts):
// the sandbox serving the page stops, crosses, and starts on the other computer, and nothing can tell the page how that
// went until it answers again. So the window holds one calm state for the gap instead of the lost-connection alarms,
// then reads where the sandbox runs once it answers: on the new computer (the move landed), or back on the old one (it
// failed after the handover, and the source started it again). Pure here, the state and its steps (handover.test.ts);
// the store that keeps it across a reload and the watch that feeds it are features/sandbox/devices/placement/handoverWatch.ts.

/** One end of the move, as the board names its computer. */
export interface HandoverEnd {
    readonly key: string;
    readonly name: string;
}

/**
 * - `leaving`: the stream said `handover`; the old daemon may still answer for the moment before it stops. A gap
 *   shorter than the connection's own check is never heard as a silence at all, so past the plan's estimate the page
 *   asks (`handoverProbeDue`): a daemon booted since the handover is the return, wherever it runs; where no boot can
 *   be compared, only the new computer listing it settles anything.
 * - `away`: it stopped answering; the move is crossing.
 * - `checking`: it answers again; where it runs is being read.
 * - `landed` / `returned`: read on the new computer, or back on the old one.
 * - `overdue`: it never came back within the move's patience; the usual outage reading takes over.
 */
export type HandoverPhase = `leaving` | `away` | `checking` | `landed` | `returned` | `overdue`;

export interface Handover {
    /** The sandbox's platform id: one sandbox's move never explains another's silence. */
    readonly sandbox: string;
    readonly slug: string;
    readonly name: string;
    readonly from: HandoverEnd;
    readonly to: HandoverEnd;
    /** Where the move stood when the page lost it: what the state shows as done. */
    readonly progress: MoveProgress | undefined;
    /** What crosses, from the plan; undefined where it did not say. */
    readonly bytes: number | undefined;
    /** The plan's estimate of the stop-to-start window. */
    readonly expectedMs: number | undefined;
    readonly startedAt: number;
    readonly phase: HandoverPhase;
    /** When it stopped answering. */
    readonly quietAt: number | undefined;
    /** Where it was read once back: the computer it runs on, when one lists it. */
    readonly found: HandoverEnd | undefined;
    /** The move's own words for a failure it said before the old daemon stopped. */
    readonly refusal: string | undefined;
    /** When the daemon that said `handover` started (`system.info` `running`): another boot answering is the return. */
    readonly bootedAt: number | undefined;
}

export type HandoverEvent =
    | { readonly kind: `quiet`; readonly at: number }
    | { readonly kind: `answered`; readonly at: number }
    | { readonly kind: `located`; readonly on: HandoverEnd | undefined }
    | { readonly kind: `refused`; readonly message: string }
    | { readonly kind: `tick`; readonly at: number }
    /** A daemon started since the handover answered: the sandbox is back, wherever it runs. */
    | { readonly kind: `booted` };

/** How long the old daemon may keep answering after `handover` before the page reads where it runs anyway. */
export const LEAVING_GRACE_MS = 2 * 60_000;
/** Past the plan's estimate of the gap, how long before the page asks whether it already landed. */
export const PROBE_MARGIN_MS = 5_000;
/** The least the page waits for it to come back, whatever the plan estimated. */
export const HANDOVER_FLOOR_MS = 5 * 60_000;
/** With no estimate: a cold move of a large sandbox over a home network. */
const HANDOVER_UNESTIMATED_MS = 30 * 60_000;

/** How long after it went quiet the page stops calling the silence a move. */
export const handoverPatienceMs = (handover: Pick<Handover, `expectedMs`>): number =>
    handover.expectedMs === undefined ? HANDOVER_UNESTIMATED_MS : Math.max(HANDOVER_FLOOR_MS, 4 * handover.expectedMs);

/** Whether to ask what answers while no return was heard: past the plan's estimate of the gap, which a gap shorter
 * than the connection's check slips through unnoticed. */
export const handoverProbeDue = (handover: Pick<Handover, `phase` | `startedAt` | `expectedMs`>, at: number): boolean =>
    (handover.phase === `leaving` || handover.phase === `away`) && at - handover.startedAt >= (handover.expectedMs ?? 0) + PROBE_MARGIN_MS;

export interface HandoverStart {
    readonly sandbox: string;
    readonly slug: string;
    readonly name: string;
    readonly from: HandoverEnd;
    readonly to: HandoverEnd;
    readonly progress: MoveProgress | undefined;
    readonly bytes: number | undefined;
    readonly expectedMs: number | undefined;
    readonly at: number;
    /** The boot of the daemon that ran the move, read before it started; undefined where it did not say. */
    readonly bootedAt: number | undefined;
}

export const beginHandover = (start: HandoverStart): Handover => ({
    sandbox: start.sandbox,
    slug: start.slug,
    name: start.name,
    from: start.from,
    to: start.to,
    progress: start.progress,
    bytes: start.bytes,
    expectedMs: start.expectedMs,
    startedAt: start.at,
    phase: `leaving`,
    quietAt: undefined,
    found: undefined,
    refusal: undefined,
    bootedAt: start.bootedAt,
});

// Where it was read. Before its return was heard the old computer still listing it may only mean it has not stopped
// yet, so only the new one listing it settles anything; once back, wherever it runs is the answer.
const locatedAt = (handover: Handover, on: HandoverEnd | undefined): Handover => {
    if (handover.phase === `leaving` || handover.phase === `away`) {
        return on?.key === handover.to.key ? { ...handover, phase: `landed`, found: on } : handover;
    }
    if (handover.phase !== `checking`) {
        return handover;
    }
    return { ...handover, phase: on?.key === handover.from.key ? `returned` : `landed`, found: on };
};

// The clock: the old daemon never going quiet, or the move never coming back.
const tickedAt = (handover: Handover, at: number): Handover => {
    if (handover.phase === `leaving` && at - handover.startedAt >= LEAVING_GRACE_MS) {
        return { ...handover, phase: `checking` };
    }
    if (handover.phase === `away` && at - (handover.quietAt ?? handover.startedAt) >= handoverPatienceMs(handover)) {
        return { ...handover, phase: `overdue` };
    }
    return handover;
};

/** One event folded into the handover. Settled phases take no more events. */
export const stepHandover = (handover: Handover, event: HandoverEvent): Handover => {
    if (handover.phase === `landed` || handover.phase === `returned` || handover.phase === `overdue`) {
        return handover;
    }
    switch (event.kind) {
        case `refused`:
            // The move said it failed before the old daemon stopped: nothing crossed, it never left.
            return handover.phase === `leaving` ? { ...handover, phase: `returned`, found: handover.from, refusal: event.message } : handover;
        case `quiet`:
            return handover.phase === `leaving` ? { ...handover, phase: `away`, quietAt: event.at } : handover;
        case `answered`:
            // While leaving, the answer is the old daemon's last word before it stops; only a return counts.
            return handover.phase === `away` ? { ...handover, phase: `checking` } : handover;
        case `booted`:
            return handover.phase === `checking` ? handover : { ...handover, phase: `checking` };
        case `located`:
            return locatedAt(handover, event.on);
        case `tick`:
            return tickedAt(handover, event.at);
    }
};

/** The window draws the move in place of the page while it is under way and not yet read. */
export const handoverShown = (handover: Handover | undefined): boolean =>
    handover !== undefined && (handover.phase === `leaving` || handover.phase === `away` || handover.phase === `checking`);

// ---- What the state draws ----

export type HandoverStageState = `done` | `now` | `next`;

/** One stretch of the move, drawn as a step: what the page last heard, what it is waiting through, what comes after. */
export interface HandoverStage {
    readonly key: `warm` | `send` | `start` | `back`;
    readonly state: HandoverStageState;
    readonly words: string;
}

const sizeOf = (bytes: number | undefined): string | undefined => (bytes === undefined || bytes <= 0 ? undefined : formatBinaryBytes(bytes));

/**
 * The move as steps. A warm move copied while it ran, so that stretch is done and only the changes since cross; a cold
 * one sends the whole sandbox after the stop. While `checking`, everything but reading where it runs is behind it.
 */
export const handoverStages = (handover: Handover): HandoverStage[] => {
    const back = handover.phase === `checking`;
    const crossing: HandoverStageState = back ? `done` : `now`;
    const warmed = handover.progress?.warmed === true;
    const copied = sizeOf(handover.progress?.total ?? handover.bytes);
    const stages: HandoverStage[] = warmed
        ? [
              {
                  key: `warm`,
                  state: `done`,
                  words: copied === undefined ? t(`sandbox.placement.handover.warmed`) : t(`sandbox.placement.handover.warmedSize`, { size: copied }),
              },
              { key: `send`, state: crossing, words: t(`sandbox.placement.handover.sendChanges`) },
          ]
        : [
              {
                  key: `send`,
                  state: crossing,
                  words: copied === undefined ? t(`sandbox.placement.handover.sendAll`) : t(`sandbox.placement.handover.sendAllSize`, { size: copied }),
              },
          ];
    return [
        ...stages,
        { key: `start`, state: crossing === `done` ? `done` : `next`, words: t(`sandbox.placement.step.starting`, { to: handover.to.name }) },
        ...(back ? [{ key: `back` as const, state: `now` as const, words: t(`sandbox.placement.handover.checking`) }] : []),
    ];
};

/** The receipt a settled handover is worth: where it now runs, or that it is back where it was. */
export interface HandoverReceipt {
    readonly tone: `done` | `problem`;
    readonly title: string;
    readonly detail: string | undefined;
}

export const handoverReceipt = (handover: Handover): HandoverReceipt | undefined => {
    if (handover.phase === `landed`) {
        const on = handover.found ?? handover.to;
        return { tone: `done`, title: t(`sandbox.placement.handover.landed`, { name: handover.name, on: on.name }), detail: undefined };
    }
    if (handover.phase === `returned`) {
        return {
            tone: `problem`,
            title: t(`sandbox.placement.handover.returned`, { name: handover.name, from: handover.from.name }),
            detail: handover.refusal ?? t(`sandbox.placement.handover.returnedDetail`, { to: handover.to.name }),
        };
    }
    return undefined;
};
