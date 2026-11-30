<script setup lang="ts">
import { Button, Notice, type NoticeModel, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from "vue";
import { useComposer } from "./useComposer";

// WRITING TO A CONTACT, at the foot of its conversation as a chat app has it: one line that grows with what is written,
// Enter to send and Shift+Enter for a new line, a paperclip for files. What is written goes on in the conversation's
// latest thread; New topic starts a thread of its own with a subject, which the timeline then heads with a topic line.
// Sending files it in the outbox and answers at once, so the message appears marked as waiting until the far side takes it.

const props = defineProps<{
    /** The contact it goes to. */
    to: string;
    /** The thread it continues; none starts the conversation's first. */
    thread: string | undefined;
    contactName: string;
}>();
const emit = defineEmits<{ sent: [] }>();

const t = useT();
const topical = ref(false);
const target = computed(() => ({ to: props.to, thread: topical.value ? undefined : props.thread }));
const { text, subject, files, sending, result, failure, problem, ready, addFiles, removeFile, send } = useComposer(target);

const picker = useTemplateRef<HTMLInputElement>(`picker`);
const field = useTemplateRef<HTMLTextAreaElement>(`field`);
const pick = (event: Event): void => {
    const input = event.target instanceof HTMLInputElement ? event.target : undefined;
    addFiles([...(input?.files ?? [])]);
    if (input !== undefined) {
        input.value = ``;
    }
};

// The field grows with its words up to a few lines, then scrolls inside.
const MAX_FIELD_PX = 160;
const fit = async (): Promise<void> => {
    await nextTick();
    const element = field.value;
    if (element !== null) {
        element.style.height = `auto`;
        element.style.height = `${Math.min(element.scrollHeight, MAX_FIELD_PX)}px`;
        // A scrollbar only once it has stopped growing; below that every line is in sight.
        element.style.overflowY = element.scrollHeight > MAX_FIELD_PX ? `auto` : `hidden`;
    }
};
watch(text, () => void fit());
onMounted(() => void fit());

const submit = async (): Promise<void> => {
    const ended = await send();
    if (ended?.state === `queued`) {
        topical.value = false;
        emit(`sent`);
        field.value?.focus();
    }
};
// Enter sends, as in any chat; Shift+Enter is a new line, and a key that ends an input method's composition is the IME's.
const onEnter = (event: KeyboardEvent): void => {
    if (event.shiftKey || event.isComposing) {
        return;
    }
    event.preventDefault();
    void submit();
};

// What the send ended on, when it did not simply go: refused in words, or held for a person's yes.
const notice = computed((): NoticeModel | undefined => {
    if (failure.value !== undefined) {
        return { tone: `danger`, title: t(`sandbox.messages.composer.failed`), detail: failure.value };
    }
    if (problem.value !== undefined) {
        return { tone: `warning`, title: problem.value };
    }
    const ended = result.value;
    if (ended === undefined || ended.state === `queued`) {
        return undefined;
    }
    return ended.state === `refused`
        ? { tone: `danger`, title: t(`sandbox.messages.composer.refused`), detail: ended.reason }
        : { tone: `info`, title: t(`sandbox.messages.composer.asked`), detail: ended.reason };
});
</script>

<template>
    <form class="flex flex-col gap-2 border-t border-line-subtle pt-3" data-composer @submit.prevent="submit">
        <Notice v-if="notice" :of="notice" />
        <div v-if="topical" class="flex items-center gap-2">
            <input
                v-model="subject"
                type="text"
                autocomplete="off"
                maxlength="200"
                :placeholder="t(`sandbox.messages.chat.topicPlaceholder`)"
                :aria-label="t(`sandbox.messages.composer.subject`)"
                :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)"
                data-topic-field
            />
            <Button :label="t(`sandbox.messages.chat.noTopic`)" size="small" tier="quiet" @click="topical = false">
                <template #icon><Icon name="times" /></template>
            </Button>
        </div>
        <ul v-if="files.length > 0" class="flex flex-wrap gap-1.5">
            <li v-for="file in files" :key="file.name" class="flex max-w-64 items-center gap-1.5 rounded-lg bg-overlay py-0.5 pl-2 pr-0.5 text-xs text-content">
                <Icon name="paperclip" class="size-3.5 shrink-0 text-muted" />
                <span class="truncate">{{ file.name }}</span>
                <span class="shrink-0 tabular-nums text-subtle">{{ formatBytes(file.size) }}</span>
                <button type="button" :class="ui.iconButton({ size: `xs` })" :aria-label="t(`sandbox.messages.composer.removeFile`, { name: file.name })" @click="removeFile(file.name)">
                    <Icon name="times" class="size-3" />
                </button>
            </li>
        </ul>
        <div class="flex items-end gap-2">
            <input ref="picker" type="file" multiple class="hidden" @change="pick" />
            <button type="button" :class="ui.iconButton({ size: `md` }, `shrink-0`)" :aria-label="t(`sandbox.messages.composer.attach`)" v-tooltip.top="t(`sandbox.messages.composer.attach`)" @click="picker?.click()">
                <Icon name="paperclip" />
            </button>
            <button
                v-if="!topical"
                type="button"
                :class="ui.iconButton({ size: `md` }, `shrink-0`)"
                :aria-label="t(`sandbox.messages.chat.newTopic`)"
                v-tooltip.top="t(`sandbox.messages.chat.newTopic`)"
                data-new-topic
                @click="topical = true"
            >
                <Icon name="plus" />
            </button>
            <textarea
                ref="field"
                v-model="text"
                rows="1"
                :placeholder="t(`sandbox.messages.chat.writeTo`, { name: contactName })"
                :aria-label="t(`sandbox.messages.composer.message`)"
                :class="ui.input({ size: `sm` }, `min-w-0 flex-1 resize-none leading-relaxed`)"
                @keydown.enter="onEnter"
            />
            <Button tier="accent" type="submit" size="small" :label="t(`sandbox.messages.composer.send`)" :loading="sending" :disabled="!ready || sending" class="shrink-0">
                <template #icon><Icon name="send" /></template>
            </Button>
        </div>
    </form>
</template>
