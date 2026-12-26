<script setup lang="ts">
import { S2S_NOTE_MAX, type S2sDirectoryCard } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, FACE_SIZES, Notice, type NoticeModel, useDevice, useKeptForm } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef } from "vue";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import DirectoryCardBody from "../../../parts/messages/DirectoryCardBody.vue";

// A REQUEST TO SOMEONE ELSE'S SANDBOX, the handshake, drawn as the first message to them: the address it goes to heads
// the box as its To line, and the note is written where a message is, in the conversation composer's own frame
// (ChatComposer.vue), Enter to send. One picked from the directory is there by face and name, with its card's words under
// the box, since those are what the note answers. The daemon resolves the address (its domain's record, else the host itself), pins
// its key provisionally and sends the request with the note; the contact then waits for their accept.

const props = defineProps<{
    address: string;
    /** The directory card it was picked from, if it was. */
    to?: S2sDirectoryCard | undefined;
    sending: boolean;
    notice?: NoticeModel | undefined;
}>();
const emit = defineEmits<{ send: [note: string] }>();

const t = useT();
const { mobile } = useDevice();
const { words: note, clear } = useKeptForm(`messages.request.${props.address}`, () => ``);
const field = useTemplateRef<HTMLTextAreaElement>(`field`);
// What is left of the note, said only once it is close to running out.
const left = computed(() => S2S_NOTE_MAX - note.value.length);

const submit = (): void => {
    if (!props.sending) {
        emit(`send`, note.value);
    }
};

// As the conversation composer: Enter sends and Shift+Enter breaks the line, except on a phone, whose Enter is the
// keyboard's own new line.
const onEnter = (event: KeyboardEvent): void => {
    if (event.shiftKey || event.isComposing || mobile.value) {
        return;
    }
    event.preventDefault();
    void submit();
};

defineExpose({ focus: (): void => field.value?.focus(), sent: clear });
</script>

<template>
    <div class="flex flex-col gap-2" data-request-composer>
        <Notice v-if="notice" :of="notice" />
        <form class="ui-field-shell composer-frame relative flex flex-col rounded-2xl border-line-strong bg-overlay shadow-sm" data-add-contact @submit.prevent="submit">
            <div class="flex items-center gap-3 border-b border-line-subtle py-2.5 pl-4 pr-3">
                <Avatar v-if="to" :size="FACE_SIZES.row" :name="to.name" :src="sandboxFace(to.fingerprint)" />
                <div v-if="to" class="min-w-0" data-request-to>
                    <p class="truncate text-sm font-medium text-content">{{ to.name }}</p>
                    <p class="truncate text-xs text-muted">{{ address }}</p>
                </div>
                <span v-else class="flex min-w-0 items-baseline gap-3">
                    <span class="shrink-0 text-2xs font-medium text-muted">{{ t(`sandbox.messages.add.to`) }}</span>
                    <span class="min-w-0 truncate font-mono text-xs text-content" data-request-to>{{ address }}</span>
                </span>
            </div>
            <textarea
                ref="field"
                v-model="note"
                rows="3"
                :maxlength="S2S_NOTE_MAX"
                :placeholder="t(`sandbox.messages.add.notePlaceholder`)"
                :aria-label="t(`sandbox.messages.add.note`)"
                class="field-bare block max-h-[40vh] min-h-20 w-full resize-none px-4 pb-1 pt-3 leading-relaxed"
                data-request-note
                @keydown.enter="onEnter"
            />
            <div class="flex items-center gap-3 pb-2 pl-4 pr-2">
                <span v-if="left <= 100" class="text-2xs tabular-nums text-subtle" :class="left === 0 ? `text-warning` : ``">{{ t(`sandbox.messages.add.left`, { count: left }, left) }}</span>
                <Button tier="accent" type="submit" size="small" class="ml-auto" :label="t(`sandbox.messages.add.send`)" :loading="sending" :disabled="sending" data-send-request>
                    <template #icon><Icon name="send" /></template>
                </Button>
            </div>
        </form>
        <DirectoryCardBody v-if="to" class="px-4 pt-2" :description="to.description" :keywords="to.keywords" :languages="to.languages" />
    </div>
</template>
