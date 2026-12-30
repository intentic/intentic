<!-- Everything the last reply asked and offered, a row each with its answers in one column, opened out of the line (ChatDockSheet): to answer in any order, change one, or send what there is. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { isAnswered, isOffer } from "./leftAnswers";
import type { LeftSending } from "./leftSending";
import LeftOpenRow from "./LeftOpenRow.vue";

// `first` and `last`: the asks of the same list (NeedsYouList), before these rows or after them, scrolling as one.
const props = defineProps<{ left: LeftSending }>();
/** Sent or skipped: nothing left to do here. */
const emit = defineEmits<{ over: [] }>();

const t = useT();
const { id, forYou, couldDo, items, given, answered, takesAll, sendWords, icon, hint, waits, stuck } = props.left;
const sections = computed(() =>
    [
        { key: `asked`, items: forYou.value },
        { key: `offered`, items: couldDo.value },
    ].filter((section) => section.items.length > 0),
);

// Words in the message box go with the answers whichever of the two is sent (DockBox), so then its Send is the bright one.
const { staged } = usePaneView();

// One of them a secret: the list stays while it is stored, so that where it cannot be its row says why.
const sendAll = async (): Promise<void> => {
    if (!waits.value && (await props.left.sendAll())) {
        // allow(view-lifetime): it only closes this list, which one closed meanwhile needs no more; the store and the send are leftSending.ts's and go on without it
        emit(`over`);
    }
};
const skipAll = (): void => {
    props.left.skip(items.value);
    emit(`over`);
};

// Enter answers this one and goes to the next question still waiting; with none left it sends, as the composer's Enter
// does. An offer never holds it up.
const list = useTemplateRef<HTMLElement>(`list`);
const next = (): void => {
    const at = given.value.findIndex(({ item, answer }) => !isOffer(item) && !isAnswered(answer));
    if (at === -1) {
        void sendAll();
        return;
    }
    const row = list.value?.querySelectorAll(`[data-left-open-item]`)[at];
    row?.querySelector<HTMLElement>(`textarea, input, button`)?.focus();
};
</script>

<template>
    <div class="flex min-h-0 flex-col" data-left-open-list>
        <!-- One grid for both parts, so every row's answers stand in the one column. Under 32rem they stand under its words: four of them,
             in the longer languages, left a question a column of five short lines. -->
        <div
            ref="list"
            class="grid max-h-[50dvh] grid-cols-[minmax(0,1fr)] gap-y-3.5 overflow-y-auto overscroll-contain px-(--chat-card-inset) pt-0.5 pb-1 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:gap-x-6 @lg:gap-y-2"
        >
            <div v-if="$slots[`first`]" class="min-w-0 @lg:col-span-full"><slot name="first" /></div>
            <template v-for="(section, index) in sections" :key="section.key">
                <!-- The sheet is headed by the first. -->
                <p v-if="section.key === `offered` && (index > 0 || $slots[`first`] || $slots[`last`])" class="pt-1 font-medium text-subtle @lg:col-span-full @lg:pt-2">{{ t(`chat.chatLeftOpen.couldAlso`) }}</p>
                <ul class="grid grid-cols-[minmax(0,1fr)] gap-y-3.5 @lg:col-span-full @lg:grid-cols-subgrid @lg:gap-y-2">
                    <LeftOpenRow v-for="item in section.items" :key="`${id}/${item.id}`" :conversation-id="id" :item="item" @next="next" />
                </ul>
                <div v-if="$slots[`last`] && index === 0 && section.key === `asked`" class="min-w-0 @lg:col-span-full"><slot name="last" /></div>
            </template>
        </div>
        <div class="flex shrink-0 items-center justify-end gap-1.5 px-(--chat-card-inset) py-2">
            <Button v-if="answered.length === 0" size="small" thumb tier="quiet" :disabled="waits" @click="skipAll">{{ t(`chat.chatLeftOpen.skipAll`) }}</Button>
            <Button
                size="small"
                thumb
                :tier="takesAll || staged ? `boring` : `accent`"
                :disabled="stuck || (!takesAll && answered.length === 0)"
                :loading="waits"
                v-tooltip.top="hint"
                @click="sendAll"
            >
                <Icon v-if="icon" :name="icon" class="mr-1 text-2xs" />{{ sendWords }}
            </Button>
        </div>
    </div>
</template>
