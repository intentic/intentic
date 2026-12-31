<script setup lang="ts">
import type { QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { Button, Icon, SwipeRow, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useNow } from "@intentic/ui/async";
import { computed, ref, watch } from "vue";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { useAgents } from "../../../../models/fleet/useAgents";
import { appointmentOf } from "../../../../models/conversations/drafts/bookings";
import { laterLabel } from "../../../../models/conversations/drafts/sendLater";
import { pickUpWhen, wakesHeldUntil } from "../../../../models/conversations/endings/pickUp";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import ChatDockList from "../../dock/ChatDockList.vue";
import ChatImageThumb from "../../transcript/attachments/ChatImageThumb.vue";
import ChatQueueDoor from "./ChatQueueDoor.vue";
import ChatQueueRow from "./ChatQueueRow.vue";
import { editable, filesOf, fromOf, picturesOf, swipeOf, wordsOf } from "./queuedWords";

// What waits for this conversation's next turn and will go by itself: the daemon's queue, the same in every window, as a line
// of the dock: the first of them, when it goes, and its one door (ChatQueueDoor). A HELD queue is not drawn here: nothing goes
// by itself then, so its messages stand at the transcript's foot as the prompts that did not go out (ChatHeldMessages). Nor is
// a message booked for later, which stands there too, with the time it goes.
//
// Until 2026-12-31 every message was a dashed card of its own, one over the other, with the promise loose under the last.

const t = useT();
const { waiting, bookedGroups, queuePaused, streaming, awaitingDecision, pickUp, unqueue, resumeQueue } = usePaneView();
const { agentById } = useAgents();
const takesBack = computed(() => supportsRoute(`agent.queueRemove`));
const letsGo = computed(() => supportsRoute(`agent.queueResume`));

// The sandbox's own words stranded behind a spent allowance go with the held turn when it reopens (wakesHeldUntil), and
// not before: the agent is free, yet nothing can take them, so "as soon as the agent is free" and a Send now (which the
// daemon would answer by letting nothing go) were both untrue. The strip above says the limit and offers its Continue.
// Armed only while the held turn would take what waits (every fact but the instant: hence -Infinity for now).
const now = useNow(() => wakesHeldUntil(pickUp.value, waiting.value, Number.NEGATIVE_INFINITY) !== undefined);
const appointment = computed(() => appointmentOf(pickUp.value, bookedGroups.value, waiting.value)?.booking);
const heldUntil = computed(() => wakesHeldUntil(pickUp.value, waiting.value, now.value, appointment.value));
const titleOf = (id: string): string | undefined => {
    const agent = agentById(id);
    return agent === undefined ? undefined : agentDisplayTitle(agent);
};

// What happens to what waits: a parked turn takes it once answered, a running one ends first.
const hint = computed(() => {
    if (appointment.value !== undefined) {
        return t(`chat.chatQueue.goesWithTimedTurn`, { when: laterLabel(appointment.value, now.value, titleOf) });
    }
    if (heldUntil.value?.kind === `at`) {
        return t(`chat.chatQueue.goesWithHeldTurn`, { when: pickUpWhen(heldUntil.value.at, now.value) });
    }
    if (!streaming.value) {
        return t(`chat.chatQueue.goesWhenFree`);
    }
    return awaitingDecision.value ? t(`chat.chatQueue.goesAfterAnswer`) : t(`chat.chatQueue.goesAfterTurn`);
});

// The line is the message that is first in line; the rest are behind its count, since they all go together.
const next = computed(() => (queuePaused.value === undefined ? waiting.value[0] : undefined));
const files = computed(() => (next.value === undefined || next.value.text === `` ? [] : filesOf(next.value)));
const listed = ref(false);
const { coarse } = useDevice();

// The line is drawn anew for the message that comes up as the one before it is swiped away, or the swiped row would slide
// back in with the next one's words. Not with the list open over it, which would close and open again.
const drawing = ref(0);
watch(
    () => next.value?.id,
    () => {
        if (!listed.value) {
            drawing.value += 1;
        }
    },
    { flush: `sync` },
);

// A person's words go to the box, so the list is put away with them; removing the sandbox's leaves it open for the next.
const take = (message: QueuedMessage, close: () => void): void => {
    if (editable(message)) {
        close();
    }
    void unqueue(message);
};
</script>

<template>
    <!-- Not words a stop or a refusal holds: nothing goes by itself then, and they stand at the transcript's foot (ChatHeldMessages). -->
    <SwipeRow v-if="next !== undefined" :key="drawing" v-bind="coarse && takesBack ? { action: swipeOf(next) } : {}" class="rounded-xl" @commit="unqueue(next)">
        <ChatDockLine
            seat="queue"
            :about="waiting.map(({ id }) => id)"
            icon="clock"
            tone="quiet"
            :kind="fromOf(next)"
            :title="wordsOf(next)"
            :label="t(`chat.chatQueue.waiting`)"
            :count="waiting.length"
            data-chat-queue
        >
            <template #detail>
                <p class="flex min-w-0 items-baseline gap-x-2">
                    <span class="shrink-0 @max-md:shrink">{{ hint }}</span>
                    <span v-if="files.length > 0" class="min-w-0 truncate text-subtle"><Icon name="file" /> {{ files.join(`, `) }}</span>
                </p>
            </template>
            <!-- Taking a message back, and letting the queue go now, are doors only a daemon's queue has: where the one
                 answering keeps what waits and offers neither (a folder window's agents), the line says what waits and no more. -->
            <template #tail>
                <span v-if="picturesOf(next).length > 0" class="mr-1 flex gap-1">
                    <ChatImageThumb v-for="picture in picturesOf(next).slice(0, 3)" :key="picture.path" :src="picture.previewUrl" :alt="picture.name" size="h-6 w-6" />
                </span>
                <ChatDockList v-if="waiting.length > 1" v-slot="{ close }" v-model="listed" :count="`+${waiting.length - 1}`" :header="t(`chat.chatQueue.waiting`)">
                    <p class="px-(--chat-card-inset) pb-1 text-muted">{{ hint }}</p>
                    <div class="max-h-[50dvh] overflow-y-auto overscroll-contain pb-2">
                        <ChatQueueRow v-for="message in waiting" :key="message.id" :message="message" :takes-back="takesBack" @take="take(message, close)" />
                    </div>
                </ChatDockList>
                <ChatQueueDoor v-if="takesBack" :message="next" @click="unqueue(next)" />
            </template>
            <!-- Nothing runs here, yet it waits: a recovery the sandbox runs first, or a turn in another window. Not words a
                 spent allowance holds: the press would let nothing go, and the strip's Continue is the way to try sooner. -->
            <template v-if="!streaming && heldUntil === undefined && letsGo" #actions>
                <Button size="small" thumb tier="quiet" @click="resumeQueue()">{{ t(`chat.chatQueue.sendNow`) }}</Button>
            </template>
        </ChatDockLine>
    </SwipeRow>
</template>
