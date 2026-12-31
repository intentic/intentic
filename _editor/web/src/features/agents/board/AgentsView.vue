<script setup lang="ts">
import {
    Button,
    ConfirmDialog,
    ContextMenu,
    ProjectChip,
    SwipeRow,
    toneWash,
    ui,
    useDevice,
} from "@intentic/ui";
import { computed, inject, onMounted, provide, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { startAgent } from "../../../models/fleet/agentActions";
import { synthesizing } from "../fleet/synthesizeSessions";
import { dropHint, pendingOf } from "./laneDrop";
import { useAgentDrag } from "./useAgentDrag";
import { useAgentFilter } from "./useAgentFilter";
import { projectScope, setProjectScope } from "../../../app/projectScope";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import { useAuth } from "../../../client/auth/useAuth";
import { foreignShare } from "../../../models/fleet/presses/foreignPress";
import { presenceOthers } from "../../../workbench/presence/usePresence";
import { useSandboxSharedAccess } from "../../../models/sandbox/useSandboxSharedAccess";
import { useAgents } from "../../../models/fleet/useAgents";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { computerAgents } from "../../../client/sandbox/useDaemonRoutes";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { listedViewMissing, WORKFLOWS } from "../../../workbench/views/listedViews";
import type { FleetLane } from "../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { agentDisplayTitle } from "../../../models/agent-status/agentStatus-meta";
import { stackTitleOf, useJobLabel } from "../../../models/agent-status/extensionRuns";
import { pendingOn } from "../../../models/fleet/useAgents-provisional";
import { useWorkflowRuns } from "../../../models/fleet/useWorkflowRuns";
import { useSubagentRoster } from "../../../models/fleet/subagentRoster";
import { barHasControls } from "../../../workbench/bar/barControls";
import { chatOnScreen, chatWide, showChat } from "../../../models/conversations/panel/chatPanelLayout";
import { subagentOnScreen } from "../../../models/conversations/panel/subagentView";
import { openRunInChat, pointAtChat } from "../../../models/fleet/openRun";
import { summonChat } from "../../../models/conversations/run/summon";
import { chatStrip } from "../../../models/conversations/panel/useChat-strip";
import LaneHeader from "../../../components/LaneHeader.vue";
import AgentCard from "./cards/AgentCard.vue";
import BeyondResults from "./BeyondResults.vue";
import { cardSwipeAction, cardSwipeOf } from "./cards/cardSwipe";
import SelectionDock from "./dock/SelectionDock.vue";
import { type Docked, useSelectionDock } from "./dock/selectionDock";
import CopyOffer from "../../../parts/copies/CopyOffer.vue";
import FirstAgentSlot from "./cards/FirstAgentSlot.vue";
import LaneSkeleton from "./cards/LaneSkeleton.vue";
import { markHinted } from "../../tour/tourMarks";
import ChildRows from "../../../parts/fleet/ChildRows.vue";
import { CHILD_ROWS } from "../../../models/fleet/board/childRows";
import HeldWakeCard from "./cards/HeldWakeCard.vue";
import LaunchCards from "./cards/LaunchCards.vue";
import AttentionElsewhere from "./cards/AttentionElsewhere.vue";
import WorkflowRunCard from "./cards/WorkflowRunCard.vue";
import LaneBatches from "./batches/LaneBatches.vue";
import LaneCards from "./LaneCards.vue";
import LaneGroupBlock from "./LaneGroupBlock.vue";
import FinishedLaneActions from "./FinishedLaneActions.vue";
import BoardSearch from "./BoardSearch.vue";
import BoardAsk from "./ask/BoardAsk.vue";
import BoardLight from "./BoardLight.vue";
import BoardPeek from "./peek/BoardPeek.vue";
import BoardOwnerScope from "./BoardOwnerScope.vue";
import { useArchiveDoor } from "./view/archiveDoor";
import { useBoardCommands } from "./view/boardCommands";
import { laneHeads, useBoardLanes } from "./view/boardLanes";
import NoMatchesNote from "./NoMatchesNote.vue";
import BoardMetrics from "../metrics/BoardMetrics.vue";
import BoardAway from "../away/BoardAway.vue";
import { LIVE_METRICS_KEY } from "../../../models/sandbox/liveMetrics";
import { usePhoneLanes } from "./view/phoneLanes";
import { useBoardBatches } from "./view/boardBatches";
import { useBoardLaunches } from "./view/boardLaunches";
import { useAttentionAsk } from "./view/attentionAsk";
import { useBoardPresses } from "./view/boardPresses";
import { useBoardScope } from "../../../models/fleet/board/boardScope";
import { useBoardAsks } from "../../asks/useBoardAsks";
import { useBoardFindings } from "../../inbox/useOwedFindings";
import { useStarters } from "../../../models/starters/starters";
import { useBoardView } from "./view/boardView";
import { LANE_ORDER, type LaneGroup } from "./view/laneGroups";
import { type CardSetup, cardSetup, repeatedSetups } from "./session/repeatedSetup";
import { sameTaskModels } from "./session/sameTask";
import { sessionMark } from "../../../models/agent-status/ownership";
import { isSealed } from "../../../models/agent-status/sealView";
import { cardKey } from "../../../models/fleet/board/childFold";
import { barPin, boardInset, boardSides, GRID_PAD, LANE_GLYPH, LANE_HEAD, LANE_INSET, PAGE_GUTTER, useBoardGrid } from "./view/boardGrid";
import { BOARD_COVER, useBoardCards } from "./view/boardOpening";
import { cardComings, useAnswering } from "./view/cardComings";
import { useCornerFit } from "./view/cornerFit";
import { scrollersIn, useLaneBoxes, usePageFade } from "./view/laneBox";
import { useCardMenu } from "./view/cardMenu";
import { useFamilyArchive } from "./view/familyArchive";
import { useCardFocus, useCardRing } from "./view/cardSelection";
import { useBoardBar } from "./view/boardBar";
import { useBoardSearch } from "./view/boardSearch";
import { useFlickerReport, useLaneMotion } from "./view/laneMotion";
import { useT } from "@intentic/ui/i18n";
import { duskWorn } from "../../../skins/lastLight";
import { useSkin } from "../../../skins/useSkin";
import { useWallpaper } from "../../../skins/useWallpaper";
// Kanban across Attention/Active/Finished, pure projections of laneOf; a drop runs the action that causes a lane change
// (laneDrop), never assigns status directly. Template and wiring: what the lanes draw and cover, how the board is being
// read, the selection, the menu, the motion and the commands are the headless modules in `view/`.
const t = useT();
const { withCorner = false } = defineProps<{ withCorner?: boolean }>(); // a `corner` slot to stand at Finished's foot (cornerFit.ts)
const router = useRouter();
const { mobile, coarse } = useDevice();
// The geek metrics are the desktop's: its shell reads them once (ShellDesktop.vue) for this board's header and its cards
// (liveMetrics.ts), undefined while they are off. A phone reads none, whatever Settings says: its board has no foot to
// spare from the line a new agent is asked in.
const liveMetrics = inject(LIVE_METRICS_KEY, undefined);
const agents = useAgents();
const { archived, archiveLoading, archiveFailure, archive, restore } = agents;
const drag = useAgentDrag();
const { dragged, dragging, draggedId, over, action, accepts, ghostStyle, pendingResolve, confirmResolve, cancelResolve } = drag;
const { resolveNow, keepDeletedNow, restoreDeletedNow, pressLand, pendingLand, confirmLand, cancelLand, unwatchNow } = drag;
// The press a phone's land confirm ends in, in the reader's words for it, and the card it names.
const words = useVocabulary();
const landingName = computed(() => pendingLand.value?.title ?? t(`agents.agentsView.thisAgent`));
// Resolved live, so a rename or a status change stays visible while the dialog asks.
const resolveTarget = computed(() => (pendingResolve.value === undefined ? undefined : agents.agentById(pendingResolve.value)));
const hint = computed(() => dropHint(action.value, dragged.value, over.value));
const pendingFor = (agent: FleetAgent) => pendingOf(agent, pendingOn(agent.id, agent.sandboxId), agents.busyIds.value);
// Its field is always on the header, not behind a glyph, so nobody has to learn the board is searchable.
const jobLabel = useJobLabel();
const routineTitle = (agent: FleetAgent): string => stackTitleOf(agent, jobLabel) ?? agentDisplayTitle(agent);
const filter = useAgentFilter(jobLabel);
const { query, needle, matchCase, active: filtering, clear: clearFilter, snippetOf, idMatchOf, sessionMatches, quoteAhead } = filter;
const filterField = ref<InstanceType<typeof BoardSearch> | undefined>(undefined);
const { view, move } = useBoardView(needle);
const workflows = useWorkflowRuns();
const { roles } = useRoles();
const { user } = useAuth();
// How much of the archive is other people's, for the one press that deletes all of it (the purge confirm below).
const othersArchived = computed(() => foreignShare(archived.value, user.value?.email, presenceOthers.value));
const { sharedAccess } = useSandboxSharedAccess();
const narrowed = { archive: () => view.value.archive, filter };
const batches = useBoardBatches(computed(() => view.value.archive || filtering.value), useBoardAsks(narrowed), useBoardFindings(narrowed));
const scope = useBoardScope({ agents, runs: workflows.runs, batchChats: batches.chats, roles, me: computed(() => user.value?.email), sharedAccess });
const { ownerOptions, ownerScope, projectHidden, attentionElsewhere } = scope;
const ring = useCardRing({ mobile, strip: chatStrip, wide: chatWide, runs: workflows.runs });
const { highlightId, inPane } = ring;
// The subagent this window's chat is stepped into, while its parent's column is still what the chat shows. The view is
// held per window and only the panel prunes it (keepSubagentWhileShown), so with the chat popped out this window's copy
// outlives the column: read on its own it rings a row the reader has since moved away from.
const subagentShown = computed(() => {
    const shown = subagentOnScreen.value;
    return shown !== undefined && (shown.parentId === highlightId.value || inPane(shown.parentId)) ? shown : undefined;
});
// A card or spawned child wears the ring while the chat shows it, unless it is only the column a subagent is shown in:
// the row pressed is what is selected, not its parent (ChatRowList's rule).
const ringed = (id: string): boolean => (id === highlightId.value || inPane(id)) && subagentShown.value?.parentId !== id;
// The subagents each card's runtime ran in-process, which ride in its tray beside the conversations it spawned.
const roster = useSubagentRoster();
// Switched to a sandbox whose roster this browser neither heard nor remembers: the lanes would hold its drafts alone
// until the stream answers, so they hold placeholders instead. Not while it refuses outright, which no wait answers,
// nor in the archive, which is its own read.
const { connection, activeSandboxId } = useSandbox();
const waiting = computed(() => !agents.rosterKnown.value && connection.value.phase !== `blocked` && !view.value.archive);
const boardEl = ref<HTMLElement | undefined>(undefined);
const anchored = computed(() => withCorner);
const lanes = useBoardLanes({ view, scope, filter, drag, agents, roster, selected: highlightId, waiting, next: batches.next, asking: batches.asked, routineTitle });
const { boardLanes, draftsUnder, cardsFor, runsFor, needingYou, archivedCards, archiveSize, archiveHidden, hiddenFinished, archivedHits, laneDropClass } = lanes;
const { childrenOf, subagentsOf, callOf, familyOf, familyIds, held, keptIn, foundAs } = lanes;
const { beyondVisible, beyondCount, beyondLabel, beyondOnly, noMatches, answered, clearable, first } = lanes;
// A restored hit lands on the board and so ends `beyondOnly`; the list the reader is going through stays open rather than folding under them.
const restoreFound = (agent: FleetAgent): void => {
    if (beyondOnly.value) {
        move({ kind: `unfold` });
    }
    void restore([agent.id]);
};
// What opens and shuts the trays under the cards (ChildRows' `shown`): the ring, the panes beside it, a subagent's
// transcript on screen, one of Active's groups folded. A render that moves any of it is one the lanes' motion measures across.
const folds = (): string => `${highlightId.value}|${chatStrip.value.panes.join(`,`)}|${subagentShown.value?.id}|${lanes.activeFolded.value}`;
const { setCardEl, isMovingLane, revealCard, elementOf } = useLaneMotion({ lanes: boardLanes, filtering, drag, folds });
// The board is put together under a cover and shown whole (boardOpening.ts, BoardCover.vue); of a long lane the cards in sight
// are drawn first, begun again for every word the board is asked (laneFill.ts).
const asked = computed(() => (filtering.value ? `${matchCase.value ? `Aa` : ``}/${needle.value}` : ``));
const covered = inject(BOARD_COVER, () => ref(true), true);
const { opening, fills, reveal } = useBoardCards({
    groupsFor: lanes.groupsFor,
    waiting,
    sandbox: activeSandboxId,
    covered,
    board: boardEl,
    view,
    words: asked,
    above: (lane) => above(lane),
    across: (lane) => (spans(lane) ? 2 : 1),
    docked: () => (beyondVisible.value && !mobile.value && (view.value.beyond || beyondOnly.value) ? beyondCount.value : 0),
    // At rest the corner cuts Finished to what fits above it, off its cards as they are drawn (cornerFit.ts).
    cut: () => withCorner && !narrow.value && !view.value.all && !view.value.archive,
    reveal: revealCard,
});
const answering = useAnswering(asked);
// Nor under the cover, where nobody sees one sandbox's cards make way for another's.
const comings = cardComings(() => covered.value || answering());
const focus = useCardFocus({
    ring,
    lanes,
    filter,
    agents,
    drag,
    move,
    reveal,
    router,
    route: useRoute(),
    mobile,
    strip: chatStrip,
    summon: summonChat,
});
const { focusAgent, focusSubagent, drillIn, reviewAgent, enterAgent, closeAgent, openSession } = focus;
// The chat a list's batches run in, which has no card of its own while one does.
const openBatches = (id: string): void => {
    const agent = agents.agentById(id);
    if (agent !== undefined) {
        focusAgent(agent);
    }
};
// A card's archive and restore take the children riding under it (boardTrays.familyOf), from the card and its menu alike;
// an archive that takes any asks first, with the count (familyArchive.ts).
const withFamilies = (ids: readonly string[]): string[] => lanes.withFamilies(ids, agents.agentById);
const familyArchive = useFamilyArchive({ archive, familyIds, agentById: agents.agentById, coarse });
const { pending: pendingFamilyArchive, heading: familyArchiveHeading } = familyArchive;
// A card a thumb swipes aside on a touch screen runs its own filing press (cardSwipe.ts): an archive asks first when it
// takes children along, and leaves the same receipt with Undo a touch screen gets for one card.
const swipeCard = (agent: FleetAgent): void => {
    switch (cardSwipeOf(agent)) {
        case `archive`:
            void familyArchive.request(agent);
            return;
        case `restore`:
            void restore(familyIds(agent));
            return;
        case `close`:
            closeAgent(agent);
            return;
    }
};
const { cardMenu, cardMenuItems, openCardMenu } = useCardMenu({
    mobile,
    focus,
    agents: {
        // The menu does not read what a stop answered (StopOutcome): the card it moves is the answer there.
        stopWatching: async (id) => void (await agents.stopWatching(id)),
        archive: familyArchive.requestIds,
        restore: (ids) => restore(withFamilies(ids)),
    },
    // What's selected IS what's on screen: a card in a split is marked with every card beside it (inPane).
    selected: (agent) => (inPane(agent.id) ? chatStrip.value.panes.flatMap((id) => agents.agentById(id) ?? []) : [agent]),
});
// The trays under the cards (ChildRows), which follow their children, fold and ring on their own clock (childRows.ts).
provide(CHILD_ROWS, {
    childrenOf,
    subagentsOf,
    stateOf: lanes.trayState,
    toggle: lanes.toggleTray,
    // An in-process row is on screen while this window's chat shows its transcript (subagentView.ts).
    selected: (id) => ringed(id) || subagentShown.value?.id === id,
    needle,
    matchCase,
    idMatchOf,
    snippetOf,
    open: (child, event) => focusAgent(child, event),
    openSubagent: focusSubagent,
    review: drillIn,
    menu: openCardMenu,
    peeks: true,
    setRowEl: setCardEl,
});
const { announcement, pendingPurge, purging, pulsing, toggleArchive, confirmPurge } = useArchiveDoor({ view, move, agents });
const { stoppingRuns, stopRun, archiveRun, restoreRun, openRun, openRunGraph, releaseWake, synthesize, starts, clears } = useBoardPresses({
    workflows,
    agents,
    router,
    workflowsPage: computed(() => !listedViewMissing(WORKFLOWS.view)),
    chat: {
        strip: chatStrip,
        // Where ChatPanel draws a run's diagram: a wide panel, on a desktop.
        diagram: computed(() => chatWide.value && !mobile.value),
        mobile,
        // As an agent card's press does (cardSelection.focusAgent): a chat folded into its bookmark comes back to show what moved.
        follow: (run) => {
            void openRunInChat(run);
            showChat();
        },
        point: pointAtChat,
    },
});
// A filtered board is a result set wearing the lanes' shape, so it doesn't drag: half the lanes may read "no matches"
// and a drop would act on a lane the user isn't really seeing.
const grabCard = (event: PointerEvent, agent: FleetAgent, card: HTMLElement): void => {
    if (filtering.value) {
        return;
    }
    drag.begin(event, agent, card);
};
const LANES = computed(laneHeads);
// A wallpaper shows through the lanes (wallpapers.css), so their headers drop the band of the board's ground they pin on
// (the chat's own surface without one, Agents.vue); a pinned header with nothing behind it would slide over the cards
// scrolling under it, so they scroll away with the lane.
const { wallpaper } = useWallpaper();
const papered = computed(() => wallpaper.value !== `none`);
// The Sunset skin lights its own picture (sunset.css). Not on a phone, whose cards cover all of it.
const { skin } = useSkin();
const lit = computed(() => duskWorn(skin.value, wallpaper.value) && !mobile.value);
useAttentionAsk({
    board: boardEl,
    filtering,
    clearFilter,
    inArchive: computed(() => view.value.archive),
    leaveArchive: toggleArchive,
    // Not the drafts at the lane's foot, which nobody is waiting on.
    rows: () => ({ cards: cardsFor(`attention`).filter((agent) => agent.status !== `draft`), runs: runsFor(`attention`), wakes: held.value.length + batches.asked.value }),
    openCard: (agent) => focusAgent(agent),
    openRun,
});
// What a first run's slot offers to press (models/starters/starters.ts), off facts the rail already fetched.
const starters = useStarters();
const launching = useBoardLaunches(computed(() => view.value.archive || filtering.value));
// A phone draws only the lanes with something in them (phoneLanes.ts).
const { drawnLanes, bareLane, saysEmpty, content } = usePhoneLanes({ mobile, heads: LANES, view, lanes, scope, dragging, filtering, launching, batches, waiting });
// The lanes' grid at the board's width and by which in-flight lanes are empty, and Finished's fold (boardGrid.ts).
const { narrow, fit, placed, laneGrid, placeOf, above, spans, sayInHeader, toggleFinished } = useBoardGrid({ board: boardEl, view, move, content, saysEmpty, filtering, first, waiting, dragging, anchored });
// A stacked board off a phone scrolls as one page, whose scrollbar takes a gutter; lanes in columns each scroll in their own box.
const gutter = computed(() => narrow.value && !mobile.value);
const sides = computed(() => boardSides(fit.value, gutter.value));
// A panel's cards are rows where a row has the width (LaneGroupBlock): a mini or tile card is already slimmer than one.
const rowFit = computed(() => fit.value === `full` || fit.value === `compact`);
// A RAISED CARD MEANS THE READER IS ASKED FOR SOMETHING, so only Attention's are. What runs and what is done lies on one sheet a
// lane, a row each: as panes of their own they were some twenty equal boxes, and none of them led (2026-12-27, the owner). Not
// where a lane spans the board, whose cards stand two abreast, nor on a mini or tile board, whose cards are slimmer than rows.
const onSheet = (lane: FleetLane): boolean => lane !== `attention` && rowFit.value && !spans(lane);
// What a card says it runs on: nothing for a private one, nor for an automation's.
const setupOf = (agent: FleetAgent): CardSetup | undefined =>
    isSealed(agent) || stackTitleOf(agent, jobLabel) !== undefined ? undefined : cardSetup(agent, sessionMark(agent, user.value?.email, presenceOthers.value));
// The cards that leave out their model and login for the card right above (repeatedSetup.ts). Not where a lane stands two
// abreast, with no one card above another.
const repeated = computed((): ReadonlySet<string> => {
    // Neither a slimmer card nor a query's result draws the facts line at all.
    if (fit.value !== `full` || filtering.value) {
        return new Set();
    }
    const hasTray = (agent: FleetAgent): boolean => childrenOf(agent).length > 0 || subagentsOf(agent).length > 0;
    return new Set(
        LANE_ORDER.filter((lane) => !spans(lane)).flatMap((lane) =>
            lanes.groupsFor(lane).flatMap((group) => (group.headed ? [] : [...repeatedSetups(group.shown, { setupOf, hasTray })])),
        ),
    );
});
// The compact cards that name their model after all (sameTask.ts): the same task's, on several.
const modelTold = computed(() => (fit.value === `compact` ? sameTaskModels(LANE_ORDER.flatMap((lane) => cardsFor(lane)), (agent) => setupOf(agent)?.model) : undefined));
// What a card of a lane is drawn from, read here and nowhere in its markup below: a card with none of it changed is not
// drawn again (LaneCards), and the roster ticks about once a second per running turn.
const cardIn = (lane: FleetLane, group: LaneGroup) => (agent: FleetAgent) => ({
    agent,
    // A draft under Attention is not one of its calls, and wears no tint of theirs.
    lane: agent.status === `draft` ? `active` : lane,
    fit: fit.value,
    dense: narrow.value || group.headed,
    row: group.headed && rowFit.value,
    sheet: !group.headed && onSheet(lane),
    repeats: repeated.value.has(cardKey(agent)),
    model: modelTold.value?.get(cardKey(agent)),
    dragging: draggedId.value === agent.id && dragging.value,
    pending: pendingFor(agent),
    ringed: ringed(agent.id),
    still: agent.id !== highlightId.value,
    found: foundAs(agent),
    snippet: snippetOf(agent),
    idMatch: idMatchOf(agent),
    query: needle.value,
    matchCase: matchCase.value,
    family: familyOf(agent).length,
    call: callOf(agent),
    swipe: coarse.value ? cardSwipeOf(agent) : undefined,
    moving: isMovingLane(agent.id),
    // A mini or tile card has no width for its children's rows: its corner names a child's ask (`call`), its chat the rest.
    tray: fit.value === `full` || fit.value === `compact`,
    trayRaised: !onSheet(lane),
    trayCompact: fit.value === `compact` || group.headed,
});
// A slim board's header (boardGrid.ts `CardFit`): the owner filter a picker, the field a glyph that takes the row once open,
// and only what still fits beside them; a sliver of a board keeps the field alone.
const slim = computed(() => fit.value !== `full` && !mobile.value);
const sliver = computed(() => fit.value === `mini` || fit.value === `tile`);
const searchOpen = ref(false);
const searchRow = computed(() => slim.value && (searchOpen.value || query.value !== ``));
// Under a query the corner stands aside: the lane it is taken from is full of matches, and none of them is a usage reading.
// Unseen and not taken down, as it was until 2026-12-27: putting it up again was a fifth of what clearing a search cost.
const cornerShown = computed(() => withCorner && !filtering.value);
const { scroller: scrollerEl, grid: gridEl, active: cornered, attach, lane: cornerLane, gap: cornerGap, cards: look, bleed, room, earlier, tailed, crowded: cornerCrowded } = useCornerFit({ drawn: () => cornerShown.value, narrow, view, filtering, hiddenFinished, tailRow: () => fit.value === `tile`, beside: () => chatStrip.value.active });
// Out of sight it stays folded as it was, or it came back unfolding.
const cornerFolds = computed<boolean>((was) => (cornerShown.value ? cornerCrowded.value : was === true));
// Where the selected session's card went while it is out of sight, a subagent's being the card it rides under (selectionDock.ts),
// by the name that card wears.
const selectedId = computed(() => subagentShown.value?.parentId ?? highlightId.value);
const { docked, show: showSelected } = useSelectionDock({
    // A phone's board has no chat beside it and marks no card. Under a query the lanes hold what was looked for, which the
    // strip stood over, pointing to a card that was often none of it.
    card: () => (mobile.value || filtering.value || selectedId.value === undefined ? undefined : elementOf(selectedId.value)),
    narrow,
    page: scrollerEl,
    uncover: () => move({ kind: `uncover`, into: `lane` }),
});
const dockedTitle = computed(() => {
    const agent = docked.value === undefined || selectedId.value === undefined ? undefined : agents.agentById(selectedId.value);
    return agent === undefined ? `` : (stackTitleOf(agent, jobLabel) ?? agentDisplayTitle(agent));
});
// Whether the strip stands at this edge: of its lane, or of the page the lanes are stacked in. Not while a card is in hand.
const docksAt = (edge: Docked[`edge`], lane?: Docked[`lane`]): boolean =>
    docked.value?.edge === edge && !dragging.value && dockedTitle.value !== `` && (lane === undefined ? narrow.value : !narrow.value && docked.value.lane === lane);
// The box each lane's cards scroll in, under its title (laneBox.ts).
const laneBoxes = useLaneBoxes({ narrow, room }, { attach, look, bleed });
// Not under the selection's strip, which stands on that edge and would dissolve with the cards it covers.
usePageFade(scrollerEl, computed(() => narrow.value && papered.value && !mobile.value && !docksAt(`above`)));
// What the field says and its keys do, what the rows that are no agent's card mark, and the scroll around a query (boardSearch.ts).
const { tally, announcement: foundAnnouncement, marked, stepOf, walk, onFieldStep } = useBoardSearch({ filter, lanes, move, unfolded: computed(() => view.value.beyond || beyondOnly.value), selected: highlightId, reveal, open: focusAgent, scrollers: () => scrollersIn(boardEl.value), mobile });
// In a tab of Intentic Browser the header is on the bar over the page (boardBar.ts), and the lanes begin at its foot. Not in one as
// narrow as a phone, whose bar has no room for it.
const carried = computed(() => barHasControls() && !mobile.value);
const scoped = computed(() => user.value !== null && sharedAccess.value && !first.value);
const boardBar = useBoardBar({
    carried,
    filter,
    tally,
    walk,
    owner: ownerScope,
    bare: () => first.value && !filtering.value,
    owners: () => (scoped.value ? ownerOptions.value : []),
    project: () => (projectScope.value === undefined ? undefined : { name: projectScope.value, hidden: projectHidden.value, clear: () => setProjectScope(undefined) }),
    synthesis: () => ({ of: chatStrip.value.panes.length, busy: synthesizing.value, start: synthesize }),
    start: () => (starts.value && !chatOnScreen.value ? { label: words.value.newAgent, press: () => void startAgent() } : undefined),
});
useBoardCommands({ agents, filterField: computed(() => (carried.value ? boardBar : filterField.value)) });
useFlickerReport(() => ({ layout: `${laneGrid.value} fit=${fit.value} corner=${cornerShown.value}/${cornered.value}`, lanes: boardLanes.value, ring: highlightId.value, trays: lanes.trayFor }));

// Being here is what the getting-started board moment asks for: once the reader has seen the board, it stops pointing.
onMounted(() => markHinted(`board`, `visited`));
</script>
<!-- `relative` positions what the board holds outside its scroller only (the scroller is its own containing block); the fixed drag ghost and the app's notification lane need no containing block here. -->
<!-- `overflow-x-clip`: nothing the board holds outside its scroller (the header row, what is positioned against this box)
     may scroll the section around it sideways either. A clip, not a scroller, so it costs the sticky headers nothing, and
     the fixed ghost and drop target, placed against the window, are not cut by it. -->
<!-- Kept outside the template: a comment inside it makes this multi-root, and dev patches a multi-root subtree
     unoptimized — every slotted child, closed dialogs included, redraws on every board render. -->
<template>
    <!-- A phone's board is one page, its header the top of it: the bar scrolls away with the cards rather than keeping two rows
         of a small screen. Wider, the lanes scroll and nothing passes under the bar, which is the window's own. -->
    <div ref="boardEl" class="agents-board relative flex h-full min-h-0 flex-col" :class="mobile ? 'overflow-y-auto overflow-x-hidden' : 'overflow-x-clip'">
        <BoardLight v-if="lit" />
        <!-- The board's segment of the window's top bar (`.view-header`), blended: the wallpaper runs up under it (wallpapers.css
             paints `.agents-board`) with no line, and it is one row, never two, so its height meets the chat's.
             Wide, three columns, the outer two of equal share, so the search sits in the middle of the board whatever stands
             either side of it (the owner filters on the left, the geek metrics, night and New agent on the right). The
             metrics hold to one line that does not grow with what goes wrong (SandboxMetricsSummary), so their half keeps
             room; on 2026-11-24 the search went left for a day to give them more, and the header lost its centre. Narrow, the
             groups keep their controls' width and the search takes what is left. A phone has no such bar: there the search
             takes a row of its own, at a finger's height. In a tab of Intentic Browser there is no such row: all of it is on the bar
             over the page (boardBar.ts), and only what night and the metrics open is here, hung from its top edge. -->
        <template v-if="carried">
            <BoardAway carried />
            <BoardMetrics v-if="liveMetrics !== undefined" :metrics="liveMetrics" carried />
        </template>
        <div
            v-else
            class="view-header view-header-blend relative items-center gap-2"
            :class="[
                sides,
                mobile ? 'view-header-wrap flex flex-wrap gap-y-1 py-1' : 'overflow-hidden',
                gutter ? PAGE_GUTTER : '',
                !mobile && narrow ? 'flex' : '',
                !mobile && !narrow ? 'grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:px-6' : '',
            ]"
        >
            <div v-show="!searchRow" class="col-start-1 flex min-w-0 items-center gap-2" :class="mobile ? `flex-auto flex-wrap` : slim ? `min-w-0 flex-1` : narrow ? `shrink-0` : ``">
                <!-- Whose sessions the board shows; hidden when access names only one person, since Everyone and Mine say the same thing, on a first run, with no sessions to split, and on a tile board, whose header holds the filter alone. -->
                <BoardOwnerScope v-if="scoped && fit !== `tile`" v-model="ownerScope" :options="ownerOptions" :folded="slim" :mobile="mobile" />
                <!-- The open project, and the way out of it: the same scope the workspace chip clears, so both say the same thing. -->
                <ProjectChip :project="projectScope" :hidden="projectHidden" noun="agents" @clear="setProjectScope(undefined)" />
            </div>
            <!-- Not on a first run: there is nothing yet to filter, and a field over an empty board reads as the board's
                 point. It arrives with the first card, in the place it keeps. -->
            <BoardSearch
                v-if="!first || filtering"
                ref="filterField"
                v-model:open="searchOpen"
                :filter="filter"
                :folds="slim"
                :dense="!mobile"
                :tally="tally"
                :field-class="mobile ? 'order-last basis-full' : narrow ? 'min-w-24 flex-1' : 'col-start-2 mx-auto w-80 max-w-full shrink-0'"
                @step="onFieldStep"
            />
            <!-- One row, never two: what is here gives way inside it rather than pushing New agent under the rest. -->
            <div v-show="!searchRow" class="col-start-3 flex min-w-0 items-center justify-end gap-2" :class="mobile ? 'flex-auto' : ''">
                <!-- The geek metrics, while the reader opted in: one line beside night and New agent, three small meters or the
                     one thing running short, the full readout a popover off it (BoardMetrics.vue). In the header, so they
                     take none of the board's height; the one control here that shrinks, its notes giving way first. Not under a query. -->
                <BoardMetrics v-if="!mobile && !sliver && !filtering && liveMetrics !== undefined" :metrics="liveMetrics" />
                <!-- Appears exactly when two or more chats sit side by side (the panes are the selection); opens a draft composed from their transcripts but not sent. -->
                <Button
                    v-if="chatStrip.panes.length >= 2"
                    size="small"
                    tier="boring"
                    :disabled="synthesizing"
                    class="shrink-0"
                    v-tooltip.bottom="slim ? t(`agents.agentsView.synthesize`) : undefined"
                    @click="synthesize"
                >
                    <Icon :name="synthesizing ? `spinner` : `sparkles`" :spin="synthesizing" /><template v-if="!slim">{{ t(`agents.agentsView.synthesize`) }}</template>
                    {{ chatStrip.panes.length }}
                </Button>
                <!-- "I'm leaving", for whoever does not want agents to wait out the minutes first: a bare moon at rest, lit
                     once pressed (BoardAway.vue). On a phone it holds this corner alone. -->
                <BoardAway v-if="!sliver" />
                <!-- A phone asks for it in a line over the board's foot instead (below), where the thumb is and the filters get the row. Beside an
                     open chat it is the chat header's + instead, the same press a column away; folded into its bookmark or
                     in a window of its own, the chat has no + on this page, and this one comes back. -->
                <Button tier="boring" v-if="!mobile && starts && !chatOnScreen" size="small" thumb class="shrink-0" @click="startAgent()">
                    <Icon name="plus" />{{ words.newAgent }}
                </Button>
            </div>
        </div>
        <!-- What the counter's pulse can't tell a screen reader; covers every archive so the visual pill stays purely visual. -->
        <span class="sr-only" aria-live="polite">{{ announcement }}</span>
        <span class="sr-only" aria-live="polite">{{ foundAnnouncement }}</span>
        <!-- ALWAYS THE LANES, a first run and a cleared board included (boardLanes.ts, `first`): the board a reader meets first is the
             one they keep, and the first agent's card arrives in the slot drawn where it will sit. -->
        <!-- Scrolls only while the lanes are stacked; beside each other they are its height (laneBox.ts). No padding: sticky lane headers pin to top-0. `relative`: absolute descendants (sr-only spans, a leaving card) are clipped here, not against the board, whose page then scrolled it off a black band. -->
        <!-- Three empty lanes are no answer: with every hit off the board, the list of them takes their place, right under the search. -->
        <!-- A class and not `v-show`, which shows them only after the scroll they are given back (resultsScroll.ts). -->
        <div ref="scrollerEl" data-board-page class="relative" :class="[LANE_HEAD[fit], beyondOnly ? 'hidden' : '', mobile ? 'shrink-0' : 'fade-ends min-h-0 flex-1 overflow-auto', gutter ? PAGE_GUTTER : '']">
            <!-- Pinned to the page's edges from in here, so it is as wide as the cards beside the scrollbar; under a lane header that pins, not over its name. -->
            <div v-if="docksAt(`above`)" class="sticky z-20 h-0" :class="[papered ? `top-0` : `top-(--lane-head)`, boardInset(fit, gutter)]"><SelectionDock :title="dockedTitle" edge="above" :wordless="fit === `tile`" @show="showSelected" /></div>
            <div v-if="docksAt(`below`)" class="sticky top-full z-20 h-0" :class="boardInset(fit, gutter)"><SelectionDock :title="dockedTitle" edge="below" :wordless="fit === `tile`" @show="showSelected" /></div>
            <!-- `content-start` keeps stacked rows from stretching to `h-full`; a phone's board ends with room for the line over its foot (BoardAsk.vue). -->
            <!-- NEVER SIDEWAYS (`overflow-x-clip`): wider than its fraction is a card spilling, which handed the board a horizontal scrollbar; a clip, so sticky headers still pin. -->
            <div ref="gridEl" class="grid overflow-x-clip" :class="[barPin(papered), GRID_PAD[fit], sides, laneGrid, noMatches ? '' : 'h-full', mobile && !beyondVisible ? 'pb-24' : '']">
                <section
                    v-for="lane in drawnLanes"
                    :key="lane.key"
                    :data-lane="lane.key"
                    :data-drop="lane.key === 'finished' && view.archive ? undefined : lane.key"
                    class="flex min-w-0 flex-col rounded-xl transition-colors"
                    :class="[!dragging && !narrow ? 'min-h-0' : '', placeOf(lane.key), laneDropClass(lane.key), cornered && lane.key === 'finished' ? 'sticky self-start' : '']"
                    :style="lane.key === 'finished' ? cornerLane : undefined"
                >
                    <!-- Finished's header doubles as the archive's window, swapping its label and growing a way back; on a stacked board pinned while it scrolls, unless a wallpaper shows through. -->
                    <LaneHeader :label="lane.label" :lead="fit === `full`" class="lane-words rounded-t-xl" :class="[LANE_INSET[fit], papered ? '' : 'sticky top-0 z-10 bg-card']">
                        <template v-if="lane.key === 'finished' && view.archive" #mark>
                            <button
                                type="button"
                                :aria-label="t(`agents.agentsView.backToFinishedAgents`)"
                                v-tooltip.bottom="t(`agents.agentsView.leaveArchive`)"
                                :class="ui.iconButton({ size: `xs` })"
                                @click="toggleArchive"
                            >
                                <Icon name="arrow-left" class="text-2xs" />
                            </button>
                        </template>
                        <!-- A tile board's lane is its glyph, the name in its hover: a name cut to "ATTE…" said nothing. -->
                        <template v-else-if="fit === `tile`" #mark>
                            <Icon :name="LANE_GLYPH[lane.key]" v-tooltip.right="lane.label" :aria-label="lane.label" role="img" class="mx-auto text-xs text-subtle" />
                        </template>
                        <template v-if="lane.key === 'finished' && view.archive" #label>{{ t(`shared.archived`) }}</template>
                        <template v-else-if="fit === `tile`" #label><span class="sr-only">{{ lane.label }}</span></template>
                        <template v-if="lane.key === 'finished' && view.archive && archiveLoading" #info>
                            <Icon name="spinner" spin class="text-2xs text-muted" />
                        </template>
                        <!-- A lane's matches; a 0 once the search has answered, not the sentence three lanes said over the board's own. -->
                        <template v-else-if="filtering && fit !== `tile` && (keptIn(lane.key) > 0 || answered)" #info>
                            <span class="ml-2 text-2xs tabular-nums text-subtle" data-lane-kept>{{ keptIn(lane.key) }}</span>
                        </template>
                        <template v-else-if="!filtering && sayInHeader(lane.key) && lane.empty" #info>
                            <span class="ml-2 min-w-0 truncate text-2xs text-subtle">{{ lane.empty }}</span>
                        </template>
                        <template v-if="lane.key === 'finished'" #actions>
                            <FinishedLaneActions
                                :view="view"
                                :filtering="filtering"
                                :tailed="!waiting && tailed"
                                :earlier="earlier"
                                :archive-size="archiveSize"
                                :pulsing="pulsing"
                                :clearable="clears ? clearable.length : 0"
                                :archived="archived.length"
                                :purging="purging"
                                :fit="fit"
                                @fewer="toggleFinished"
                                @door="toggleArchive"
                                @clear="archive(clearable, { receipt: true })"
                                @purge="pendingPurge = true"
                            />
                        </template>
                    </LaneHeader>
                    <div v-if="docksAt(`above`, lane.key)" class="relative z-20 h-0"><SelectionDock :title="dockedTitle" edge="above" :wordless="fit === `tile`" @show="showSelected" /></div>
                    <div :ref="laneBoxes[lane.key].attach" :class="laneBoxes[lane.key].look.value" :style="laneBoxes[lane.key].bleed.value" data-lane-box>
                    <AttentionElsewhere v-if="lane.key === 'attention' && !view.archive && !filtering && attentionElsewhere > 0" />
                    <!-- Held wakes lead the lane, since a hold is wholly waiting on the user, more than anything running below it; Attention lane only. -->
                    <div v-if="lane.key === 'attention' && !view.archive && held.length > 0" class="flex flex-col gap-4 pb-4">
                        <HeldWakeCard
                            v-for="entry in held"
                            :key="entry.id"
                            data-fit-unit
                            :entry="entry"
                            :dense="narrow"
                            :fit="fit"
                            v-bind="marked"
                            @approve="releaseWake(entry.id, `approve`)"
                            @reject="releaseWake(entry.id, `reject`)"
                        />
                    </div>
                    <LaneBatches v-if="lane.key === 'active'" part="running" :batches="batches" :fit="fit" @open="openBatches" />
                    <LaunchCards v-if="lane.key === 'active'" :launching="launching" :dense="narrow" :fit="fit" />
                    <!-- Runs sit above their lane's agent cards, since a run is a container of several of them and a container belongs above its contents, not among them. -->
                    <div v-if="runsFor(lane.key).length > 0" class="flex flex-col gap-4" :class="onSheet(lane.key) ? 'pb-6' : 'pb-4'">
                        <WorkflowRunCard
                            v-for="run in runsFor(lane.key)"
                            :key="run.runId"
                            data-fit-unit
                            :run="run"
                            :dense="narrow"
                            :fit="fit"
                            :selected="chatStrip.run?.runId === run.runId"
                            :needs-you="needingYou.has(run.runId)"
                            :stopping="stoppingRuns.has(run.runId)"
                            v-bind="{ ...marked, ...stepOf(run) }"
                            @open="openRun(run)"
                            @graph="openRunGraph(run)"
                            @stop="stopRun(run)"
                            @archive="archiveRun(run)"
                            @restore="restoreRun(run)"
                        />
                    </div>
                    <!-- The roster not heard yet: the lane's cards are on their way, which its drafts alone would not say. -->
                    <LaneSkeleton v-if="waiting" :lane="lane.key" :dense="narrow" :sheet="onSheet(lane.key)" />
                    <!-- A failed read is said in place of "nothing archived", which would claim the archive is empty. -->
                    <p
                        v-else-if="lane.key === 'finished' && view.archive && archivedCards.length === 0 && runsFor('finished').length === 0"
                        class="pb-3 text-2xs"
                        :class="[LANE_INSET[fit], archiveFailure === undefined ? 'text-subtle' : 'text-danger']"
                        :role="archiveFailure === undefined ? undefined : 'alert'"
                    >
                        {{
                            archiveFailure ??
                            (view.purged ? words.archiveEmptied : words.archiveNothingYet)
                        }}
                    </p>
                    <!-- A first run's Active lane holds the first agent's slot, where its card will arrive. -->
                    <div
                        v-else-if="first && lane.key === 'active' && cardsFor('active').length === 0 && runsFor('active').length === 0 && launching.length === 0"
                        class="flex flex-col gap-2.5 pb-2.5"
                    >
                        <FirstAgentSlot :starters="starters" />
                        <CopyOffer class="px-1" />
                    </div>
                    <!-- An emptied lane keeps its header; where its column went to the others, its sentence rides that header (boardGrid.ts). -->
                    <template v-else-if="saysEmpty(lane.key) && draftsUnder(lane.key) === 0">
                        <p v-if="!filtering && !sayInHeader(lane.key) && fit !== `tile` && (first ? lane.first : lane.empty)" class="pb-3 text-2xs text-subtle" :class="LANE_INSET[fit]">
                            {{ first ? lane.first : lane.empty }}
                        </p>
                    </template>
                    <!-- A lane spanning the board (boardGrid's ledger) takes two columns of cards rather than one line each. -->
                    <div
                        v-else-if="!bareLane(lane.key)"
                        class="relative flex flex-col gap-6 pb-2.5"
                    >
                        <LaneGroupBlock v-for="group in opening.groupsFor(lane.key)" :key="group.key" :group="group" :rows="rowFit" :spans="spans(lane.key)" :sheet="onSheet(lane.key)" :fill="fills[lane.key]">
                            <template #beside><LaneBatches :part="lane.key === `attention` ? `asking` : `waiting`" :batches="batches" :fit="fit" v-bind="marked" @open="openBatches" /></template>
                            <LaneCards
                                v-slot="{ card, card: { agent } }"
                                :cards="(group.headed ? group.shown : fills[lane.key].drawn(group.shown)).map(cardIn(lane.key, group))"
                                :appear="opening.opened.value && !fills[lane.key].filling.value"
                                :comings="comings"
                            >
                                <!-- A card and the children riding under it (ChildRows), one unit to the lane: they arrive, leave, space and slide as one (laneMotion). -->
                                <div class="flex flex-col" :class="card.sheet ? `sheet-row` : ``" data-fold-unit>
                                    <!-- Swiped aside on a touch screen, the card files itself (cardSwipe.ts); its ⋯ keeps the same press. -->
                                    <SwipeRow
                                        :action="card.swipe && cardSwipeAction(card.swipe)"
                                        :disabled="card.pending !== undefined"
                                        :class="card.row ? `rounded-lg` : `rounded-2xl`"
                                        @commit="swipeCard(agent)"
                                    >
                                        <AgentCard
                                            :ref="(el) => setCardEl(agent.id, el)"
                                            :agent="agent"
                                            :dense="card.dense"
                                            :fit="card.fit"
                                            :row="card.row"
                                            :sheet="card.sheet"
                                            :repeats="card.repeats"
                                            :model="card.model"
                                            :dragging="card.dragging"
                                            :pending="card.pending"
                                            :selected="card.ringed"
                                            :still="card.still"
                                            :found="card.found"
                                            :match="card.snippet"
                                            :id-match="card.idMatch"
                                            :query="card.query"
                                            :match-case="card.matchCase"
                                            :family="card.family"
                                            :placed="card.lane"
                                            :call="card.call"
                                            @open="(event) => focusAgent(agent, event)"
                                            @review="drillIn(agent)"
                                            @changes="reviewAgent(agent)"
                                            @enter="enterAgent(agent)"
                                            @resolve="resolveNow(agent.id, agent.sandboxId)"
                                            @keep-deleted="(owner, main) => keepDeletedNow(agent.id, owner, main)"
                                            @restore-deleted="(owner) => restoreDeletedNow(agent.id, owner, agent.sandboxId)"
                                            @land="pressLand(agent, `land`, mobile)"
                                            @reland="pressLand(agent, `reland`, mobile)"
                                            @unwatch="unwatchNow(agent.id, agent.sandboxId)"
                                            @stop-job="(jobId) => agents.stopJob(agent.id, jobId)"
                                            @archive="familyArchive.request(agent)"
                                            @restore="restore(familyIds(agent))"
                                            @close="closeAgent(agent)"
                                            @grab="(event, box) => grabCard(event, agent, box)"
                                            menus
                                            @menu="(event, presses) => openCardMenu(agent, event, presses)"
                                        />
                                    </SwipeRow>
                                    <ChildRows
                                        v-if="card.tray"
                                        :agent="agent"
                                        :focused="card.ringed"
                                        :raised="card.trayRaised"
                                        :compact="card.trayCompact"
                                        :class="card.dragging ? `opacity-40` : ``"
                                    />
                                </div>
                            </LaneCards>
                        </LaneGroupBlock>
                    </div>
                    <!-- The lane's fold lives in its header (FinishedLaneActions); a tile board's header has no room for it, so
                         there alone it stays a row under the cards: the count, one press away. Hidden while filtering. -->
                    <button
                        v-if="lane.key === 'finished' && fit === `tile` && !view.archive && !filtering && !waiting && tailed"
                        type="button"
                        :class="ui.addTile(`mb-2.5 gap-1.5 rounded-lg py-2 text-2xs`)"
                        :aria-label="view.all ? t(`ui.action.showFewer`) : t(`ui.action.showEarlier`, { count: earlier })"
                        data-fit-tail
                        @click="toggleFinished"
                    >
                        <Icon :name="view.all ? 'chevron-up' : 'chevron-down'" class="text-2xs" />
                        {{ view.all ? `` : earlier }}
                    </button>
                    <!-- One-way, unlike the lane's toggle: this pile has no "fewer" worth offering, since collapsing it back would lose the reader's place mid-search. -->
                    <button
                        v-if="lane.key === 'finished' && view.archive && archiveHidden > 0"
                        type="button"
                        :class="ui.addTile(`mb-2.5 gap-1.5 rounded-lg py-2 text-2xs`)"
                        @click="move({ kind: 'more' })"
                    >
                        <Icon name="chevron-down" class="text-2xs" />
                        {{ archiveHidden }} {{ t(`agents.agentsView.more`) }}
                    </button>
                    </div>
                    <div v-if="docksAt(`below`, lane.key)" class="relative z-20 h-0"><SelectionDock :title="dockedTitle" edge="below" :wordless="fit === `tile`" @show="showSelected" /></div>
                    <!-- Its top padding is the board's own under it, so the corner stands with the same air above and below (cornerFit.ts `gap`).
                         `crowded`: Finished scrolls past its window above it, so the corner may give it the height (cornerFit.ts). -->
                    <div v-if="withCorner && lane.key === 'finished'" v-show="cornerShown" class="mt-auto flex min-h-0 flex-col pt-6" :style="cornerGap"><slot name="corner" :crowded="cornerFolds" /></div>
                </section>
            </div>
            <NoMatchesNote v-if="noMatches" :filter="filter" />
        </div>
        <!-- What the query found off the board: the Finished window and the archive both hide agents the filter would otherwise miss entirely. -->
        <BeyondResults
            v-if="beyondVisible"
            :agents="archivedHits"
            :sessions="sessionMatches"
            :label="beyondLabel"
            :open="view.beyond || beyondOnly"
            :fill="beyondOnly"
            :flow="mobile"
            :narrow="narrow"
            :needle="needle"
            :match-case="matchCase"
            :snippet-of="snippetOf"
            :id-match-of="idMatchOf"
            :ringed="ringed"
            :busy="(agent) => pendingFor(agent) !== undefined"
            @toggle="move({ kind: 'beyond' })"
            @open="(agent, event) => focusAgent(agent, event)"
            @changes="reviewAgent"
            @restore="restoreFound"
            @menu="(agent, event) => openCardMenu(agent, event, {})"
            @open-session="openSession"
            @shown="quoteAhead"
        />
        <!-- Discard is destructive and has no lane of its own, so it only exists while a card is actually being dragged. -->
        <!-- allow(recipes): a drop target floating over the board, lit in the danger tone while a card hovers it: a region, not a tag. -->
        <div
            v-if="dragging"
            data-drop="discard"
            class="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-4 py-2 text-2xs font-medium transition-colors"
            :class="
                over === 'discard' && action !== undefined
                    ? toneWash(`danger`, `border-danger`)
                    : accepts('discard')
                      ? 'border-line-strong bg-card text-muted'
                      : 'border-line bg-card text-subtle opacity-40'
            "
        >
            <Icon name="trash" class="text-2xs" />{{ t(`ui.action.discard`) }}
        </div>
        <!-- A drag is the easiest gesture here to trigger by accident, and dropping a conflicted card on Finished spends a turn. -->
        <ConfirmDialog
            :open="pendingResolve !== undefined"
            :header="t(`agents.agentsView.agentResolveConflict`)"
            :description="t(`agents.agentsView.willStartTurn`, { agent: resolveTarget?.title ?? t(`agents.agentsView.thisAgent`) })"
            :confirm-label="t(`agents.agentsView.askAgent`)"
            :destructive="false"
            @cancel="cancelResolve"
            @confirm="confirmResolve"
        >
            <p class="text-xs text-muted">{{ t(`agents.agentsView.nothingWrittenToWorkspace`) }}</p>
        </ConfirmDialog>
        <!-- On a phone a card's land asks first (useAgentDrag.pressLand), saying what goes where: its press sits under the thumb that scrolls the board. -->
        <ConfirmDialog
            :open="pendingLand !== undefined"
            :header="t(`agents.agentsView.landConfirmTitle`)"
            :description="
                pendingLand?.chosen === `reland`
                    ? t(`agents.agentsView.relandConfirmBody`, { agent: landingName })
                    : t(`agents.agentsView.landConfirmBody`, { agent: landingName })
            "
            :confirm-label="pendingLand?.chosen === `reland` ? words.landAgain : words.land"
            :destructive="false"
            tone="success"
            @cancel="cancelLand"
            @confirm="confirmLand"
        >
            <p v-if="pendingLand?.chosen === `land` && pendingLand.files !== undefined" class="text-xs text-muted">
                {{ t(`agents.agentsView.landConfirmFiles`, { count: pendingLand.files }, pendingLand.files) }}
            </p>
        </ConfirmDialog>
        <!-- Archiving loses nothing, but one tap taking a whole family off the board is not something to do unasked. -->
        <ConfirmDialog
            :open="pendingFamilyArchive !== undefined"
            :header="familyArchiveHeading"
            :description="t(`agents.agentsView.archiveFamilyKept`)"
            :confirm-label="
                t(
                    `agents.agentsView.archiveWithSubagents`,
                    { count: (pendingFamilyArchive?.children ?? 0) + 1 },
                    (pendingFamilyArchive?.children ?? 0) + 1,
                )
            "
            :destructive="false"
            @cancel="familyArchive.cancel"
            @confirm="familyArchive.confirm"
        />
        <!-- The one dialog guarding something unrecoverable: says what goes in the terms the archive has promised all along ("nothing is lost"). -->
        <ConfirmDialog
            :open="pendingPurge"
            :header="t(`agents.agentsView.deleteEveryArchivedAgent`)"
            :description="t(`agents.agentsView.archivedWillBeDeleted`, { count: archived.length }, archived.length)"
            :confirm-label="t(`agents.agentsView.deleteAgents`, { count: archived.length }, archived.length)"
            @cancel="pendingPurge = false"
            @confirm="confirmPurge"
        >
            <!-- Delete all takes everybody's, and the count alone doesn't say so: whose else goes is named before the yes. -->
            <p v-if="othersArchived.count > 0" class="text-xs font-medium text-warning" data-purge-others>
                {{
                    t(
                        `agents.agentsView.archivedOthers`,
                        { count: othersArchived.count, names: othersArchived.owners.map((owner) => owner.name).join(`, `) },
                        othersArchived.count,
                    )
                }}
            </p>
            <p class="text-xs text-muted">{{ t(`agents.agentsView.workTheyAlreadyLanded`) }}</p>
        </ConfirmDialog>
        <!-- A real card, so the drag reads as the card itself; `pointer-events-none` keeps the hit test on what's underneath it. -->
        <div v-if="dragging && dragged !== undefined" class="pointer-events-none fixed left-0 top-0 z-50 rotate-2" :style="ghostStyle">
            <div class="opacity-90 shadow-lg">
                <AgentCard :agent="dragged" :dense="narrow" :fit="fit" />
            </div>
            <p
                class="mt-1 inline-block rounded px-2 py-1 text-2xs font-medium"
                :class="action !== undefined ? 'bg-primary-fill/10 text-primary-fill border border-primary-fill/20' : 'bg-overlay text-subtle'"
            >
                {{ hint }}
            </p>
        </div>
        <!-- Where a new agent is asked for on a phone: over the board's foot rather than in its header, where a press for it spent
             a thumb-high row the filters needed and sat furthest from the thumb. The page scrolls under it: its seat is a line of
             no height held at the foot of what is on screen. Not under a query, whose results it would cover. -->
        <div v-if="mobile && starts && !filtering" class="sticky bottom-0 z-20 mt-auto h-0 shrink-0">
            <BoardAsk @sent="revealCard" />
        </div>
        <!-- One hover for every card on it, beside the one the pointer rests on. A phone has no pointer to rest. -->
        <BoardPeek v-if="!mobile" :board="boardEl" :held="dragging" />
        <!-- One menu for every card on the board; see cardMenuItems. -->
        <ContextMenu ref="cardMenu" :model="cardMenuItems" :min-width="12" />
    </div>
</template>
<style scoped>
/* A card on its way out (cardComings.ts) leaves the column at once, so the others close ranks under it. */
.lane-leave-active {
    position: absolute;
    left: 0.5rem;
    right: 0.5rem;
}
</style>
