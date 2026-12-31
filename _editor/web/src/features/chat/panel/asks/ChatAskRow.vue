<!-- An ask as one line of the dock: a plan's answers, a short question's options, the way to a page, an ask still on its way, or a card folded to its head. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { dockedBody, type PendingAsk } from "../../../../models/conversations/panel/pendingAsks";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { retryHydrate } from "../../../../models/conversations/run/useChat-sessions";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import { useBoxBeside } from "../dock/dockAnswer";
import { useAskDock } from "./askDock";
import NeedsYouList from "../needsYou/NeedsYouList.vue";
import { lineOptions } from "./askOptions";
import { askKind, askLabel } from "./askWords";

const t = useT();

const props = defineProps<{ ask: PendingAsk; canDrive: boolean }>();
// The plan's two answers, done by the composer (composerSend), whose box holds the notes either one may carry.
const emit = defineEmits<{ approve: []; keepPlanning: [] }>();

const dock = useAskDock();
const { conversation, staged } = usePaneView();
const { hint: withBox, stuck } = useBoxBeside();

const plan = computed(() => props.ask.source === `card` && props.ask.field === `plan`);
const page = computed(() => props.ask.source === `card` && props.ask.field === `pageAsk`);
// A card the dock carries whole, folded to this line: its title and its press open it again.
const folded = computed(() => dockedBody(props.ask));
const title = computed(() => askLabel(props.ask, t));
// The title goes where the ask is read: a folded card opens here, a plan in the chat it was made in. A page's one press
// already goes there, and an ask not drawn yet is nowhere to go.
const opens = computed(() => {
    if (folded.value) {
        return dock?.canDrive.value ? t(`ui.action.answer`) : t(`chat.askDock.show`);
    }
    return plan.value ? t(`chat.askDock.showInChat`) : undefined;
});
const open = (): void => {
    if (folded.value) {
        dock?.toggle();
        return;
    }
    void dock?.showInChat(props.ask.key);
};

// A question whose options are only their names is answered right here (askOptions.ts); its title still opens the card,
// where it can be dismissed or answered with a file.
const options = computed(() => (props.canDrive ? lineOptions(props.ask) : undefined));
const kind = computed(() => askKind(props.ask, t));
const choose = (label: string): void => {
    const asked = options.value;
    if (asked !== undefined && requestId.value !== undefined) {
        void dock?.reply(requestId.value, { kind: `question`, answers: { [asked.question]: [label] } });
    }
};

const requestId = computed(() => (props.ask.source === `card` ? props.ask.requestId : undefined));
const replying = computed(() => requestId.value !== undefined && conversation.value.requests.isReplying(requestId.value));

// The card this window has not drawn yet: asked for again on the press (a transcript stuck loading did for minutes).
const fetching = ref(false);
const fetchIt = (): void => {
    const chat = conversation.value;
    chat.registered.value = true;
    fetching.value = true;
    retryHydrate(chat);
};
</script>

<template>
    <ChatDockLine
        v-if="dock"
        v-bind="dock.seat.value"
        :icon="ask.source === `undrawn` && fetching ? `spinner` : ask.icon"
        :spin="ask.source === `undrawn` && fetching"
        tone="ask"
        :kind="kind"
        :title="title"
        :prose="options !== undefined"
        :opens="opens"
        :data-ask-line="ask.key"
        @open="open"
    >
        <!-- A reader who may not answer is told who will, as a card says it in its answers' place (ChatCard). -->
        <template v-if="plan && !canDrive" #detail>
            <span class="flex items-center gap-1.5" data-card-withheld><Icon name="lock" aria-hidden="true" class="shrink-0" />{{ t(`chat.cardReplies.waitsOnDriver`) }}</span>
        </template>
        <template v-else-if="ask.source === `undrawn`" #detail>{{ t(`chat.askDock.fetching`) }}</template>
        <template v-if="!plan || canDrive" #actions>
            <template v-if="plan">
                <Button tier="boring" size="small" thumb :disabled="replying" @click="emit(`keepPlanning`)">{{ t(`chat.askDock.keepPlanning`) }}</Button>
                <Button tier="accent" size="small" thumb :disabled="replying" @click="emit(`approve`)">
                    <Icon name="check" />{{ staged ? t(`chat.askDock.approveWithNotes`) : t(`ui.action.approve`) }}
                </Button>
            </template>
            <!-- None of them bright: the agent put them side by side, and which is right is the reader's to say. -->
            <template v-else-if="options">
                <Button v-for="label in options.labels" :key="label" tier="boring" size="small" thumb :disabled="replying || stuck" v-tooltip.top="withBox" @click="choose(label)">{{ label }}</Button>
            </template>
            <Button v-else-if="page" tier="accent" size="small" thumb @click="dock?.showInChat(ask.key)">
                <Icon name="arrow-up" />{{ t(`chat.askDock.openPage`) }}
            </Button>
            <Button v-else-if="ask.source === `undrawn`" tier="quiet" size="small" thumb :disabled="fetching" @click="fetchIt">{{ t(`chat.askDock.showIt`) }}</Button>
            <Button v-else tier="accent" size="small" thumb @click="open">{{ opens }}</Button>
        </template>
        <template #tail><NeedsYouList /></template>
    </ChatDockLine>
</template>
