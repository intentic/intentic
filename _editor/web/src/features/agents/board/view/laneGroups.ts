import { settingKey, storedValue, storeValue } from "@intentic/ui/storage";
import { computed, type Ref, shallowRef } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { ACTIVE_PHASES, activeGroups, type ActivePhase, type ActiveReading, ownReading } from "../../../../models/fleet/board/activePhase";
import { cardFailure } from "../../../../models/agent-status/agentStatus-chips";
import { stackTitleOf } from "../../../../models/agent-status/extensionRuns";
import { runStackOf } from "@intentic/sandbox-contract/models/agent-stack";
import { parentOf } from "@intentic/sandbox-contract/models/agent-starter";
import { cardKey, type Tray, trayRows } from "../../../../models/fleet/board/childFold";
import { type FleetAgent, finishedNeedsAction } from "../../../../models/fleet/useAgents-fleet";

// THE RUNS OF CARDS A LANE DRAWS. A lane is one run in its own order, and what is not the work it is read for stands under
// that as panels of rows, each under a head the reader can fold (LaneGroupBlock): what goes by itself (up next) under
// Active, the findings that can wait and the drafts under Attention (draftsUnderAttention, below), and under Finished its
// routines (isRoutine, below) and what was done on a person's yes (boardBatches.ts). A lane of
// twenty is mostly one group they are not reading right now (eight messages booked for tonight, drafts from last week): as
// rows it is a third of its height, and folded it gives the rest of the screen back to the turns under way. Working itself
// is never a panel: it always leads, right under the lane's header.
// HOWEVER FEW IT HOLDS. Until 2026-12-26 a lane under seven cards drew them all as cards, since a head was then a line of
// its own over them. A panel of one row is no taller than the card it stands for, and a waiting card that turned into a
// row as the lane reached its seventh was a card changing shape for something that happened elsewhere.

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

// Routines are an inventory, not Finished's timeline: their names keep their places while runs come and go. Sort by the
// name the row actually wears (an extension job's label included), naturally and case-insensitively, then by id for a
// stable tie. Under a query the lane's relevance order still wins; the archive stays a timeline too.
const routineNames = new Intl.Collator(undefined, { numeric: true, sensitivity: `base` });
const defaultRoutineTitle = (card: FleetAgent): string => stackTitleOf(card, () => undefined) ?? card.id;
const routineOrder =
    (titleOf: (card: FleetAgent) => string) =>
    (a: FleetAgent, b: FleetAgent): number =>
        routineNames.compare(titleOf(a), titleOf(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// WHERE DRAFTS STAND (2026-12-27). A draft is Active's by the lane rule (laneOf) and stays so everywhere it is counted: the
// Agents badge, the chime and every other sandbox's icon count what is filed in Attention, and nobody waits on a draft. But
// only its reader can move it, and Active is the board's longest lane while Attention is often empty. So the board draws
// them at Attention's foot, under every agent that asks something, and sending one moves its card on to Active.
// AT EVERY WIDTH (2026-12-28, the owner). The width decides how the lanes are laid out (boardGrid.ts), never which lane a
// card is in. For a day a board without three steady columns kept drafts in Active, so as not to push the turns under way
// down where Attention stands over it, and narrowing the window moved them to another lane; the group folds instead.
const isDraft = (card: FleetAgent, families: ReadonlyMap<string, ActiveReading> | undefined): boolean =>
    (families?.get(cardKey(card)) ?? ownReading(card)).phase === `draft`;

export const draftsUnderAttention = (
    lanes: Record<FleetLane, FleetAgent[]>,
    families: ReadonlyMap<string, ActiveReading>,
): Record<FleetLane, FleetAgent[]> => {
    const drafts = lanes.active.filter((card) => isDraft(card, families));
    return drafts.length === 0
        ? lanes
        : { ...lanes, attention: [...lanes.attention, ...drafts], active: lanes.active.filter((card) => !isDraft(card, families)) };
};

// The lanes left to right, which is also the order a Shift+click range walks.
export const LANE_ORDER: readonly FleetLane[] = [`attention`, `active`, `finished`];

// What a head folds: one of Active's waiting groups, the findings that can wait, Finished's routines, or what was done on a yes.
export type FoldKey = ActivePhase | `wait` | `routines` | `settled`;

// What a group holds that is no agent's card (boardBatches.ts): how many rows, and when the first of them goes.
export interface BesideCards {
    readonly count: number;
    readonly goesAt: number;
}

export interface LaneGroup {
    // `lane` for a lane drawn as one run (Attention's or Finished's own order, what stands under it aside); the phase for one
    // of Active's groups, its drafts under Attention; `wait` for the findings there that can wait (inboxSources.canWait), no
    // card among them; `routines` for the stacks Finished draws as rows at its foot (isRoutine), and `settled` under those
    // for the posts that went out and the actions carried out, no card among them either.
    readonly key: FoldKey | `lane`;
    // Every card in it, folded or not.
    readonly cards: readonly FleetAgent[];
    // What it draws: every card, or folded, only the one wearing the ring (as Finished's window keeps it).
    readonly shown: readonly FleetAgent[];
    // A panel of rows under a head that folds it: up next, what can wait, drafts or Finished's routines, never Working.
    // Under a query a lane is one headless run, so nothing folds: its matches must all be on screen.
    readonly headed: boolean;
    readonly folded: boolean;
    // Up next's soonest instant (goesAt), which its folded head names: ANY_MOMENT reads as due now, Infinity as no time.
    readonly goesAt: number;
    // What it holds that is no agent's card: over a panel's rows, under the cards of a lane's own order.
    readonly beside: number;
}

// WHICH GROUPS ARE FOLDED: the account's setting (@intentic/ui/storage), and the same on every visit, as a folded tray
// stays folded. One set for every board in the window.
// ROUTINES START FOLDED (2026-12-31, the owner): they ask nothing, and the corner cuts Finished's own cards to make room for
// their rows (cornerCut.ts), so a long list of them hid the results the lane is read for. So do the findings that can wait,
// for the same reason: there is always one, and Attention is read for what cannot. And so does what was done on a yes
// (2027-01-01), a record somebody looks up once in a while. What is kept is that the reader
// opened them, so folds kept from before, which never named them open, start folded too.
const STARTS_FOLDED = [`wait`, `routines`, `settled`] as const;
const openedAs = (key: (typeof STARTS_FOLDED)[number]): string => `${key}:open`;
const KEY = settingKey(`intentic.board.activeFolds`);

const isFoldKey = (value: string): value is FoldKey => [...STARTS_FOLDED, ...ACTIVE_PHASES].some((key) => key === value);

export const readFolds = (stored: string | undefined): ReadonlySet<FoldKey> => {
    const kept = (stored ?? ``).split(`,`);
    return new Set<FoldKey>([...kept.filter(isFoldKey), ...STARTS_FOLDED.filter((key) => !kept.includes(openedAs(key)))]);
};

export const writeFolds = (folded: ReadonlySet<FoldKey>): string => [...folded, ...STARTS_FOLDED.filter((key) => !folded.has(key)).map(openedAs)].join(`,`);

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
    storeValue(KEY, writeFolds(next));
};

export interface LaneGroupsHost {
    // The cards each lane draws, filtered and windowed (boardLanes.cardsFor).
    readonly cardsFor: (lane: FleetLane) => FleetAgent[];
    readonly filtering: Readonly<Ref<boolean>>;
    // The card wearing the ring, which a folded group keeps in sight.
    readonly selected: Readonly<Ref<string | undefined>>;
    // The work the sandbox does in batches that waits for its hour, up next with the cards that do; none when absent.
    readonly next?: Readonly<Ref<BesideCards>>;
    // The cards Attention holds that no agent waits on (the asks, what a list's batches ask), under those one does; none when absent.
    readonly asking?: Readonly<Ref<number>>;
    // The findings that can wait, how many, on a panel of their own under those; none when absent.
    readonly wait?: Readonly<Ref<number>>;
    // What was done on a person's yes, how many, on a panel of its own at Finished's foot; none when absent.
    readonly settled?: Readonly<Ref<number>>;
    // The folded groups; this browser's own when absent.
    readonly folds?: Readonly<Ref<ReadonlySet<FoldKey>>>;
    // Finished is the archive's page, a pile with no routines aside; never when absent.
    readonly archive?: Readonly<Ref<boolean>>;
    // Whether a Finished card is a routine (isRoutine), read once per card by the host that already sorts on it; isRoutine
    // itself when absent.
    readonly routine?: (card: FleetAgent) => boolean;
    // The visible stack name, with the host's extension-job labels; a routine panel sorts by it (routineOrder).
    readonly routineTitle?: (card: FleetAgent) => string;
    // The tray under a card (boardTrays), whose rows a range walks too.
    readonly trayFor: (card: FleetAgent) => Tray | undefined;
    // How each Active card a family rides reads there (childFold.families), by its cardKey; a card absent reads as itself.
    readonly scope?: { readonly boardFamilies: Readonly<Ref<ReadonlyMap<string, ActiveReading>>> };
}

const NONE_BESIDE: BesideCards = { count: 0, goesAt: Number.POSITIVE_INFINITY };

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
        folded: false,
        goesAt: Number.POSITIVE_INFINITY,
        beside: 0,
    });
    // A panel of rows at a lane's foot. Folded, it keeps only the one wearing the ring.
    const panel = (key: FoldKey, cards: readonly FleetAgent[], { goesAt, count }: BesideCards = NONE_BESIDE): LaneGroup => {
        const shut = folded.value.has(key);
        return { key, cards, shown: shut ? cards.filter((card) => card.id === host.selected.value) : cards, headed: true, folded: shut, goesAt, beside: count };
    };
    const active = computed((): readonly LaneGroup[] => {
        const all = host.cardsFor(`active`);
        if (host.filtering.value) {
            // Under the key of the run Active always leads with, so the turns under way stay mounted as a query comes and goes.
            return all.length === 0 ? [] : [{ ...whole(all), key: `working` }];
        }
        const beside = host.next?.value ?? NONE_BESIDE;
        const groups = activeGroups(all, (card) => readingOf(card).phase).map(({ phase, cards }) => {
            // Working takes no head, so it has no fold either: the turns under way are what the folds give the screen back to.
            if (phase === `working`) {
                return { ...whole(cards), key: phase };
            }
            return panel(phase, cards, phase === `next` ? { count: beside.count, goesAt: Math.min(beside.goesAt, ...cards.map((card) => readingOf(card).goesAt)) } : undefined);
        });
        // Up next with nothing in it but that work stands where its cards would: under Working, over what drafts are left here.
        const at = groups.findIndex(({ key }) => key !== `working`);
        return beside.count === 0 || groups.some(({ key }) => key === `next`) ? groups : groups.toSpliced(at === -1 ? groups.length : at, 0, panel(`next`, [], beside));
    });
    // What asks something, then under it what can wait and the drafts (draftsUnderAttention).
    const attention = computed((): readonly LaneGroup[] => {
        const all = host.cardsFor(`attention`);
        const drafts = host.filtering.value ? [] : all.filter((card) => isDraft(card, host.scope?.boardFamilies.value));
        const asks = { ...whole(drafts.length === 0 ? all : all.filter((card) => !drafts.includes(card))), beside: host.asking?.value ?? 0 };
        const wait = host.filtering.value ? 0 : (host.wait?.value ?? 0);
        return [asks, ...(wait === 0 ? [] : [panel(`wait`, [], { ...NONE_BESIDE, count: wait })]), ...(drafts.length === 0 ? [] : [panel(`draft`, drafts)])];
    });
    const routine = host.routine ?? isRoutine;
    const byRoutine = routineOrder(host.routineTitle ?? defaultRoutineTitle);
    // Finished's own order, then its routines under their head in their own stable, alphabetical order.
    const finished = computed((): readonly LaneGroup[] => {
        const all = host.cardsFor(`finished`);
        if (host.archive?.value === true || host.filtering.value) {
            return [whole(all)];
        }
        const routines = all.filter(routine).toSorted(byRoutine);
        const settled = host.settled?.value ?? 0;
        return [
            whole(routines.length === 0 ? all : all.filter((card) => !routine(card))),
            ...(routines.length === 0 ? [] : [panel(`routines`, routines)]),
            ...(settled === 0 ? [] : [panel(`settled`, [], { ...NONE_BESIDE, count: settled })]),
        ];
    });
    const lanes = { attention, active, finished } satisfies Record<FleetLane, Readonly<Ref<readonly LaneGroup[]>>>;
    const groupsFor = (lane: FleetLane): readonly LaneGroup[] => lanes[lane].value;

    // How much stands at a lane's foot that it is not read for: each draft under Attention, and what can wait there and what was
    // done under Finished, each as the one panel it is (boardBatches.rowsIn).
    const quietUnder = (lane: FleetLane): number =>
        groupsFor(lane).reduce((sum, { key, cards }) => sum + (key === `draft` && lane === `attention` ? cards.length : key === `wait` || key === `settled` ? 1 : 0), 0);

    // What is folded, as one value: in the render it turns in, the cards that come and go are the fold's (cardComings.useTurning).
    const activeFolded = computed(() => [...folded.value].join(`,`));
    // In drawing order, each card followed by the rows its tray draws, so a range can start or end on a child; a folded
    // group's cards are not drawn, so no range opens them.
    const paneOrder = computed(() =>
        LANE_ORDER.flatMap((lane) => groupsFor(lane).flatMap((group) => group.shown.flatMap((card) => [card, ...trayRows(host.trayFor(card))]))),
    );
    return { groupsFor, quietUnder, activeFolded, paneOrder };
};
