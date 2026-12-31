<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import ChatDockLine from "../../dock/ChatDockLine.vue";

/* An armed edit, a line of the dock: what the send replaces, and the two ways out of it. */

const t = useT();
const view = usePaneView();
const { conversation, editing, draft, attachments, messages } = view;

// How many bubbles the send replaces, the same set the turns strike through.
const dropped = computed(() => conversation.value.transcript.doomed.value.size);
// A prompt that never started a turn (only refused attempts under it) is simply edited: nothing to fork a copy of.
const answered = computed(() => conversation.value.transcript.editAnswered.value);
const replaces = computed(() => {
    if (!answered.value) {
        return t(`chat.chatPane.editingUnanswered`);
    }
    return dropped.value > 1 ? t(`chat.chatPane.belowReplacedSend`, { editDropped: dropped.value - 1 }) : t(`chat.chatPane.replacedSend`);
});

// Forks "now" at the edited prompt, taking the half-written replacement along; this pane gets back what the pencil displaced.
const keepBoth = (): void => {
    const target = editing.value;
    const cut = target === undefined ? -1 : messages.value.indexOf(target);
    if (cut < 0) {
        return;
    }
    const carried = draft.value;
    const chips = attachments.value;
    conversation.value.transcript.cancelEdit();
    const fork = view.forkAt(cut, `now`);
    if (fork !== undefined) {
        fork.draft.value = carried;
        fork.attachments.value = [...chips];
    }
};
</script>

<template>
    <ChatDockLine v-if="editing !== undefined" seat="edit" :about="`edit:${editing.id}`" icon="pencil" tone="on" :title="t(`chat.chatPane.editingMessage`)" prose role="status">
        <template #detail>{{ replaces }}</template>
        <template #actions>
            <Button size="small" thumb tier="quiet" v-tooltip.top="{ title: t(`chat.chatPane.cancelEdit`), note: t(`chat.chatPane.nothingChangedYet`) }" @click="conversation.transcript.cancelEdit()">
                {{ t(`ui.action.cancel`) }}
            </Button>
            <Button v-if="answered" size="small" thumb tier="boring" v-tooltip.top="{ title: t(`chat.chatPane.forkWithDraft`), note: t(`chat.chatPane.thisChatUnchanged`) }" @click="keepBoth">
                {{ t(`chat.chatPane.keepBothInstead`) }}
            </Button>
        </template>
    </ChatDockLine>
</template>
