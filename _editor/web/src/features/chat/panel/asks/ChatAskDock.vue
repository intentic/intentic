<!-- What this chat waits on a person for, as the dock's line over its composer: one ask at a time, the oldest first, answered here. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, provide, useTemplateRef, watch } from "vue";
import { CARD_ANSWERS_WITHHELD, CARD_HEADER_TAIL, CARD_TITLE_PRESS } from "../../../../components/ChatCard.vue";
import { dockedBody } from "../../../../models/conversations/panel/pendingAsks";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useDriveRefusal } from "../../session/driveRefusal";
import ChatDockCard from "../../dock/ChatDockCard.vue";
import { useNeedsYou } from "../needsYou/needsYou";
import { useAskDock } from "./askDock";
import ChatAskBody from "./ChatAskBody.vue";
import ChatAskChild from "./ChatAskChild.vue";
import ChatAskControls from "./ChatAskControls.vue";
import ChatAskRow from "./ChatAskRow.vue";
import { askLabel, askSort } from "./askWords";

// One place for every ask, pinned where the transcript cannot scroll it away. It replaced a bar that named only the newest
// card and sent the reader up the transcript, then a box of its own with a header and a row of chips, then a line per ask,
// which with five of them filled a third of the pane. Now the one being answered is the line: a plan with its answers at the
// end, a short question with its options there (askOptions.ts), a longer card drawn whole in its place. The others are
// behind its count (NeedsYouList), with what the last reply asked, and answered it gives way to the one after it.

const t = useT();

// The plan's two answers, done by the composer (composerSend), whose box holds the notes either one may carry.
const emit = defineEmits<{ approve: []; keepPlanning: [] }>();

const dock = useAskDock();
const asks = computed(() => dock?.asks.value ?? []);
const up = useNeedsYou();
const canDrive = computed(() => dock?.canDrive.value === true);

// The element the presses above look in (the ask's body, the pane it sits in), and what tells a row its card is here.
const root = useTemplateRef<HTMLElement>(`root`);
watch(root, (element) => dock !== undefined && (dock.element.value = element ?? undefined), { immediate: true });
onBeforeUnmount(() => dock !== undefined && (dock.element.value = undefined));

// A reader who follows this chat without driving it reads every card, told who answers it instead of being handed
// answers the daemon would refuse (ChatCard), as the transcript does.
const { conversation } = usePaneView();
const driveRefusal = useDriveRefusal(() => conversation.value.conversationId);
provide(
    CARD_ANSWERS_WITHHELD,
    computed(() => (driveRefusal.value === undefined ? undefined : t(`chat.cardReplies.waitsOnDriver`))),
);

const selected = computed(() => dock?.selected.value);
// THE OPEN CARD IS ITS OWN LINE'S HEAD: the same word for what it is before its title, where its line's stood,
// the title going to where it was asked as a plan's does, and its count and its fold at the end.
const opened = computed(() => (selected.value !== undefined && dock?.open.value === true && dockedBody(selected.value) ? selected.value : undefined));
provide(
    CARD_HEADER_TAIL,
    computed(() => ChatAskControls),
);
provide(
    CARD_TITLE_PRESS,
    computed(() => {
        const ask = opened.value;
        return ask === undefined || dock === undefined
            ? undefined
            : { label: t(`chat.askDock.showInChat`), press: () => void dock.showInChat(ask.key), kind: askSort(ask, t) };
    }),
);

const headline = computed(() => (canDrive.value ? t(`chat.askDock.waitingOnYou`) : t(`chat.askDock.waitingOnOthers`)));
</script>

<template>
    <div v-if="dock && selected && up?.front.value !== `reply`" ref="root" role="group" :aria-label="headline" data-ask-dock>
        <ChatDockCard
            v-if="opened"
            :key="opened.key"
            v-bind="dock.seat.value"
            :icon="opened.icon"
            tone="ask"
            :label="askLabel(opened, t)"
            :data-ask-line="opened.key"
        >
            <ChatAskBody :ask="opened" />
        </ChatDockCard>
        <ChatAskChild v-else-if="selected.source === `child`" :key="selected.key" :agent-id="selected.child.id" :kind="selected.kind" :can-drive="canDrive" :ask-key="selected.key" :icon="selected.icon" />
        <ChatAskRow v-else :key="`line:${selected.key}`" :ask="selected" :can-drive="canDrive" @approve="emit(`approve`)" @keep-planning="emit(`keepPlanning`)" />
    </div>
</template>
