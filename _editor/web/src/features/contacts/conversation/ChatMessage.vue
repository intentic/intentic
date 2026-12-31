<script setup lang="ts">
import { attestationText, type S2sMessageSendOutcome, type S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { type ActionItem, ActionSheet, Avatar, Notice, type NoticeModel, ui, useDevice } from "@intentic/ui";
import { useCopied } from "@intentic/ui/clipboard";
import { formatBytes, formatClock, formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import { useTier } from "../../../client/sandbox/useTier";
import ReactionPicker from "../../../components/reactions/ReactionPicker.vue";
import { agentStandingMeta } from "../../../models/agent-status/agentStatus-meta";
import { vouchFacts } from "../../../models/contacts/attestations";
import type { ByLine } from "../../../models/contacts/conversations";
import { BAR_REACTIONS, MESSAGE_REACTIONS, reactionsServed, SHEET_REACTIONS, useReactions } from "../../../models/contacts/live/messageChanges";
import { pictureType } from "../../../models/contacts/messagePictures";
import { useMessagesApi } from "../../../models/contacts/messagesApi";
import { agentOn, giveToAgent, giveToChat } from "../../../models/contacts/messageAgent";
import { deliveryMark, givenToAgent } from "../../../models/contacts/contactsView";
import { picturesNamed, writesMarkdown } from "../../../models/contacts/rich/messageMarkdown";
import { useSaveFile } from "../../../models/contacts/rich/messageSaves";
import { messageSend } from "../../../models/send-to/messageFiles";
import { operationAt } from "../../../workbench/operations/operations";
import ChatPick from "../chats/ChatPick.vue";
import HeardBy from "../chats/HeardBy.vue";
import AttestationMessage from "./AttestationMessage.vue";
import MessageFiles from "./files/MessageFiles.vue";
import MessageBar from "./MessageBar.vue";
import MessageChanges from "./MessageChanges.vue";
import MessageEditor from "./MessageEditor.vue";
import MessageQuote from "./MessageQuote.vue";
import MessageReactions from "./MessageReactions.vue";
import MessageStanding from "./MessageStanding.vue";
import MessageWords from "./MessageWords.vue";
import { resendKey, resendMessage } from "./useComposer";
import { useSwipeToReply } from "./useSwipeToReply";

// ONE MESSAGE in a conversation, drawn as the agent chat draws its own two voices. What the contact wrote is prose on the
// page, in the transcript's type, under its face, its name and the moment, said once for a run of messages; what went
// from here is the transcript's own prompt bubble on the far edge, its time and how it stands in the margin beside it.
// A report, a key change or an attestation says what it is beside the name; a sent run says who here sent it only when
// that was not the reader. The words are another sandbox's: what a person or an agent wrote is drawn as markdown under
// rules stricter than any other surface's (messageMarkdown.ts), every other kind's line as plain text. Its files stand
// under its words, each drawn or played where it stands when it can be (MessageFiles), never inside the bubble.
//
// The reactions either side left stand under it all, and new words a sent one was given take the place of the old, marked.
//
// What can be done with it floats over its corner under the pointer (MessageBar): react to it, answer it, reword it when it
// is the reader's own, copy its words, give it to an agent, send its files on. The newest one received says two of those in
// words under it, to answer it and to give it to an agent, since a received message starts nothing here by itself and that
// is where the reading ends. One an agent has says how that agent stands, however old it is, and the same press opens its
// chat rather than starting a second (messageAgent.ts). It can go to a chat already here the same way, and where chats
// heard it by themselves (it answers one, or one follows the contact) they are named under it. On a phone a long press opens the same list, and a drag to the
// right answers.

const props = defineProps<{
    message: S2sThreadMessage;
    /** For one sent: the contact has read it, or one after it. */
    read: boolean;
    /** Who here sent the run it opens, when that is worth saying. */
    by: ByLine | undefined;
    /** Where it stands in its run: whose it is is said at the first, how it stands at the last. */
    opens: boolean;
    closes: boolean;
    /** Which chats here heard it is said under it. */
    heard: boolean;
    /** The message it answers, when that is not the one right before it. */
    answers: S2sThreadMessage | undefined;
    contactName: string;
    /** The contact's face, as the list and the header draw it. */
    face: { readonly src?: string | undefined };
    /** The contact still takes messages: this one can be answered, and one not delivered sent again. */
    canReply: boolean;
    /** The conversation ends on it and it was received: what to do with it is said under it. */
    newest: boolean;
    /** The contact is accepted, its key the one this sandbox trusts: a page or a document it sent may be opened here. */
    trusted: boolean;
    /** The reader sent it and may give it new words. */
    editable: boolean;
    /** It is being reworded. */
    editing: boolean;
}>();
const emit = defineEmits<{ resent: []; reply: [message: S2sThreadMessage]; find: [message: string]; edit: []; edited: [] }>();

const t = useT();
const api = useMessagesApi();
const { tier, canDrive } = useTier();
const { mobile } = useDevice();

const out = computed(() => props.message.direction === `out`);
const at = computed(() => props.message.receivedAt ?? props.message.sentAt);
// What else than a message it is, by the kind's family: a report, a task's traffic, a contact's own, a key change, a receipt.
const kindWord = computed((): string | undefined => {
    switch (props.message.kind.split(`.`)[0]) {
        case `report`:
            return t(`sandbox.contacts.kinds.report`);
        case `task`:
            return t(`sandbox.contacts.kinds.task`);
        case `contact`:
            return t(`sandbox.contacts.kinds.contact`);
        case `identity`:
            return t(`sandbox.contacts.kinds.identity`);
        case `receipt`:
            return t(`sandbox.contacts.kinds.receipt`);
        case `attestation`:
            return props.message.kind === `attestation.request` ? t(`sandbox.contacts.kinds.attestationRequest`) : t(`sandbox.contacts.kinds.attestation`);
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

const mark = computed(() => deliveryMark(props.message));
const flagged = computed(() => mark.value === `queued` || mark.value === `undelivered`);
// What about it needs a look, in words under it: still on its way and how often it was tried, or why it did not go.
const deliveryWords = computed((): string => {
    const delivery = props.message.delivery;
    if (mark.value === `undelivered`) {
        return [t(`sandbox.contacts.delivery.undelivered`), ...(delivery?.reason === undefined ? [] : [delivery.reason])].join(` · `);
    }
    if (delivery?.sentBytes !== undefined) {
        const total = props.message.attachments.reduce((sum, file) => sum + file.size, 0);
        return t(`sandbox.contacts.delivery.sending`, { sent: formatBytes(delivery.sentBytes), total: formatBytes(total) });
    }
    return [t(`sandbox.contacts.delivery.queued`), ...(delivery && delivery.attempts > 0 ? [t(`sandbox.contacts.delivery.attempts`, { count: delivery.attempts }, delivery.attempts)] : [])].join(` · `);
});

// Its files: the pictures the words name are drawn there, the rest under them; one that would not draw is a file to save.
const unreadable = ref<ReadonlySet<string>>(new Set());
const onUnreadable = (name: string): void => {
    unreadable.value = new Set(unreadable.value).add(name);
};
const inWords = computed(() =>
    marked.value
        ? picturesNamed(words.value).filter((name) => pictureType(name) !== undefined && !unreadable.value.has(name) && props.message.attachments.some((file) => file.name === name))
        : [],
);
const under = computed(() => props.message.attachments.length > inWords.value.length);

// WHAT CAN BE DONE WITH IT. Given to an agent it is a prompt left unsent in a chat of its own (messageAgent.ts), and once
// it has been, the way back to that draft or that agent.
const agent = computed(() => (givenToAgent(props.message) ? agentOn(props.message) : undefined));
const standing = computed(() => {
    if (agent.value === undefined) {
        return undefined;
    }
    const meta = agentStandingMeta(agent.value);
    return { ...meta, words: t(`sandbox.contacts.act.standing`, { state: meta.label }) };
});
const toAgent = (): void => giveToAgent(props.message, props.contactName);
const reachedChat = computed(() => props.message.heardBy?.some(({ how }) => how !== `held`) === true);
// Given to a chat already here: picked from a list that hangs off the press.
const chatOpen = ref(false);
const chatFrom = shallowRef<HTMLElement>();
const pickChat = async (from: HTMLElement): Promise<void> => {
    chatFrom.value = from;
    await nextTick();
    chatOpen.value = true;
};
const { copied, copy } = useCopied();

// Reactions: a press on a chip, on the bar's few, or on one from the picker, which hangs off the press that opened it.
const { chips, worn, press, failure: reactFailure } = useReactions(() => props.message);
const reacts = computed(() => props.canReply && props.message.kind === `message` && mark.value !== `undelivered` && reactionsServed());
const pickOpen = ref(false);
const pickFrom = shallowRef<HTMLElement>();
// Opened once it is mounted on its press: a panel mounted open is never placed.
const openPicker = async (from: HTMLElement): Promise<void> => {
    pickFrom.value = from;
    await nextTick();
    pickOpen.value = true;
};
const pick = (emoji: string): void => {
    pickOpen.value = false;
    void press(emoji);
};
// On a phone's sheet each is a press like the rows under it: run once the sheet has gone.
const asAction = (emoji: string): ActionItem => ({ id: `react-${emoji}`, label: emoji, icon: `face-smile`, run: () => void press(emoji) });
const more = computed((): ActionItem => ({ id: `react-more`, label: t(`agents.agentReactions.addReaction`), icon: `face-smile`, run: openPicker }));

// Its files, on to somewhere: another sandbox, a contact, or this sandbox's own Downloads.
const sendFiles = computed(() => messageSend(props.message.id, props.message.attachments));

const written = computed(() => marked.value && (words.value !== `` || props.message.attachments.length > 0));
const answer = computed(() => (props.canReply && written.value ? (): void => emit(`reply`, props.message) : undefined));
const actions = computed((): ActionItem[] => [
    ...(answer.value === undefined ? [] : [{ id: `reply`, label: t(`sandbox.contacts.act.reply`), icon: `reply` as const, run: answer.value }]),
    ...(props.editable ? [{ id: `edit`, label: t(`ui.action.edit`), icon: `pencil` as const, run: () => emit(`edit`) }] : []),
    ...(canDrive.value && givenToAgent(props.message)
        ? [
              {
                  id: `agent`,
                  label: standing.value === undefined ? t(`sandbox.contacts.act.label`) : t(`sandbox.contacts.act.open`),
                  note: standing.value?.label ?? t(`sandbox.contacts.act.note`),
                  icon: `sparkles` as const,
                  run: toAgent,
              },
              { id: `chat`, label: t(`sandbox.contacts.act.toChat`), note: t(`sandbox.contacts.act.note`), icon: `comments` as const, run: pickChat },
          ]
        : []),
    ...(words.value === ``
        ? []
        : [
              {
                  id: `copy`,
                  label: copied.value ? t(`ui.action.copied`) : t(`ui.action.copy`),
                  icon: copied.value ? (`check` as const) : (`copy` as const),
                  run: (from: HTMLElement) => void copy(words.value, from),
              },
          ]),
    ...(sendFiles.value === undefined ? [] : [{ id: `send`, label: t(`sendTo.title`), icon: `send` as const, run: sendFiles.value }]),
]);
// Said under the newest one: the two answers to it, less the agent's once one has it or a chat heard it, which is said there.
const offered = computed(() =>
    props.newest
        ? actions.value.filter((action) => action.id === `reply` || (action.id === `agent` && standing.value === undefined && !reachedChat.value))
        : [],
);

// On a phone: the list as a sheet on a long press, and a drag to the right that answers.
const root = useTemplateRef<HTMLElement>(`root`);
const body = useTemplateRef<HTMLElement>(`body`);
const swipeMark = useTemplateRef<HTMLElement>(`swipeMark`);
const sheetOpen = ref(false);
const swipe = useSwipeToReply(body, swipeMark, () => answer.value);
// Neither while it is reworded: a finger there is moving the caret.
const touched = computed(() => mobile.value && !props.editing);
const onLongpress = computed(() => (touched.value && (actions.value.length > 0 || reacts.value) ? (): void => void (sheetOpen.value = true) : undefined));

// Words not delivered go again as a new message in the same thread; the one that failed stays, marked, as it happened.
// The resend is a kept run in the operations ledger (useComposer.ts `resendMessage`), not this message's: it is drawn
// again whenever the conversation is, so a flag of its own forgot a resend still out (Send again lit beside it) and one
// that went (Send again offered a second time). Once the outbox took the words, or holds them for a person's yes, they
// are on their way as a message of their own, and this one is not offered again; refused or failed, it is.
const resendRun = computed(() => operationAt<S2sMessageSendOutcome>(resendKey(props.message.id)));
const resending = computed(() => resendRun.value?.state === `running`);
const resent = computed(() => resendRun.value?.state === `done` && resendRun.value.value?.state !== `refused`);
const resendable = computed(
    () => !resent.value && mark.value === `undelivered` && props.canReply && props.message.kind === `message` && props.message.attachments.length === 0,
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
        ? { tone: `danger`, title: t(`sandbox.contacts.composer.refused`), detail: outcome.reason }
        : { tone: `info`, title: t(`sandbox.contacts.composer.asked`), detail: outcome.reason };
});
const resend = (): void => {
    void resendMessage(api, props.message);
};
watch(() => resendRun.value?.value?.state, (state) => {
    if (state === `queued`) {
        emit(`resent`);
    }
});
// What to say under it: a file of its that was not saved, else how a resend ended when it did not simply go.
const { failure: saveFailure } = useSaveFile(() => props.message.id);
const said = computed(() => saveFailure.value ?? resendNotice.value ?? reactFailure.value);
</script>

<template>
    <article
        ref="root"
        v-longpress="onLongpress"
        class="group/message relative max-w-full"
        :class="touched && answer ? `touch-pan-y touch-pinch-zoom` : ``"
        :data-message="message.id"
        :data-direction="message.direction"
        v-on="touched ? swipe : {}"
    >
        <span v-if="mobile && answer" ref="swipeMark" class="pointer-events-none absolute inset-y-0 left-0 flex w-10 items-center justify-center text-link opacity-0" aria-hidden="true">
            <Icon name="reply" class="text-base" />
        </span>
        <div ref="body" class="relative flex min-w-0" :class="out ? `items-baseline-last justify-end gap-x-2.5 pl-[8%] @max-md:pl-0` : [`gap-x-3`, opens ? `` : `items-baseline`]">
            <!-- The margin a run hangs from: its face at the first, and at each after it the moment it came, under the pointer. -->
            <div v-if="!out" class="flex w-7 shrink-0 justify-end @max-md:hidden">
                <Avatar v-if="opens" :size="28" :name="contactName" v-bind="face" />
                <time v-else class="text-3xs whitespace-nowrap text-subtle tabular-nums opacity-0 transition-opacity group-hover/message:opacity-100" :title="formatDateTime(at)">{{ formatClock(at) }}</time>
            </div>

            <!-- Beside what went from here, level with its last line: when it went and how it stands, once for the run. -->
            <MessageStanding v-else-if="!flagged && !editing" :message="message" :read="read" class="transition-opacity" :class="closes ? `` : `opacity-0 group-hover/message:opacity-100`" />

            <div class="flex max-w-full min-w-0 flex-col gap-2" :class="[out ? (editing ? `flex-1 items-end` : `items-end`) : `flex-1 items-start`, (under || (!out && chips.length > 0)) && !closes ? `pb-1.5` : ``]">
                <p v-if="!out && opens" class="flex max-w-full min-w-0 items-baseline gap-2 text-2xs text-subtle" data-message-head>
                    <Avatar :size="18" :name="contactName" v-bind="face" class="self-center @md:hidden" />
                    <span class="truncate text-xs font-semibold text-content">{{ contactName }}</span>
                    <span v-if="message.fromChat" class="min-w-0 truncate font-mono text-3xs" v-tooltip.top="t(`sandbox.contacts.follows.fromChat`)" data-from-chat>{{ message.fromChat }}</span>
                    <span v-if="message.as" class="truncate">{{ t(`sandbox.contacts.thread.as`, { person: message.as }) }}</span>
                    <span v-if="kindWord" class="shrink-0 font-medium text-muted">{{ kindWord }}</span>
                    <time class="shrink-0 tabular-nums" :title="formatDateTime(at)">{{ formatClock(at) }}</time>
                </p>
                <p v-else-if="out && (by || kindWord || (opens && message.toChat))" class="flex max-w-full items-baseline gap-2 px-1 text-2xs text-subtle">
                    <RouterLink v-if="by?.to" :to="by.to" class="truncate hover:text-content hover:underline" data-by>{{ by.text }}</RouterLink>
                    <span v-else-if="by" class="truncate" data-by>{{ by.text }}</span>
                    <span v-if="kindWord" class="shrink-0 font-medium text-muted">{{ kindWord }}</span>
                    <span v-if="opens && message.toChat" class="min-w-0 truncate" data-to>{{ t(`sandbox.contacts.follows.to`, { chat: message.toChat }) }}</span>
                </p>
                <button v-if="answers" type="button" class="flex max-w-full min-w-0 cursor-pointer rounded-sm hover:[&_*]:text-content" :class="out ? `px-1` : ``" @click="emit(`find`, answers.id)">
                    <MessageQuote :message="answers" :contact-name="contactName" />
                </button>

                <MessageEditor v-if="editing" :message="message.id" :text="message.text" @done="emit(`edited`)" />
                <div
                    v-else-if="words || attestation"
                    class="max-w-full min-w-0 text-xs text-content"
                    :class="[out ? `chat-surface px-4 py-2.5` : `w-full rounded-sm`, `flex flex-col gap-2`]"
                    data-message-body
                >
                    <MessageWords v-if="words && marked" :message="message.id" :text="words" :pictures="message.attachments.filter((file) => inWords.includes(file.name))" @unreadable="onUnreadable" />
                    <p v-else-if="words" class="leading-relaxed break-words whitespace-pre-wrap">{{ words }}</p>
                    <AttestationMessage v-if="attestation" :message="message" :contact-name="contactName" />
                    <span v-if="message.edited" class="-mt-1 w-fit text-3xs text-subtle" :title="formatDateTime(message.edited.at)" data-edited>{{ t(`sandbox.contacts.edit.edited`) }}</span>
                </div>
                <MessageFiles
                    v-if="under"
                    :message="message.id"
                    :files="message.attachments"
                    :in-words="inWords"
                    :unreadable="unreadable"
                    :opens="out || trusted"
                    :out="out"
                    :contact-name="contactName"
                    @unreadable="onUnreadable"
                />

                <MessageReactions v-if="!out && chips.length > 0" :chips="chips" :contact-name="contactName" :open="reacts" @press="press" />

                <!-- What about it needs a look, said under it, with the way to send it again. -->
                <p v-if="flagged" class="flex flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5 px-1 text-right text-2xs" :class="mark === `undelivered` ? `text-danger` : `text-subtle`" data-delivery-words>
                    <MessageStanding :message="message" :read="read" />
                    <span>{{ deliveryWords }}</span>
                    <button v-if="resendable" type="button" :class="ui.textButton({ tone: `link`, size: `xs`, flush: true }, `items-baseline! font-medium`)" :disabled="resending" data-resend @click="resend">
                        <Icon :name="resending ? `spinner` : `refresh`" :spin="resending" />{{ t(`sandbox.contacts.chat.resend`) }}
                    </button>
                </p>
                <MessageChanges v-if="message.edited?.delivery || message.reactions?.ours" :message="message" :open="canReply" />
                <Notice v-if="said" :of="said" />
                <HeardBy v-if="heard && message.heardBy" :heard-by="message.heardBy" />
                <p v-if="offered.length > 0 || standing" class="flex items-baseline gap-4 pt-0.5" data-message-offers>
                    <button
                        v-for="action in offered"
                        :key="action.id"
                        type="button"
                        :class="ui.textButton({ tone: `subtle`, size: `xs`, flush: true }, `font-medium`)"
                        :data-offer="action.id"
                        @click="action.run($event.currentTarget as HTMLElement)"
                    >
                        <Icon :name="action.icon" />{{ action.label }}
                    </button>
                    <button
                        v-if="standing"
                        type="button"
                        :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `font-medium`)"
                        :data-agent-standing="agent?.status"
                        @click="toAgent"
                    >
                        <Icon :name="standing.icon" :spin="standing.spin" :class="standing.class" />{{ standing.words }}
                    </button>
                </p>
            </div>
        </div>
        <!-- Under the whole row for one sent, whose time stands level with its last words. -->
        <MessageReactions v-if="out && chips.length > 0" :chips="chips" :contact-name="contactName" :open="reacts" class="mt-1.5 justify-end" :class="closes ? `` : `pb-1.5`" @press="press" />
        <MessageBar
            v-if="(actions.length > 0 || reacts) && !editing"
            :actions="actions"
            :reactions="reacts ? { quick: BAR_REACTIONS, worn } : undefined"
            :held="!mobile && (pickOpen || chatOpen)"
            @react="press"
            @pick="openPicker"
        />
        <ActionSheet v-if="mobile" v-slot="{ choose }" v-model="sheetOpen" :header="formatDateTime(at)" :actions="actions" :from="root ?? undefined">
            <div v-if="reacts" class="flex items-center justify-between gap-1 px-1 pb-2" data-sheet-reactions>
                <button
                    v-for="emoji in SHEET_REACTIONS"
                    :key="emoji"
                    type="button"
                    role="menuitem"
                    :class="ui.iconButton({ size: `xl`, round: true, on: worn.has(emoji) }, `text-2xl`)"
                    :aria-label="t(`agents.agentReactions.markWith`, { emoji })"
                    @click="choose(asAction(emoji))"
                >
                    <span aria-hidden="true">{{ emoji }}</span>
                </button>
                <button type="button" role="menuitem" :class="ui.iconButton({ size: `xl`, round: true, solid: `soft` })" :aria-label="more.label" @click="choose(more)">
                    <Icon name="plus" />
                </button>
            </div>
        </ActionSheet>
        <ReactionPicker v-if="pickFrom" v-model="pickOpen" :anchor="pickFrom" :worn="worn" :emojis="MESSAGE_REACTIONS" cross="end" @pick="pick" />
        <ChatPick v-if="chatFrom" v-model="chatOpen" :anchor="chatFrom" :header="t(`sandbox.contacts.act.toChat`)" cross="end" @pick="giveToChat($event, message, contactName)" />
    </article>
</template>
