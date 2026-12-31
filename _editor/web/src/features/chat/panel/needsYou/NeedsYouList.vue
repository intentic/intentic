<!-- Which of the things that wait on the reader the dock has up, and all of them opened out of its line: the asks, what the last reply asked, and what it offers besides. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAskDock } from "../asks/askDock";
import ChatDockList from "../../dock/ChatDockList.vue";
import LeftOpenList from "../leftOpen/LeftOpenList.vue";
import NeedsYouAsks from "./NeedsYouAsks.vue";
import { useNeedsYou } from "./needsYou";

/** Its line may open it from elsewhere. `at`: the question of the last reply the line reads now, from 1; else the line is an ask. */
const open = defineModel<boolean>({ default: false });
const { at } = defineProps<{ at?: number }>();

const t = useT();
const dock = useAskDock();
const needs = useNeedsYou();
const asks = computed(() => dock?.asks.value ?? []);
const total = computed(() => needs?.total.value ?? 0);
const offers = computed(() => needs?.left.couldDo.value.length ?? 0);

// After what the reply asked, unless one of them parks the turn; before what it only offers either way.
const slotOf = computed(() => (needs?.asksFirst.value === true || needs?.left.asks.value === false ? `first` : `last`));

const place = computed(() => {
    const questions = needs?.left.forYou.value.length ?? 0;
    const first = needs?.asksFirst.value === true;
    return at === undefined
        ? asks.value.findIndex(({ key }) => key === dock?.selected.value?.key) + 1 + (first ? 0 : questions)
        : at + (first ? asks.value.length : 0);
});
// Where the line goes through several, which one it is; with offers besides, how many more there are.
const count = computed(() => {
    if (total.value > 1) {
        return `${place.value}/${total.value}`;
    }
    const more = total.value + offers.value - 1;
    return more > 0 ? `+${more}` : undefined;
});
</script>

<template>
    <ChatDockList
        v-if="needs && count !== undefined"
        v-slot="{ close }"
        v-model="open"
        :count="count"
        :header="total > 0 ? t(`agents.agentStatus.needsYou`) : t(`chat.chatLeftOpen.couldAlso`)"
    >
        <LeftOpenList v-if="needs.left.items.value.length > 0" :left="needs.left" @over="close()">
            <template v-if="asks.length > 0" #[slotOf]><NeedsYouAsks :up="at === undefined" @brought="close()" /></template>
        </LeftOpenList>
        <div v-else class="max-h-[50dvh] overflow-y-auto overscroll-contain px-(--chat-card-inset) pb-2"><NeedsYouAsks up @brought="close()" /></div>
    </ChatDockList>
</template>
