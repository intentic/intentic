<script setup lang="ts">
import type { S2sSentBy, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Await, Button, toneFill, useDevice } from "@intentic/ui";
import { formatDayHeading } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuth } from "../../../client/auth/useAuth";
import { useTier } from "../../../client/sandbox/useTier";
import { partnerAvatar } from "../../../models/messages/sandboxFace";
import { here, page } from "../../../lib/routes/links";
import { type ByLine, type ChatPartner, firstUnreadOf, momentOf, replyThread, takesMessages, type TimelineEntry, timelineOf } from "../../../models/messages/conversations";
import { editsServed, mayEdit } from "../../../models/messages/live/messageChanges";
import { provideMessageBytes } from "../../../models/messages/rich/messageBytes";
import { showTimeline } from "../../../models/messages/messageReads";
import { givenToAgent, tasksOfContact } from "../../../models/messages/messagesView";
import { useContactTasks, useConversation, useWriting } from "../../../models/messages/useMessages";
import { useAgents } from "../../../models/fleet/useAgents";
import { chatParked } from "../../../models/conversations/panel/chatPanelLayout";
import { sandboxBeside } from "../../../models/home/masterRail";
import FindBar from "../../../components/FindBar.vue";
import { formatChord, isApplePlatform } from "../../../workbench/commands/keybindings";
import { onScreen } from "../../../workbench/window/onScreen";
import ContactInfo from "../contacts/ContactInfo.vue";
import ChatComposer from "./ChatComposer.vue";
import ChatMessage from "./ChatMessage.vue";
import ConversationBar from "./ConversationBar.vue";
import TaskCard from "./TaskCard.vue";
import { useConversationFind } from "./useConversationFind";
import { useTimelineScroll } from "./useTimelineScroll";
import WritingLine from "./WritingLine.vue";

// THE CONVERSATION WITH ONE CONTACT, the way a chat app draws one: who it is on one line at the top (ConversationBar.vue),
// under which what scrolls up dissolves; every thread with it as one timeline (conversations.ts `timelineOf`), received messages as prose on the page and sent ones in the
// agent chat's own bubble on the far edge, a topic line where a thread with a subject takes over, a line where what the
// reader had not seen begins, and the tasks it handed this sandbox at the moment they were asked; the composer at the
// foot. The timeline and the composer keep to one readable column however wide the pane is, and a short conversation sits
// down by the composer, where the next words go, as in any messenger. Opening it marks what was unread read. Where the
// reader stands in it is useTimelineScroll.ts's, and finding words in it useConversationFind.ts's. While somebody there
// writes, that is said beside the name and where their words will stand. Files dropped anywhere on it join the message being written. Info
// (`?info`) opens beside all of it, the pane's full height, where the pane has room, in its place where it has not. The
// conversation has the whole pane (MessagesView's `detailBleeds`): it pads its own column, and the scrollbar is the pane's.

const props = defineProps<{
    partner: ChatPartner;
    /** The pane is folded to one column: the way back to the list is drawn here. */
    compact?: boolean;
}>();
const emit = defineEmits<{ closed: [] }>();

const t = useT();
const { mobile } = useDevice();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();
const { user } = useAuth();
const { agentById } = useAgents();

const { loaded, summaries, threads } = useConversation(() => props.partner.id);
const { tasks } = useContactTasks();
const handed = computed(() => tasksOfContact(tasks.value, props.partner.id));

// Where what the reader had not seen begins, held from the moment they came to it: being shown is what marks a message
// read, so the line would otherwise go as it was drawn. It stands over what came before the conversation was opened, or
// while the window was out of sight, never over what arrives under the reader's eyes, and goes once they have answered.
const openedAt = Date.now();
const unreadFrom = ref<string>();
watch(
    threads,
    (now) => {
        const first = firstUnreadOf(now);
        if (first !== undefined && (momentOf(first) < openedAt || !onScreen.value)) {
            unreadFrom.value = first.id;
        }
    },
    { immediate: true },
);
const entries = computed(() => timelineOf(threads.value, handed.value, unreadFrom.value));
// The timeline by day, so a day's heading stays pinned only while its own messages pass under it (the timeline always
// opens with a day's heading).
interface Day {
    readonly key: string;
    readonly day: number;
    readonly entries: Exclude<TimelineEntry, { kind: `day` }>[];
}
const days = computed((): Day[] => {
    const grouped: Day[] = [];
    for (const entry of entries.value) {
        if (entry.kind === `day`) {
            grouped.push({ key: entry.key, day: entry.day, entries: [] });
        } else {
            grouped.at(-1)?.entries.push(entry);
        }
    }
    return grouped;
});

// Each thread's subject, by which a message is named to an agent.
const topics = computed(() => new Map(threads.value.map(({ thread }) => [thread.id, thread.subject])));
// The message the conversation ends on, when it is the contact's: what to do with it is said under it (ChatMessage).
const newest = computed(() => {
    const last = entries.value.at(-1);
    return last?.kind === `message` && givenToAgent(last.message) ? last.key : undefined;
});
const face = computed(() => partnerAvatar(props.partner));

const contact = computed(() => props.partner.contact);
// Written to from the first frame: a contact not read yet is not one that refuses, so the composer stands, takes the
// words and keeps its focus, and gives way only once the contacts say nothing can go.
const canReply = computed(() => takesMessages(props.partner));
// What it sent opens here only once its key is known to be the trusted one, which an unread contact does not say.
const trusted = computed(() => contact.value?.state === `accepted`);
const writing = useWriting();
const writes = computed(() => canReply.value && writing.value.has(props.partner.id));

// Who here sent a message, said over the run it opens: the agent whose turn sent it, linked to it, or another person.
// The reader's own messages need no name, as in any chat.
const byLine = (by: S2sSentBy | undefined): ByLine | undefined => {
    if (by === undefined) {
        return undefined;
    }
    if (by.kind === `conversation`) {
        const title = agentById(by.id)?.title ?? t(`sandbox.messages.chat.anAgent`);
        return { text: t(`sandbox.messages.chat.byAgent`, { name: title }), to: here(page.agent(by.id)) };
    }
    return by.email.toLowerCase() === user.value?.email.toLowerCase() ? undefined : { text: t(`sandbox.messages.chat.byPerson`, { person: by.email }) };
};

provideMessageBytes();

const scroller = useTemplateRef<HTMLElement>(`scroller`);
const column = useTemplateRef<HTMLElement>(`column`);
const { atBottom, missed, visible, passing, onScroll, toNewest, followNext, find, settle } = useTimelineScroll(
    scroller,
    column,
    () => entries.value,
    () => loaded.value.state,
);
showTimeline(threads, visible);

// REWORDING A MESSAGE THE READER SENT: one at a time, asked for on it or by ArrowUp in an empty composer, for the last one.
const editing = ref<string>();
const editable = (message: S2sThreadMessage): boolean => canReply.value && editsServed() && mayEdit(message, user.value?.email);
const editLast = (): void => {
    const last = entries.value.findLast((entry) => entry.kind === `message` && editable(entry.message));
    editing.value = last?.key;
};
const edited = (): void => {
    editing.value = undefined;
    writeOn();
};

// FILES DROPPED ON THE CONVERSATION join the message being written, wherever on it they land; counted in and out, since
// every child the drag crosses says so.
const composer = useTemplateRef<InstanceType<typeof ChatComposer>>(`composer`);
// Back to writing, once an edit or a search is over; not on a phone, where that raises its keyboard.
const writeOn = (): void => {
    if (!mobile.value) {
        composer.value?.focus();
    }
};
// Enter goes back through a chat, from its newest words.
const FIND_KEYS = { previous: formatChord(`Enter`, isApplePlatform()), next: formatChord(`Shift+Enter`, isApplePlatform()) };
const { finding, query: findQuery, field: findField, place, older, newer, open: openFind, close: closeFind } = useConversationFind({ scroller, settle, done: writeOn });
const findCount = computed(() => {
    if (place.value === undefined) {
        return ``;
    }
    const { index, count } = place.value;
    return count === 0 ? t(`terminal.terminalFind.noResults`) : t(`terminal.terminalFind.position`, { index: String(index), count: String(count) });
});
const dragDepth = ref(0);
const carriesFiles = (event: DragEvent): boolean => canReply.value && event.dataTransfer?.types.includes(`Files`) === true;
const onDragEnter = (event: DragEvent): void => {
    if (carriesFiles(event)) {
        dragDepth.value += 1;
    }
};
const onDragLeave = (): void => {
    dragDepth.value = Math.max(0, dragDepth.value - 1);
};
const onDrop = (event: DragEvent): void => {
    dragDepth.value = 0;
    const dropped = [...(event.dataTransfer?.files ?? [])];
    if (canReply.value && dropped.length > 0) {
        composer.value?.addFiles(dropped);
    }
};

// The tucked agent chat's pill floats over the foot of the page in the desktop shell (ShellDesktop mounts ChatQuickBar):
// the composer stands above it rather than under it.
const pillBelow = computed(() => !mobile.value && chatParked.value && sandboxBeside.value);

// Why nothing can be written to it, in the composer's place.
const infoOpen = computed(() => route.query[`info`] !== undefined);
const keyToCheck = computed(() => contact.value?.state === `key-changed` && !infoOpen.value);
const barred = computed((): { readonly icon: `exclamation-triangle` | `clock` | `lock`; readonly words: string; readonly fill: string } => {
    const name = props.partner.name;
    // Said in full and settled in Info, so once that is open beside it only the short of it stands here.
    if (keyToCheck.value) {
        return { icon: `exclamation-triangle`, words: t(`sandbox.messages.contacts.keyChanged`, { name }), fill: toneFill(`danger`) };
    }
    return contact.value?.state === `pending-out`
        ? { icon: `clock`, words: t(`sandbox.messages.chat.notYet`, { name }), fill: `bg-card text-muted` }
        : { icon: `lock`, words: t(`sandbox.messages.thread.cantReply`, { name }), fill: `bg-card text-muted` };
});
const toggleInfo = (): void => void router.replace({ query: { ...route.query, info: infoOpen.value ? undefined : `1` } });
const sent = (): void => {
    unreadFrom.value = undefined;
    followNext();
};
</script>

<template>
    <section
        class="@container relative flex min-h-0 flex-1"
        :data-conversation="partner.id"
        @dragenter="onDragEnter"
        @dragover.prevent
        @dragleave="onDragLeave"
        @drop.prevent="onDrop"
    >
        <div class="min-w-0 flex-1 flex-col" :class="infoOpen ? `hidden @3xl:flex` : `flex`">
            <ConversationBar
                :partner="partner"
                :face="face"
                :compact="compact"
                :writes="writes"
                :searchable="entries.length > 0"
                :finding="finding"
                :info-open="infoOpen"
                @back="emit(`closed`)"
                @find="finding ? closeFind() : openFind()"
                @info="toggleInfo"
            />
            <div class="relative flex min-h-0 flex-1 flex-col">
                <!-- What scrolls up dissolves under the bar, which draws no rule (as the agent chat's, chat.css). -->
                <span class="pointer-events-none absolute inset-x-0 top-0 z-[5] h-3 bg-canvas [mask-image:linear-gradient(to_bottom,#000,transparent)]" aria-hidden="true" />
                <div ref="scroller" class="ui-softscroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-[calc(var(--ui-page-padding)-6px)] [scrollbar-gutter:stable_both-edges]" data-timeline @scroll.passive="onScroll">
                    <!-- One readable column, its messages sitting down by the composer while they are few. -->
                    <div ref="column" class="mx-auto flex min-h-full w-full max-w-[44.5rem] flex-col justify-end pt-2 pb-5" role="log" :aria-label="partner.name">
                        <Await :of="loaded">
                            <section v-for="day in days" :key="day.key" class="flex flex-col" :data-day="day.day">
                                <h3 class="pt-6 pb-1 text-center text-2xs font-medium text-subtle first-letter:uppercase">{{ formatDayHeading(day.day) }}</h3>
                                <template v-for="entry in day.entries" :key="entry.key">
                                    <!-- Another thread takes over: its subject, or, back in one without, a line alone. -->
                                    <p v-if="entry.kind === `topic`" class="mt-6 flex items-center gap-3 text-xs" role="separator" :aria-label="entry.subject ?? t(`sandbox.messages.chat.noTopic`)" data-topic>
                                        <span v-if="entry.subject" class="max-w-[80%] truncate font-semibold text-content">{{ entry.subject }}</span>
                                        <span class="h-px flex-1 bg-line-subtle" />
                                    </p>
                                    <p v-else-if="entry.kind === `unread`" class="mt-5 flex items-center gap-3 text-2xs font-semibold text-link" role="separator" data-unread>
                                        <span class="h-px flex-1 bg-primary-500/40" />
                                        {{ t(`sandbox.messages.chat.unread`) }}
                                    </p>
                                    <TaskCard v-else-if="entry.kind === `task`" :task="entry.task" :manages="canShip" class="mt-5 @md:ml-10" />
                                    <ChatMessage
                                        v-else
                                        :message="entry.message"
                                        :read="entry.read"
                                        :by="entry.opens && entry.message.direction === `out` ? byLine(entry.message.by) : undefined"
                                        :opens="entry.opens"
                                        :closes="entry.closes"
                                        :answers="entry.answers"
                                        :contact-name="partner.name"
                                        :face="face"
                                        :can-reply="canReply"
                                        :topic="topics.get(entry.message.thread)"
                                        :newest="entry.key === newest"
                                        :trusted="trusted"
                                        :editable="editable(entry.message)"
                                        :editing="editing === entry.key"
                                        :class="entry.opens ? `mt-5` : entry.message.direction === `in` ? `mt-2` : `mt-1`"
                                        @resent="sent"
                                        @reply="composer?.answer($event)"
                                        @find="find"
                                        @edit="editing = entry.key"
                                        @edited="edited"
                                    />
                                </template>
                            </section>
                            <WritingLine v-if="writes" :contact-name="partner.name" :face="face" />
                            <!-- Nothing said yet: who it is with, large, where the conversation will be. -->
                            <div v-if="entries.length === 0" class="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center" data-conversation-empty>
                                <Avatar :size="64" :name="partner.name" v-bind="face" />
                                <div class="flex flex-col gap-0.5">
                                    <p class="text-base font-semibold text-content">{{ partner.name }}</p>
                                    <p v-if="contact?.address" class="text-xs text-subtle">{{ contact.address }}</p>
                                </div>
                                <p class="max-w-xs text-xs text-muted">
                                    {{ canReply ? t(`sandbox.messages.chat.empty`, { name: partner.name }) : t(`sandbox.messages.chat.nothing`) }}
                                </p>
                            </div>
                        </Await>
                    </div>
                </div>
                <!-- Under the press that opened it, at the end of the messages' column. -->
                <div v-if="finding" class="pointer-events-none absolute inset-x-0 top-1 z-20 px-(--ui-page-padding)">
                    <div class="mx-auto flex w-full max-w-[44.5rem] justify-end">
                        <FindBar
                            ref="findField"
                            v-model="findQuery"
                            class="pointer-events-auto max-md:flex-1"
                            :placeholder="t(`sandbox.messages.chat.find`)"
                            :label="t(`sandbox.messages.chat.find`)"
                            :count="findCount"
                            :previous="t(`sandbox.messages.chat.findOlder`)"
                            :next="t(`sandbox.messages.chat.findNewer`)"
                            enter="previous"
                            :keys="FIND_KEYS"
                            @previous="older"
                            @next="newer"
                            @close="closeFind"
                        />
                    </div>
                </div>
                <!-- The day being scrolled through, gone a moment after the scroll stops. -->
                <Transition enter-active-class="transition-opacity duration-150" leave-active-class="transition-opacity duration-300" enter-from-class="opacity-0" leave-to-class="opacity-0">
                    <span v-if="passing !== undefined && !finding" class="pointer-events-none absolute top-2 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line-subtle bg-card/80 px-3 py-1 text-2xs font-medium text-muted shadow-sm backdrop-blur-xl first-letter:uppercase" data-passing-day>{{
                        formatDayHeading(passing)
                    }}</span>
                </Transition>
                <!-- Back to the newest, once the reader has scrolled away from it, saying what came in meanwhile. -->
                <Transition enter-active-class="transition duration-150" leave-active-class="transition duration-100" enter-from-class="translate-y-2 opacity-0" leave-to-class="translate-y-2 opacity-0">
                    <button
                        v-if="!atBottom && entries.length > 0"
                        type="button"
                        class="absolute bottom-3 left-1/2 z-10 flex h-9 min-w-9 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-line bg-card/85 text-xs font-medium shadow-md backdrop-blur-xl transition-colors hover:border-line-strong hover:text-content"
                        :class="missed > 0 ? `px-4 text-link` : `text-muted`"
                        :aria-label="missed > 0 ? undefined : t(`sandbox.messages.chat.toNewest`)"
                        data-to-newest
                        @click="toNewest(`smooth`)"
                    >
                        <span class="flex items-baseline gap-2">
                            <Icon name="arrow-down" class="text-sm" />
                            <template v-if="missed > 0">{{ t(`sandbox.messages.chat.missed`, { count: missed }, missed) }}</template>
                        </span>
                    </button>
                </Transition>
            </div>

            <div class="shrink-0 px-(--ui-page-padding) pt-1" :class="pillBelow ? `pb-[calc(var(--ui-page-padding)+2rem)]` : `pb-(--ui-page-padding)`">
                <div class="mx-auto w-full max-w-[44.5rem]">
                    <ChatComposer v-if="canReply" ref="composer" :to="partner.id" :thread="replyThread(summaries)" :contact-name="partner.name" @sent="sent" @edit-last="editLast" />
                    <!-- Nothing can be written now: why, and the step that changes it, where the writing would be. -->
                    <div v-else class="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-2xl px-4 py-2.5 text-xs" :class="barred.fill" :data-barred="contact?.state ?? `gone`">
                        <p class="flex min-w-0 flex-1 basis-72 items-baseline gap-2.5">
                            <Icon :name="barred.icon" class="shrink-0" :class="keyToCheck ? `text-danger` : ``" />
                            <span class="leading-relaxed">{{ barred.words }}</span>
                        </p>
                        <Button v-if="keyToCheck" :label="t(`sandbox.messages.chat.checkKey`)" size="small" tier="accent" tone="danger" @click="toggleInfo" />
                    </div>
                </div>
            </div>
        </div>

        <ContactInfo
            v-if="infoOpen"
            :partner="partner"
            :manages="canShip"
            :threads="summaries"
            class="w-full shrink-0 @3xl:w-88 @3xl:border-l @3xl:border-line-subtle"
            @close="toggleInfo"
        />

        <!-- Where dropped files go, said while they are carried over the conversation. -->
        <div
            v-if="dragDepth > 0"
            class="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary-500 bg-canvas/80 backdrop-blur-xs"
            data-drop-zone
        >
            <p class="flex items-baseline gap-2 text-base font-medium text-content">
                <Icon name="paperclip" class="text-muted" />{{ t(`sandbox.messages.composer.dropHere`, { name: partner.name }) }}
            </p>
        </div>
    </section>
</template>
