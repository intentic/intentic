<!-- Where an answer is given in the reader's own words, on a question card or in the list of what a reply asked: words, or the value of a secret in their place, and files beside them. -->
<script setup lang="ts">
import { growTextarea, Notice, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { composingKey, isModEnter } from "@intentic/ui/keys";
import { computed, inject, nextTick, ref, useTemplateRef } from "vue";
import { PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import SecretField from "../../../../parts/capabilities/SecretField.vue";
import ChatAttachmentStrip from "../ChatAttachmentStrip.vue";
import { questionFiles } from "../../drafts/questionDraft";
import { claimDrop, useChatAttachments } from "../../drafts/useChatAttachments";
import { useSecretAnswer } from "./secretAnswer";

// ONE FIELD FOR BOTH. A card's took files and no secret, a row's took neither, and which of them a question came on is the
// agent's doing, not the reader's.
//
// FILES COME BY PASTE AND BY DROP, WITH NO BUTTON (2026-12-30). A paperclip and a key came up beside a row's field as it took the
// caret and went as it lost it, so the field changed width and its words wrapped anew at every press. The message box under it
// has a paperclip, for a phone; nothing here may come and go with the caret.

const {
    at,
    index = 0,
    placeholder,
    tray = false,
    lines = 8,
    switches = false,
} = defineProps<{
    /** What the answer's files are held under (questionFiles), with the question's place among several. */
    at: string;
    index?: number;
    placeholder: string;
    /** On a ground of its own already, so the field draws no frame. */
    tray?: boolean;
    /** How many lines it grows to before it scrolls. */
    lines?: number;
    /** A key beside it turns words into a secret and back; without one it is what it opened as. */
    switches?: boolean;
}>();
/** Enter: the answer is given. */
const emit = defineEmits<{ enter: [] }>();
const words = defineModel<string>("words", { required: true });
/** The value of a secret, given in place of words; undefined while words are. */
const secret = defineModel<string | undefined>("secret", { required: true });

const t = useT();
const { mobile } = useDevice();
const pane = inject(PANE_VIEW, undefined);
const { offered, notice } = useSecretAnswer(() => pane?.conversation.value);
const masked = computed(() => offered.value && secret.value !== undefined);

const root = useTemplateRef<HTMLElement>(`root`);
const focus = (): void => root.value?.querySelector<HTMLElement>(`textarea, input`)?.focus();
defineExpose({ focus });

// A masked line drops the breaks of what is pasted into it, which makes a key file no key.
const severalLines = ref(secret.value?.includes(`\n`) === true);
// Words already typed go along and leave the draft; a value never comes back as words, since those are kept as one.
const toggleSecret = async (): Promise<void> => {
    secret.value = masked.value ? undefined : words.value;
    words.value = ``;
    severalLines.value = false;
    await nextTick();
    focus();
};
const onSecretPaste = (event: ClipboardEvent): void => {
    const pasted = event.clipboardData?.getData(`text`) ?? ``;
    if (!severalLines.value && pasted.trim().includes(`\n`)) {
        event.preventDefault();
        severalLines.value = true;
        secret.value = `${secret.value ?? ``}${pasted}`;
        void nextTick(focus);
    }
};

const LINE = 24;
const grow = (element: HTMLTextAreaElement): void => growTextarea(element, lines * LINE);
// Words kept from before (a card drawn again, a reload) stand in full from the start.
const vGrown = { mounted: grow };
const typed = (event: Event): void => {
    const element = event.target as HTMLTextAreaElement;
    words.value = element.value;
    grow(element);
};

// Enter gives the answer and Shift+Enter breaks the line; a phone's Enter always breaks it, and a keyboard plugged into one
// answers with Ctrl+Enter (⌘+Enter), as the composer does. A masked line has no breaks to make.
const onEnter = (event: KeyboardEvent): void => {
    const breaks = event.target instanceof HTMLTextAreaElement && (mobile.value || masked.value) && !isModEnter(event);
    if (event.target instanceof HTMLButtonElement || composingKey(event) || event.shiftKey || breaks) {
        return;
    }
    event.preventDefault();
    emit(`enter`);
};

const connected = computed(() => pane?.connected.value === true);
const files = questionFiles(at, index);
const staging = useChatAttachments({ attachments: files, connected, at: computed(() => pane?.conversation.value.box.value) });
// Taken here, and claimed so the pane round the field does not stage the same files in its composer.
const onDrop = (event: DragEvent): void => {
    if (connected.value && !masked.value) {
        staging.onDrop(event);
        claimDrop(event);
    }
};
const onPaste = (event: ClipboardEvent): void => {
    if (connected.value) {
        staging.onPaste(event);
    }
};
</script>

<template>
    <div ref="root" class="flex min-w-0 flex-col gap-1" @dragover.prevent @drop.prevent="onDrop" @keydown.enter="onEnter">
        <div class="flex min-w-0 items-start gap-0.5">
            <SecretField
                v-if="masked"
                :key="String(severalLines)"
                :model-value="secret ?? ``"
                secret-key=""
                :placeholder="t(`chat.answer.secretPlaceholder`)"
                :multiline="severalLines"
                collect
                no-hint
                :frame="tray ? `none` : `small`"
                class="flex-1"
                data-answer-secret
                @update:model-value="secret = $event"
                @paste="onSecretPaste"
            />
            <textarea
                v-else
                v-grown
                rows="1"
                :value="words"
                :placeholder="placeholder"
                :aria-label="placeholder"
                class="min-w-0 flex-1 resize-none"
                :class="tray ? `ui-field-lit field-bare rounded-md px-2.5 py-1.5 md:text-xs` : `ui-field-box ui-field-sm overflow-y-auto leading-relaxed`"
                @input="typed"
                @paste="onPaste"
            ></textarea>
            <!-- `h-10` under a thumb: the height its larger type gives the field's one line. -->
            <span v-if="switches && offered" class="flex shrink-0 items-center max-md:h-10">
                <button
                    type="button"
                    :class="ui.iconButton({ size: `md`, on: masked })"
                    :aria-pressed="masked"
                    :aria-label="t(`chat.answer.asSecret`)"
                    v-tooltip.top="t(`chat.answer.asSecretTip`)"
                    @click="toggleSecret"
                >
                    <Icon name="key" class="text-xs" />
                </button>
            </span>
        </div>
        <ChatAttachmentStrip v-if="files.length > 0" :attachments="files" staged class="flex-wrap pt-1" :class="tray && `px-2.5 pb-1`" @remove="staging.remove" />
        <Notice v-if="masked && notice" :of="notice" />
    </div>
</template>
