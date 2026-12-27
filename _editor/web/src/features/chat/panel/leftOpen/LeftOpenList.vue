<!-- Everything the last reply asked and offered, each answered in place, over the chat (ChatDockList): to answer in any order, change one, or send what there is. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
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
        { key: `asked`, items: forYou.value, class: `gap-2.5` },
        { key: `offered`, items: couldDo.value, class: `gap-0.5` },
    ].filter((section) => section.items.length > 0),
);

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
    <div class="flex min-h-0 flex-col gap-3" data-left-open-list>
        <div ref="list" class="-mx-1 flex max-h-[50dvh] flex-col gap-2.5 overflow-y-auto px-1 py-0.5">
            <template v-for="(section, index) in sections" :key="section.key">
                <!-- The panel is headed by the first; what it could also do is set apart from what it asked. -->
                <p v-if="index > 0" class="font-medium text-muted">{{ t(`chat.chatLeftOpen.couldAlso`) }}</p>
                <!-- Questions are blocks, set apart; offers are lines, close together. -->
                <ul class="flex flex-col" :class="section.class">
                    <LeftOpenRow v-for="item in section.items" :key="item.id" :conversation-id="id" :item="item" @next="next" />
                </ul>
            </template>
        </div>
        <div class="flex items-center justify-end gap-1.5">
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
        </div>
    </div>
</template>
