<script setup lang="ts">
import { explorerColorClass, iconForEntry, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import { type FileLook, LEAD_BYTES, leadOf, type MessageFile } from "../../../../models/contacts/rich/messageFiles";
import { messageSend } from "../../../../models/send-to/messageFiles";
import { stopWaiting, whenNear } from "../../../../models/workspace/home/nearViewport";
import ChatChipName from "../../../chat/transcript/attachments/ChatChipName.vue";
import FileLead from "./FileLead.vue";
import FileQuickLook from "./FileQuickLook.vue";
import { useFileWords } from "./useFileWords";

// ONE FILE A MESSAGE CARRIES that is not drawn in place: one surface, all of it a press. A file of text shows its first
// lines in it (`leads`), read once it comes near the screen; one of many, or a document, is a line that shows them while
// the pointer rests on it (FileQuickLook). Pressing opens the file whole over the page; one nothing here can draw is saved
// instead. Send to… and Download are there under the pointer, in the place the size stands at rest. A large file sent from
// here is the contact's alone once it has it, and its line says so.

const props = defineProps<{
    message: string;
    file: MessageFile;
    look: FileLook;
    /** Its first lines are shown in it. */
    leads: boolean;
    /** Its bytes are on their way to be saved. */
    saving: boolean;
}>();
const emit = defineEmits<{ open: []; save: [] }>();

const t = useT();
const LINES = 7;

const root = useTemplateRef<HTMLElement>(`root`);
const near = ref(false);
const reads = computed(() => props.leads && props.file.size > 0 && props.file.size <= LEAD_BYTES);
onMounted(() => {
    if (root.value !== null) {
        whenNear(root.value, () => (near.value = true));
    }
});
onBeforeUnmount(() => {
    if (root.value !== null) {
        stopWaiting(root.value);
    }
});
const words = useFileWords(
    () => props.message,
    () => props.file,
    () => reads.value && near.value,
);
// It says so by fading out only when there is more than what stands here.
const longer = computed(() => words.value.state === `read` && (props.look === `prose` || leadOf(words.value.text, LINES).total > LINES));

const opens = computed(() => props.look !== `bytes`);
const press = (): void => (opens.value ? emit(`open`) : emit(`save`));
const send = computed(() => messageSend(props.message, [props.file]));
const title = computed(() => t(opens.value ? `sandbox.contacts.files.open` : `sandbox.contacts.thread.download`, { name: props.file.name }));
</script>

<template>
    <div
        ref="root"
        class="group/file relative flex min-w-0 max-w-full flex-col rounded-xl border border-line-subtle bg-card text-left transition-colors"
        :class="[reads ? `w-full` : `w-fit`, file.gone ? `` : `hover:border-line-strong`]"
        :data-file="file.name"
        :data-look="look"
    >
        <FileQuickLook v-if="!file.gone" :message="message" :file="file" :look="look" :disabled="reads || !opens" class="absolute inset-0 rounded-[inherit]">
            <button type="button" class="size-full cursor-pointer rounded-[inherit]" :aria-label="title" data-attachment @click="press" />
        </FileQuickLook>
        <div class="pointer-events-none relative flex h-9 items-center gap-3 pr-1 pl-3 text-xs">
            <span class="flex min-w-0 flex-1 items-baseline gap-2">
                <Icon :name="iconForEntry(file.name, `file`)" class="shrink-0" :class="explorerColorClass(file.name, `file`, false)" />
                <span class="flex min-w-0 font-medium text-content" data-file-name><ChatChipName :name="file.name" /></span>
            </span>
            <span v-if="file.gone" class="shrink-0 pr-2 text-2xs text-subtle tabular-nums">{{ formatBytes(file.size) }} · {{ t(`sandbox.contacts.files.gone`) }}</span>
            <span v-else class="grid shrink-0 items-center justify-items-end">
                <span class="pr-2 text-2xs text-subtle tabular-nums transition-opacity [grid-area:1/1] group-hover/file:opacity-0 group-has-[[data-file-presses]_:focus-visible]/file:opacity-0">{{ formatBytes(file.size) }}</span>
                <span
                    class="pointer-events-none flex opacity-0 transition-opacity [grid-area:1/1] group-hover/file:pointer-events-auto group-hover/file:opacity-100 has-[:focus-visible]:opacity-100"
                    :class="saving ? `opacity-100` : ``"
                    data-file-presses
                >
                    <button
                        v-if="send"
                        type="button"
                        :class="ui.iconButton({ size: `md` })"
                        :aria-label="`${t(`sendTo.title`)} ${file.name}`"
                        v-tooltip.top="t(`sendTo.title`)"
                        data-send-to
                        @click="send($event.currentTarget as HTMLElement)"
                    >
                        <Icon name="send" class="text-xs" />
                    </button>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `md` })"
                        :disabled="saving"
                        :aria-label="t(`sandbox.contacts.thread.download`, { name: file.name })"
                        v-tooltip.top="t(`chat.pictureViewer.download`)"
                        data-save
                        @click="emit(`save`)"
                    >
                        <Icon :name="saving ? `spinner` : `download`" :spin="saving" class="text-xs" />
                    </button>
                </span>
            </span>
        </div>
        <template v-if="reads && words.state !== `none`">
            <!-- Its place is held while it is read, so the conversation does not move as the words land. -->
            <div v-if="words.state === `reading`" class="h-30" aria-hidden="true" />
            <div
                v-else
                class="pointer-events-none relative max-h-30 overflow-hidden px-3 pb-3"
                :class="longer ? `[mask-image:linear-gradient(to_bottom,#000_45%,transparent_96%)]` : ``"
            >
                <FileLead :name="file.name" :look="look" :text="words.text" :lines="look === `prose` ? 14 : LINES" />
            </div>
        </template>
    </div>
</template>
