<script setup lang="ts">
import { Button, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { useAgents } from "../../../../models/fleet/useAgents";
import { showById } from "../../../../models/fleet/useAgents-actions";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import ComposerSendLater from "../../composer/later/ComposerSendLater.vue";
import { type BookedGroup, waitOver } from "../../../../models/conversations/drafts/bookings";
import type { SendLater } from "../../../../models/conversations/drafts/sendLater";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useLimitResend } from "../../panel/pane/scheduledSend";
import { useReopenPress, useSoonerPress } from "./heldPresses";
import ChatHeldBubble from "./ChatHeldBubble.vue";
import ChatHeldRouting from "./ChatHeldRouting.vue";
import ChatHeldStatus from "./ChatHeldStatus.vue";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { QueuedReopen } from "@intentic/sandbox-contract/schemas/agent";
import { accountsOf } from "../../../../models/conversations/accounts/useChat-accounts";

/* Messages booked for later that go together, drawn where the reader looks for what they sent: their own prompts, over one line with the time they go (or the agent they wait for), Change, which re-times them in the panel that booked them, and the press that sends them ahead of it. Both act on these messages alone: every other booking keeps its own time. Send now went from here on 2026-12-27, unused, and came back four days later: with it gone the one way to send early was Edit, then the caret's menu. */

const props = defineProps<{
    group: BookedGroup;
    // The quick bar's composer: each message on one line (ChatHeldBubble), the line spread across its card.
    compact?: boolean;
}>();

const t = useT();
const { conversation, resumeQueue, unqueue, accounts, servingAccount } = usePaneView();
const { agentById } = useAgents();
const availability = useReopenPress(() => true, useLimitResend(() => conversation.value).arm);
const { label: soonerLabel, hint: soonerHint } = useSoonerPress(availability);

const until = computed(() => (props.group.booking.kind === `at` ? props.group.booking.at : undefined));
const after = computed(() => (props.group.booking.kind === `after` ? props.group.booking.conversationId : undefined));

// The agent these wait on, by its card's name, and the way to it; undefined title for one no card names.
const awaited = computed(() => {
    const id = after.value;
    if (id === undefined) {
        return undefined;
    }
    const agent = agentById(id);
    // A review booked on that agent's work waits for its turn to end, not for its land, and says so.
    const turn = props.group.booking.kind === `after` && props.group.booking.turn === true;
    return { title: agent === undefined ? undefined : agentDisplayTitle(agent), turn, open: (): void => showById(id) };
});

// The allowance this booking waits out, when it waits one out: what the sandbox recorded with it (`reopenOf`). Never
// read back off the instant, which once took a time somebody chose near a reopen for an allowance's wait; a sandbox too
// old to record the reason says nothing here.
const waitedOut = computed((): QueuedReopen | undefined =>
    until.value === undefined ? undefined : props.group.messages.find((message) => message.reopenOf !== undefined)?.reopenOf,
);

// A booking that waits out an allowance nobody needs any more: the account the next turn runs on has room now, because
// the reader switched (or the sandbox moved the chat) to one that has, or the one it waited for reopened early. Said
// under the line with the names, since nothing else on screen ties "sends Wed 00:10" to the account that was spent:
// left alone the message waited out a day for nothing. The press that sends it now is then the solid one.
const outgrown = computed((): string | undefined => {
    const waited = waitedOut.value;
    const { provider, servingState } = conversation.value.selection;
    const serving = servingAccount.value;
    if (waited === undefined || !waitOver(waited, { provider: provider.value, account: serving, state: servingState.value })) {
        return undefined;
    }
    const label = providerLabel(waited.agent);
    const waitedName = waited.account === undefined ? label : (accountsOf(waited.agent).find((account) => account.id === waited.account)?.label ?? waited.account);
    if (waited.agent === provider.value && (waited.account === undefined || waited.account === serving)) {
        return t(`chat.chatHeld.bookedForSpentReopened`, { waited: waitedName });
    }
    return serving === undefined
        ? t(`chat.chatHeld.bookedForSpentRoomNow`, { waited: waitedName })
        : t(`chat.chatHeld.bookedForSpentRoomOn`, { waited: waitedName, serving: accounts.value.find((account) => account.id === serving)?.label ?? serving });
});

// Re-timing these: the panel that booked them, opened over its own press. Offered by a sandbox that can re-time.
const changeAnchor = ref<HTMLElement>();
const changing = ref(false);
const retimable = computed(() => supportsRoute(`agent.queueSchedule`));
const retime = (later: SendLater): void => {
    changing.value = false;
    availability.bookPicked(later, props.group.ids);
};
// A continuation has no bubble to take back from, so its line carries the press (the words' bubbles carry their own).
const takeBack = (): void => {
    const [message] = props.group.messages;
    if (message !== undefined) {
        void unqueue(message);
    }
};
const laterPanel = ref<InstanceType<typeof ComposerSendLater>>();
</script>

<template>
    <!-- A continuation is a Continue booked for later, not words: no bubble, only its line, which says it continues then. -->
    <template v-if="!group.continues">
        <ChatHeldBubble v-for="message in group.messages" :key="message.id" :message="message" :compact="compact" :take-back="() => unqueue(message)" />
    </template>
    <ChatHeldStatus reason="scheduled" :until="until" :after="awaited" :spread="compact" :continues="group.continues">
        <!-- A quiet press's words, not its unseen padding, keep to the line's gap, and the last one's to the prompt's edge. -->
        <span v-if="retimable" ref="changeAnchor" class="-ml-2 inline-flex pointer-coarse:-ml-4">
            <Button size="small" thumb tier="quiet" :aria-expanded="changing" @click="changing = !changing">{{
                t(`chat.chatHeld.change`)
            }}</Button>
        </span>
        <Button v-if="group.continues" size="small" thumb tier="quiet" @click="takeBack()">{{ t(`chat.chatHeld.takeBack`) }}</Button>
        <!-- Quiet beside a wait that still stands, the reader's own; solid once nothing is waited for any more. -->
        <Button
            :class="{ '-mr-2.5 -ml-2 pointer-coarse:-mr-5 pointer-coarse:ml-0': outgrown === undefined }"
            size="small"
            thumb
            :tier="outgrown === undefined ? `quiet` : `accent`"
            v-tooltip.top="soonerHint"
            @click="resumeQueue(group.ids)"
            >{{ group.continues ? t(`chat.chatHeld.continueNow`) : soonerLabel }}</Button
        >
    </ChatHeldStatus>
    <p v-if="availability.blockedLine.value" class="text-2xs text-muted" role="status">{{ availability.blockedLine.value }}</p>
    <p v-if="outgrown" class="text-2xs text-subtle" :class="compact ? `` : `text-right`" role="note">{{ outgrown }}</p>
    <ChatHeldRouting :messages="group.messages" :compact="compact" />
    <ResponsiveOverlay v-model="changing" @update:model-value="!$event && laterPanel?.keepSheetPick()" :anchor="changeAnchor" cross="end" :header="t(`chat.sendLater.reschedule`)" panel-class="w-80 p-1">
        <ComposerSendLater ref="laterPanel"
            :conversation="conversation"
            :picked="group.booking"
            @pick="retime($event)"
        />
    </ResponsiveOverlay>
</template>
