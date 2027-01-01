import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { t } from "@intentic/ui/i18n";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { computerAgents } from "../../../../client/sandbox/useDaemonRoutes";
import { computed, type Ref } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { holdsTerm } from "../../../../models/fleet/board/holdsTerm";
import type { SubagentRoster } from "../../../../models/fleet/subagentRoster";
import { clearableOf, FINISHED_WINDOW, type FleetAgent, windowFinished } from "../../../../models/fleet/useAgents-fleet";
import { insideRun, runMatches, runsInLane, runsNeedingYou } from "../../../../models/fleet/useWorkflowRuns";
import type { DropTarget } from "../laneDrop";
import { type BoardView, windowedIn } from "./boardView";
import { useBoardTrays } from "../../../../models/fleet/board/boardTrays";
import { type HitRanks, leadWith, useLaneHits } from "./laneHits";
import type { ActiveReading } from "../../../../models/fleet/board/activePhase";
import { type BesideCards, draftsUnderAttention, type FoldKey, isRoutine, LANE_ORDER, type LaneGroupsHost, useLaneGroups } from "./laneGroups";
import { cardKey } from "../../../../models/fleet/board/childFold";

// What each lane draws and what the board says about it: runs above their lane's cards, Finished capped at its window
// or standing aside for the archive a page at a time, a filter narrowing all of it; every count the header, the tail
// rows and the empty screens say is taken from those same rows, so no two of them can disagree.

export interface LaneHead {
    readonly key: FleetLane;
    readonly label: string;
    readonly empty?: string;
    // What the lane says on a first run, when nothing has ever been in it: what will arrive there, not that nothing has.
    readonly first?: string;
}

export const laneHeads = (): readonly LaneHead[] => [
    {
        key: `attention`,
        label: t(`shared.attention`),
    },
    // Active never says its first-run line: that lane holds the first agent's slot instead (FirstAgentSlot).
    {
        key: `active`,
        label: t(`shared.active`),
        empty: useVocabulary().value.laneActiveEmpty,
        first: useVocabulary().value.laneActiveEmpty,
    },
    // On this computer a conversation's work is in the reader's folder as it is made: nothing waits to land, so the lane
    // says what it holds rather than promising a review that never comes (local/agents/).
    computerAgents.value
        ? { key: `finished`, label: t(`shared.finished`), empty: t(`local.agents.board.finishedEmpty`), first: t(`local.agents.board.finishedFirst`) }
        : {
              key: `finished`,
              label: t(`shared.finished`),
              empty: useVocabulary().value.laneFinishedEmpty,
              first: useVocabulary().value.laneFinishedFirst,
          },
];

// A lane's look while a card is in flight, one class string per state rather than composed flags: two ring widths or
// min-heights in one list would resolve by Tailwind's emit order, not by intent.
const dropClass = (
    lane: FleetLane,
    drop: { readonly accepts: boolean; readonly archive: boolean; readonly over: DropTarget | undefined },
): string => {
    // The archive has no `data-drop` while it occupies the Finished column: it is not a lane and must not advertise being one.
    if (!drop.accepts || (lane === `finished` && drop.archive)) {
        return `min-h-24 opacity-40`;
    }
    return drop.over === lane ? `min-h-24 bg-primary-600/5 ring-2 ring-primary-500/60` : `min-h-24 ring-1 ring-line-strong/60`;
};

// Whether a held wake answers a query, by the two things its card shows of it: what it is called and what fired it.
const wakeMatches = (entry: AutomationApproval, needle: string, matchCase: boolean): boolean =>
    [entry.title ?? entry.automationId, entry.payload ?? ``].some((text) => holdsTerm(text, needle, matchCase));

export interface LanesHost {
    readonly view: Readonly<Ref<BoardView>>;
    // What the scope left on the board (boardScope): the cards, and the children riding under them.
    readonly scope: {
        // Every conversation it kept, those the lanes draw no card for included.
        readonly scopedFleet: Readonly<Ref<readonly FleetAgent[]>>;
        readonly boardLanes: Readonly<Ref<Record<FleetLane, FleetAgent[]>>>;
        readonly boardChildren: Readonly<Ref<ReadonlyMap<string, readonly FleetAgent[]>>>;
        readonly boardHosts: Readonly<Ref<ReadonlyMap<string, FleetAgent>>>;
        // How each Active card a family rides reads there (childFold.families), by its cardKey.
        readonly boardFamilies: Readonly<Ref<ReadonlyMap<string, ActiveReading>>>;
        readonly boardCalls: Readonly<Ref<ReadonlyMap<string, readonly FleetAgent[]>>>;
        readonly boardRunRows: Readonly<Ref<readonly WorkflowRun[]>>;
        readonly archivedRunRows: Readonly<Ref<readonly WorkflowRun[]>>;
        readonly ledgerRunIds: Readonly<Ref<ReadonlySet<string>>>;
        readonly scopedHeld: Readonly<Ref<readonly AutomationApproval[]>>;
    };
    // The board's filter (useAgentFilter); `partial` while the daemon's half of the answer is still out.
    readonly filter: {
        readonly active: Readonly<Ref<boolean>>;
        readonly needle: Readonly<Ref<string>>;
        readonly matchCase: Readonly<Ref<boolean>>;
        readonly matches: (agent: FleetAgent) => boolean;
        // The query is this agent's id whole (idMatch.ts).
        readonly exact: (agent: FleetAgent) => boolean;
        // The query is in the title, and `wears`: in the name a stack's card goes by (useAgentFilter).
        readonly titled: (agent: FleetAgent) => boolean;
        readonly mentions: (agent: FleetAgent) => boolean;
        readonly apart: (agent: FleetAgent) => boolean;
        readonly wears?: (card: FleetAgent) => boolean;
        readonly archivedMatches: Readonly<Ref<readonly FleetAgent[]>>;
        readonly sessionMatches: Readonly<Ref<readonly unknown[]>>;
        readonly partial: Readonly<Ref<boolean>>;
    };
    readonly drag: {
        readonly dragging: Readonly<Ref<boolean>>;
        readonly over: Readonly<Ref<DropTarget | undefined>>;
        readonly accepts: (target: DropTarget) => boolean;
    };
    // The fleet store, this sandbox's alone: its cards, its lanes and its archive.
    readonly agents: {
        readonly fleet: Readonly<Ref<readonly FleetAgent[]>>;
        readonly lanes: Readonly<Ref<Record<FleetLane, FleetAgent[]>>>;
        readonly archived: Readonly<Ref<readonly FleetAgent[]>>;
        readonly heldWakes: Readonly<Ref<readonly AutomationApproval[]>>;
    };
    // The roster rows each conversation's card carries in its tray too: its runtime's in-process subagents, and the
    // children it spawned that are not conversations yet (subagentRoster.rowsOf).
    readonly roster: Pick<SubagentRoster, "rowsOf">;
    // The card wearing the ring, which the Finished window keeps wherever it sits, and a folded group of Active's too.
    readonly selected: Readonly<Ref<string | undefined>>;
    // The folded groups, Active's and Finished's routines (laneGroups.ts); this browser's own when absent.
    readonly folds?: Readonly<Ref<ReadonlySet<FoldKey>>>;
    // The visible stack name, with this host's extension-job labels: Finished's routines sort by it.
    readonly routineTitle?: (card: FleetAgent) => string;
    // The work done in batches that waits for its hour, which Up next holds beside its cards (boardBatches.ts).
    readonly next?: Readonly<Ref<BesideCards>>;
    // How many cards Attention holds under its agents' that no agent waits on: the asks, and what a list's batches ask.
    readonly asking?: Readonly<Ref<number>>;
    // How many findings that can wait stand under those, on a panel of their own.
    readonly wait?: Readonly<Ref<number>>;
    // How many things done on a person's yes stand at Finished's foot, on a panel of their own.
    readonly settled?: Readonly<Ref<number>>;
    // This sandbox's roster is neither heard nor remembered yet, so the lanes hold only this browser's drafts, and the
    // board is no first run either, lest a busy sandbox be greeted as new; a board that is never waiting when absent.
    readonly waiting?: Readonly<Ref<boolean>>;
}

// Finished's routines (laneGroups.isRoutine), read once per roster frame since the window and the groups both sort on
// them, and the lane's window. The window caps the lane's own order only: the routines stand under it whole, one row per
// automation however long ago it last ran, so a busy morning of one-off work never folds them into "N earlier", nor they
// it. The ringed card joins the window wherever it sits (windowFinished); `selected` is undefined while nothing windows.
const useFinishedWindow = (scope: LanesHost["scope"], selected: () => string | undefined) => {
    const finished = (): readonly FleetAgent[] => scope.boardLanes.value.finished;
    const routineKeys = computed(() => new Set(finished().filter(isRoutine).map(cardKey)));
    const routine = (card: FleetAgent): boolean => routineKeys.value.has(cardKey(card));
    const finishedWindow = computed(() => {
        const own = windowFinished(
            finished().filter((card) => !routine(card)),
            selected(),
            (agent) => agent.id,
        );
        const kept = new Set(own.shown);
        return { shown: finished().filter((card) => kept.has(card) || routine(card)), hidden: own.hidden };
    });
    return { routine, finishedWindow };
};

// The board's lane groups (laneGroups.ts), read off its host: Finished's routines aside from its own order, but never on the
// archive's page, and Active's folds.
const useBoardGroups = (
    host: LanesHost,
    cardsFor: (lane: FleetLane) => FleetAgent[],
    routine: (card: FleetAgent) => boolean,
    trayFor: LaneGroupsHost["trayFor"],
) =>
    useLaneGroups({
        cardsFor,
        filtering: host.filter.active,
        selected: host.selected,
        folds: host.folds,
        archive: computed(() => host.view.value.archive),
        routine,
        routineTitle: host.routineTitle,
        next: host.next,
        asking: host.asking,
        wait: host.wait,
        settled: host.settled,
        trayFor,
        scope: host.scope,
    });

// The workflow runs each lane draws above its cards, and what a query found in one.
const useLaneRuns = ({ view, scope, filter, agents }: LanesHost, windowed: Readonly<Ref<boolean>>) => {
    // Read from the fleet, not the ledger: "blocked" is a live fact about a conversation, and the ledger knows the scheduler.
    const needingYou = computed(() => runsNeedingYou(agents.fleet.value));
    // A run under a query answers for its steps, since they have no cards of their own to answer with (runMatches).
    const runKept = (run: WorkflowRun): boolean =>
        !filter.active.value || runMatches(run, filter.needle.value, agents.fleet.value, filter.matches, filter.matchCase.value);
    // The step a query was found in, for a run whose own name and request do not say why it is here.
    const foundStep = (run: WorkflowRun): FleetAgent | undefined =>
        filter.active.value ? agents.fleet.value.find((agent) => agent.workflow?.runId === run.runId && filter.matches(agent)) : undefined;
    const liveRuns = computed(() => scope.boardRunRows.value.filter(runKept));
    const archivedRuns = computed(() => scope.archivedRunRows.value.filter(runKept));
    // The archive is a different list wearing Finished's shape, the other lanes empty while it is open; otherwise the
    // window caps Finished's runs as it caps its cards, and a capped run hides its steps too.
    const runsFor = (lane: FleetLane): WorkflowRun[] => {
        if (view.value.archive) {
            return lane === `finished` ? archivedRuns.value : [];
        }
        return runsInLane(liveRuns.value, lane, windowed.value ? FINISHED_WINDOW : Number.POSITIVE_INFINITY, needingYou.value);
    };
    // The runs Finished's window capped.
    const hiddenRuns = (): number => runsInLane(liveRuns.value, `finished`, Number.POSITIVE_INFINITY, needingYou.value).length - runsFor(`finished`).length;
    return { needingYou, foundStep, runsFor, hiddenRuns };
};

// What a query found off the board, lest a filter answer "nothing" for a hit one click away.
const useBeyond = (
    { view, scope, filter }: LanesHost,
    ranks: HitRanks,
    trays: { readonly cardOf: (agent: FleetAgent) => FleetAgent; readonly childrenOf: (card: FleetAgent) => readonly FleetAgent[] },
) => {
    // A filed run lists its steps; filed children collapse to their filed parent unless named whole by their id.
    const archivedHits = computed(() => {
        const raw = filter.archivedMatches.value.filter((agent) => !insideRun(agent, scope.ledgerRunIds.value));
        const seen = new Set<string>();
        const collapsed: FleetAgent[] = [];
        for (const agent of raw) {
            const entry = filter.exact(agent) ? agent : trays.cardOf(agent);
            const key = cardKey(entry);
            if (!seen.has(key)) {
                seen.add(key);
                collapsed.push(entry);
            }
        }
        return leadWith(collapsed, ranks, trays.childrenOf);
    });
    const beyondCount = computed(() => archivedHits.value.length + filter.sessionMatches.value.length);
    // Not while the archive is the Finished column, since those cards are on screen there already.
    const beyondVisible = computed(() => filter.active.value && !view.value.archive && beyondCount.value > 0);
    const beyondLabel = computed(() =>
        [
            archivedHits.value.length > 0 ? t(`agents.boardLanes.inArchive`, { count: archivedHits.value.length }) : ``,
            filter.sessionMatches.value.length > 0 ? t(`agents.boardLanes.inEarlierChats`, { count: filter.sessionMatches.value.length }) : ``,
        ]
            .filter((part) => part !== ``)
            .join(` · `),
    );
    return { archivedHits, beyondCount, beyondVisible, beyondLabel };
};

export const useBoardLanes = (host: LanesHost) => {
    const { view, scope, filter, agents, drag } = host;
    const windowed = computed(() => windowedIn(view.value, filter.active.value));
    const { needingYou, foundStep, runsFor, hiddenRuns } = useLaneRuns(host, windowed);
    // The children riding under the cards, and the archive with its own filed children under their filed parents.
    const trays = useBoardTrays({ scope, archived: agents.archived, filter, roster: host.roster, selected: host.selected });
    const { archivedCards, answers } = trays;
    const wears = (card: FleetAgent): boolean => filter.wears?.(card) === true;
    const ranks: HitRanks = {
        exact: filter.exact,
        titled: (agent) => filter.titled(agent) || wears(agent),
        own: (agent) => filter.matches(agent) || wears(agent),
        mentions: filter.mentions,
        apart: filter.apart,
    };
    // The wakes Attention draws, which a query narrows as it does the cards under them.
    const held = computed(() =>
        filter.active.value
            ? scope.scopedHeld.value.filter((entry) => wakeMatches(entry, filter.needle.value, filter.matchCase.value))
            : scope.scopedHeld.value,
    );
    // How many rows the archive would draw: a run with four steps counts as one row there, not five.
    const archiveSize = computed(() => archivedCards.value.length + scope.archivedRunRows.value.length);
    // Filters the whole pile first, then pages the result, never the reverse, or a match nine hundred rows down reads as none.
    const archiveRows = computed(() =>
        filter.active.value ? leadWith(archivedCards.value.filter(answers), ranks, trays.childrenOf) : archivedCards.value,
    );
    const archiveHidden = computed(() => Math.max(0, archiveRows.value.length - view.value.shown));
    // Whether anything ever happened here: an untouched draft has not, an archive has (a history, not an empty workspace).
    // Asked of the sandbox, never of what the scope keeps: "Mine" with none of the reader's own read as a first run, and took
    // the switch back to Everyone off the header (2026-12-28).
    const started = computed(
        () =>
            agents.fleet.value.some((agent) => agent.status !== `draft`) ||
            scope.ledgerRunIds.value.size > 0 ||
            agents.heldWakes.value.length > 0 ||
            archiveSize.value > 0,
    );
    // AN EMPTY BOARD ALWAYS SHOWS THE LANES. A first board used to be a centred hero that turned into three columns the
    // moment anything was sent, so a new reader met the board twice and learned the first one was a placeholder. A first run
    // draws the lanes it will keep, with the first agent's slot in Active where its card will arrive; the archive always
    // opens onto the lanes it fills, never onto a slot.
    const first = computed(() => host.waiting?.value !== true && !started.value && !view.value.archive);
    // The lanes as the board draws them, which everything that asks where a card stands reads: drafts under Attention, but a
    // first run's in Active, where it takes the slot's place.
    const boardLanes = computed(() =>
        first.value ? scope.boardLanes.value : draftsUnderAttention(scope.boardLanes.value, scope.boardFamilies.value),
    );
    const { routine, finishedWindow } = useFinishedWindow(scope, () => (windowed.value ? trays.selectedCard.value : undefined));
    // Finished draws its window or the archive's page, the other lanes everything; a filter lifts the window first, since a
    // result set must not hide some of its own matches, while the archive keeps its page, its pile being unbounded.
    const cardsFor = (lane: FleetLane): FleetAgent[] => {
        if (lane === `finished` && view.value.archive) {
            return archiveRows.value.slice(0, view.value.shown);
        }
        const source = lane === `finished` && windowed.value ? finishedWindow.value.shown : boardLanes.value[lane];
        return filter.active.value ? leadWith(source.filter(answers), ranks, trays.childrenOf) : source;
    };
    // Each lane's runs of cards in drawing order (laneGroups.ts), and the order a Shift+click range walks through them.
    const groups = useBoardGroups(host, cardsFor, routine, trays.trayFor);
    const { foundAs, keptIn, hits } = useLaneHits({
        filtering: filter.active,
        order: LANE_ORDER,
        matches: filter.matches,
        wears,
        childrenOf: trays.childrenOf,
        cards: (lane) => (lane === `finished` && view.value.archive ? archiveRows.value : cardsFor(lane)),
        others: (lane) => runsFor(lane).length + (lane === `attention` && !view.value.archive ? held.value.length + (host.asking?.value ?? 0) : 0),
    });
    // What Finished's tail row folds away: the window's own count, plus the runs the same window capped.
    const hiddenFinished = computed(() => finishedWindow.value.hidden + hiddenRuns());
    const { archivedHits, beyondCount, beyondVisible, beyondLabel } = useBeyond(host, ranks, trays);
    const kept = computed(() => LANE_ORDER.reduce((sum, lane) => sum + keptIn(lane), 0));
    // Not "n of 84" any more (2026-12-24): how many cards do not match is nothing a search is asked. The field's own spinner
    // says the count may still grow (`partial`), and none is said by the board itself (`noMatches`, `beyondOnly`), never by a
    // zero that the daemon's half may yet turn into forty.
    const matchTally = computed(() =>
        !filter.active.value || kept.value === 0 ? `` : t(`agents.boardLanes.matches`, { count: kept.value }, kept.value),
    );
    // The list off the board then stands in the lanes' place. Said once an answer is whole, and kept through the next
    // letters' partial ones, or the empty lanes came back between every two keystrokes.
    const beyondOnly = computed<boolean>((was) => beyondVisible.value && kept.value === 0 && (was === true || !filter.partial.value));
    // The words a whole answer found nothing for. More typed onto them is found nowhere either, so they stand while that is
    // read and asked, or the note went and came back on every letter past the first that matched nothing.
    const noneFor = computed<string | undefined>((was) => {
        if (!filter.active.value || kept.value > 0 || beyondCount.value > 0) {
            return undefined;
        }
        const words = filter.needle.value;
        return !filter.partial.value ? words : was !== undefined && words.includes(was) ? was : undefined;
    });
    // The filter's own empty state (cards exist, none matched), never on a partial answer alone.
    const noMatches = computed(() => noneFor.value !== undefined && !view.value.archive);
    // Whether a lane that kept nothing says 0: once a query's first whole answer is in, and from then on, for the same reason.
    const answered = computed<boolean>((was) => filter.active.value && (was === true || !filter.partial.value));
    // The very ids Clear sends, and the count it says is theirs, so the button never offers a sweep that would move nothing.
    const clearable = computed(() => {
        const inScope = new Set(scope.scopedFleet.value.map((agent) => agent.id));
        return clearableOf(agents.lanes.value, (agent) => inScope.has(agent.id)).map((agent) => agent.id);
    });
    const laneDropClass = (lane: FleetLane): string =>
        drag.dragging.value ? dropClass(lane, { accepts: drag.accepts(lane), archive: view.value.archive, over: drag.over.value }) : ``;
    return {
        boardLanes,
        cardsFor,
        ...groups,
        childrenOf: trays.childrenOf,
        subagentsOf: trays.subagentsOf,
        cardOf: trays.cardOf,
        callOf: trays.callOf,
        trayFor: trays.trayFor,
        trayState: trays.trayState,
        toggleTray: trays.toggleTray,
        familyOf: trays.familyOf,
        familyIds: trays.familyIds,
        withFamilies: trays.withFamilies,
        runsFor,
        foundStep,
        foundAs,
        keptIn,
        hits,
        held,
        needingYou,
        finishedWindow,
        archivedCards,
        archiveSize,
        archiveHidden,
        hiddenFinished,
        archivedHits,
        beyondVisible,
        beyondCount,
        beyondLabel,
        beyondOnly,
        matchTally,
        noMatches,
        answered,
        clearable,
        first,
        laneDropClass,
    };
};
