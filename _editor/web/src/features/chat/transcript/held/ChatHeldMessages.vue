<script setup lang="ts">
import { Button, Icon, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import TurnBreakQuestion from "../../panel/TurnBreakQuestion.vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import MemoryRaise from "../notices/MemoryRaise.vue";
import ChatHeldBooking from "./ChatHeldBooking.vue";
import ChatHeldBubble from "./ChatHeldBubble.vue";
import ChatHeldRouting from "./ChatHeldRouting.vue";
import ChatHeldStatus from "./ChatHeldStatus.vue";
import { HELD_PRESS_ATTR } from "../../panel/pane/heldLineSeen";
import { useHeldQueue } from "./heldQueue";
import { useReopenPress } from "./heldPresses";
import { useLimitResend } from "../../panel/pane/scheduledSend";
import { sendAnywayTip } from "../../../../models/agent-status/memoryTip";
import { track } from "../../../../app/analytics";
import { useAccessWall } from "../../../../models/conversations/endings/accessWall";
import { RouterLink } from "vue-router";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import type { SendLater } from "../../../../models/conversations/drafts/sendLater";
import ComposerSendLater from "../../composer/later/ComposerSendLater.vue";

/* What the conversation's queue holds, drawn where the reader looks for a message they just sent: at the foot of the transcript, as their own prompts. What a Stop or a refusal held is marked not sent, over the one line that says why and the one press that sends it; a low-memory hold also asks, on that same line, what happens next, as a spent allowance does. Each group of messages booked for later stands under its own line with the time it goes and its own Change (ChatHeldBooking). */

const props = defineProps<{
    // The quick bar's composer, with no transcript above it: each message on one line (ChatHeldBubble).
    compact?: boolean;
    // The held turn's own time is on the card over the box, which re-times it (heldTurnTime.ts), so it has no line here.
    appointed?: boolean;
}>();

const t = useT();
const { conversation, waiting, streaming, resumeQueue, bookedGroups, lastFailure, wayOut } = usePaneView();
const { held, notice, reason, detail } = useHeldQueue();
const groups = computed(() => (props.appointed ? bookedGroups.value.filter((group) => !group.continues) : bookedGroups.value));

// Once per refused turn this pane sees happen: fires when `held` turns true with a refusal reason, not for a chat opened
// on one already held. The card's failure code carries the daemon's error code (agent-domain-refused, etc.); `via` tells
// it from a refusal at the door (TurnClient.turnedAway), which hands the words back instead and shares the event name.
watch(held, (isHeld) => {
    if (isHeld && reason.value === `refused`) {
        track(`turn_refused`, { via: `held`, code: lastFailure.value?.code, agent: conversation.value.selection.provider.value });
    }
});

// The one press, worded for what it overrides: a warning it goes past (memory, a short disk), a refusal it tries again, a stop it undoes. All
// three let the hold go (TurnClient.resume), and none touches a booked message: a low-memory hold warns a person once a
// spell, so the next try runs. Only the warning's press has a hover: the risk it runs.
// What the press lets go: the messages the hold kept, by id, so a booking beside them stays on its time. Sent only to a
// sandbox that books each message (TurnClient.resume); an older one lets its whole queue go, as it always did.
const heldIds = computed(() => waiting.value.map((message) => message.id));
// The account these would go on is spent until a reopen still ahead, whatever held them, memory included: sent now they
// are refused before anything runs, so the solid press books them for the reopen and the press that sends them now steps
// back to a quiet one (heldPresses.ts, the one decision every surface drawing a held message reads).
const { reopenAt, label: sendAtLabel, hint: sendAtHint, sendNowHint, bookWords, bookPicked, blockedHint, blockedLine } = useReopenPress(
    () => held.value,
    useLimitResend(() => conversation.value).arm,
);
// Or at a time of the reader's own, or after another agent lands, whatever held them and whatever the account reads: the
// same panel that books a message from the composer, booking these as they stand (TurnClient.reschedule). Before
// 2026-12-07 a held message could only go now or at the reopen.
const laterAnchor = ref<HTMLElement>();
const laterOpen = ref(false);
const retimable = computed(() => supportsRoute(`agent.queueSchedule`));
const sendLater = (later: SendLater): void => {
    laterOpen.value = false;
    bookPicked(later, heldIds.value);
};
// No account of the provider can serve these (accessWall.ts): sent again they are only refused and held once more, so
// the press steps back to a quiet one and the card above the composer carries the fix (ChatContinueStrip). The same where
// sending them again fails the same way (`wayOut`): the card over the composer lights the way out (ChatWayOutStrip).
const accessWall = useAccessWall();
// A MESSAGE ON THE FREE TRIAL, WHICH HAS ENDED (2026-12-21): a chat that ran on it, or one a sandbox not updated since
// still put on it, is refused before it runs. The words are kept, and the way on is a model of the reader's own, so that
// is the bright press and sending them again the quiet one.
const TRIAL_REFUSALS: ReadonlySet<string> = new Set([`trial-unavailable`, `trial-model-unavailable`, `trial-exhausted`]);
const trialRefused = computed(() => reason.value === `refused` && TRIAL_REFUSALS.has(lastFailure.value?.code ?? ``));
// The bubbles are the words that wait; a continuation (a Continue booked for later, let go and then held) has none.
const bubbles = computed(() => waiting.value.filter((message) => message.continues !== true));
// Each group stands in a column as wide as its widest message, so its line breaks where the messages' own edge is and
// keeps to their right edge (ChatHeldStatus). Over the quick bar's composer the card is the column.
const column = (compact: boolean): string => (compact ? `flex flex-col gap-2` : `flex max-w-[85%] flex-col items-end gap-2`);
const press = computed(() => {
    switch (reason.value) {
        case `memory`:
            return { label: t(`chat.chatHeld.sendAnyway`), hint: sendAnywayTip() };
        case `stopped`:
            return { label: t(`chat.chatQueue.sendNow`), hint: sendNowHint.value };
        default:
            // A short disk is said once per conversation, so the next try goes past it (checkout-admission.ts).
            return {
                label: lastFailure.value?.code === `sandbox-disk-low` ? t(`chat.chatHeld.sendAnyway`) : t(`agents.words.sendAgain`),
                hint: sendNowHint.value,
            };
    }
});
const laterPanel = ref<InstanceType<typeof ComposerSendLater>>();
</script>

<template>
    <!-- Over a composer (the quick bar) it is a card of its own, since whatever page it floats on shows through a bare row. -->
    <div
        v-if="held || groups.length > 0"
        class="flex flex-col gap-2"
        :class="compact ? `rounded-xl bg-card shadow-sm px-3 py-2` : `chat-line-opens items-end pt-1`"
    >
        <div v-if="held" :class="column(compact)">
            <ChatHeldBubble v-for="message in bubbles" :key="message.id" :message="message" :compact="compact" />
            <!-- Marked so the bar over the composer (ChatWaitingBar) repeats a memory hold only while this line is out of view. -->
            <ChatHeldStatus :reason="reason" :detail="detail" :trial="trialRefused" :spread="compact" v-bind="{ [HELD_PRESS_ATTR]: `` }">
                <!-- Only a hold that named its ceiling can be raised past (a stall names none), and never under a live turn, which the restart would kill. -->
                <template #cause><MemoryRaise v-if="notice?.noticeAction === `sandboxMemory` && !streaming" /></template>
                <!-- What happens next, asked as every wall asks it (a spent allowance's card, ChatContinueStrip), beside the
                     press it is the other way to: wait for that press, or send it by itself once memory has stayed free. -->
                <TurnBreakQuestion v-if="reason === `memory`" ending="memory" :conversation-id="conversation.conversationId" inline />
                <!-- Held means nothing goes by itself, even after a turn running now: the press lets it go, after that turn if one runs. -->
                <Button
                    v-if="trialRefused"
                    :as="RouterLink"
                    :to="modelsHref()"
                    size="small"
                    thumb
                    :tier="reopenAt === undefined ? `accent` : `boring`"
                    data-held-connect-model
                    >{{
                    t(`chat.words.connectAModel`)
                }}</Button>
                <span v-if="retimable" ref="laterAnchor" class="inline-flex">
                    <Button size="small" thumb tier="quiet" :aria-expanded="laterOpen" data-held-later @click="laterOpen = !laterOpen">{{
                        t(`chat.sendLater.title`)
                    }}</Button>
                </span>
                <Button
                    size="small"
                    thumb
                    :tier="reopenAt === undefined && accessWall === undefined && wayOut === undefined && !trialRefused ? `accent` : `quiet`"
                    v-tooltip.top="blockedHint ?? press.hint"
                    @click="resumeQueue(heldIds)"
                    >{{ press.label }}</Button
                >
                <Button tier="accent" v-if="reopenAt !== undefined" size="small" thumb v-tooltip.top="sendAtHint" @click="bookWords(heldIds)">
                    <Icon name="clock" class="mr-1 text-2xs" />{{ sendAtLabel }}
                </Button>
            </ChatHeldStatus>
            <p v-if="blockedLine" class="text-2xs text-muted" role="status">{{ blockedLine }}</p>
            <ChatHeldRouting :messages="bubbles" :compact="compact" />
            <ResponsiveOverlay v-model="laterOpen" @update:model-value="!$event && laterPanel?.keepSheetPick()" :anchor="laterAnchor" cross="end" :header="t(`chat.sendLater.title`)" panel-class="w-80 p-1">
                <ComposerSendLater ref="laterPanel" :conversation="conversation" @pick="sendLater($event)" />
            </ResponsiveOverlay>
        </div>
        <div v-for="group in groups" :key="group.ids.join(` `)" :class="column(compact)">
            <ChatHeldBooking :group="group" :compact="compact" />
        </div>
    </div>
</template>
