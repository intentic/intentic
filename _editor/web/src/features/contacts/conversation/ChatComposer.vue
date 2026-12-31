<script setup lang="ts">
import type { S2sThread, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { Button, explorerColorClass, iconForEntry, Notice, type NoticeModel, ProgressRing, ui, useDevice } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { isDrawnPicture } from "../../../models/contacts/messagePictures";
import type { DraftFile } from "../../../models/contacts/messageDrafts";
import type { PickedComputerFile } from "../../../models/computer-files/computerFiles";
import { canSendTo } from "../../../models/send-to/sendFiles";
import { chatAnswered, chatsThere } from "../../../models/contacts/chats/chatsThere";
import AttachFiles from "../../computer-files/AttachFiles.vue";
import { useSayWriting } from "../../../models/contacts/live/sayWriting";
import ChatImageThumb from "../../chat/transcript/attachments/ChatImageThumb.vue";
import ToChat from "../chats/ToChat.vue";
import MessageQuote from "./MessageQuote.vue";
import { useComposer } from "./useComposer";
import { useGrowingField } from "./useGrowingField";

// WRITING TO A CONTACT, at the foot of its conversation as a chat app has it, and drawn as the agent composer is (one
// rounded `composer-frame` with its tools in a row along its foot), so the two places a person writes in read as one
// product. The field grows with what is written up to a good part of the pane, so a long message can be read back
// before it goes, then scrolls inside. Enter sends and Shift+Enter breaks the line (on a phone Enter is the newline and
// the round send button submits, as its keyboard has no Shift+Enter). Files come by the paperclip, by pasting, or by a
// drop on the conversation (Conversation hands them here), and stand over the words as the agent composer draws them: a
// picture as its thumbnail, which floats large on hover, anything else with its kind's glyph. What is written goes on in
// the conversation's latest thread; New topic heads the box with a subject line and starts a thread of its own, which the
// timeline then heads with a topic line. An answer to one message says which over the words, and goes into that message's
// own thread; Escape, or its press, makes it a message like any other. Once chats of the contact's sandbox have written
// here, which of them hears this one is said beside those tools, and changed there. A draft is kept per contact (messageDrafts.ts), so
// neither looking at another conversation nor a reload throws it away.
// Sending files it in the outbox and answers at once, so the message appears marked as waiting until the far side takes it.
// While somebody writes here the contact is told so (sayWriting.ts), and ArrowUp in an empty box takes them to the last
// message they sent, to reword it.
// The send is the ledger's, not this composer's (useComposer.ts `sendDraft`): looking at another contact while it is out
// does not stop it, the draft empties once the outbox took it, and a composer opened on the contact meanwhile shows it
// going, then how it ended.

const props = defineProps<{
    /** The contact it goes to. */
    to: string;
    /** The thread it continues; none starts the conversation's first. */
    thread: string | undefined;
    /** The contact's threads: which chats over there wrote here, and which one a message answers. */
    threads: readonly S2sThread[];
    contactName: string;
}>();
const emit = defineEmits<{ sent: []; editLast: [] }>();

const t = useT();
const { mobile } = useDevice();
const { activeSandboxId } = useSandbox();
const topical = ref(false);
const target = computed(() => ({ to: props.to, thread: topical.value ? undefined : props.thread }));
const { text, subject, files, answers, chat, sending, progress, result, failure, problem, ready, addFiles, removeFile, send } = useComposer(
    target,
    activeSandboxId.value === undefined ? undefined : { sandbox: activeSandboxId.value, contact: props.to },
);
// A kept draft that had a topic opens with its subject line.
topical.value = subject.value !== ``;

const there = computed(() => chatsThere(props.threads));
const answered = computed(() => chatAnswered(props.threads, target.value.thread, answers.value));

const field = useTemplateRef<HTMLTextAreaElement>(`field`);
const subjectField = useTemplateRef<HTMLInputElement>(`subjectField`);
const pick = (picked: readonly DraftFile[]): void => {
    addFiles(picked);
    field.value?.focus();
};
// The sandbox fetches these itself when the message goes.
const pickElsewhere = (picked: readonly PickedComputerFile[]): void =>
    pick(picked.map(({ computer, path, name, size }) => ({ name, size, source: { kind: `computer`, computer, path } })));
// A picture or a file on the clipboard joins the message instead of pasting its name; words paste as words.
const paste = (event: ClipboardEvent): void => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    if (pasted.length === 0) {
        return;
    }
    event.preventDefault();
    addFiles(pasted);
};

// Each picked picture's own bytes as a URL its thumbnail draws, minted as it joins and let go as it leaves (or the
// composer does: a kept draft mints them again when it opens). One that would not decode keeps its glyph.
const previews = shallowRef<ReadonlyMap<DraftFile, string>>(new Map());
const undrawn = ref<ReadonlySet<DraftFile>>(new Set());
watch(
    files,
    (picked) => {
        const kept = new Map<DraftFile, string>();
        for (const file of picked) {
            const url = previews.value.get(file) ?? (file instanceof File && isDrawnPicture(file) ? URL.createObjectURL(file) : undefined);
            if (url !== undefined) {
                kept.set(file, url);
            }
        }
        for (const [file, url] of previews.value) {
            if (!kept.has(file)) {
                URL.revokeObjectURL(url);
            }
        }
        previews.value = kept;
    },
    { immediate: true },
);
onBeforeUnmount(() => previews.value.forEach((url) => URL.revokeObjectURL(url)));
const previewOf = (file: DraftFile): string | undefined => (undrawn.value.has(file) ? undefined : previews.value.get(file));
const onUndrawn = (file: DraftFile): void => {
    undrawn.value = new Set(undrawn.value).add(file);
};

useGrowingField(field, text);
onMounted(() => {
    // Opening a conversation is opening it to write in, as in any chat; not on a phone, where focus raises its keyboard over
    // what the reader came to read.
    if (!mobile.value) {
        field.value?.focus({ preventScroll: true });
    }
});

// An answer to one message, asked for on it (ChatMessage); it goes into that message's thread, so it starts no topic.
const answer = (message: S2sThreadMessage): void => {
    topical.value = false;
    subject.value = ``;
    answers.value = message;
    field.value?.focus();
};
const dropAnswer = (): void => {
    answers.value = undefined;
    field.value?.focus();
};
const onEscape = (event: KeyboardEvent): void => {
    if (answers.value !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        dropAnswer();
    }
};

const openTopic = async (): Promise<void> => {
    topical.value = true;
    answers.value = undefined;
    await nextTick();
    subjectField.value?.focus();
};
const closeTopic = (): void => {
    topical.value = false;
    subject.value = ``;
    field.value?.focus();
};

// The box is the contact's own for as long as it is mounted (Conversation is drawn per contact).
const writing = useSayWriting(props.to);

// A send the outbox took closes the topic it started and brings the conversation to it: heard from the run, so a
// composer opened while the send was out (on coming back to the contact) does it as well as the one that pressed Send.
watch(result, (ended) => {
    if (ended?.state === `queued`) {
        topical.value = false;
        writing.sent();
        emit(`sent`);
    }
});
const submit = async (): Promise<void> => {
    if ((await send())?.state === `queued`) {
        field.value?.focus();
    }
};
// Enter sends, as in any chat; Shift+Enter is a new line, and a key that ends an input method's composition is the IME's.
const onEnter = (event: KeyboardEvent): void => {
    if (event.shiftKey || event.isComposing || mobile.value) {
        return;
    }
    event.preventDefault();
    void submit();
};

const onUp = (event: KeyboardEvent): void => {
    if (text.value === `` && files.value.length === 0) {
        event.preventDefault();
        emit(`editLast`);
    }
};

// The keys, said while the field is in use on a keyboard: where Shift+Enter lives is the one thing nobody can guess.
const focused = ref(false);
const hinted = computed(() => focused.value && !mobile.value);

// What the send ended on, when it did not simply go: refused in words, or held for a person's yes.
const notice = computed((): NoticeModel | undefined => {
    if (failure.value !== undefined) {
        return failure.value;
    }
    if (problem.value !== undefined) {
        return { tone: `warning`, title: problem.value };
    }
    const ended = result.value;
    if (ended === undefined || ended.state === `queued`) {
        return undefined;
    }
    return ended.state === `refused`
        ? { tone: `danger`, title: t(`sandbox.contacts.composer.refused`), detail: ended.reason }
        : { tone: `info`, title: t(`sandbox.contacts.composer.asked`), detail: ended.reason };
});

defineExpose({ addFiles, answer, focus: () => field.value?.focus({ preventScroll: true }) });
</script>

<template>
    <div class="@container flex flex-col gap-2">
        <Notice v-if="notice" :of="notice" />
        <form class="ui-field-shell composer-frame relative flex flex-col rounded-2xl border-line-strong bg-overlay shadow-sm" data-composer @submit.prevent="submit">
            <!-- A new topic heads the box: its subject is the first thing the contact reads of the thread it starts. -->
            <div v-if="topical" class="flex items-center gap-2 border-b border-line-subtle py-1 pl-4 pr-1.5" data-topic-line>
                <span class="shrink-0 text-2xs font-medium text-muted">{{ t(`sandbox.contacts.chat.newTopic`) }}</span>
                <input
                    ref="subjectField"
                    v-model="subject"
                    type="text"
                    autocomplete="off"
                    maxlength="200"
                    :placeholder="t(`sandbox.contacts.chat.topicPlaceholder`)"
                    :aria-label="t(`sandbox.contacts.composer.subject`)"
                    class="field-bare min-w-0 flex-1 py-1.5 font-medium"
                    data-topic-field
                    @keydown.enter.prevent="field?.focus()"
                    @keydown.esc.prevent="closeTopic"
                />
                <button
                    type="button"
                    class="composer-ghost size-7 shrink-0"
                    :aria-label="t(`sandbox.contacts.chat.noTopic`)"
                    v-tooltip.top="t(`sandbox.contacts.chat.noTopic`)"
                    @click="closeTopic"
                >
                    <Icon name="times" class="text-xs" />
                </button>
            </div>
            <!-- What is being answered stands right over the answer. -->
            <div v-if="answers" class="flex items-center gap-2 pt-1.5 pr-1.5 pl-4" data-answering>
                <MessageQuote :message="answers" :contact-name="contactName" class="flex-1" />
                <button
                    type="button"
                    class="composer-ghost size-7 shrink-0"
                    :aria-label="t(`sandbox.contacts.composer.dropAnswer`)"
                    v-tooltip.top="t(`sandbox.contacts.composer.dropAnswer`)"
                    @click="dropAnswer"
                >
                    <Icon name="times" class="text-xs" />
                </button>
            </div>
            <ul v-if="files.length > 0" class="flex flex-wrap gap-1.5 px-3 pt-3" data-composer-files>
                <li
                    v-for="file in files"
                    :key="file.name"
                    class="flex h-9 max-w-64 items-center gap-2 rounded-lg border border-line-subtle bg-card pr-1 text-xs text-content"
                    :class="previewOf(file) ? `pl-1` : `pl-2.5`"
                    data-composer-file
                >
                    <ChatImageThumb v-if="previewOf(file)" :src="previewOf(file)!" :alt="file.name" size="h-7 w-7" @error="onUndrawn(file)" />
                    <span class="flex min-w-0 flex-1 items-baseline gap-2">
                        <Icon v-if="!previewOf(file)" :name="iconForEntry(file.name, `file`)" class="shrink-0" :class="explorerColorClass(file.name, `file`, false)" />
                        <span class="truncate">{{ file.name }}</span>
                        <span class="shrink-0 text-2xs text-subtle tabular-nums">{{ formatBytes(file.size) }}</span>
                    </span>
                    <button type="button" :class="ui.iconButton({ size: `xs` })" :aria-label="t(`sandbox.contacts.composer.removeFile`, { name: file.name })" @click="removeFile(file.name)">
                        <Icon name="times" class="text-2xs" />
                    </button>
                </li>
            </ul>
            <textarea
                ref="field"
                v-model="text"
                rows="1"
                :placeholder="t(`sandbox.contacts.chat.writeTo`, { name: contactName })"
                :aria-label="t(`sandbox.contacts.composer.message`)"
                class="field-bare block max-h-[45vh] w-full resize-none px-4 pb-2 leading-relaxed md:text-xs"
                :class="answers ? `pt-1` : `pt-3`"
                @input="writing.wrote(text)"
                @keydown.enter="onEnter"
                @keydown.up.exact="onUp"
                @keydown.esc="onEscape"
                @paste="paste"
                @focus="focused = true"
                @blur="focused = false"
            />
            <div class="flex items-center gap-1 px-2 pb-2">
                <AttachFiles :label="t(`sandbox.contacts.composer.attach`)" :computers="canSendTo" @files="pick" @computer-files="pickElsewhere" />
                <button
                    v-if="!topical"
                    type="button"
                    class="composer-ghost h-8 shrink-0 gap-1.5 px-2.5 text-2xs font-medium max-md:h-11"
                    :aria-label="t(`sandbox.contacts.chat.newTopic`)"
                    data-new-topic
                    @click="openTopic"
                >
                    <span class="flex items-baseline gap-1.5">
                        <Icon name="comments" />
                        <span>{{ t(`sandbox.contacts.chat.newTopic`) }}</span>
                    </span>
                </button>
                <ToChat v-if="there.length > 0" v-model="chat" :chats="there" :answered="answered" />
                <span v-if="hinted" class="ml-auto truncate pl-2 text-2xs text-subtle @max-md:hidden" data-composer-hint>{{ t(`sandbox.contacts.composer.keys`) }}</span>
                <Button
                    type="submit"
                    tier="accent"
                    class="composer-send shrink-0"
                    :class="hinted ? `ml-auto @md:ml-2` : `ml-auto`"
                    :disabled="!ready || sending"
                    :aria-label="t(`sandbox.contacts.composer.send`)"
                    v-tooltip.top="t(`sandbox.contacts.composer.send`)"
                    data-send
                >
                    <ProgressRing v-if="sending && progress !== undefined && progress < 100" :value="progress" :size="16" tint-track />
                    <Icon v-else :name="sending ? `spinner` : `send`" class="text-sm" :class="sending ? `animate-spin` : ``" />
                </Button>
            </div>
        </form>
    </div>
</template>
