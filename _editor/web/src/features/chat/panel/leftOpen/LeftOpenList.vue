<!-- Everything the last reply asked and offered, a row each with its answers in one column, opened out of the line (ChatDockSheet): to answer in any order, change one, or send what there is. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import ChatDockInstead from "../dock/ChatDockInstead.vue";
import { useDock } from "../dock/dockSeats";
import { isAnswered, isOffer } from "./leftAnswers";
import type { LeftSending } from "./leftSending";
import LeftOpenRow from "./LeftOpenRow.vue";

const props = defineProps<{ left: LeftSending }>();
/** Sent or skipped: nothing left to do here. */
const emit = defineEmits<{ over: [] }>();

const t = useT();
const { id, forYou, couldDo, items, given, answered, takesAll, sendWords, icon, hint } = props.left;
const sections = computed(() =>
    [
        { key: `asked`, items: forYou.value },
        { key: `offered`, items: couldDo.value },
    ].filter((section) => section.items.length > 0),
);

// Words in the message box go with the answers (ChatLeftOpen), so then its Send is the one press for both.
const dock = useDock();
const noting = computed(() => dock?.typing.value === `asked` || dock?.typing.value === `offered`);

const sendAll = (): void => {
    props.left.sendAll();
    emit(`over`);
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
        sendAll();
        return;
    }
    const row = list.value?.querySelectorAll(`[data-left-open-item]`)[at];
    row?.querySelector<HTMLElement>(`textarea, button`)?.focus();
};
</script>

<template>
    <div class="flex min-h-0 flex-col" data-left-open-list>
        <!-- One grid for both parts, so every row's answers stand in the one column. Under 32rem they stand under its words: four of them,
             in the longer languages, left a question a column of five short lines. -->
        <div
            ref="list"
            class="grid max-h-[50dvh] gap-y-3.5 overflow-y-auto overscroll-contain px-(--chat-card-inset) pt-0.5 pb-1 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:gap-x-6 @lg:gap-y-2"
        >
            <template v-for="(section, index) in sections" :key="section.key">
                <!-- The sheet is headed by the first. -->
                <p v-if="index > 0" class="pt-1 font-medium text-subtle @lg:col-span-full @lg:pt-2">{{ t(`chat.chatLeftOpen.couldAlso`) }}</p>
                <ul class="grid gap-y-3.5 @lg:col-span-full @lg:grid-cols-subgrid @lg:gap-y-2">
                    <LeftOpenRow v-for="item in section.items" :key="item.id" :conversation-id="id" :item="item" @next="next" />
                </ul>
            </template>
        </div>
        <div class="flex shrink-0 items-center justify-end gap-1.5 px-(--chat-card-inset) py-2">
            <ChatDockInstead v-if="noting" />
            <template v-else>
                <Button v-if="answered.length === 0" size="small" thumb tier="quiet" @click="skipAll">{{ t(`chat.chatLeftOpen.skipAll`) }}</Button>
                <Button
                    size="small"
                    thumb
                    :tier="takesAll ? `boring` : `accent`"
                    :disabled="!takesAll && answered.length === 0"
                    v-tooltip.top="hint"
                    @click="sendAll"
                >
                    <Icon v-if="icon" :name="icon" class="mr-1 text-2xs" />{{ sendWords }}
                </Button>
            </template>
        </div>
    </div>
</template>
