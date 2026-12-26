<!-- A need on the Asks page, as the dock over its conversation's composer draws it: folded to its line, or its whole card answered in place. -->
<script setup lang="ts">
import { timeAgo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, provide } from "vue";
import { CARD_HEADER_TAIL, CARD_TITLE_PRESS } from "../../components/ChatCard.vue";
import { showById } from "../../models/fleet/useAgents-actions";
import ChatDockRow from "../chat/panel/dock/ChatDockRow.vue";
import NeedCard from "../needs/NeedCard.vue";
import { useNeedReach } from "../needs/needReach";
import AskFold, { ASK_FOLD } from "./AskFold.vue";
import type { AskItem } from "./asksList";

const t = useT();

const props = defineProps<{ item: Extract<AskItem, { source: `need` }>; open: boolean; now: number }>();
const emit = defineEmits<{ toggle: [] }>();

const { mayAnswer } = useNeedReach();
const age = computed(() => (props.item.since === undefined ? undefined : timeAgo(props.item.since, { now: props.now, days: true })));

// The open card wears the dock's head: its fold at the end of the header, and its title going to the chat that asked.
provide(ASK_FOLD, () => emit(`toggle`));
provide(
    CARD_HEADER_TAIL,
    computed(() => AskFold),
);
provide(
    CARD_TITLE_PRESS,
    computed(() => ({ label: t(`chat.askDock.openChat`), press: () => showById(props.item.need.conversationId, props.item.context) })),
);
</script>

<template>
    <!-- The card clips rather than hides, as the dock's open card does: its answers stay with the options they answer. -->
    <div v-if="open" data-ask-body data-dock-tone="ask" class="chat-dock-row [&_.chat-card]:overflow-clip">
        <NeedCard :need-id="item.need.id" :snapshot="item.need" />
    </div>
    <ChatDockRow
        v-else
        :icon="item.icon"
        tone="ask"
        :title="item.title"
        :opens="mayAnswer(item.need) ? t(`ui.action.answer`) : t(`chat.askDock.show`)"
        :data-ask-line="item.key"
        @open="emit(`toggle`)"
    >
        <template v-if="age" #meta>{{ age }}</template>
        <template v-if="item.context" #detail
            ><span class="block truncate">{{ item.context }}</span></template
        >
    </ChatDockRow>
</template>
