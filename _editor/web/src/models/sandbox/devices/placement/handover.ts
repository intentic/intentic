import { formatBinaryBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { Patience, ReturnAt } from "../../../../workbench/operations/followReturn";
import type { MoveProgress } from "./moveSteps";

// MOVING THE SANDBOX THIS PAGE RUNS IN (2026-12-10). Its move's stream ends at the daemon's `handover` (schemas/device-move.ts):
// the sandbox serving the page stops, crosses, and starts on the other computer, and nothing can tell the page how that
// went until it answers again. So the window holds one calm state for the gap instead of the lost-connection alarms,
// then reads where the sandbox runs once it answers: on the new computer (the move landed), or back on the old one (it
// failed after the handover, and the source started it again). What is known of the gap and how it is drawn, pure here;
// the move's run follows it (features/sandbox/placement/moveReturn.ts).

/** One end of the move, as the board names its computer. */
export interface HandoverEnd {
    readonly key: string;
    readonly name: string;
}

/** A move from its handover on. Plain data: a page that reloads mid-move goes on from it. */
export interface Handover {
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
    /** When the daemon that ran the move started (`system.info` `running`), read before it: another boot answering is the
     * return. Undefined where it did not say. */
    readonly bootedAt: number | undefined;
    readonly at: ReturnAt;
    /** When it stopped answering. */
    readonly quietAt: number | undefined;
}

/** Past the plan's estimate of the gap, how long before the page asks whether it already landed. */
const PROBE_MARGIN_MS = 5_000;
/** The least the page waits for it to come back, whatever the plan estimated. */
export const HANDOVER_FLOOR_MS = 5 * 60_000;
/** With no estimate: a cold move of a large sandbox over a home network. */
const HANDOVER_UNESTIMATED_MS = 30 * 60_000;

/**
 * How long a move is waited on: the sandbox crosses a network while it is away, for as long as its size takes. The old
 * daemon may go on answering while it stops, after which where it runs is read anyway; and once it is back, the devices
 * are asked for half a minute before the page gives up on a location.
 */
export const handoverPatience = (handover: Pick<Handover, `expectedMs`>): Pick<Patience, `leaving` | `away` | `back`> => ({
    leaving: 2 * 60_000,
    away: handover.expectedMs === undefined ? HANDOVER_UNESTIMATED_MS : Math.max(HANDOVER_FLOOR_MS, 4 * handover.expectedMs),
    back: 30_000,
});

/** Whether to ask what answers while no return was heard: past the plan's estimate of the gap, since a gap shorter than
 * the connection's own check is never heard as a silence at all. */
export const handoverProbeDue = (handover: Pick<Handover, `at` | `expectedMs`>, now: number): boolean =>
    now - handover.at.startedAt >= (handover.expectedMs ?? 0) + PROBE_MARGIN_MS;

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
 * one sends the whole sandbox after the stop. Once it is back, everything but reading where it runs is behind it.
 */
export const handoverStages = (handover: Handover): HandoverStage[] => {
    const back = handover.at.phase === `back`;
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
