<script setup lang="ts">
import { Button, Notice, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, useTemplateRef, watch } from "vue";
import { useEdit } from "../../../models/messages/live/messageChanges";
import { useGrowingField } from "./useGrowingField";

// NEW WORDS FOR A MESSAGE ALREADY SENT, written where the message stands. Enter saves and Escape leaves it as it was, as
// the composer's keys go; on a phone Enter is the newline and the buttons do both. Words saved as they were change
// nothing, so nothing is sent.

const props = defineProps<{ message: string; text: string }>();
const emit = defineEmits<{ done: [] }>();

const t = useT();
const { mobile } = useDevice();
const words = ref(props.text);
const { save, saving, saved, failure } = useEdit(() => props.message);
const ready = computed(() => words.value.trim() !== ``);

const field = useTemplateRef<HTMLTextAreaElement>(`field`);
useGrowingField(field, words);
onMounted(() => {
    field.value?.focus({ preventScroll: true });
    field.value?.setSelectionRange(words.value.length, words.value.length);
    field.value?.scrollIntoView?.({ block: `nearest` });
});

const submit = (): void => {
    if (!ready.value || saving.value) {
        return;
    }
    if (words.value === props.text) {
        emit(`done`);
    } else {
        void save(words.value);
    }
};
watch(saved, (taken) => {
    if (taken) {
        emit(`done`);
    }
});
// As in the composer: Shift+Enter breaks the line, and a key that ends an input method's composition is the IME's.
const onEnter = (event: KeyboardEvent): void => {
    if (event.shiftKey || event.isComposing || mobile.value) {
        return;
    }
    event.preventDefault();
    submit();
};
</script>

<template>
    <form class="flex w-full flex-col gap-2" data-message-editor @submit.prevent="submit">
        <div class="ui-field-shell composer-frame flex flex-col rounded-2xl border-line-strong bg-overlay">
            <textarea
                ref="field"
                v-model="words"
                rows="1"
                :aria-label="t(`sandbox.messages.edit.field`)"
                class="field-bare block max-h-[45vh] w-full resize-none px-4 pt-3 pb-2 leading-relaxed md:text-xs"
                @keydown.enter="onEnter"
                @keydown.esc.prevent.stop="emit(`done`)"
            />
            <div class="flex items-center justify-end gap-2 px-2 pb-2">
                <span class="mr-auto truncate pl-2 text-2xs text-subtle max-md:hidden">{{ t(`sandbox.messages.edit.keys`) }}</span>
                <Button type="button" size="small" tier="quiet" :label="t(`ui.action.cancel`)" data-edit-cancel @click="emit(`done`)" />
                <Button type="submit" size="small" tier="accent" :label="t(`ui.action.save`)" :disabled="!ready || saving" :loading="saving" data-edit-save />
            </div>
        </div>
        <Notice v-if="failure" :of="failure" />
    </form>
</template>
