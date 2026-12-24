<script setup lang="ts">
import {
    type ActionItem,
    Button,
    formatMoney,
    ResponsiveOverlay,
    type Tip,
    type TooltipValue,
    toneWash,
    ui,
    useDevice,
} from "@intentic/ui";
import { createInlineRename } from "@intentic/ui/inline-rename";
import { computed, ref, useTemplateRef } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import OriginMark from "../../../../parts/fleet/OriginMark.vue";
import ExtensionMark from "../../../../parts/fleet/ExtensionMark.vue";
import AgentCardClock from "./AgentCardClock.vue";
import AgentCardWhen from "./AgentCardWhen.vue";
import { useCardClock } from "./cardClock";
import AgentReactions from "./AgentReactions.vue";
import CardHoverBar from "./CardHoverBar.vue";
import { BAR_EMOJI } from "./reactions";
import CardLandPresses from "./CardLandPresses.vue";
import SealedCard from "./SealedCard.vue";
import { useCardRequests } from "../../../../models/fleet/presses/cardRequests";
import ParentMark from "../session/ParentMark.vue";
import { parentOf } from "../../../../models/agent-status/ownership";
import { useAuth } from "../../../../client/auth/useAuth";
import UnsentMark from "../../../../components/UnsentMark.vue";
import WorkflowMark from "../../../../components/WorkflowMark.vue";
import { dropActionFor, type PendingAction } from "../laneDrop";
import type { CardOwnPresses } from "../view/cardMenu";
import type { CardFit } from "../view/boardGrid";
import CardRing from "./face/CardRing.vue";
import CardTitle from "./face/CardTitle.vue";
import CardTouchPresses from "./face/CardTouchPresses.vue";
import CardStanding from "./face/CardStanding.vue";
import CardDrill from "./face/CardDrill.vue";
import CardClosingAsk from "./face/CardClosingAsk.vue";
import CardCouldDo from "./face/CardCouldDo.vue";
import CardFailure from "./face/CardFailure.vue";
import CardNotices from "./face/CardNotices.vue";
import CardPushed from "./face/CardPushed.vue";
import CardResend from "./face/CardResend.vue";
import CardFacts from "./face/CardFacts.vue";
import CardStackFigures from "./face/CardStackFigures.vue";
import { useStackSetupRows } from "./face/stackSetupRows";
import { hiddenTitleMatch, type IdMatch } from "../idMatch";
import { attentionReason, changesToRead, retryLand, reviewAction, verbNamesReason, workspaceOverlap } from "../../../../models/agent-status/agentStatus-attention";
import { archiveTip, barFiling as barFilingOf, closeTip, type ReactionsStrip, restoreTip, toolPresses } from "./cardPresses";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { cardLine, type FamilyChip, type StandingChip, standingChip } from "../../../../models/agent-status/agentStatus-chips";
import { type FleetLane, laneOf, tileRim } from "../../../../models/agent-status/agentStatus-lanes";
import { activityLine, agentDisplayTitle, agentStandingMeta, agentStatusMeta, contextPct, cornerInk, cornerStandingShown, keptSeparate, loopMeta } from "../../../../models/agent-status/agentStatus-meta";
import { conflictIsYours, goesBySelf, limited, turnWorking, unregistered } from "../../../../models/agent-status/agentStatus-standing";
import { landedAway } from "../../fleet/agentStatus-land";
import CardStamps from "../../../../parts/fleet/CardStamps.vue";
import AutoApproveMark from "../../../../parts/fleet/AutoApproveMark.vue";
import { useCardStamps } from "../../../../models/fleet/board/useCardStamps";
import CardPermissionAsk from "../../../../parts/fleet/CardPermissionAsk.vue";
import { reachLine } from "../../../../models/fleet/board/reachLine";
import KeepWarmPanel from "../../../../parts/fleet/KeepWarmPanel.vue";
import type { MatchSnippet } from "@intentic/sandbox-contract/schemas/agent-search";
import { leftOpenCouldDo, leftOpenForYou } from "@intentic/sandbox-contract/schemas/agents";
import { useOriginSources } from "../../../../models/agent-status/originSources";
import { sessionKind } from "../../../../models/agent-status/sessionKind";
import { useChildCount } from "../../../../parts/fleet/childCount";
import MatchEvidence from "../../../../components/match/MatchEvidence.vue";
import { useStackTitle } from "../../../../models/agent-status/extensionRuns";
import { blockersOf, settingsPagesOf, userBlockers } from "../../../../models/conversations/review/conflictResolution";
import { previewOf } from "../../../../models/conversations/panel/useChat-strip";
import { vSelectionBlade } from "../../../../models/fleet/board/selectionBlade";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { cardServingAccount } from "./cardServingAccount";
import { settingsChip, useOwnerHold, useWorkspaceRefusal } from "../../../../models/conversations/review/settingsRefusal";
import type { OwnerHold } from "../../../../models/conversations/review/ownerHold";
import CardOwnerHold from "./CardOwnerHold.vue";
import { useAgents } from "../../../../models/fleet/useAgents";
import { canArchive, type FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { answerableAsk } from "../../../../models/fleet/presses/boardAnswer";
import { useT } from "@intentic/ui/i18n";

// One fleet agent: identity tile + title + status chip + its "when" (AgentCardWhen), a model/session line, and a closing
// summary line (stats, drill-in, what it waits on). The "when" seats tick themselves (cardClock.ts), never the card.
// The title is the open button; the card groups it with the independent action controls.
// `dense` is the same card as a row, for stacked lanes: identical DOM and facts, wrapped onto one line so a lane fits more.

const t = useT();

const props = defineProps<{
    agent: FleetAgent;
    dense?: boolean;
    dragging?: boolean;
    // Action the board has in flight, withholding every other press; what it did is the card's own drawn standing.
    pending?: PendingAction;
    // This agent's chat is on screen at one weight; `still` when another column has focus: the ring, no blade's sweep.
    selected?: boolean;
    still?: boolean;
    // Evidence for why the board's filter matched (MatchEvidence); absent when the hit was the title, marked there instead.
    match?: MatchSnippet;
    // The filter named this card by its id, or a piece of it (idMatch.ts); whole, the card wears the found halo.
    idMatch?: IdMatch;
    // The board is a query's results, and this card one of them: a match, or kept only because a child riding under it is
    // (`kin`). Where a card has room for words it then wears its search face (`searchFace`).
    found?: "hit" | "kin";
    query?: string;
    // Filter's case-sensitivity switch, so marks are struck under the rule search actually used.
    matchCase?: boolean;
    // Children riding under this card that its archive or restore takes along (childFold), so the press says so.
    family?: number;
    // The lane the board drew this card in, when its family moved it above its own (childFold): a child calling the reader
    // through it, or still working under it after it finished. The card wears that lane's weight and tint.
    placed?: FleetLane;
    // What the children calling the reader through this card say in its corner (agentStatus.familyChip).
    call?: FamilyChip;
    // The board offers this card its one menu (cardMenu), opened by a right-click or the header's ⋯; without it the
    // browser's own menu stays, and the header draws every press itself.
    menus?: boolean;
    // How much of the card the board's width leaves room for (boardGrid.ts `CardFit`): the full card, or a slimmer one
    // that keeps its title, standing and "when" (compact, mini) or its ring alone (tile).
    fit?: CardFit;
    // One of Finished's routines (laneGroups.isRoutine), drawn as a row on the plate the lane stands them on: the full
    // card's title row alone, which is the whole of a stack's card at rest anyway, without a card's padding or frame.
    row?: boolean;
}>();
const emit = defineEmits<{
    // The click that opened it, if any; a modified click asks for a pane instead of focus.
    open: [event?: MouseEvent];
    review: [];
    // The agent's page with its diff (the change count, a double-click), or its chat on a double-click with none (`enter`).
    changes: [];
    enter: [];
    resolve: [];
    // A land held by the owner's own deletion: keep it deleted (the agent drops its edits) or put it back and land.
    keepDeleted: [owner: OwnerHold, mainBranch: string | undefined];
    restoreDeleted: [owner: OwnerHold];
    land: [];
    // Separate from `land`: relands the whole output, not just the remainder, and must never fire by accident.
    reland: [];
    // Disarms every outside condition this conversation is parked on.
    unwatch: [];
    // Ends a command it left running: one its watch waits on that sits at a prompt.
    stopJob: [jobId: string];
    archive: [];
    restore: [];
    close: [];
    grab: [event: PointerEvent, card: HTMLElement];
    // Opens the board's menu on this card, handing over what only the card can do (rename, react).
    menu: [event: MouseEvent, presses: CardOwnPresses];
}>();

const { mobile, coarse } = useDevice();
const { user } = useAuth();
// The conversation that spawned this one; a card only a child standing apart from its parent wears (ParentMark).
const parent = computed(() => parentOf(props.agent.startedBy));
// A refusal the conversation has moved past rests as an idle card does: the red error glyph beside "Moved to …" said the
// opposite of the line under it (cardLine).
const meta = computed(() => (failure.value?.moved === true ? agentStatusMeta(`idle`) : agentStandingMeta(props.agent)));
// What the identity tile draws, read here too since the tooltip over it is this card's.
const originSources = useOriginSources();
const kind = computed(() => sessionKind(props.agent, originSources.value));
// AN AUTOMATION'S OR AN EXTENSION'S RUN GOES BY ITS STACK'S NAME (extensionRuns.stackTitleOf), whether or not earlier runs
// ride it yet, so the card never changes its name as the second run arrives. Nothing on its face repeats that name: no
// provenance line, no minted branch, and the disc draws what opened it rather than counting its own history (CardRing).
const stack = useStackTitle(() => props.agent);
const lane = computed(() => props.placed ?? laneOf(props.agent));
// The corner's word and tint, from the projection the rails read too (agentStatus.standingChip): why it needs you,
// else why the agents it started do (their mark rides along, so their ask never reads as this card's own), else that it
// worked since you last looked, else nothing and the resting glyph keeps the corner.
// What another agent's card is called, for the corner of a card whose messages wait on that agent's land.
const titleOfAgent = (conversationId: string): string | undefined => {
    const awaited = useAgents().agentById(conversationId);
    return awaited === undefined ? undefined : agentDisplayTitle(awaited);
};
const chip = computed<(StandingChip & { readonly hint?: Tip; readonly family?: true }) | undefined>(() => {
    const own =
        props.call !== undefined && (attentionReason(props.agent) === undefined || failure.value?.moved === true)
            ? { ...props.call, family: true as const }
            : failure.value?.moved === true ? undefined : standingChip(props.agent, titleOfAgent);
    // Files a Sandbox page wrote are not "Your edits": named as the review names them (settingsPages, below), as the
    // rail's row names them too (settingsChip).
    return settingsChip(own, props.agent, settingsPages.value, ownerHold.value?.kind === `deleted`);
});
// The identity disc already counts the working children (family); this line describes the agent's own activity.
const activityText = computed(() => activityLine({ activity: props.agent.activity }));
// Archive appears wherever it means something (not just the Finished lane, see canArchive), including in Attention,
// since nothing is lost by it.
// It sits beside the rename pencil, reachable by touch and keyboard, rather than behind the drag gesture which only
// exists mid-drag.
// Archive and rename are this sandbox's only: a card from another box has no entry in the active daemon's roster to
// write to.
// Land, discard, and stop differ: those address the agent by id through the daemon directly, so they cross sandboxes
// intact.
const localOnly = computed(() => props.agent.sandboxId === undefined);
// On a phone the header's presses fold behind one ⋯ (CardTouchPresses), so Archive is a deliberate second step there: its
// icon's 44px target once reached into the card body, and one tap filed away an agent and its seven children.
const archivable = computed(() => localOnly.value && canArchive(props.agent));
// The only exit for a card with no daemon entry (a draft, a refused send, an unfiled turn): archive, discard, land, and
// drop are all unavailable to it.
// Without this, a broken send would sit unrecoverable in the Active lane, surviving reloads with the tab.
const closable = computed(() => unregistered(props.agent.status));
// Drill-in label, undefined for a draft (nothing to review); desktop only, since a mobile tap navigates there.
const review = computed(() => (mobile.value ? undefined : reviewAction(props.agent)));
// A turn a spent allowance stranded, sent again from the card (or booked for the reset while the window is still shut,
// cardRequests.ts): offered only where that is still the reader's press to make. Not once something carries it on by itself (`next`: the card has left Attention for that reason, and its corner
// says when it goes; the chat keeps its own press for going sooner). Not in the archive, where every press waits for a
// restore (a resend would un-archive it as a side effect), nor on another sandbox's card, whose daemon holds no such turn.
const resendable = computed(
    () =>
        limited(props.agent) && props.agent.limitHeld === true && !goesBySelf(props.agent) && props.agent.archivedAt === undefined && localOnly.value,
);
// The drill-in is the Attention card's way on, spelled out in the summary row (a header icon on every other lane),
// unless Send again holds that seat. Nothing is lost there: a stranded card's drill-in is "Open chat" (drillTarget),
// exactly where a click on the card already goes, so it earns no header seat taken out of the title's width.
const rowDrill = computed(() => review.value !== undefined && lane.value === `attention` && !resendable.value);

// Asks laneDrop the same question the drag already answers, so a second reading can't disagree with it on the same
// card.
// Excludes archived cards: pressing this would quietly un-archive the agent (the daemon's registry.begin) as a side
// effect.
const resolvable = computed(() => props.agent.archivedAt === undefined && dropActionFor(props.agent, `finished`) === `resolve`);
// The other half of a refused land, and the reason `resolvable` can be false on a card that is plainly conflicted: no
// rebase reaches a file the user has uncommitted edits on, so the card says so in the same seat instead of offering the
// agent. Never both: `conflictIsYours` is exactly the case laneDrop withholds `resolve` for.
// The daemon re-reads the refusal once they are committed, moving the card on by itself; a deletion it can also answer.
const yoursToClear = computed(
    () => props.agent.archivedAt === undefined && (props.agent.attention.conflict || props.agent.status === `conflict`) && conflictIsYours(props.agent),
);
// The Sandbox pages that wrote every file of such a refusal, when one did: then the sentence names them, as the review does.
const workspaceRefusal = useWorkspaceRefusal(() => props.agent, () => yoursToClear.value);
const settingsPages = computed(() => settingsPagesOf(workspaceRefusal.value));
const overlapLine = computed(() => workspaceOverlap(userBlockers(blockersOf(workspaceRefusal.value)).length));
// What the owner's half is, off their own Changes: a deletion is named and answered as one (CardOwnerHold).
const ownerHold = useOwnerHold(() => props.agent, () => yoursToClear.value, () => workspaceRefusal.value);
const holdMain = computed(() => workspaceRefusal.value?.find((conflict) => conflict.mainBranch !== undefined)?.mainBranch);
// Work this agent landed that's no longer in the tree; excluded in the archive, like every other press here (restore
// first).
// Takes the Ready button's slot: Land now would leave the discarded half missing (the hardest wrong to notice), so Land
// again replaces it when both apply. Named by who took it out when the sandbox could tell, and offering no Land again
// when that was an agent, whose doing it was on purpose (the card menu keeps it).
const away = computed(() => (props.agent.archivedAt === undefined ? landedAway(props.agent, user.value?.email) : undefined));
// Whether that line carries its press. One an agent took out carries none, so the card lands whatever is new as a Ready
// card would, leaving out what was taken, and reads as a receipt once there is nothing new.
const relandOffered = computed(() => away.value?.offerReland === true);
// The Ready card's press, offered because auto-land is off; same wording and mechanics as the review panel's own
// button.
// Excluded in the archive, like `resolvable`: restore first. Nor on work kept separate, which asks nothing: its menu lands it.
const separate = computed(() => keptSeparate(props.agent));
const landable = computed(() => props.agent.archivedAt === undefined && props.agent.status === `ready` && !separate.value && !relandOffered.value);
// The same block held open while the land it started runs: `ready` flips to `landing` on the press, and a button that
// vanishes under the click takes the card's only account of the land with it and shortens the card mid-press.
const shipping = computed(() => props.agent.archivedAt === undefined && props.agent.status === `landing` && !relandOffered.value);
// A RECEIPT: a finished card that asks nothing of anyone. It keeps every fact it had and spends none of the board's
// colour on them — the success green, the diff's red/green, the context tint all flatten to the row's own ink.
// Finished is the only lane that fills by itself, so on an ordinary board it is forty painted rows beside two lanes
// holding three cards each, and the eye went to the ledger because the ledger was the only column with colour in it.
// NOT every finished card qualifies, which is the whole point of asking rather than keying off the lane: `ready`
// still offers Land now, and landed-then-discarded work still says so in warning ink. Those are presses, not
// receipts, and a press that reads as quietly as a receipt is a press nobody makes.
// In the ARCHIVE that exception lapses: every press is withheld there until the card is restored (see `landable`,
// `away`, `resolvable`), so a `ready` card filed away has nothing to shout about and reads as the receipt it is.
// A land under way is a press in progress, not a receipt: flattening it would grey out the one spinner saying so.
const receipt = computed(
    () =>
        lane.value === `finished` &&
        (props.agent.archivedAt !== undefined ||
            separate.value ||
            (props.agent.status !== `ready` && props.agent.status !== `landing` && !relandOffered.value)),
);
// A receipt's corner is history, so whatever its standing it says it in the corner's quiet ink, as a quiet standing on a
// live card does (cornerInk): one ink for every mark that is only telling, never the type ink a filled glyph went dark in.
const statusMeta = computed(() => ({ ...meta.value, class: receipt.value ? `text-faint` : cornerInk(meta.value.class) }));
// The two lanes about work in flight get the bigger card: a step up in title size and padding, so which lane a card
// is in is legible from its weight and not only from which column it landed in.
// Hierarchy through the CARD rather than through the column: widening Attention and Active instead would have bought
// nothing on an ordinary board, where those two lanes are near-empty and the widened columns are mostly air, and it
// would have taken the width out of the one lane whose rows are already tightest.
// Never in `dense` (the stacked, narrow board): there the lanes are stacked, so their order already says which is
// which, and the extra padding costs a card per screen where cards per screen is the scarce thing.
const live = computed(() => props.dense !== true && lane.value !== `finished`);
// An action of this card's own is in flight: every press that would start a second one is pressed out, since the
// daemon refuses it. Opening the card is not one of those — a transcript is readable while the work lands.
const busy = computed(() => props.pending !== undefined);
// True while this card's own land is pending; `pending` names the action so archiving doesn't leave Land spinning too.
// The daemon's own `landing` counts as well, so a land started in another window (or one whose request already answered
// while the lease is still held) reads as busy here rather than as a press the daemon would refuse.
const landing = computed(() => props.pending === `land` || props.agent.status === `landing`);
// Maintainers get Land now; collaborators get Request land instead, since the daemon floors landing at maintainer;
// viewers get neither.
// The request is sent here rather than emitted, since the board is only one of this card's several hosts.
const { canReview, canShip } = useTier();
const landPresses = computed(() => canShip.value ? landable.value || shipping.value : canReview.value && landable.value);
// The audience's words for the verbs on this card; its facts are the same in either (CardFacts).
const words = useVocabulary();
const { rename } = useAgents();
// Request land and Send again go to the daemon from the card itself (cardRequests.ts).
const { resending, resend, atReset, resendRests, resendTip } = useCardRequests(() => props.agent, () => displayTitle.value, () => resendable.value);
// Its own flag, not a wider `landing`, so each button names only its own press; on an `away` card the daemon's
// `landing` is that press, whichever window made it.
const relanding = computed(() => props.pending === `reland` || (relandOffered.value && props.agent.status === `landing`));
// THE IDENTITY TILE IS ALSO THE PROGRESS GAUGE. The tile's glyph was doing one job, telling cards apart, and it
// did it in the strongest position a card has — leading, where the eye lands first — while the readings that say where
// a session has got to sat in the summary row, last, among four other stats. So the rim went around the tile, and
// `tileRim` draws one reading on it: the agent's own checklist, a segment per item with the one in hand marked, and a
// bead for the session's ending. Context and cost stay off it: a fill percentage drawn as an arc read as
// unfinished work on every finished card, and "$3.26 of what?" has no denominator to draw against.
// Plain ink on a receipt, where the reading is history rather than a live gauge.
const rim = computed(() => tileRim(props.agent, { quiet: receipt.value }));
// The family it started, counted inside the disc in place of the kind's glyph: the branch already names the kind.
const family = useChildCount(() => props.agent);
// One hover for the tile, since two nested tooltips would raise two boxes over the same 28 pixels: the kind it draws
// in words, the package it works in, its family, and its readings. Context fullness is put in figures here and
// nowhere else on the card, and so is what it has cost. A reading not taken leaves its row empty and the card drops it.
// A stack's card keeps its setup here, off its face (CardFacts `stacked`): the model and effort, and the login.
const setupRows = useStackSetupRows(() => props.agent, () => stacked.value);
// Its diff and geek metrics ride its title row where they fit (CardStackFigures), so its title is only as wide as its words.
const stacked = computed(() => stack.value !== undefined);
const tileHint = computed((): TooltipValue => {
    const list = props.agent.checklist;
    const percent = contextPct(props.agent.contextTokens, props.agent.contextWindow);
    return {
        title: kind.value.label,
        rows: [
            ...setupRows.value,
            { label: t(`agents.sessionKind.package`), value: props.agent.modules?.[0] ?? `` },
            { label: t(`agents.sessionKind.subagents`), value: family.value?.hint ?? `` },
            { label: t(`agents.agentCard.steps`), value: list === undefined ? `` : `${Math.min(list.done, list.total)}/${list.total}` },
            { label: t(`agents.agentCard.context`), value: percent === undefined ? `` : `${percent}%` },
            { label: t(`agents.agentCard.cost`), value: props.agent.costUsd === undefined ? `` : formatMoney(props.agent.costUsd) },
        ],
    };
});
const working = computed(() => turnWorking(props.agent));
// The "when" for both seats, corner and closing row: they read it, so a tick redraws them, never this card (cardClock.ts).
const clock = useCardClock(() => props.agent, () => working.value, titleOfAgent);
// A running card's corner spends no spinner: its elapsed ticks.
const statusShown = computed(() => cornerStandingShown(props.agent.status) && !(working.value && statusMeta.value.spin === true));
// Whether a mark can be addressed to this card at all. A registered one keeps its marks in the roster; a draft of this
// sandbox's keeps the reader's own with the draft (agents.reactDraft) until its first turn carries them onto the card. A
// refused start or a chat reopened from history has neither, and another sandbox's draft marks are not read back here.
const draftMarks = computed(() => props.agent.status === `draft` && localOnly.value && supportsRoute(`agents.reactDraft`));
// Only where the card's side keeps marks at all: a folder of this computer keeps none (local/agents/).
const reactable = computed(() => (!unregistered(props.agent.status) && supportsRoute(`agents.react`)) || draftMarks.value);
// The strip lives in the summary row and the press that opens its picker in the header, so the header reaches it here.
const reactionsStrip = useTemplateRef<ReactionsStrip>(`reactionsStrip`);
// The card's own element: the permission row raises the held command off its hover.
const cardRoot = useTemplateRef<HTMLElement>(`cardRoot`);
// Whether the closing line has anything to show: gated on everything it draws, so a card with nothing here opens no
// empty strip.
// One wrapping line (stats left, press and reading right) rather than two rows; the time is the corner's (AgentCardWhen).
// No "Completed" here: the word was the drill-in's stand-in from when this row carried the drill-in on every lane, so
// once that moved to the header it said itself only where the drill-in was missing (any phone, a card with no branch),
// a coin toss of a label on forty receipts in a lane already named Finished, whose corner glyph says how each settled.
// Marks open the row only when there are some: an unmarked card's strip draws no box, so the row would be empty, and on a
// card whose model line fills its width that empty row wrapped onto a line of its own and padded the card's foot. The
// strip still mounts below the row (the v-else-if) so the header's picker has it to hang off.
const marked = computed(() => reactable.value && (props.agent.reactions?.length ?? 0) > 0);
// A WATCH SHARES THE CLOSING LINE WITH THE FACTS ALONE (2026-12-22). Beside a press or marks, neither of which gives way, a
// lane-wide card had room for neither its note nor its countdown: the note went and the clock ran past the card's edge
// ("Answer", then "23h 2"). There it takes a line of its own above, its note readable again, and the press keeps its
// seat at the card's right edge.
const watchAside = computed(() => clock.watchingRow.value && (rowDrill.value || resendable.value || marked.value || landPresses.value));
// The closing row's clock, as a boolean the template can read (a ref inside `clock` is not unwrapped there).
const clockInFooter = computed(() => clock.row.value && !watchAside.value);
const summary = computed(() => rowDrill.value || resendable.value || clockInFooter.value || marked.value);
// Any block between the facts line and the footer pushes the facts onto its own line above.
const hasMiddle = computed(
    () =>
        props.agent.loop !== undefined ||
        (canReview.value && answerableAsk(props.agent) !== undefined) ||
        resolvable.value ||
        yoursToClear.value ||
        retryable.value,
);
// Without land presses or a middle block, the facts line shares the footer row with the corner and shrinks by rank
// (CardFacts), so the corner never wraps onto a second row when the card has room.
const factsInFooter = computed(() => !landPresses.value && !hasMiddle.value);
// THE PRESS CARRIES THE TONE (2026-12-21): where the footer's way on is the park's own verb ("Answer", "What it needs",
// verbNamesReason) and the card's one step, it is drawn as that step, in the attention tone, and the corner says nothing
// it would only repeat. Never beside another bright press (an answer in place, a resolve, a land), which is the card's
// step instead: there the corner keeps its lit word and the way on stays a link, so a card wears the tone once.
const pressSays = computed(() => rowDrill.value && !hasMiddle.value && !landPresses.value && verbNamesReason(props.agent));
// A watch or prompt readout carries a truncating label (AgentCardClock), so beside the facts it takes the width they leave.
const watchShares = computed(() => clock.watchingRow.value && !watchAside.value);
const hasFooter = computed(() => factsInFooter.value || landPresses.value || summary.value);
const loopLine = computed(() => (props.agent.loop === undefined ? undefined : loopMeta(props.agent.loop)));
// What vouches for its work, as stamps in its corner (useCardStamps.ts): its own last check, then each kind of check a
// fresh session ran on it.
const stamps = useCardStamps(() => props.agent);
// What the card says of the failure it ended on: one line at rest, the words whole in its hover (cardFailure). A land
// that broke keeps the line after the next turn cleared the turn's failure, since its work is still stuck. A refusal for
// access the conversation has since moved past says where it went instead, and asks nothing in the corner (cardLine).
const failure = computed(() => cardLine(props.agent, cardServingAccount(props.agent.provider, props.agent.account, providerAccounts.value[props.agent.provider] ?? [])));
// Where its last turn put its work besides its branch (reachLine.ts): live files, a clone of its own, a push. Kept
// while a new turn runs, unlike the stamps: the work it names stays where it went until a turn puts it back.
const reach = computed(() => reachLine(props.agent.reach));
// What its last turn's closing words asked, for as long as they hold the card in Attention, and what they left that
// nobody waits for. A running turn is past both: its own closing says them anew.
const closingAsks = computed(() => (props.agent.attention.leftOpen === true ? leftOpenForYou(props.agent.leftOpen) : []));
const couldDo = computed(() => (working.value ? [] : leftOpenCouldDo(props.agent.leftOpen)));
// Either mark opens the same question the chat's status bar asks, answered for this card.
const warmOpen = ref(false);
const warmAnchor = ref<HTMLElement>();
const openWarm = (event: MouseEvent): void => {
    warmAnchor.value = event.currentTarget as HTMLElement;
    warmOpen.value = true;
};
// Let the pencil read its own words. Only an untitled card needs them when drawing the title.
const unsentWords = (): string | undefined => previewOf(props.agent.id);
const displayTitle = computed(() => stack.value ?? agentDisplayTitle(props.agent, props.agent.title === undefined ? unsentWords() : undefined));
// The provenance line on a stack's card only while it names who wrote in (a Discord author, a visitor), which changes from
// run to run; the trigger and the automation are the disc's and the title's.
const provenanceShown = computed(() => stack.value === undefined || props.agent.origin?.author !== undefined);
// Renaming renames the run, whose title the card does not show.
const renamable = computed(() => localOnly.value && stack.value === undefined);
// The filter's term, case-folded to match its own rule unless `Aa` (matchCase) is on: the title marks it (CardTitle),
// and the matched line names its speaker (MatchEvidence).
const needle = computed(() => (props.matchCase === true ? (props.query ?? ``) : (props.query?.toLowerCase() ?? ``)));

// THE SEARCH FACE (2026-12-24): the ring, the title and the corner where the working card has them, so a board under a
// query is still the board, and under the title why it matched. Nothing else. A reader looking for a conversation knows it
// by what it is called, when it was, how it stands and what was said in it; its model, branch, diff, stamps and presses are
// what the board is run by, and beside a query they were six quiet facts to one clamped line of answer. They are a hover
// (CardHoverBar), a click or a cleared field away. A mini or tile card has no such facts to drop and keeps its one face.
const searchFace = computed(() => props.found !== undefined && worded.value);
// Why it matched, where the card has no quote of it: its id or model, else the run's own title under its stack's name.
const foundBy = computed(() => props.idMatch ?? (stack.value === undefined || props.match !== undefined ? undefined : hiddenTitleMatch(props.agent.title, needle.value, props.matchCase === true)));

const edit = createInlineRename(
    () => props.agent.title,
    (name) => rename(props.agent.id, name),
    t(`agents.agentCard.couldntRename`),
);
// A blur-commit click on the card body must commit the rename, not also open the agent.
// The event rides along since a modified click means something else on this board (a chat pane/column); a keyboard open
// carries none.
const openCard = (event?: MouseEvent): void => {
    if (edit.editing || edit.consumeSuppressedOpen()) {
        return;
    }
    emit(`open`, event);
};

// Never a side effect of a plain click: the drill-in fires it, where its label says (useCardFocus.drillIn); a phone has none.
const reviewCard = (): void => {
    if (edit.editing || review.value === undefined) {
        return;
    }
    emit(`review`);
};

// A desktop double-click is the bar's View changes wherever that page has something on it, whatever the drill-in says;
// with nothing to read it goes into the chat (`enter`), never nowhere (2026-11-05). A phone's double-tap is two taps.
const openPage = (): void => {
    if (edit.editing || mobile.value) {
        return;
    }
    if (changesToRead(props.agent)) {
        emit(`changes`);
    } else {
        emit(`enter`);
    }
};

// What the card leads somewhere with (cardPresses.toolPresses).
const { can } = useAccess();
const toolActions = computed(() =>
    toolPresses(props.agent, { desktop: !mobile.value, mayRun: can(`agent.run`), openChanges: () => emit(`changes`) }),
);

// Every press the card offers on its own, in a phone's sheet order; the tools close it. Keep open is in the card's menu
// only. Adding a mark rides with the actions, not the marks: a control revealed in the stats row moved the line under it.
const closeHint = computed(() => closeTip(props.agent));
const archiveHint = computed(() => archiveTip(props.agent, props.family ?? 0));
const cardActions = computed((): ActionItem[] => {
    const actions: ActionItem[] = [];
    if (renamable.value) {
        actions.push({ id: `rename`, label: words.value.renameAgent, icon: `pencil`, hint: t(`ui.action.rename`), disabled: busy.value, run: () => edit.begin() });
    }
    if (archivable.value) {
        actions.push({
            id: `archive`,
            label: words.value.archiveAgent,
            icon: `box`,
            hint: archiveHint.value,
            note: archiveHint.value.note,
            disabled: busy.value,
            run: () => emit(`archive`),
        });
    }
    if (closable.value) {
        actions.push({
            id: `close`,
            label: t(`agents.agentCard.closeAgent`),
            icon: `times`,
            hint: closeHint.value,
            note: closeHint.value.note,
            disabled: busy.value,
            run: () => emit(`close`),
        });
    }
    if (props.agent.archivedAt !== undefined) {
        actions.push({ id: `restore`, label: t(`agents.agentCard.restoreAgent`), icon: `undo`, hint: restoreTip(props.family ?? 0), disabled: busy.value, run: () => emit(`restore`) });
    }
    if (reactable.value && !searchFace.value) {
        actions.push({ id: `react`, label: t(`agents.agentReactions.addReaction`), icon: `face-smile`, run: (from) => reactionsStrip.value?.open(from) });
    }
    actions.push(...toolActions.value);
    return actions;
});

// THE HEADER RESERVES NO SEATS FOR PRESSES. Every press it drew kept a 20px seat and a 10px gap at rest, hidden or not, so
// on a card about 300px wide (three lanes on a small laptop) the title kept some 60px. With a fine pointer every press
// floats over the card's top edge on hover instead (CardHoverBar), so the title keeps the whole row (2026-11-04). A touch
// screen with the room of a tablet has no hover and swipes a card to file it (cardSwipe.ts), so there the ⋯ opening the
// board's menu alone stays, drawn. A phone folds the presses into its own sheet (CardTouchPresses).
const hoverBar = computed(() => !mobile.value && !coarse.value);
const menuFolds = computed(() => props.menus === true && !mobile.value);
const headerActions = computed((): ActionItem[] => (menuFolds.value ? [] : cardActions.value));
// The header's presses on a touch screen (CardTouchPresses), while there are any and its title is not being edited.
const touchPresses = computed(() => !hoverBar.value && !edit.editing && (headerActions.value.length > 0 || menuFolds.value));
const barFiling = computed(() => barFilingOf(cardActions.value, props.menus === true));
const barReactions = computed(() =>
    reactable.value ? { quick: BAR_EMOJI, worn: reactionsStrip.value?.worn ?? new Set<string>(), busy: reactionsStrip.value?.busy ?? false } : undefined,
);

// A SLIM CARD (boardGrid.ts `CardFit`) keeps what a squeezed board is scanned for and lets the rest go to its menu and
// its chat. Each fit is its own markup below, on this same root and these same readings, so a slim card and a full one
// can never say different things about one agent.
// A routine's row is the full card's title row, whatever the board's width (AgentsView draws rows only where they fit).
const fit = computed<CardFit>(() => (props.row === true ? `full` : (props.fit ?? `full`)));
// Room for words: a mini or tile card has none for a rename field or for the marks strip, so neither is offered from it,
// nor from a routine's row, which draws no strip.
const worded = computed(() => (fit.value === `full` || fit.value === `compact`) && props.row !== true);
// What floats over the top edge. A compact card's bar keeps the tools and the filing but drops the quick marks, which
// made it wider than the card, as does the search face's, which draws no marks; a mini or tile card keeps the ⋯ alone, whose menu holds every press the card had.
const bar = computed(() => {
    if (fit.value === `mini` || fit.value === `tile`) {
        return { shown: props.menus === true, reactions: undefined, tools: [], filing: [] };
    }
    const marks = fit.value === `full` && props.row !== true && !searchFace.value;
    return { shown: true, reactions: marks ? barReactions.value : undefined, tools: toolActions.value, filing: barFiling.value };
});
// The root's spacing by fit; a tile is a size container, so its "when" shows only where it fits under the ring.
const SLIM_PAD = { compact: `gap-2 p-3`, mini: `gap-1.5 p-2.5`, tile: `@container items-center gap-1 px-1 py-2` } as const;
const pad = computed(() => {
    if (props.row === true) {
        return `px-2 py-1`;
    }
    if (fit.value === `full`) {
        return live.value && !searchFace.value ? `gap-2.5 p-3.5` : `gap-2 p-3.5`;
    }
    return SLIM_PAD[fit.value];
});
// The settled card's way forward stays on a compact card, since it is the press the card is there to ask for: answer the
// permission, land, resolve, retry the land, send again. Everything else it offers is in its menu.
const retryable = computed(() => canShip.value && props.agent.archivedAt === undefined && retryLand(props.agent));
// A tile's hover names it, and says why it asks for the reader when it does: the ring and its dot say only that it does.
const tileTip = computed(() => (chip.value === undefined ? displayTitle.value : `${displayTitle.value} · ${chip.value.label}`));
// The compact card's clock, on a line of its own whatever it reads.
const clockRow = computed(() => clock.row.value);
const openPicker = (from: HTMLElement): void => reactionsStrip.value?.open(from);
const reactQuick = (emoji: string): void => void reactionsStrip.value?.toggle(emoji);
// What the board's menu offers on this card's behalf: renaming and reacting are the card's own, and so are their fields.
const ownPresses = computed(
    (): CardOwnPresses => ({
        rename: renamable.value && !busy.value && worded.value ? () => edit.begin() : undefined,
        react: reactable.value && worded.value && !searchFace.value
            ? (from) => {
                  const anchor = from ?? cardRoot.value;
                  if (anchor !== null) {
                      reactionsStrip.value?.open(anchor);
                  }
              }
            : undefined,
    }),
);
// A right-click and the ⋯ open the same menu; the ⋯ is what the menu is anchored to, so a picker it opens comes from there.
const openMenu = (event: MouseEvent): void => {
    if (props.menus !== true) {
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    emit(`menu`, event, ownPresses.value);
};

// Starts the drag only when the press begins on the card body; the rename pencil and its input run their own pointer
// gestures. The card moves by pointer and nothing native may start inside it (`@dragstart.prevent` on the root): a
// native drag of one of its selectable spans freezes the tab in Brave (brave/brave-browser#57753).
const grab = (event: PointerEvent): void => {
    // Primary button only: a right-press opens the card's menu, and dragging should not also start under it.
    if (event.button !== 0) {
        return;
    }
    // A drop is another action, so a card already running one is held still; the click that opens it still lands.
    if (busy.value) {
        return;
    }
    if (edit.editing || !(event.currentTarget instanceof HTMLElement) || !(event.target instanceof Element)) {
        return;
    }
    if (event.target.closest(`input, button`) !== null) {
        return;
    }
    // A modified press picks this card into a chat pane instead of dragging it, so the two gestures don't both fire.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
    }
    emit(`grab`, event, event.currentTarget);
};
</script>

<template>
    <SealedCard v-if="agent.seal?.sealed === true" :agent="agent" :dense="dense" :fit="fit" :selected="selected" :pending="pending" @open="(event) => emit(`open`, event)" @changes="emit(`changes`)" @land="emit(`land`)" @grab="(event, card) => emit(`grab`, event, card)" />
    <div
        v-else ref="cardRoot"
        role="group"
        :aria-label="displayTitle"
        class="session-card group relative flex w-full select-none flex-col rounded-2xl border text-left"
        :class="[
            /* A LIVE CARD IS A ROOMIER CARD (see `live`): the two lanes about work in flight get a wider gap and a title that wraps to
               two lines, the ledger's clips to one. Both titles are the chat's 12px (its own cards', its prompts', its answers'): at
               14px the board read a size louder than the chat beside it. A slim card has its own spacing (`pad`). */
            pad,
            /* TWO STATES, TWO CHANNELS, AND NEITHER IS DRAWN HERE. */
            lane === 'attention' ? 'session-card-attention' : '',
            selected ? 'session-card-on' : '',
            /* The halo is an outline, which `outline-none` (a utility, so it outranks any component rule) would erase. */
            idMatch?.exact === true ? 'session-card-found' : 'outline-none',
            dragging ? 'opacity-40' : '',
        ]"
        v-selection-blade="selected === true && still !== true"
        @pointerdown="grab"
        @dragstart.prevent
        @click="openCard"
        @dblclick="openPage"
        @contextmenu="openMenu"
    >
        <!-- The card's presses, floated over its top edge on hover (CardHoverBar); never while its title is being edited. -->
        <CardHoverBar
            v-if="hoverBar && !edit.editing && bar.shown"
            :reactions="bar.reactions"
            :tools="bar.tools"
            :filing="bar.filing"
            :menu="menus === true"
            :row="row"
            @react="reactQuick"
            @pick="openPicker"
            @menu="openMenu"
        />
        <!-- FOUND BY A QUERY (`searchFace`), one face for a full card and a compact one. The evidence hangs under the title, so a
             lane of results reads down one edge: title, line, title, line. A card kept only for a child in its tray steps back,
             since it is where the match is and not the match. -->
        <template v-if="searchFace">
            <div class="flex items-start gap-x-2.5">
                <CardRing :agent="agent" :rim="rim" :family="family" :stacked="stack !== undefined" :hint="tileHint" />
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <div class="flex min-h-5.5 items-center gap-x-2.5">
                        <CardTitle :edit="edit" :title="displayTitle" :needle="needle" :match-case="matchCase === true" :lines="2" :quiet="found === `kin`" @open="openCard" @enter="openPage" />
                        <span class="flex min-h-5.5 shrink-0 items-center gap-2.5 self-start">
                            <!-- The card's own presses, where no pointer hovers to raise the bar. -->
                            <CardTouchPresses v-if="touchPresses" :actions="headerActions" :menu="menuFolds" :title="displayTitle" @menu="openMenu" />
                            <AgentCardWhen :agent="agent" :clock="clock" :activity-text="activityText" />
                            <CardStanding wordless :chip="chip" :status="statusShown ? statusMeta : undefined" />
                        </span>
                    </div>
                    <MatchEvidence :id-match="foundBy" :snippet="match" :needle="needle" :match-case="matchCase === true" :lines="2" />
                    <p v-if="edit.error !== undefined" class="text-2xs text-danger">{{ edit.error }}</p>
                </div>
            </div>
        </template>
        <template v-else-if="fit === `full`">
            <!-- THE CORNER NEVER WRAPS: the time, the badges and the chip stay on the title's row, top-right, on every card, so a
                 column of cards scans down one edge. In a narrow column the title gives way (wraps to its two lines, then cuts)
                 rather than pushing the corner onto a line of its own. -->
            <div class="flex items-center gap-x-2.5">
                <CardRing :agent="agent" :rim="rim" :family="family" :stacked="stack !== undefined" :hint="tileHint" class="self-start" />
                <!-- A LIVE CARD'S TITLE WRAPS, a receipt's clips. -->
                <CardTitle :edit="edit" :title="displayTitle" :needle="needle" :match-case="matchCase === true" :lines="live ? 2 : 1" :hug="stacked" @open="openCard" @enter="openPage" />
                <CardStackFigures v-if="stacked" :agent="agent" :receipt="receipt" />
                <span class="ml-auto flex min-h-5.5 shrink-0 items-center gap-2.5 self-start">
                    <!-- The card's own presses, where no pointer hovers to raise the bar. -->
                    <CardTouchPresses v-if="touchPresses" :actions="headerActions" :menu="menuFolds" :title="displayTitle" @menu="openMenu" />
                    <!-- What vouches for its work, one badge per check that ran (CardStamps), left of the standing so the standing keeps
                         the card's right edge on every card. At the standing's own size: a badge's cut-out symbol needs the room. -->
                    <!-- Words waiting in the composer: a pencil in the stamp list, whether or not anything was ever sent. A card that never
                         started draws no standing (cornerStandingShown), so there the pencil is the corner's only mark. -->
                    <!-- LINE GLYPHS ONE STEP UNDER THE DISCS: the pencil, the bolt and the cloud are strokes that fill their whole box,
                         where a stamp or the standing is a solid disc inset in its own, so at one font size the strokes read a size
                         larger. At text-sm beside the discs' text-base they match by eye. -->
                    <AgentCardWhen :agent="agent" :clock="clock" :activity-text="activityText" />
                    <UnsentMark v-if="agent.unsent" :preview="unsentWords" :at="agent.draftAt" below class="text-sm" />
                    <AutoApproveMark v-if="agent.autoApprove" :mark="agent.autoApprove" class="text-sm" />
                    <CardPushed v-if="reach?.tone === `neutral`" :reach="reach" />
                    <CardCouldDo v-if="couldDo.length > 0" :items="couldDo" />
                    <CardStamps :stamps="stamps" :agent="agent" :quiet="receipt" below class="text-base" />
                    <CardStanding v-if="!pressSays" :chip="chip" :status="statusShown ? statusMeta : undefined" />
                </span>
            </div>
            <p v-if="edit.error !== undefined" class="text-2xs text-danger">{{ edit.error }}</p>

            <!-- Card body, column or row depending on `dense`: column stacks one block per row; row wraps the same blocks along one line. -->
            <!-- Gone when it draws nothing, so a stack's card at rest is its title row alone, with no band of the card's gap under
                 it: every block below draws its content in something other than a bare div, so only empty wrappers are left.
                 Never on a routine's row (`row`), which is that title row whatever its run left to say. -->
            <div v-if="!row" :class="[dense ? 'flex flex-wrap items-center gap-x-3.5 gap-y-1.5' : 'flex flex-col gap-2', '[&:not(:has(:not(div)))]:hidden']">
                <!-- Its notices, one at a time by priority (CardNotices). -->
                <CardNotices :agent="agent" :failure="failure" :reach="reach" :away="away" :dense="dense" :busy="busy" :relanding="relanding" @reland="emit('reland')" />

                <CardClosingAsk v-if="closingAsks.length > 0" :items="closingAsks" :dense="dense" />

                <!-- Provenance, ahead of the model/branch line: for an agent the user didn't start, whose it is outranks what it runs on. -->
                <!-- Not on a stack's card, which the title already names (`provenanceShown`). -->
                <OriginMark v-if="provenanceShown" :origin="agent.origin" />
                <ExtensionMark v-if="agent.origin === undefined && stack === undefined" :extension="agent.extension" />
                <WorkflowMark :workflow="agent.workflow" />
                <ParentMark v-if="parent !== undefined" :parent="parent" :sandbox-id="agent.sandboxId" />

                <!-- What it runs on and where (CardFacts): on its own line above whenever a middle block or land presses occupy the footer. -->
                <CardFacts v-if="!factsInFooter" :agent="agent" :receipt="receipt" :stacked="stacked" />

                <!-- Never replaces the live readout below: this says what the loop is working toward, that says what it's doing right now. -->
                <p v-if="agent.loop !== undefined" class="flex min-w-0 items-baseline gap-1.5 text-2xs" :class="loopLine?.class">
                    <Icon name="repeat" :spin="loopLine?.spin" class="shrink-0 text-2xs" />
                    <span class="truncate">{{ loopLine?.text }}</span>
                </p>

                <!-- The watch's own line, when the footer's press or marks leave it no room (`watchAside`). In a row of blocks it
                     asks for the width its note reads in, so a wide card keeps it beside the footer and a narrow one wraps it. -->
                <span v-if="watchAside" data-card-watch class="flex min-w-0 items-center text-2xs" :class="dense ? 'grow basis-60' : 'w-full'">
                    <AgentCardClock
                        line
                        :clock="clock"
                        :busy="busy"
                        @unwatch="emit(`unwatch`)"
                        @stop-job="(jobId) => emit(`stopJob`, jobId)"
                        @warm="openWarm"
                    />
                </span>

                <!-- A permission its turn waits on, answered here: the reply floor is a collaborator's, as in the chat. -->
                <CardPermissionAsk v-if="canReview" :agent="agent" :disabled="busy" :card="cardRoot ?? undefined" />

                <!-- The one board state that's a decision, not a report: the agent redoes the merge in its own worktree, so a wrong answer costs nothing. -->
                <div v-if="resolvable" class="flex min-w-0 flex-col gap-1">
                    <!-- No in-flight face: the press moves the card to Active at once, taking this block with it. -->
                    <Button tier="accent" size="small" :disabled="busy" class="self-start whitespace-nowrap" @click.stop="emit('resolve')">
                        <Icon name="sparkles" />{{ words.resolveConflict }}
                    </Button>
                    <span class="text-2xs leading-snug text-subtle">{{ words.resolveConflictHint }}</span>
                </div>

                <!-- Same seat, the refusals only the owner can clear: what of theirs is in the way, named, with both answers
                     as presses when it is a deletion (CardOwnerHold). The footer's review link names every file. -->
                <CardOwnerHold
                    v-else-if="yoursToClear"
                    :owner="ownerHold"
                    :overlap="overlapLine"
                    :settings-pages="settingsPages"
                    :local="agent.sandboxId === undefined"
                    :busy="busy"
                    @keep-deleted="(owner) => emit('keepDeleted', owner, holdMain)"
                    @restore-deleted="(owner) => emit('restoreDeleted', owner)"
                />

                <Button v-if="retryable" size="small" tier="accent" :disabled="busy || landing" :class="dense ? 'self-start' : 'w-full'" @click.stop="emit('land')">
                    {{ t(`ui.action.retry`) }}
                </Button>

                <!-- FOOTER: one non-wrapping row pairing the left slot (facts or land presses) with the closing corner (reactions,
                     drill-in/resend, clock). The left side shrinks by rank (CardFacts) or truncates (CardLandPresses) so the corner
                     never drops to a second row while room remains. A watch/prompt beside the facts alone shares width instead of
                     locking shrink-0; beside anything else it has its own line above (`watchAside`). -->
                <div
                    v-if="hasFooter"
                    data-card-footer
                    class="flex min-w-0 items-center gap-x-3"
                    :class="dense ? 'grow' : 'w-full'"
                >
                    <CardFacts
                        v-if="factsInFooter"
                        :agent="agent"
                        :receipt="receipt"
                        :stacked="stacked"
                        :class="watchShares ? 'min-w-0 shrink' : 'min-w-0 flex-1'"
                    />
                    <CardLandPresses
                        v-else-if="landPresses"
                        :agent="agent"
                        :title="displayTitle"
                        :busy="busy"
                        :landing="landing"
                        class="min-w-0 flex-1"
                        @land="emit('land')"
                    />

                    <!-- Closing corner: reactions, then the drill-in/resend and clock held right. `ml-auto` keeps it pinned right
                         when the left slot is absent or `empty:hidden`. Beside a watch it is floored at the clock's own width (its note
                         counts for a glyph there), so the facts give way and the countdown never leaves the card. -->
                    <div
                        v-if="summary"
                        data-card-summary
                        class="ml-auto flex items-center justify-end gap-x-3 gap-y-1 text-2xs text-muted"
                        :class="[marked ? 'flex-wrap' : '', watchShares ? 'min-w-max flex-auto' : 'min-w-0 max-w-full shrink-0']"
                    >
                        <!-- Marks people left, drawn only when there are some: a strip that came and went with the pointer would resize every card it is on and flicker the lane around it. The press that adds one is in the header, with the card's other actions. -->
                        <AgentReactions
                            v-if="reactable"
                            ref="reactionsStrip"
                            :agent-id="agent.id"
                            :reactions="agent.reactions"
                            :sandbox-id="agent.sandboxId"
                            :dense="true"
                            :draft="draftMarks"
                        />

                        <span
                            v-if="resendable || rowDrill || clockInFooter"
                            class="inline-flex min-w-0 items-center justify-end gap-2 text-subtle"
                            :class="watchShares ? 'flex-1' : 'max-w-full shrink-0'"
                        >
                            <!-- A stranded turn's own press, in the drill-in's seat (see `resendable`). -->
                            <CardResend v-if="resendable" :resending="resending" :at-reset="atReset" :tip="resendTip" :disabled="busy || resendRests" @resend="resend" />
                            <CardDrill v-else-if="rowDrill" :label="review" :step="pressSays" @review="reviewCard" />
                            <!-- The one part of the card that moves with the clock, so a tick redraws it and not the card around it. -->
                            <AgentCardClock
                                v-if="clockInFooter"
                                :clock="clock"
                                :busy="busy"
                                @unwatch="emit(`unwatch`)"
                                @stop-job="(jobId) => emit(`stopJob`, jobId)"
                                @warm="openWarm"
                            />
                        </span>
                    </div>
                </div>
                <!-- An unmarked card opens no summary row, but its bar's picker still hangs off this: a dense strip with no marks draws no box. -->
                <AgentReactions
                    v-if="reactable && !summary"
                    ref="reactionsStrip"
                    :agent-id="agent.id"
                    :reactions="agent.reactions"
                    :sandbox-id="agent.sandboxId"
                    :dense="true"
                    :draft="draftMarks"
                />
            </div>
        </template>
        <!-- COMPACT: the title takes the card's width and the corner comes down to the line under it, still ending on the card's
             right edge, so a column of compact cards scans down one edge as the full ones do. -->
        <template v-else-if="fit === `compact`">
            <div class="flex items-start gap-x-2.5">
                <CardRing :agent="agent" :rim="rim" :family="family" :stacked="stack !== undefined" :hint="tileHint" class="self-start" />
                <CardTitle
                    :edit="edit"
                    :title="displayTitle"
                    :needle="needle"
                    :match-case="matchCase === true"
                    :lines="3"
                    @open="openCard"
                    @enter="openPage"
                />
            </div>
            <p v-if="edit.error !== undefined" class="text-2xs text-danger">{{ edit.error }}</p>
            <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 empty:hidden">
                <AgentCardWhen :agent="agent" :clock="clock" :activity-text="activityText" />
                <UnsentMark v-if="agent.unsent" :preview="unsentWords" :at="agent.draftAt" below class="text-sm" />
                <AutoApproveMark v-if="agent.autoApprove" :mark="agent.autoApprove" class="text-sm" />
                <CardCouldDo v-if="couldDo.length > 0" :items="couldDo" />
                <CardStamps :stamps="stamps" :agent="agent" :quiet="receipt" below class="text-base" />
                <span class="ml-auto flex min-w-0 items-center gap-1.5 empty:hidden">
                    <CardTouchPresses v-if="!hoverBar && menuFolds" :actions="[]" menu :title="displayTitle" @menu="openMenu" />
                    <CardStanding :chip="chip" :status="statusShown ? statusMeta : undefined" />
                </span>
            </div>
            <CardFailure v-if="failure !== undefined" :failure="failure" />
            <CardClosingAsk v-if="closingAsks.length > 0" :items="closingAsks" />
            <span v-if="clockRow" class="flex min-w-0 flex-wrap items-center gap-2 text-2xs text-subtle">
                <AgentCardClock
                    line
                    :clock="clock"
                    :busy="busy"
                    @unwatch="emit(`unwatch`)"
                    @stop-job="(jobId) => emit(`stopJob`, jobId)"
                    @warm="openWarm"
                />
            </span>
            <CardPermissionAsk v-if="canReview" :agent="agent" :disabled="busy" :card="cardRoot ?? undefined" />
            <Button v-if="resolvable" tier="accent" size="small" :disabled="busy" class="self-start whitespace-nowrap" @click.stop="emit('resolve')">
                <Icon name="sparkles" />{{ words.resolveConflict }}
            </Button>
            <Button v-else-if="retryable" size="small" tier="accent" :disabled="busy || landing" class="self-start" @click.stop="emit('land')">
                {{ t(`ui.action.retry`) }}
            </Button>
            <CardLandPresses v-if="landPresses" :agent="agent" :title="displayTitle" :busy="busy" :landing="landing" @land="emit('land')" />
            <CardResend
                v-if="resendable"
                :resending="resending"
                :at-reset="atReset"
                :tip="resendTip"
                :disabled="busy || resendRests"
                class="self-start text-2xs"
                @resend="resend"
            />
            <!-- Marks people left, drawn only when there are some, at the closing row's size; the menu's Add a mark opens its picker. -->
            <div v-if="reactable" class="flex text-2xs text-muted empty:hidden">
                <AgentReactions
                    ref="reactionsStrip"
                    :agent-id="agent.id"
                    :reactions="agent.reactions"
                    :sandbox-id="agent.sandboxId"
                    :dense="true"
                    :draft="draftMarks"
                />
            </div>
        </template>
        <!-- MINI: the ring and the "when" on top, the title under them in the card's whole width, the standing's word last. -->
        <template v-else-if="fit === `mini`">
            <div class="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
                <CardRing :agent="agent" :rim="rim" :family="family" :stacked="stack !== undefined" :hint="tileHint" />
                <span class="flex min-w-0 items-center gap-1.5 empty:hidden">
                    <AgentCardWhen :agent="agent" :clock="clock" :activity-text="activityText" />
                    <UnsentMark v-if="agent.unsent" :preview="unsentWords" :at="agent.draftAt" below class="text-sm" />
                </span>
            </div>
            <!-- In a row of its own, since in the card's column its basis would fold to nothing. -->
            <div class="flex min-w-0">
                <CardTitle
                    :edit="edit"
                    :title="displayTitle"
                    :needle="needle"
                    :match-case="matchCase === true"
                    :lines="3"
                    small
                    @open="openCard"
                    @enter="openPage"
                />
            </div>
            <CardStanding v-if="chip !== undefined" :chip="chip" :status="undefined" class="max-w-full self-start" />
        </template>
        <!-- TILE: the card is its ring, as the rail draws a sandbox: a dot pinned to it while it asks for the reader, the "when"
             under it where that fits (the root is a size container), and the title with why it asks in the hover. -->
        <button
            v-else
            type="button"
            v-tooltip.right="tileTip"
            :aria-label="t(`agents.agentCard.focusAgent`, { displayTitle })"
            class="flex flex-col items-center gap-1 rounded-lg"
            @click.stop="openCard"
            @dblclick.stop="openPage"
        >
            <CardRing :agent="agent" :rim="rim" :family="family" :stacked="stack !== undefined" :title="displayTitle" large>
                <!-- The chip's own tone, washed, as a dot: the word it stands for is the hover's. -->
                <span v-if="chip !== undefined" class="absolute -right-1 -top-1 flex size-3 items-center justify-center rounded-full" :class="toneWash(chip.variant)" data-tile-ask>
                    <span class="block size-1.5 rounded-full bg-current" />
                </span>
            </CardRing>
            <span class="hidden @[3.25rem]:flex"><AgentCardWhen :agent="agent" :clock="clock" :activity-text="activityText" /></span>
        </button>
        <ResponsiveOverlay v-model="warmOpen" :anchor="warmAnchor" cross="end" :header="t(`agents.keepWarm.title`)" panel-class="w-80" padded>
            <KeepWarmPanel :agent="agent" @done="warmOpen = false" />
        </ResponsiveOverlay>
    </div>
</template>
