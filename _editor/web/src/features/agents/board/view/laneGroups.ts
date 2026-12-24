import { settingKey, storedValue, storeValue } from "@intentic/ui/storage";
import { computed, type Ref, shallowRef } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { ACTIVE_PHASES, activeGroups, type ActivePhase, type ActiveReading, ownReading } from "../../../../models/fleet/board/activePhase";
import { cardFailure } from "../../../../models/agent-status/agentStatus-chips";
import { runStackOf } from "@intentic/sandbox-contract/models/agent-stack";
import { parentOf } from "@intentic/sandbox-contract/models/agent-starter";
import { cardKey, type Tray, trayRows } from "../../../../models/fleet/board/childFold";
import { type FleetAgent, finishedNeedsAction } from "../../../../models/fleet/useAgents-fleet";

// THE RUNS OF CARDS A LANE DRAWS, EACH UNDER ITS OWN HEAD. A lane is one run, save Finished holding routines (isRoutine,
// below) and Active once it holds more than one
// phase (activePhase.ts) and is long enough to need folding: working, up next and drafts each draw under a head the
// reader can fold. A lane of twenty is mostly one group they are not reading right now (eight messages booked for
// tonight, drafts from last week), and folding it gives the screen back to the turns under way. Working itself takes no
// head: it always leads, right under the lane's header. A lane of three fits on
// the screen already: heads there are three lines of chrome over three cards, and the order (working first) and the
// row-sized cards for what waits already say which is which.

// How many cards Active holds before its groups take heads: below it the lane fits on a screen, so nothing needs
// folding.
export const HEADS_FROM = 7;

// FINISHED KEEPS ITS ROUTINES AT ITS FOOT (2026-12-21). An automation's or an extension's runs ride one card
// (extensionRuns.stackTitleOf), and every run that ended put that card back at the top of Finished, so a recurring job
// (x-studio every few minutes) pushed the one-off work the reader came to review down the lane, a full card each for a
// name and a time. A stack whose last run asks nothing of anyone is a routine: it leaves the lane's order and stands
// under it as a row, under a head the reader can fold, as Active's waiting groups do. One that asks something stays a
// card in the lane's own order, where the reader looks: words at risk or a press owed (finishedNeedsAction: land, land
// again, an unfinished send), a failure or a land that broke (cardFailure), a conflict, or a sealed card's proof.
// Not Active, whose cards are work in flight: a finished run there would say it was running.
// Whether a card is a stack's at all is stackTitleOf's reading (one another agent started rides its parent instead),
// without the names it looks up.
export const isRoutine = (card: FleetAgent): boolean =>
    parentOf(card.startedBy) === undefined &&
    runStackOf(card) !== undefined &&
    card.seal?.sealed !== true &&
    !card.attention.conflict &&
    !finishedNeedsAction(card) &&
    cardFailure(card) === undefined;

// The lanes left to right, which is also the order a Shift+click range walks.
export const LANE_ORDER: readonly FleetLane[] = [`attention`, `active`, `finished`];

// What a head folds: one of Active's waiting groups, or Finished's routines.
export type FoldKey = ActivePhase | `routines`;

export interface LaneGroup {
    // `lane` for a lane drawn as one run (Finished's own order, its routines aside); the phase for one of Active's groups;
    // `routines` for the stacks Finished draws as rows at its foot (isRoutine).
    readonly key: FoldKey | `lane`;
    // Every card in it, folded or not.
    readonly cards: readonly FleetAgent[];
    // What it draws: every card, or folded, only the one wearing the ring (as Finished's window keeps it).
    readonly shown: readonly FleetAgent[];
    // Drawn under a head: Active holds more than one phase, and this is one of its waiting groups (never Working), or
    // Finished's routines, which always have one.
    readonly headed: boolean;
    // Its cards are drawn as rows (AgentCard `dense`) wherever the board is wide enough for the bigger card: only work in
    // flight wears that, so what waits to go by itself and a draft read a step down from the turns under way.
    readonly rows: boolean;
    // The head folds it. Under a query a lane is one headless run, so nothing folds: its matches must all be on screen.
    readonly foldable: boolean;
    readonly folded: boolean;
    // Up next's soonest instant (goesAt), which its folded head names: ANY_MOMENT reads as due now, Infinity as no time.
    readonly goesAt: number;
}

// WHICH GROUPS ARE FOLDED: the account's setting (@intentic/ui/storage), and the same on every visit, as a folded tray
// stays folded. One set for every board in the window.
const KEY = settingKey(`intentic.board.activeFolds`);

const isFoldKey = (value: string): value is FoldKey => value === `routines` || ACTIVE_PHASES.some((phase) => phase === value);

export const readFolds = (stored: string | undefined): ReadonlySet<FoldKey> => new Set((stored ?? ``).split(`,`).filter(isFoldKey));

const folds = shallowRef<ReadonlySet<FoldKey>>(readFolds(storedValue(KEY)));

// Takes a group's key whole: a lane drawn as one run has nothing to fold.
export const toggleFold = (key: LaneGroup["key"]): void => {
    if (key === `lane`) {
        return;
    }
    const next = new Set(folds.value);
    if (!next.delete(key)) {
        next.add(key);
    }
    folds.value = next;
    storeValue(KEY, [...next].join(`,`));
};

export interface LaneGroupsHost {
    // The cards each lane draws, filtered and windowed (boardLanes.cardsFor).
    readonly cardsFor: (lane: FleetLane) => FleetAgent[];
    readonly filtering: Readonly<Ref<boolean>>;
    // The card wearing the ring, which a folded group keeps in sight.
    readonly selected: Readonly<Ref<string | undefined>>;
    // The folded groups; this browser's own when absent.
    readonly folds?: Readonly<Ref<ReadonlySet<FoldKey>>>;
    // Finished is the archive's page, a pile with no routines aside; never when absent.
    readonly archive?: Readonly<Ref<boolean>>;
    // Whether a Finished card is a routine (isRoutine), read once per card by the host that already sorts on it; isRoutine
    // itself when absent.
    readonly routine?: (card: FleetAgent) => boolean;
    // The tray under a card (boardTrays), whose rows a range walks too.
    readonly trayFor: (card: FleetAgent) => Tray | undefined;
    // How each Active card a family rides reads there (childFold.families), by its cardKey; a card absent reads as itself.
    readonly scope?: { readonly boardFamilies: Readonly<Ref<ReadonlyMap<string, ActiveReading>>> };
}

export const useLaneGroups = (host: LaneGroupsHost) => {
    const folded = host.folds ?? folds;
    const readingOf = (card: FleetAgent): ActiveReading => host.scope?.boardFamilies.value.get(cardKey(card)) ?? ownReading(card);
    // A lane drawn as one run. Under a query every lane is: a list of matches has no phases or routines to set apart, and
    // the hits the lane leads with (laneHits.leadWith) would otherwise sit under whichever group they happen to be in.
    const whole = (cards: readonly FleetAgent[]): LaneGroup => ({
        key: `lane`,
        cards,
        shown: cards,
        headed: false,
        rows: false,
        foldable: false,
        folded: false,
        goesAt: Number.POSITIVE_INFINITY,
    });
    // Headed only when it holds more than one phase (a lane of one kind needs no heads to say so) and either is long
    // enough to want folding or has a group the reader folded: a fold they made keeps its head as the lane shrinks, so
    // the cards they put away don't spring back open when a turn under way finishes.
    const active = computed((): readonly LaneGroup[] => {
        const all = host.cardsFor(`active`);
        if (host.filtering.value) {
            // Under the key of the run Active always leads with, so the turns under way stay mounted as a query comes and goes.
            return all.length === 0 ? [] : [{ ...whole(all), key: `working` }];
        }
        const groups = activeGroups(all, (card) => readingOf(card).phase);
        const keptFold = groups.some(({ phase }) => phase !== `working` && folded.value.has(phase));
        const split = groups.length > 1 && (all.length >= HEADS_FROM || keptFold);
        return groups.map(({ phase, cards }) => {
            // Working takes no head, so it has no fold either: it is always first, right under the lane's header, and the
            // turns under way are what the folds give the screen back to.
            const headed = split && phase !== `working`;
            const shut = headed && folded.value.has(phase);
            return {
                key: phase,
                cards,
                shown: shut ? cards.filter((card) => card.id === host.selected.value) : cards,
                headed,
                rows: phase !== `working`,
                foldable: headed,
                folded: shut,
                goesAt: phase === `next` ? Math.min(...cards.map((card) => readingOf(card).goesAt)) : Number.POSITIVE_INFINITY,
            };
        });
    });
    const routine = host.routine ?? isRoutine;
    // Finished's own order, then its routines under their head. Folded, the routines keep only the one wearing the ring,
    // as a folded group of Active's does.
    const finished = computed((): readonly LaneGroup[] => {
        const all = host.cardsFor(`finished`);
        if (host.archive?.value === true || host.filtering.value) {
            return [whole(all)];
        }
        const routines = all.filter(routine);
        if (routines.length === 0) {
            return [whole(all)];
        }
        const shut = folded.value.has(`routines`);
        return [
            whole(all.filter((card) => !routine(card))),
            {
                key: `routines`,
                cards: routines,
                shown: shut ? routines.filter((card) => card.id === host.selected.value) : routines,
                headed: true,
                rows: true,
                foldable: true,
                folded: shut,
                goesAt: Number.POSITIVE_INFINITY,
            },
        ];
    });
    const groupsFor = (lane: FleetLane): readonly LaneGroup[] => {
        if (lane === `active`) {
            return active.value;
        }
        if (lane === `finished`) {
            return finished.value;
        }
        return [whole(host.cardsFor(lane))];
    };

    // What is folded, as one value the lanes' motion can watch: a fold moves every card under it, Finished's included.
    const activeFolded = computed(() => [...folded.value].join(`,`));
    // In drawing order, each card followed by the rows its tray draws, so a range can start or end on a child; a folded
    // group's cards are not drawn, so no range opens them.
    const paneOrder = computed(() =>
        LANE_ORDER.flatMap((lane) => groupsFor(lane).flatMap((group) => group.shown.flatMap((card) => [card, ...trayRows(host.trayFor(card))]))),
    );
    return { groupsFor, activeFolded, paneOrder };
};
