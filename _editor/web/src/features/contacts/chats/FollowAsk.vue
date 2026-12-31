<!-- What a chat that follows a contact is to do with its messages, read where it is changed: the words, pressed to write them. Enter keeps them, as leaving the field does; Escape leaves them as they were. -->
<script setup lang="ts">
import { S2S_FOLLOW_ASK_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import { growTextarea, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { nextTick, ref, useTemplateRef } from "vue";

const { ask, chat, editable } = defineProps<{
    ask: string | undefined;
    /** Whose it is, for the field's name. */
    chat: string;
    editable: boolean;
}>();
const emit = defineEmits<{ keep: [ask: string] }>();

const t = useT();
const field = useTemplateRef<HTMLTextAreaElement>(`field`);
const words = ref<string>();
// As tall as its words, so the panel around it stays put between reading and writing them; a long one scrolls.
const TALLEST = 160;
const fit = (): void => growTextarea(field.value, TALLEST);
const write = async (): Promise<void> => {
    words.value = ask ?? ``;
    await nextTick();
    fit();
    field.value?.focus();
    field.value?.select();
};
const keep = (): void => {
    const said = words.value?.trim();
    words.value = undefined;
    if (said !== undefined && said !== (ask ?? ``)) {
        emit(`keep`, said);
    }
};
const onEnter = (event: KeyboardEvent): void => {
    if (!event.shiftKey && !event.isComposing) {
        event.preventDefault();
        keep();
    }
};
const onEscape = (event: KeyboardEvent): void => {
    event.stopPropagation();
    words.value = undefined;
};
</script>

<template>
    <textarea
        v-if="words !== undefined"
        ref="field"
        v-model="words"
        rows="1"
        :maxlength="S2S_FOLLOW_ASK_MAX"
        :placeholder="t(`sandbox.contacts.follows.askHint`)"
        :aria-label="t(`sandbox.contacts.follows.askOf`, { chat })"
        :class="ui.input({ size: `sm` }, `mt-1 w-full resize-none`)"
        data-follow-ask-field
        @input="fit"
        @keydown.enter="onEnter"
        @keydown.esc="onEscape"
        @blur="keep"
    />
    <button v-else-if="editable" type="button" :class="ui.value(`w-[calc(100%+1rem)] text-xs`)" data-follow-ask @click="write">
        <span class="line-clamp-3 break-words" :class="ask ? `text-content` : `text-subtle`">{{ ask ?? t(`sandbox.contacts.follows.askNone`) }}</span>
    </button>
    <p v-else-if="ask" class="text-xs break-words text-content">{{ ask }}</p>
</template>
