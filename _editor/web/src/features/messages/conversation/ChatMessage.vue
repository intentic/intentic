<script setup lang="ts">
import { attestationText, type S2sMessageSendOutcome, type S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { explorerColorClass, iconForEntry, Notice, type NoticeModel, ui, useDevice } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { formatBytes, formatClock } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import type { ByLine } from "../../../models/messages/conversations";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { vouchFacts } from "../../../models/messages/attestations";
import { deliveryMark, givenToAgent } from "../../../models/messages/messagesView";
import { META_ROOM, picturesNamed, shapeOf, writesMarkdown } from "../../../models/messages/rich/messageMarkdown";
import { pagesOf } from "../../../models/messages/rich/messagePages";
import { pictureType } from "../../../models/messages/messagePictures";
import { composeAgent } from "../../../models/fleet/agentActions";
import { operationAt } from "../../../workbench/operations/operations";
import AttestationMessage from "./AttestationMessage.vue";
import MessagePage from "./MessagePage.vue";
import MessagePictures from "./MessagePictures.vue";
import MessageWords from "./MessageWords.vue";
import TakeFiles from "./TakeFiles.vue";
import { resendKey, resendMessage } from "./useComposer";

// ONE MESSAGE in a conversation: received ones on the reading edge on a plain fill, sent ones tinted on the far edge. A run
// of messages from one side reads as one block, as chat apps draw them: the corners where its bubbles meet are tight, and
// so is each one's tail (`opens`). In a conversation with one contact nobody's name is needed, so a sent
// run says only who here sent it when that was not the reader (an agent, linked to its conversation, or another person);
// a report, a key change or an attestation says what kind it is. The words are another sandbox's: what a person or an
// agent wrote is drawn as markdown under rules stricter than any other surface's (messageMarkdown.ts: nothing fetched, no
// link into this app), every other kind's line as plain text, and a message with a table, code or headings takes the
// column's width rather than a bubble's. Its pictures stand over the words as thumbnails that float large on hover and
// open full size on a press (MessagePictures, as the agent chat draws a prompt's), or in the words where they name them;
// a web page among its files opens in the conversation on a press, sealed (MessagePage), from a contact that is accepted;
// its other files, each with its kind's glyph, download one by one under them, and a received message's files can be
// copied into a folder of the workspace (a collaborator's, as the daemon floors the take). Its time and a mark of how it
// stands sit in the bubble's corner, on the words' last line where there is room: a clock while it waits to be delivered,
// one tick once the contact's sandbox took it, two once the contact read it. What needs a look is said in words under
// the bubble, as a chat app says "Not delivered": still waiting and how often it was tried, or what went wrong, with
// Send again for words alone (files are not kept to send twice). A received message starts nothing here by itself, so
// one a contact wrote offers the way to give it to an agent, in the free margin beside its foot where the reading ends
// (one as wide as the column keeps that margin free): at rest on the newest one received, the likeliest to be acted on,
// and on the others while under the pointer (always, faintly, on a phone), as the agent chat shows a prompt's pencil.

const props = defineProps<{
    message: S2sThreadMessage;
    /** For one sent: the contact has read it, or one after it. */
    read: boolean;
    /** Who here sent the run it opens, when that is worth saying. */
    by: ByLine | undefined;
    /** It opens its run: the corner where it meets the one before is the bubble's own. */
    opens?: boolean;
    contactName: string;
    /** The contact still takes messages, so one not delivered can be sent again. */
    canResend: boolean;
    /** Its thread's subject, which names it to an agent where it carries none of its own. */
    topic?: string | undefined;
    /** The newest one received: the one a reader is most likely to act on, so its way to an agent shows at rest. */
    newest?: boolean;
    /** The contact is accepted, its key the one this sandbox trusts: a page it sent may be opened here. */
    trusted: boolean;
}>();
const emit = defineEmits<{ resent: [] }>();

const t = useT();
const api = useMessagesApi();
const { tier, canDrive } = useTier();
const { mobile } = useDevice();

const out = computed(() => props.message.direction === `out`);
const at = computed(() => formatClock(props.message.receivedAt ?? props.message.sentAt));
// What else than a message it is, by the kind's family: a report, a task's traffic, a contact's own, a key change, a receipt.
const kindWord = computed((): string | undefined => {
    switch (props.message.kind.split(`.`)[0]) {
        case `report`:
            return t(`sandbox.messages.kinds.report`);
        case `task`:
            return t(`sandbox.messages.kinds.task`);
        case `contact`:
            return t(`sandbox.messages.kinds.contact`);
        case `identity`:
            return t(`sandbox.messages.kinds.identity`);
        case `receipt`:
            return t(`sandbox.messages.kinds.receipt`);
        case `attestation`:
            return props.message.kind === `attestation.request` ? t(`sandbox.messages.kinds.attestationRequest`) : t(`sandbox.messages.kinds.attestation`);
        default:
            return undefined;
    }
});

const attestation = computed(() => props.message.kind.startsWith(`attestation.`));
// The words to draw: none for an attestation's line that only names its claims, which are drawn themselves.
const words = computed((): string => {
    const { claims, attestation: vouch, text } = props.message;
    const claimed = claims ?? (vouch === undefined ? undefined : vouchFacts(vouch)?.claims);
    return attestation.value && claimed !== undefined && text === attestationText(claimed) ? `` : text;
});
// Words a person or an agent wrote are markdown; the line any other kind is shown by is drawn as it stands.
const marked = computed(() => writesMarkdown(props.message.kind));
const shape = computed(() => (marked.value ? shapeOf(words.value) : { wide: false, endsOnLine: true }));

const mark = computed(() => deliveryMark(props.message));
// The state in words: under the bubble for one waiting or not delivered, which the reader may act on; as the ticks' label
// otherwise.
const deliveryWords = computed((): string | undefined => {
    const delivery = props.message.delivery;
    switch (mark.value) {
        case `queued`:
            return [t(`sandbox.messages.delivery.queued`), ...(delivery && delivery.attempts > 0 ? [t(`sandbox.messages.delivery.attempts`, { count: delivery.attempts }, delivery.attempts)] : [])].join(` · `);
        case `undelivered`:
            return [t(`sandbox.messages.delivery.undelivered`), ...(delivery?.reason === undefined ? [] : [delivery.reason])].join(` · `);
        case `sent`:
            return props.read ? t(`sandbox.messages.delivery.read`) : t(`sandbox.messages.delivery.sent`);
        default:
            return undefined;
    }
});

// GIVEN TO AN AGENT as a prompt left in the composer, not sent: it names the message by what `messages show` takes, so the
// agent reads the contact's words as another sandbox's, never as the reader's own, and the reader says what to do with
// them before it goes.
const givable = computed(() => canDrive.value && givenToAgent(props.message));
const giveToAgent = (): void => {
    const { id, thread } = props.message;
    const named = { name: props.contactName, thread, message: id };
    const subject = (props.message.subject ?? props.topic ?? ``).trim();
    composeAgent(subject === `` ? t(`sandbox.messages.act.prompt`, named) : t(`sandbox.messages.act.promptOn`, { ...named, subject }));
};

// One file, read whole into the tab and saved under its own name; the object URL held a beat past the click.
const HOLD_MS = 10_000;
const fetching = ref<string>();
const notice = shallowRef<ReturnType<typeof noticeFrom>>();
const download = async (name: string): Promise<void> => {
    fetching.value = name;
    notice.value = undefined;
    try {
        const url = URL.createObjectURL(await api.file(props.message.id, name));
        const anchor = document.createElement(`a`);
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), HOLD_MS);
    } catch (error) {
        notice.value = noticeFrom(error, t(`sandbox.messages.thread.downloadFailed`, { name }));
    } finally {
        fetching.value = undefined;
    }
};

// Its files split by how they are drawn: pictures this window draws as pictures, and the rest (with any picture whose
// bytes could not be read or drawn) as files to download.
const unreadable = ref<ReadonlySet<string>>(new Set());
const pictures = computed(() => props.message.attachments.filter((file) => pictureType(file.name) !== undefined && !unreadable.value.has(file.name)).map((file) => file.name));
// The ones the words name are drawn where they are named; the rest stand over the words.
const inWords = computed(() => (marked.value ? picturesNamed(words.value).filter((name) => pictures.value.includes(name)) : []));
const thumbnails = computed(() => pictures.value.filter((name) => !inWords.value.includes(name)));
// A web page among its files opens here: one sent from here, or one from a contact this sandbox has accepted.
const pages = computed(() => pagesOf(props.message, props.trusted));
const files = computed(() => props.message.attachments.filter((file) => !pictures.value.includes(file.name) && !pages.value.includes(file)));
// Every file's name: what a page may name beside itself.
const names = computed(() => props.message.attachments.map((file) => file.name));
const openPages = ref<ReadonlySet<string>>(new Set());
const onPage = (name: string, open: boolean): void => {
    const next = new Set(openPages.value);
    if (open) {
        next.add(name);
    } else {
        next.delete(name);
    }
    openPages.value = next;
};
// What wants the column's width rather than a bubble's: words with a table, code or headings, and a page once opened.
const wide = computed(() => shape.value.wide || openPages.value.size > 0);
const onUnreadable = (name: string): void => {
    unreadable.value = new Set(unreadable.value).add(name);
};

const takes = computed(() => !out.value && props.message.attachments.length > 0 && tierAtLeast(tier.value, `collaborator`));
// Words alone end on their own last line, where the time fits beside them (a spacer as wide as it keeps the room);
// anything under the words (files, claims, a take) puts it on a line of its own at the foot. Pictures stand over them.
const inlineMeta = computed(
    () => words.value !== `` && shape.value.endsOnLine && !attestation.value && !takes.value && files.value.length === 0 && pages.value.length === 0,
);
const flagged = computed(() => mark.value === `queued` || mark.value === `undelivered`);
// How wide the corner's time and mark are, which the words' last line leaves free.
const metaRoom = computed(() => ({ [META_ROOM]: mark.value === `sent` || flagged.value ? `3.5rem` : `2.5rem` }));
// The bubble's corners: the side it speaks from is tight where it meets its run's other bubbles and at its tail.
const bubble = computed(() => {
    const opens = props.opens ?? true;
    if (out.value) {
        return [`rounded-br-md bg-primary-tint`, opens ? `` : `rounded-tr-md`];
    }
    return [`rounded-bl-md bg-card shadow-xs ring-1 ring-line-subtle`, opens ? `` : `rounded-tl-md`];
});

// Words not delivered go again as a new message in the same thread; the one that failed stays, marked, as it happened.
// The resend is a kept run in the operations ledger (useComposer.ts `resendMessage`), not this bubble's: the bubble is
// drawn again whenever the conversation is, so a flag of its own forgot a resend still out (Send again lit beside it)
// and one that went (Send again offered a second time). Once the outbox took the words, or holds them for a person's
// yes, they are on their way as a message of their own, and this one is not offered again; refused or failed, it is.
const resendRun = computed(() => operationAt<S2sMessageSendOutcome>(resendKey(props.message.id)));
const resending = computed(() => resendRun.value?.state === `running`);
const resent = computed(() => resendRun.value?.state === `done` && resendRun.value.value?.state !== `refused`);
const resendable = computed(
    () => !resent.value && mark.value === `undelivered` && props.canResend && props.message.kind === `message` && props.message.attachments.length === 0,
);
const resendNotice = computed((): NoticeModel | undefined => {
    const run = resendRun.value;
    if (run?.state === `failed`) {
        return run.failure;
    }
    const outcome = run?.state === `done` ? run.value : undefined;
    if (outcome === undefined || outcome.state === `queued`) {
        return undefined;
    }
    return outcome.state === `refused`
        ? { tone: `danger`, title: t(`sandbox.messages.composer.refused`), detail: outcome.reason }
        : { tone: `info`, title: t(`sandbox.messages.composer.asked`), detail: outcome.reason };
});
const resend = (): void => {
    notice.value = undefined;
    void resendMessage(api, props.message);
};
watch(() => resendRun.value?.value?.state, (state) => {
    if (state === `queued`) {
        emit(`resent`);
    }
});
// What to say under it: a download that failed, else how a resend ended when it did not simply go.
const said = computed(() => notice.value ?? resendNotice.value);
</script>

<template>
    <article
        class="group/message flex flex-col"
        :class="[out ? `ml-auto items-end` : `mr-auto items-start`, wide ? `w-full` : `max-w-[85%]`, wide && givable ? `pr-9` : ``]"
        :data-message="message.id"
        :data-direction="message.direction"
    >
        <p v-if="by || message.as || kindWord" class="flex items-baseline gap-1.5 px-1 pb-1 text-2xs text-subtle">
            <RouterLink v-if="by?.to" :to="by.to" class="font-medium text-muted hover:text-content hover:underline" data-by>{{ by.text }}</RouterLink>
            <span v-else-if="by" class="font-medium text-muted" data-by>{{ by.text }}</span>
            <span v-if="message.as">{{ t(`sandbox.messages.thread.as`, { person: message.as }) }}</span>
            <span v-if="kindWord" class="rounded bg-overlay px-1 text-muted">{{ kindWord }}</span>
        </p>
        <div class="relative flex min-w-0 max-w-full flex-col gap-2 rounded-2xl px-3.5 py-2" :class="[bubble, wide ? `w-full` : ``]" :style="metaRoom">
            <MessagePictures v-if="thumbnails.length > 0" :message="message.id" :pictures="thumbnails" class="pt-1.5" @unreadable="onUnreadable" />
            <MessageWords v-if="words && marked" :message="message.id" :text="words" :pictures="inWords" :room="inlineMeta" @unreadable="onUnreadable" />
            <p v-else-if="words" class="whitespace-pre-wrap break-words text-sm leading-relaxed text-content">{{ words }}<span v-if="inlineMeta" aria-hidden="true" class="inline-block w-(--message-meta-room)" /></p>
            <AttestationMessage v-if="attestation" :message="message" :contact-name="contactName" />
            <MessagePage
                v-for="page in pages"
                :key="page.name"
                :message="message.id"
                :name="page.name"
                :size="page.size"
                :beside="names"
                :from="out ? undefined : contactName"
                :busy="fetching !== undefined"
                @open="onPage(page.name, $event)"
                @download="download(page.name)"
            />
            <ul v-if="files.length > 0" class="flex flex-wrap gap-1.5">
                <li v-for="file in files" :key="file.name">
                    <button
                        type="button"
                        :class="ui.chip({ size: `sm` }, `max-w-64`)"
                        :disabled="fetching !== undefined"
                        :aria-label="t(`sandbox.messages.thread.download`, { name: file.name })"
                        data-attachment
                        @click="download(file.name)"
                    >
                        <Icon
                            :name="fetching === file.name ? `spinner` : iconForEntry(file.name, `file`)"
                            class="size-3.5 shrink-0"
                            :class="fetching === file.name ? `animate-spin text-muted` : explorerColorClass(file.name, `file`, false)"
                        />
                        <span class="truncate">{{ file.name }}</span>
                        <span class="shrink-0 tabular-nums text-subtle">{{ formatBytes(file.size) }}</span>
                    </button>
                </li>
            </ul>
            <TakeFiles v-if="takes" :message="message.id" :contact-name="contactName" />
            <!-- Its time and how it stands, in the bubble's corner as a chat app has them: on the words' last line when it fits. -->
            <p
                class="flex items-center justify-end gap-1 text-2xs leading-none tabular-nums"
                :class="[mark === `undelivered` ? `text-danger` : `text-subtle`, inlineMeta ? `absolute bottom-2.5 right-3` : `-mt-1`]"
                :data-delivery="read ? `read` : mark"
            >
                <span>{{ at }}</span>
                <Icon v-if="mark === `undelivered`" name="exclamation-triangle" class="size-3" />
                <Icon v-else-if="mark === `queued`" name="clock" class="size-3" />
                <span v-else-if="mark === `sent`" v-tooltip.bottom="deliveryWords" class="inline-flex items-center" :class="read ? `text-primary` : ``" :aria-label="deliveryWords">
                    <Icon name="check" class="size-3" />
                    <Icon v-if="read" name="check" class="-ml-1.5 size-3" />
                </span>
            </p>
            <!-- Its box starts at the bubble's own edge, so the pointer never leaves the message on its way to the press. -->
            <span v-if="givable" class="absolute bottom-0 left-full pl-1 transition-opacity" :class="newest ? `` : mobile ? `opacity-40` : `opacity-0 focus-within:opacity-100 group-hover/message:opacity-100`">
                <button
                    v-tooltip.right="{ title: t(`sandbox.messages.act.label`), note: t(`sandbox.messages.act.note`) }"
                    type="button"
                    :class="ui.iconButton({ size: `md`, tone: `subtle` })"
                    :aria-label="t(`sandbox.messages.act.label`)"
                    data-give-to-agent
                    @click="giveToAgent"
                >
                    <Icon name="sparkles" class="text-sm" />
                </button>
            </span>
        </div>
        <!-- What about it needs a look, said under it: still on its way, or not delivered and why, with the way to send it again. -->
        <p v-if="flagged" class="flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 px-1 pt-1 text-right text-2xs" :class="mark === `undelivered` ? `text-danger` : `text-subtle`" data-delivery-words>
            <span>{{ deliveryWords }}</span>
            <button v-if="resendable" type="button" :class="ui.textButton({ tone: `link`, size: `xs`, flush: true }, `font-medium`)" :disabled="resending" data-resend @click="resend">
                <Icon :name="resending ? `spinner` : `refresh`" :class="resending ? `animate-spin` : ``" />{{ t(`sandbox.messages.chat.resend`) }}
            </button>
        </p>
        <Notice v-if="said" :of="said" class="mt-1" />
    </article>
</template>
