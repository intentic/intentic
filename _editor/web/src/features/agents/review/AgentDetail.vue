<script setup lang="ts">
import { useAudience } from "../../../app/useAudience";
import { deliverableKindOf } from "@intentic/sandbox-contract/text/documents";
import {
    Avatar,
    Await,
    Button,
    ConfirmDialog,
    ui,
    Modal,
    Notice,
    ResponsiveOverlay,
    StatusBadge,
    type Tip,
    useDevice,
} from "@intentic/ui";
import { useLoaded } from "@intentic/extension-api";
import { createInlineRename } from "@intentic/ui/inline-rename";
import { computed, onMounted, onUnmounted, provide, ref, useTemplateRef, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import ChatPanel from "../../chat/panel/ChatPanel.vue";
import AgentLandFailure from "./landing/AgentLandFailure.vue";
import { agentDisplayTitle, agentStandingMeta, keptSeparate } from "../../../models/agent-status/agentStatus-meta";
import { unregistered, writingNow } from "../../../models/agent-status/agentStatus-standing";
import { agentWork, assignAgent, startAgent } from "../../../models/fleet/agentActions";
import { useLandRequest } from "./landing/useLandRequest";
import { showChat } from "../../../models/conversations/panel/chatPanelLayout";
import { useOperation } from "../../../workbench/operations/operations";
import { presenceOthers } from "../../../workbench/presence/usePresence";
import { identityHue } from "../../../lib/identityHue";
import { keepOtherBoxesWhile, useAgentView, usePhoneChatSwitcher } from "./agentPhone";
import { embedded } from "../../../app/environments/nativeApp";
import { afterPaint } from "../../../lib/afterPaint";
import { whenIdle } from "../../../lib/whenIdle";
import ChatSwitcherSheet from "../../chat/tabs/ChatSwitcherSheet.vue";
import { QUIET_TRANSCRIPT_WAIT } from "../../../models/conversations/transcript/transcriptWait";
import { boxNameOf, openInSandbox, otherFleet } from "../../../models/fleet/fleetScope";
import { otherBoxes, refreshAcross } from "../../../models/sandbox/live/fleetAcross";
import { useAgentChanges } from "./useAgentChanges";
import { asksFirst } from "../../../models/fleet/presses/foreignPress";
import { useAuth } from "../../../client/auth/useAuth";
import { useAgents } from "../../../models/fleet/useAgents";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useTier } from "../../../client/sandbox/useTier";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { useChat } from "../../../models/conversations/run/useChat";
import AgentReviewPanel from "./AgentReviewPanel.vue";
import AgentReviewOutline from "./AgentReviewOutline.vue";
import AgentLandPress from "../../../parts/fleet/AgentLandPress.vue";
import SessionTitle from "../../../parts/fleet/SessionTitle.vue";
import { homeWords } from "../../../models/agent-status/titleWords";
import ReviewFocusButton from "./ReviewFocusButton.vue";
import ChatChangesSwitch from "./pager/ChatChangesSwitch.vue";
import SwipePages from "./pager/SwipePages.vue";
import AgentReactions from "../board/cards/AgentReactions.vue";
import AgentSessionMenu from "../board/session/AgentSessionMenu.vue";
import SessionChip from "../board/session/SessionChip.vue";
import SessionIdentity from "../board/session/SessionIdentity.vue";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import { AGENT_VIEW, WHOLE_VIEW } from "../../../lib/routes/phoneScreens";

// Drill-in for one agent (/agents/:id): one canonical chat surface per form factor.
// - mobile: this IS the chat surface, Chat and Changes as two pages a finger turns, chat by default
// - desktop: the conversation lives only in the docked ChatPanel; this view is review-only (diff, Land, Discard)
//
// This row owns the session; the panel below owns the review.

const t = useT();

// Nothing on this page predicts its content while it waits: an agent's review and its transcript are each its own, so
// a remembered outline is a guess the answer contradicts. The phone's chat below waits on one line too.
provide(QUIET_TRANSCRIPT_WAIT, true);

const route = useRoute();
const router = useRouter();
const { mobile } = useDevice();
// Inside the Android app this page is the agent's Changes alone (`inApp`): its conversation is the app's own screen. But one
// the app cannot draw is shown here whole, under the app's bar (`WHOLE_VIEW`).
const underAppBar = embedded();
const inApp = computed(() => underAppBar && route.query[AGENT_VIEW] !== WHOLE_VIEW);
const { fleet, refresh, open, agentById, archived, loadArchived, rename, markSeen } = useAgents();
const { conversations, setActive, closeTabs, active: activeChat } = useChat();

const { switcherOpen, switchTo, openPast } = usePhoneChatSwitcher();
const { activeSandboxId } = useSandbox();

const agentId = computed(() => (typeof route.params[`id`] === `string` ? route.params[`id`] : ``));

// Review of an agent in another sandbox, named by `?sandbox=`; every read and mutation below takes it, so work is
// readable and landable from anywhere. Dropped when it names the active sandbox, so crossing into that box
// returns this page to a local agent.
const routeBox = computed(() => (typeof route.query[`sandbox`] === `string` ? route.query[`sandbox`] : undefined));
const remoteBox = computed(() => (routeBox.value === activeSandboxId.value ? undefined : routeBox.value));
const remote = computed(() => remoteBox.value !== undefined);
const remoteName = computed(() => (remoteBox.value === undefined ? undefined : boxNameOf.value.get(remoteBox.value)));

// An archived agent keeps its branch/diff/transcript, so this page is still its destination. A remote agent is
// looked up in that box's own roster (fleetAcross), not `agentById`, since ids are minted per sandbox and could
// collide.
const fleetAgent = computed(() =>
    remoteBox.value === undefined
        ? agentById(agentId.value)
        : otherFleet.value.find((agent) => agent.id === agentId.value && agent.sandboxId === remoteBox.value),
);

keepOtherBoxesWhile(remote);
onUnmounted(() => sweepPeek());

// Neither half of the fleet is guaranteed loaded when the page opens (the roster streams in, the archive is read
// on demand), so an absent id is not necessarily a nonexistent one. Both halves are asked once per id before the
// page fills in or bounces.
const settling = ref(false);
let askedFor: string | undefined;
const settleLookup = (id: string): void => {
    if (askedFor === id) {
        return;
    }
    askedFor = id;
    settling.value = true;
    // A remote id is never in either local half; it means the poll hasn't answered, not a bad URL.
    if (remote.value) {
        refreshAcross();
        settling.value = false;
        return;
    }
    void Promise.all([refresh(), loadArchived()]).finally(() => (settling.value = false));
};
// Registered means it has run a turn; only a branch-backed registered conversation has a review.
const registered = computed(() => fleetAgent.value !== undefined && !unregistered(fleetAgent.value.status));
const reviewable = computed(() => registered.value && fleetAgent.value?.branch !== undefined);
const conversation = computed(() => conversations.value.find((candidate) => candidate.conversationId === agentId.value));

// Phone-only focus-leave sweep for a look (Conversation.peek): there's no dock or next card to close it here, so
// leaving the screen is the only event that can. Skipped once anything promotes it or it holds unsent words.
const sweepPeek = (): void => {
    const chat = conversation.value;
    if (mobile.value && chat?.peek.value === true && !chat.unsent.value) {
        closeTabs(new Set([chat.conversationId]));
    }
};

// Binds the chat singleton to this agent's tab: opens/creates from the fleet entry, or focuses the already-open
// conversation. Desktop also requires a registered agent (something to review); a draft or unknown id bounces to
// the board.
const bindLocalConversation = (id: string, previousId: string | undefined): void => {
    if (id === `` || (id === previousId && conversation.value !== undefined && (mobile.value || reviewable.value))) {
        return;
    }
    // Shown as its Changes alone, no chat tab is opened for it: the roster is asked about the id, and an id it does not
    // know goes back to the board, the app's.
    if (inApp.value) {
        if (fleetAgent.value === undefined) {
            settleLookup(id);
            if (!settling.value) {
                void router.replace(here(page.agents()));
            }
        }
        return;
    }
    // The tab is already in front (a phone's board opened it as it walked here, cardSelection.ts, or /chat pointed at
    // the chat that was): re-revealing it is a second pass over the tab list and the pane layout, inside the
    // navigation the reader is waiting on. Arriving still stamps the read marker, which is all that open() adds.
    if (mobile.value && id !== previousId && activeChat.value.conversationId === id && conversation.value !== undefined) {
        if (fleetAgent.value !== undefined) {
            markSeen(id);
        }
        return;
    }
    if (fleetAgent.value !== undefined) {
        open(fleetAgent.value);
        if (!mobile.value && !reviewable.value) {
            void router.replace(here(page.agents()));
        }
        return;
    }
    // Unknown so far: ask both halves once, and wait for an answer before reading anything into the silence.
    settleLookup(id);
    // No fleet entry means no registry entry, so there's no read marker to stamp: just focus the tab.
    if (conversation.value !== undefined) {
        setActive(conversation.value.conversationId);
        return;
    }
    if (settling.value) {
        return;
    }
    void router.replace(here(page.agents()));
};

// Keyed on id + roster size, not the fleetAgent computed itself, whose per-recompute identity would refire this
// forever. Roster size includes the archive, since archiving the reviewed agent shifts one count and grows the other.
watch(
    [agentId, () => fleet.value.length + archived.value.length, settling],
    ([id], [previousId] = [undefined, 0, false]) => {
        // None of the local binding applies to a remote agent: `open()` would mint a tab against the wrong daemon, and
        // the local-absence bounce would wrongly read a remote agent as nonexistent. A remote review has no chat
        // surface
        // on either form factor by design.
        if (remote.value) {
            settleLookup(id);
            return;
        }
        bindLocalConversation(id, previousId);
    },
    { immediate: true },
);

// A PHONE DRAWS THIS PAGE IN TWO FRAMES: the header (whose agent was tapped, what it is doing) in the navigation's own,
// and the chat, the heaviest thing on the screen, in the next. In one task the header waits on every row of the
// transcript, and the tap that opened it reads as a tap that didn't land.
const chatMounted = ref(!mobile.value);
onMounted(() => {
    if (!chatMounted.value) {
        void afterPaint().then(() => (chatMounted.value = true));
    }
});

const view = useAgentView(mobile, underAppBar, agentId);

// The name this page can honestly print: the roster's, or the open conversation's. Absent while the id is still a
// question, which the header draws as a bar rather than filling with the word "Agent".
const named = computed(() => (fleetAgent.value?.seal?.sealed === true ? agentDisplayTitle(fleetAgent.value) : (fleetAgent.value?.title ?? conversation.value?.title.value)));
const title = computed(() => named.value ?? t(`shared.agent`));
// A home's title is a name and not a sentence about work, so it is drawn here as the lists draw it.
const { user } = useAuth();
const homeTitle = computed(() => homeWords(fleetAgent.value, title.value, user.value?.email));

const edit = createInlineRename(
    () => fleetAgent.value?.title ?? conversation.value?.title.value ?? undefined,
    (name) => rename(agentId.value, name),
    t(`agents.agentCard.couldntRename`),
);

// Fleet's status glyph: what the review can't state (still writing), and the page's only "landed" signal.
const status = computed(() => (fleetAgent.value === undefined ? undefined : agentStandingMeta(fleetAgent.value)));

// Shared useAgentChanges instance: this row and the panel act on one busy/error state and one fetch.
// Empty until the agent is reviewable; the roster entry lets a land measure from the correct rung.
const changes = useAgentChanges(
    computed(() => (reviewable.value ? agentId.value : ``)),
    remoteBox,
    fleetAgent,
);
// A remote agent has no local conversation; `writing` reads its live state from the roster instead.
const streaming = computed(() => !remote.value && conversation.value?.turn.streaming.value === true);

// Land only reads the checkout, so it's live whenever anything is pending, unlike Discard (worktree-gated,
// refused mid-turn). `actionBusy` is the ledger's, so a land still running when this page is opened again holds it. `writing` (fleet status, not `streaming`) decides which press it is, since a parked turn
// still streams.
const writing = computed(() => fleetAgent.value !== undefined && writingNow(fleetAgent.value));
const canLand = computed(() => !changes.actionBusy.value && (changes.pending.value.length > 0 || pendingDocuments.value));
// A live turn that isn't writing: parked on a question, permission, or a Stop unwind; land is ordinary.
const parked = computed(() => streaming.value && !writing.value);
// What the Land button promises, across the three states it can be pressed in.
const landHint = computed((): Tip => {
    const rows = [{ label: t(`shared.changes`), value: changes.pending.value.length }];
    return writing.value
        ? { title: t(`agents.agentDetail.stillWriting`), tone: `warning`, rows, note: t(`agents.agentDetail.asksToConfirm`) }
        : { title: parked.value ? t(`agents.agentDetail.writtenSoFar`) : t(`agents.agentDetail.toWorkspace`), rows };
});
// The collaborator's press: who it waits on, and where the ask goes.
const requestLandHint = computed((): Tip => ({ title: t(`agents.agentDetail.needsMaintainer`), note: t(`agents.agentDetail.asksOnTheirBoard`) }));
// The only land that can carry half-finished work gets a modal, not a quiet press: the user needs to see why it's
// recoverable (uncommitted, rest lands later) before confirming. A parked or resting press just lands.
const pendingForceLand = ref(false);
const pressLand = (): void => {
    if (writing.value) {
        pendingForceLand.value = true;
        return;
    }
    void changes.land();
};
const confirmForceLand = async (): Promise<void> => {
    pendingForceLand.value = false;
    // The rung is the review's own decision (useAgentChanges.land); the modal only answers the mid-write warning.
    await changes.land(`check`, undefined, true);
};

// Role split on the primary action: maintainers land, collaborators ask (the daemon enforces the floor itself).
const { canDrive, canShip } = useTier();
const { maker } = useAudience();
// In plain words a document git ignores, or one the land would set aside as scratch, still waits on Accept, since that
// press carries the conversation's documents with it (landAgent); for a developer it stays out, as git says.
const pendingDocuments = computed(() => maker.value && [...changes.ignored.value, ...changes.scratch.value].some((group) => group.paths.some((file) => deliverableKindOf(file.path) !== undefined)));
// Whichever of the three land presses this reader gets, they all answer the same condition: in the header on a desktop,
// under the review on a phone, where the header's width is the title's and the thumb is at the bottom of the screen.
const landPending = computed(() => reviewable.value && (changes.pending.value.length > 0 || pendingDocuments.value) && (canShip.value || canDrive.value));
const landOffered = computed(() => !mobile.value && landPending.value);
// A refused land the agent can clear turns the press into the fix: landing again would only be refused again, so the
// retry moves to the session menu. Local only, since the ask is a turn in this sandbox's conversation.
const fixPress = computed(() =>
    !remote.value && changes.fixable.value > 0
        ? {
              count: changes.fixable.value,
              state: changes.asked.value ? (`working` as const) : changes.fixQueued.value ? (`queued` as const) : (`ready` as const),
              busy: changes.actionBusy.value,
          }
        : undefined,
);
// `ready` says "ready to land", which the button beside it says in a stronger voice: the press IS the status, and two
// controls 60px apart stating one fact is what makes a header read as clutter. Every other status keeps its words —
// running, failed, conflict are things no button here says; nor is that it was kept separate, whose press is then the quiet one.
const separate = computed(() => fleetAgent.value !== undefined && keptSeparate(fleetAgent.value));
const statusShown = computed(() => status.value !== undefined && !(landOffered.value && fleetAgent.value?.status === `ready` && !separate.value));
const words = useVocabulary();
// Kept in the ledger under the card, shared with the card's own press: its refusal is said under this header (or as a
// receipt to a reader who already left), where it used to be thrown at nobody.
const { landAsk, requestLand } = useLandRequest(
    () => ({ id: agentId.value, box: remoteBox.value, title: title.value }),
    (box) => box === undefined ? refresh() : Promise.resolve(refreshAcross()),
);

// The one land press, wherever this form factor draws it.
const landPress = computed(() => ({
    canShip: canShip.value,
    agent: fleetAgent.value,
    landDisabled: !canLand.value,
    requesting: landAsk.busy.value,
    landHint: landHint.value,
    requestHint: requestLandHint.value,
    fix: fixPress.value,
    lit: !separate.value,
    onLand: pressLand,
    onRequest: requestLand,
    onFix: changes.fixConflicts,
}));

// What a remote review can't offer, gated in one place: rename/archive/auto-land address the fleet store (this
// daemon's roster only), and asking the agent needs a conversation. Absent rather than disabled, with the
// crossing offered instead.
const localOnly = computed(() => !remote.value);
// Whether the header draws the session menu (☰): a local agent with work to review. On a phone it also carries the
// session's marks, which is what frees the header's width for the title.
const sessionMenuShown = computed(() => reviewable.value && localOnly.value);

// A PHONE'S TWO PAGES. The chat and its changes lie side by side under this one header and a finger turns between
// them (SwipePages); the header's switch says which shows and how much is still to land, in the width of two glyphs
// rather than a row of tabs the transcript paid a line of its height for. Until the agent has a branch there is only
// the chat: nothing to turn to, and no switch.
//
// The Android app has the chat as a screen of its own, which this one was opened over: there is one page to show, and
// back is the way to the chat. A turn to it from here opened the same conversation a second time on top of both.
const paged = computed(() => mobile.value && reviewable.value && localOnly.value && !inApp.value);
const pageIds = computed((): readonly (`chat` | `changes`)[] =>
    inApp.value && reviewable.value ? [`changes`] : paged.value ? [`chat`, `changes`] : [`chat`],
);
const PAGE_IDS = `agent-page`;
// A phone's open diff has the whole screen: the header and the press under the review come back with the file list.
const reading = ref(false);
const diffOpen = computed(() => mobile.value && reading.value && view.value === `changes`);
const pageSwitch = useTemplateRef<InstanceType<typeof ChatChangesSwitch>>(`pageSwitch`);
watch(paged, (on) => {
    if (!on && mobile.value) {
        view.value = `chat`;
    }
});
// The review is drawn once the chat has painted and the phone is idle, so a swipe finds its page ready; a finger
// coming down before then, or a press on the switch, draws it at once.
const reviewDrawn = ref(view.value === `changes`);
const drawReview = (): void => {
    reviewDrawn.value = true;
};
watch(
    chatMounted,
    (on) => {
        if (on && mobile.value) {
            whenIdle(drawReview);
        }
    },
    { immediate: true },
);
watch(view, (shown) => {
    if (shown === `changes`) {
        drawReview();
    }
});

// `heardFrom` tells "not told yet" apart from "told, and this agent isn't in it" (fleetAcross's `readAt`), so a
// box that answered but lacks this id gets a sentence saying so, not a false "hasn't answered".
const heardFrom = computed(
    () => remoteBox.value !== undefined && otherBoxes.value.some((box) => box.sandbox.id === remoteBox.value && box.readAt !== undefined),
);
// A box whose last attempt failed is not a wait: nothing is on its way until it is reachable again, so it gets the
// sentence rather than an outline promising rows that can't arrive.
const remoteSilent = computed(
    () => remoteBox.value !== undefined && otherBoxes.value.some((box) => box.sandbox.id === remoteBox.value && box.state === `unreachable`),
);
const remoteUnavailable = computed(() => {
    const name = remoteName.value ?? t(`agents.agentDetail.thatSandbox`);
    if (fleetAgent.value !== undefined) {
        return t(`agents.agentDetail.noBranchToReview`);
    }
    return heardFrom.value
        ? t(`agents.agentDetail.agentGoneFrom`, { name })
        : t(`agents.agentDetail.notAnsweredYet`, { name });
});
const crossToAgent = (): void => {
    if (remoteBox.value !== undefined) {
        openInSandbox(remoteBox.value, agentId.value);
    }
};

// The page's own wait, before either panel below has anything to work with: locally, the roster and the archive
// answering for this id (`settling`); remotely, the box named by `?sandbox=` answering at all. Both used to leave the
// screen empty or, across sandboxes, print "hasn't answered yet" about a wait usually over in a blink.
const looking = computed(() => (remote.value ? !heardFrom.value && !remoteSilent.value && fleetAgent.value === undefined : settling.value));
// The same wait as the page's body reads it (<Await>): walking from one review to the next is a fresh wait each time.
const lookup = useLoaded(() => ({ data: looking.value ? undefined : agentId.value, error: undefined, fetching: looking.value, wanted: true }));
// The header's half of it: with no roster entry there is no status, so its place is held as a bar from the first frame
// rather than left as a gap (or the word "Agent") that fills in later and shifts everything beside it.
const headerOutline = computed(() => looking.value && fleetAgent.value === undefined);
// The title's, one step narrower: an open conversation can name the agent before the roster answers, and a name in
// hand beats a bar every time.
const unnamed = computed(() => headerOutline.value && named.value === undefined);

// The session's name, an anchored popover on desktop and a thumb-reachable sheet on a phone (ResponsiveOverlay).
const identityAnchor = ref<HTMLElement | null>(null);
const identityOpen = ref(false);

// The session's actions: the one agent menu, which opens itself from the press (AgentSessionMenu.open).
const sessionMenu = useTemplateRef<InstanceType<typeof AgentSessionMenu>>(`sessionMenu`);

// The marks people left on this session, in the row that names it rather than in a band of their own: a 👍 is worth a
// chip, never a third full-width strip above someone's code. AgentReactions in `dense` dress draws the marks and
// nothing else, and hands the press that adds one to whoever hosts it (`open`), which is this button.
const reactionChips = ref<InstanceType<typeof AgentReactions> | null>(null);
const reactTrigger = ref<HTMLButtonElement | null>(null);
const openReactions = (): void => {
    if (reactTrigger.value !== null) {
        reactionChips.value?.open(reactTrigger.value);
    }
};

// Destructive and unrecoverable (branch and worktree go); same confirm modal as other irreversible git actions.
const pendingDiscard = ref(false);
const confirmDiscard = async (): Promise<void> => {
    pendingDiscard.value = false;
    await changes.discard();
};
// Somebody else's conversation has a confirm of its own inside the press (foreignPress), which says all this one would.
const askDiscard = (): void => {
    if (asksFirst(agentId.value, remoteBox.value)) {
        void changes.discard();
        return;
    }
    pendingDiscard.value = true;
};
// Hand-over: a member from the presence roster, or an address typed for somebody not connected. The daemon decides
// whether the caller may and whether the address is a member's; a refusal is shown in its own words. The press is
// the card's, in the ledger: a dialog closed or a page left mid-press finds it still held, and its refusal kept.
const pendingHandOver = ref(false);
const handOverTo = ref(``);
const handOver = useOperation(() => `${agentWork(agentId.value, remoteBox.value)}/hand-over`);
const handOverBusy = handOver.busy;
const handOverError = computed(() => handOver.failure.value?.detail ?? handOver.failure.value?.title);
const openHandOver = (): void => {
    handOverTo.value = ``;
    handOver.dismiss();
    pendingHandOver.value = true;
};
const confirmHandOver = async (): Promise<void> => {
    const to = handOverTo.value.trim().toLowerCase();
    if (to === `` || handOverBusy.value) {
        return;
    }
    const id = agentId.value;
    const box = remoteBox.value;
    const outcome = await handOver.run({
        what: t(`agents.agentDetail.handingOver`, { name: title.value, to }),
        failed: t(`agents.agentDetail.handOverFailed`),
        // The card's owner moves on the board; nothing else to say.
        quiet: true,
        task: async () => {
            await assignAgent(id, to, box);
        },
    });
    if (outcome?.state === `done` && id === agentId.value) {
        pendingHandOver.value = false;
    }
};
</script>

<template>
    <div class="flex h-full min-h-0 flex-col">
        <!-- A @container: the header thins against its own width (the workspace pane's), not the window's. On a phone it is
             the screen's whole chrome, sized for a thumb: 56px tall, every press in it a 40-44px target you can see. -->
        <div v-show="!diffOpen" class="view-header @container flex items-center" :class="mobile ? `h-14 gap-1 pl-1 pr-2` : `gap-2.5 px-3.5 py-1`">
            <!-- The board is a place, so the way back is a link: hoverable, copyable, openable in its own tab. The Android
                 app draws its own way back, in its toolbar. -->
            <RouterLink
                v-if="!underAppBar"
                :to="here(page.agents())"
                :class="ui.iconButton({ size: mobile ? `xl` : `md`, round: mobile })"
                :aria-label="t(`agents.agentDetail.backToAgents`)"
            >
                <Icon name="arrow-left" :class="mobile ? `text-lg` : `text-sm`" />
            </RouterLink>
            <input
                v-if="edit.editing"
                v-model="edit.draft"
                type="text"
                maxlength="80"
                :aria-label="t(`agents.words.agentTitle`)"
                class="ui-field-box ui-field-inline min-w-0 flex-1 px-1 text-xs font-medium"
                @keydown.enter.prevent="edit.commit()"
                @keydown.esc.prevent="edit.cancel()"
                @blur="edit.blurCommit()"
                @vue:mounted="edit.focusInput"
            />
            <template v-else>
                <!-- Nobody has named this agent yet: a bar in the title's own place, and no rename over a missing name. -->
                <!-- One bar, not a remembered title: the last agent's name says nothing about how long this one's is. -->
                <span v-if="unnamed" class="flex min-w-0 flex-1 items-center" :class="{ 'px-1.5': mobile }" aria-hidden="true">
                    <span class="skeleton block h-3 w-40 max-w-full"></span>
                </span>
                <!-- On a phone the title is the switcher's handle: the chats sheet opens from it, chevron and all. In the app the
                     chats are the app's own to switch between. -->
                <button
                    v-else-if="mobile && !underAppBar"
                    type="button"
                    :class="ui.menuRow({ size: `lg` }, `flex-1`)"
                    :aria-expanded="switcherOpen"
                    @click="switcherOpen = true"
                >
                    <span class="min-w-0 truncate text-sm font-semibold text-content">
                        <SessionTitle :title="title" :words="homeTitle">{{ title }}</SessionTitle>
                    </span>
                    <span class="sr-only">{{ t(`agents.agentDetail.switchChat`) }}</span>
                    <Icon name="chevron-down" class="shrink-0 text-xs text-subtle" aria-hidden="true" />
                </button>
                <span
                    v-else
                    class="min-w-0 flex-1 truncate text-content"
                    :class="mobile ? `px-1.5 text-sm font-semibold` : `text-xs font-medium`"
                    ><SessionTitle :title="title" :words="homeTitle">{{ title }}</SessionTitle></span
                >
            </template>
            <!-- Which sandbox this agent is in, not decoration: every number below (diff, file count, what Land applies) is about a workspace on another machine. -->
            <!-- A fact, so neutral, at the status words' size beside it; a sandbox's name is spelled as it was given. -->
            <StatusBadge
                v-if="remoteName !== undefined"
                v-tooltip.bottom="{ title: t(`agents.words.otherSandbox`), rows: [{ label: t(`agents.words.sandbox`), value: remoteName }] }"
                variant="neutral"
                icon="server"
                size="xs"
                :label="remoteName"
                verbatim
                class="max-w-[11rem] shrink-0 truncate"
            />
            <!-- Session name, pasteable: replaces a truncated, unclickable chip that forced retyping the id by eye. -->
            <span
                v-if="fleetAgent?.branch !== undefined"
                ref="identityAnchor"
                class="hidden max-w-[16rem] shrink-0 items-center @2xl:inline-flex"
            >
                <SessionChip :branch="fleetAgent.branch" :from="fleetAgent.branches" reveal @reveal="identityOpen = !identityOpen" />
            </span>
            <!-- Status compresses to its glyph in a narrow header; words return once the header itself has room. -->
            <span
                v-if="statusShown && status !== undefined"
                v-tooltip.top="status.label"
                class="inline-flex shrink-0 items-baseline gap-1 text-2xs"
                :class="status.class"
                :aria-label="status.label"
            >
                <Icon :name="status.icon" :spin="status.spin" :class="mobile ? `text-sm` : `text-2xs`" />
                <span :class="mobile ? `hidden @md:inline` : ``">{{ status.label }}</span>
            </span>
            <!-- Its place, held: the status arrives with the roster entry, and a header that grows one on arrival jumps. -->
            <span v-else-if="headerOutline" class="skeleton block h-2.5 w-14 shrink-0" aria-hidden="true"></span>
            <!-- What people have made of this session, beside the name of it. The size comes from this wrapper, not a
                 class on the component: its template is a fragment, so anything passed to it is dropped. -->
            <!-- On a phone they lead the session menu instead (AgentSessionMenu): the header's width is the title's there. -->
            <template v-if="fleetAgent !== undefined && !(mobile && sessionMenuShown)">
                <span class="inline-flex shrink-0 items-center text-2xs">
                    <AgentReactions ref="reactionChips" :agent-id="fleetAgent.id" :reactions="fleetAgent.reactions" :sandbox-id="remoteBox" dense />
                </span>
                <!-- A face, as the board card's own press is (CardHoverBar): a bare + at the end of this row read as "new chat" on
                     a phone, where nothing hovers to name it. Thumb-sized there, as the session menu beside it is. -->
                <button
                    ref="reactTrigger"
                    type="button"
                    :class="ui.iconButton({ size: mobile ? `xl` : `sm`, round: mobile })"
                    :aria-label="t(`agents.agentReactions.addReaction`)"
                    v-tooltip.bottom="t(`agents.agentReactions.addReaction`)"
                    @click="openReactions"
                >
                    <Icon name="face-smile" :class="mobile ? `text-base` : `text-xs`" />
                </button>
            </template>
            <template v-if="reviewable">
                <!-- A phone's Chat | Changes, folded into this row: its thumb rides the pages as a finger turns them. -->
                <ChatChangesSwitch v-if="paged" ref="pageSwitch" v-model="view" :pending="changes.pending.value.length" :id-prefix="PAGE_IDS" />
                <Icon v-if="changes.actionBusy.value" name="spinner" class="shrink-0 text-xs text-muted" spin />
                <ReviewFocusButton v-if="!mobile" />
                <!-- The page's one primary action: appearing only when something is pending is itself the "not landed" signal, replacing the toolbar's old pill. A phone draws it under the review instead (below). -->
                <AgentLandPress v-if="landOffered" v-bind="landPress" />
                <button
                    v-if="sessionMenuShown"
                    type="button"
                    :class="ui.iconButton({ size: mobile ? `xl` : `md`, round: mobile })"
                    aria-haspopup="menu"
                    @click="sessionMenu?.open($event)"
                    v-tooltip.bottom="t(`agents.agentDetail.sessionActions`)"
                    :aria-label="t(`agents.agentDetail.sessionActions`)"
                >
                    <Icon name="bars" :class="mobile ? `text-base` : `text-xs`" />
                </button>
            </template>
            <!-- The one press that costs a window switch, and says so: everything else here reads or settles work in place. -->
            <Button
                v-if="remoteName !== undefined"
                size="small"
                tier="boring"
                class="shrink-0 whitespace-nowrap"
                @click="crossToAgent"
                v-tooltip.bottom="t(`agents.agentDetail.switchesWindow`)"
            >
                <Icon name="arrow-right" />{{ t(`agents.words.openIn`) }} {{ remoteName }}
            </Button>
        </div>
        <AgentLandFailure
            v-if="fleetAgent !== undefined && !diffOpen"
            :agent="fleetAgent"
            :can-ship="canShip"
            :can-chat="localOnly && !inApp"
            :busy="changes.actionBusy.value"
            @retry="changes.land('check')"
            @chat="open(fleetAgent); showChat(); view = 'chat'"
        />
        <p v-if="edit.error !== undefined" class="border-b border-line px-3 py-1 text-2xs text-danger">{{ edit.error }}</p>
        <!-- Here rather than inside the review: the presses that raise it are this header's and the session menu's, and
             the review is not on screen for either a phone reading the chat or a land pressed from the menu over it. -->
        <Notice v-if="changes.actionError.value" :of="changes.actionError.value" class="mx-2 mt-2 shrink-0" />
        <Notice
            v-else-if="landAsk.failure.value"
            :of="landAsk.failure.value"
            :dismiss-label="t(`ui.action.dismiss`)"
            class="mx-2 mt-2 shrink-0"
            @dismiss="landAsk.dismiss()"
        />
        <!-- A phone's chat and changes, as pages a finger turns. Local-only: a remote conversation lives elsewhere, so a
             phone gets the full review below instead. -->
        <SwipePages
            v-if="mobile && localOnly"
            v-model="view"
            :pages="pageIds"
            :follower="pageSwitch?.thumb"
            :id-prefix="PAGE_IDS"
            @wake="drawReview"
        >
            <!-- `:tabs="false"`: this screen's header names the conversation, as does the panel's own mobile header. -->
            <template #chat>
                <ChatPanel v-if="chatMounted && !inApp" :tabs="false" class="min-h-0 flex-1" />
                <!-- In the app this page is only the agent's Changes; one with nothing to review says so where they would be. -->
                <p v-else-if="inApp && !reviewable && !looking" class="px-3.5 py-3 text-xs text-muted">
                    {{ t(`agents.agentDetail.noBranchToReview`) }}
                </p>
            </template>
            <template #changes>
                <!-- `chat` is the review asking to swap for the conversation, raised when it hands a land conflict back to the agent. -->
                <AgentReviewPanel
                    v-if="reviewDrawn"
                    :agent-id="agentId"
                    :at="remoteBox"
                    :changes="changes"
                    :streaming="streaming"
                    :writing="writing"
                    v-model:reading="reading"
                    class="min-h-0 flex-1"
                    @chat="view = 'chat'"
                />
                <!-- The review ends in its one press, full width at the thumb, and leaves with its page. -->
                <div v-if="landPending && !diffOpen" class="shrink-0 border-t border-line bg-card px-4 py-3">
                    <AgentLandPress block v-bind="landPress" />
                </div>
            </template>
        </SwipePages>
        <!-- Still asking about this id: the review's frame and one line saying so, never another agent's review replayed. -->
        <Await v-else :of="lookup" :imprint="`agents.detail:${remoteBox ?? ``}:${agentId}`" :label="t(`agents.agentDetail.openingAgentsReview`)">
            <template #fallback><AgentReviewOutline :label="t(`agents.agentDetail.openingAgentsReview`)" /></template>
            <!-- A remote agent with no review has three distinct reasons, told apart rather than collapsed into one guess. -->
            <p v-if="remote && !reviewable" class="px-3.5 py-3 text-xs text-muted">{{ remoteUnavailable }}</p>
            <!-- The review alone: a desktop's (its chat is the docked panel) and any remote agent's. -->
            <template v-else-if="agentId !== '' && reviewable">
                <AgentReviewPanel
                    :agent-id="agentId"
                    :at="remoteBox"
                    :changes="changes"
                    :streaming="streaming"
                    :writing="writing"
                    v-model:reading="reading"
                    class="min-h-0 flex-1"
                    @chat="view = 'chat'"
                />
                <!-- A phone's review ends in its press, as the paged one above does; a desktop's is the header's (landOffered). -->
                <div v-if="mobile && landPending && !diffOpen" class="shrink-0 border-t border-line bg-card px-4 py-3">
                    <AgentLandPress block v-bind="landPress" />
                </div>
            </template>
        </Await>

        <!-- The phone's switcher, from the title above; desktop switches chats on the docked panel's own strip. -->
        <ChatSwitcherSheet v-if="mobile" v-model="switcherOpen" @select="switchTo" @close="closeTabs" @open="openPast" @new="startAgent()" />

        <!-- Session menu: the one agent menu, the kit's ContextMenu on a desktop or a thumb sheet on a phone (AgentSessionMenu). -->
        <AgentSessionMenu
            v-if="sessionMenuShown"
            ref="sessionMenu"
            :agent-id="agentId"
            :changes="changes"
            :streaming="streaming"
            :phone="mobile"
            :retry-land="fixPress !== undefined"
            :renameable="localOnly && !unnamed"
            @rename="edit.begin()"
            @discard="askDiscard"
            @force-land="pendingForceLand = true"
            @hand-over="openHandOver"
        />

        <!-- Session identity, in the same two dresses (anchored popover / sheet) as the menu above. -->
        <ResponsiveOverlay
            v-model="identityOpen"
            :anchor="identityAnchor ?? undefined"
            :header="t(`agents.words.sessionName`)"
            side="bottom"
            cross="start"
            panel-class="w-96"
        >
            <SessionIdentity v-if="fleetAgent?.branch !== undefined" :agent-id="agentId" :branch="fleetAgent.branch" />
        </ResponsiveOverlay>

        <!-- Mid-write land warns about the recoverable overwrite risk. -->
        <ConfirmDialog
            :open="pendingForceLand"
            :header="words.landWhileWorking"
            :description="words.landWhileWorkingBody"
            :confirm-label="words.landAnyway"
            :confirm-disabled="changes.actionBusy.value"
            :destructive="false"
            tone="warning"
            @cancel="pendingForceLand = false"
            @confirm="confirmForceLand"
        >
            <p class="text-xs text-muted">{{ t(`agents.agentDetail.nothingFinalArrivesUncommitted`) }}</p>
        </ConfirmDialog>

        <ConfirmDialog
            :open="pendingDiscard"
            :header="words.discardHeader"
            :description="
                t(
                    `agents.agentDetail.discardBody`,
                    { lead: words.discardBodyLead, count: changes.count.value, tail: words.discardBodyTail },
                    changes.count.value,
                )
            "
            :confirm-label="words.discard"
            :confirm-disabled="changes.actionBusy.value"
            @cancel="pendingDiscard = false"
            @confirm="confirmDiscard"
        >
            <p v-if="changes.count.value > changes.pending.value.length" class="text-xs text-muted">
                {{ t(`agents.agentDetail.workAlreadyLandedStays`) }}
            </p>
        </ConfirmDialog>

        <Modal
            :open="pendingHandOver"
            size="sm"
            :header="t(`agents.agentDetail.handOverHeader`)"
            :description="t(`agents.agentDetail.handOverBody`)"
            @update:open="pendingHandOver = false"
        >
            <div class="flex flex-col gap-3">
                <!-- Whoever is connected is one press; anyone else is an address. Both write the same field, so there is one confirm. -->
                <div v-if="presenceOthers.length > 0" class="flex flex-col gap-1">
                    <span class="text-2xs font-medium text-muted">{{ t(`agents.agentDetail.handOverConnected`) }}</span>
                    <button
                        v-for="member in presenceOthers"
                        :key="member.email"
                        type="button"
                        class="ui-row-select flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs"
                        :class="{ 'ui-row-select-on': handOverTo === member.email }"
                        :aria-pressed="handOverTo === member.email"
                        @click="handOverTo = member.email"
                    >
                        <Avatar :size="18" :name="member.name ?? member.email" :src="member.picture" :hue="identityHue(member.email)" />
                        <span data-select-title class="truncate text-content">{{ member.name ?? member.email }}</span>
                        <span v-if="member.name !== undefined" class="truncate text-2xs text-subtle">{{ member.email }}</span>
                    </button>
                </div>
                <form class="flex flex-col gap-1" @submit.prevent="confirmHandOver">
                    <label class="text-2xs font-medium text-muted" for="hand-over-address">{{ t(`agents.agentDetail.handOverAddress`) }}</label>
                    <input
                        id="hand-over-address"
                        v-model="handOverTo"
                        type="email"
                        autocomplete="off"
                        placeholder="teammate@example.com"
                        :class="ui.input({ size: `sm` }, 'min-w-0')"
                    />
                </form>
                <p v-if="handOverError !== undefined" class="text-xs text-danger">{{ handOverError }}</p>
            </div>
            <template #footer>
                <Button tier="quiet" :label="t(`ui.action.cancel`)" @click="pendingHandOver = false" />
                <Button
                    :label="t(`agents.agentDetail.handOverConfirm`)"
                    :disabled="handOverBusy || handOverTo.trim() === ''"
                    @click="confirmHandOver" tier="accent"
                />
            </template>
        </Modal>
    </div>
</template>
