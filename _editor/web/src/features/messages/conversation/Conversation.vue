<script setup lang="ts">
import type { S2sSentBy } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Await, Button, RowNote, ui, useDevice } from "@intentic/ui";
import { formatDayHeading, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuth } from "../../../client/auth/useAuth";
import { useTier } from "../../../client/sandbox/useTier";
import { sandboxAvatar } from "../../../models/messages/sandboxFace";
import { here, page } from "../../../lib/routes/links";
import { type ByLine, type ChatPartner, replyThread, type TimelineEntry, timelineOf } from "../../../models/messages/conversations";
import { showTimeline } from "../../../models/messages/messageReads";
import { givenToAgent, tasksOfContact } from "../../../models/messages/messagesView";
import { useContactTasks, useConversation } from "../../../models/messages/useMessages";
import { useAgents } from "../../../models/fleet/useAgents";
import { chatParked } from "../../../models/conversations/panel/chatPanelLayout";
import { sandboxBeside } from "../../../models/home/masterRail";
import ContactInfo from "../contacts/ContactInfo.vue";
import ChatComposer from "./ChatComposer.vue";
import ChatMessage from "./ChatMessage.vue";
import TaskCard from "./TaskCard.vue";

// THE CONVERSATION WITH ONE CONTACT, the way a chat app draws one: who it is at the top, with Info beside it; every thread
// with it as one timeline (conversations.ts `timelineOf`), received messages on the reading edge and sent ones on the far
// edge, a topic line where a thread with a subject takes over, and the tasks it handed this sandbox as cards at the moment
// they were asked; the composer at the foot. The timeline and the composer keep to one readable column however wide the
// pane is, and a short conversation sits down by the composer, where the next words go, as in any messenger. Each day's
// heading stays pinned at the top while its messages scroll under it. Opening it marks what was unread read. It opens at
// its newest message and follows new ones (and the composer growing) while the reader is at the bottom; scrolled up to
// read, a press brings them back. Files dropped anywhere on it join the message being written. Info (`?info`) opens beside
// the timeline where the pane has room, in its place where it has not.

const props = defineProps<{
    partner: ChatPartner;
    /** The pane is folded to one column: the way back to the list is drawn here. */
    compact?: boolean;
}>();
const emit = defineEmits<{ closed: [] }>();

const t = useT();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();
const { user } = useAuth();
const { agentById } = useAgents();

const { loaded, summaries, threads } = useConversation(() => props.partner.id);
const { tasks } = useContactTasks();
const handed = computed(() => tasksOfContact(tasks.value, props.partner.id));
const entries = computed(() => timelineOf(threads.value, handed.value));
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
// The newest message an agent could be given: its press shows at rest, the older ones' under the pointer (ChatMessage).
const newestGivable = computed(() => entries.value.findLast((entry) => entry.kind === `message` && givenToAgent(entry.message))?.key);

const contact = computed(() => props.partner.contact);
const canReply = computed(() => contact.value?.state === `accepted`);
const subtitle = computed(() =>
    [
        contact.value?.address,
        contact.value?.scope.kind === `person` ? t(`sandbox.messages.chat.forPerson`, { person: contact.value.scope.person }) : undefined,
        contact.value?.lastSeenAt === undefined ? undefined : t(`sandbox.messages.chat.heard`, { ago: timeAgo(contact.value.lastSeenAt, { days: true }) }),
    ]
        .filter((part) => part !== undefined)
        .join(` · `),
);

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

const visible = ref(false);
showTimeline(threads, visible);

// THE TIMELINE'S SCROLL: at the newest message on opening, and following new ones while the reader is near the bottom.
// Measured before the new entries are drawn (`pre`), so a reader scrolled up to read is left there; moved once they are
// drawn and laid out (the next frame), since the timeline appears only when its read has answered. The timeline also
// shrinks as the composer grows with a long message: one at the bottom stays there, so the last words stay in sight.
const scroller = useTemplateRef<HTMLElement>(`scroller`);
const NEAR_BOTTOM_PX = 120;
let opened = false;
const atBottom = ref(true);
const nearBottom = (element: HTMLElement): boolean => element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
const onScroll = (): void => {
    if (scroller.value !== null) {
        atBottom.value = nearBottom(scroller.value);
    }
};
const toNewest = (behavior: ScrollBehavior = `auto`): void => {
    scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior });
};
watch(
    [() => entries.value.length, () => loaded.value.state],
    async ([count]) => {
        const element = scroller.value;
        const near = element === null || nearBottom(element);
        if (count === 0 || (opened && !near)) {
            return;
        }
        await nextTick();
        requestAnimationFrame(() => {
            if (scroller.value !== null) {
                toNewest();
                opened = true;
                atBottom.value = true;
            }
        });
    },
    { immediate: true },
);
let resized: ResizeObserver | undefined;
onMounted(() => {
    resized = new ResizeObserver(([timeline]) => {
        visible.value = timeline !== undefined && timeline.contentRect.width > 0 && timeline.contentRect.height > 0;
        if (atBottom.value) {
            toNewest();
        }
    });
    if (scroller.value !== null) {
        resized.observe(scroller.value);
    }
});
onBeforeUnmount(() => resized?.disconnect());

// FILES DROPPED ON THE CONVERSATION join the message being written, wherever on it they land; counted in and out, since
// every child the drag crosses says so.
const composer = useTemplateRef<InstanceType<typeof ChatComposer>>(`composer`);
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
const { mobile } = useDevice();
const pillBelow = computed(() => !mobile.value && chatParked.value && sandboxBeside.value);

const infoOpen = computed(() => route.query[`info`] !== undefined);
const toggleInfo = (): void => void router.replace({ query: { ...route.query, info: infoOpen.value ? undefined : `1` } });
// A sent message lands in the timeline once the daemon has filed it; bring the reader to it.
const sent = (): void => {
    opened = false;
    toNewest();
};
</script>

<template>
    <section
        class="@container relative flex min-h-0 flex-1 flex-col"
        :data-conversation="partner.id"
        @dragenter="onDragEnter"
        @dragover.prevent
        @dragleave="onDragLeave"
        @drop.prevent="onDrop"
    >
        <!-- Who it is with; Back only where the list is not beside it; Info beside. -->
        <header class="flex shrink-0 items-center gap-3 border-b border-line-subtle pb-3">
            <button v-if="compact" type="button" :class="ui.iconButton({ size: `md` }, `-ml-1 shrink-0`)" :aria-label="t(`sandbox.messages.chat.back`)" @click="emit(`closed`)">
                <Icon name="arrow-left" />
            </button>
            <Avatar :size="36" :name="partner.name" v-bind="sandboxAvatar(partner.contact?.fingerprint, partner.id)" />
            <div class="min-w-0 flex-1">
                <h2 class="truncate text-sm font-semibold text-content">{{ partner.name }}</h2>
                <p v-if="subtitle" class="truncate text-xs text-muted">{{ subtitle }}</p>
            </div>
            <Button :label="t(`sandbox.messages.chat.info`)" size="small" tier="quiet" :aria-pressed="infoOpen" data-contact-info @click="toggleInfo">
                <template #icon><Icon name="info-circle" /></template>
            </Button>
        </header>

        <div class="flex min-h-0 flex-1 gap-4">
            <div class="min-w-0 flex-1 flex-col" :class="infoOpen ? `hidden @3xl:flex` : `flex`">
                <!-- What is true of the contact now and stops the conversation: a key that changed, said where it is read. -->
                <RowNote v-if="contact?.state === `key-changed`" icon="exclamation-triangle" tone="danger" class="mx-auto mt-3 w-full max-w-3xl shrink-0" data-key-changed>
                    <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>{{ t(`sandbox.messages.contacts.keyChanged`, { name: partner.name }) }}</span>
                        <Button v-if="!infoOpen" :label="t(`sandbox.messages.chat.checkKey`)" size="small" tier="accent" tone="danger" @click="toggleInfo" />
                    </span>
                </RowNote>

                <div class="relative flex min-h-0 flex-1 flex-col">
                    <div ref="scroller" class="ui-softscroll min-h-0 flex-1 overflow-y-auto pr-1" data-timeline @scroll.passive="onScroll">
                        <!-- One readable column, its messages sitting down by the composer while they are few. -->
                        <div class="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end pb-4 pt-2">
                            <Await :of="loaded">
                                <section v-for="day in days" :key="day.key" class="flex flex-col" :data-day="day.day">
                                    <div class="pointer-events-none sticky top-0 z-10 flex justify-center pb-2 pt-3">
                                        <span class="rounded-full border border-line-subtle bg-overlay px-3 py-1 text-2xs font-medium text-muted shadow-xs">{{ formatDayHeading(day.day) }}</span>
                                    </div>
                                    <template v-for="entry in day.entries" :key="entry.key">
                                        <p v-if="entry.kind === `topic`" class="mb-1 mt-4 flex items-center gap-3 text-xs text-muted" data-topic>
                                            <span class="h-px flex-1 bg-line-subtle" />
                                            <span class="max-w-[70%] truncate font-medium">{{ entry.subject === undefined ? t(`sandbox.messages.chat.noTopic`) : t(`sandbox.messages.chat.topic`, { subject: entry.subject }) }}</span>
                                            <span class="h-px flex-1 bg-line-subtle" />
                                        </p>
                                        <TaskCard v-else-if="entry.kind === `task`" :task="entry.task" :manages="canShip" class="my-2" />
                                        <ChatMessage
                                            v-else
                                            :message="entry.message"
                                            :read="entry.read"
                                            :by="entry.opens && entry.message.direction === `out` ? byLine(entry.message.by) : undefined"
                                            :opens="entry.opens"
                                            :contact-name="partner.name"
                                            :can-resend="canReply"
                                            :topic="topics.get(entry.message.thread)"
                                            :newest="entry.key === newestGivable"
                                            :trusted="canReply"
                                            :class="entry.opens ? `mt-3` : `mt-0.5`"
                                            @resent="sent"
                                        />
                                    </template>
                                </section>
                                <!-- Nothing said yet: who it is with, large, where the conversation will be. -->
                                <div v-if="entries.length === 0" class="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center" data-conversation-empty>
                                    <Avatar :size="64" :name="partner.name" v-bind="sandboxAvatar(partner.contact?.fingerprint, partner.id)" />
                                    <div class="flex flex-col gap-0.5">
                                        <p class="text-base font-semibold text-content">{{ partner.name }}</p>
                                        <p v-if="contact?.address" class="text-xs text-subtle">{{ contact.address }}</p>
                                    </div>
                                    <p class="max-w-xs text-sm text-muted">
                                        {{ canReply ? t(`sandbox.messages.chat.empty`, { name: partner.name }) : t(`sandbox.messages.chat.nothing`) }}
                                    </p>
                                </div>
                            </Await>
                        </div>
                    </div>
                    <!-- Back to the newest, once the reader has scrolled away from it. -->
                    <button
                        v-if="!atBottom && entries.length > 0"
                        type="button"
                        class="absolute bottom-3 left-1/2 z-10 flex size-9 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-card text-muted shadow-md transition-colors hover:text-content"
                        :aria-label="t(`sandbox.messages.chat.toNewest`)"
                        v-tooltip.top="t(`sandbox.messages.chat.toNewest`)"
                        data-to-newest
                        @click="toNewest(`smooth`)"
                    >
                        <Icon name="arrow-down" class="text-sm" />
                    </button>
                </div>

                <div class="mx-auto w-full max-w-3xl shrink-0 pt-1" :class="pillBelow ? `pb-8` : ``">
                    <ChatComposer v-if="canReply" ref="composer" :to="partner.id" :thread="replyThread(summaries)" :contact-name="partner.name" @sent="sent" />
                    <RowNote v-else-if="contact?.state === `pending-out`" icon="clock">
                        {{ t(`sandbox.messages.chat.notYet`, { name: partner.name }) }}
                    </RowNote>
                    <RowNote v-else icon="lock" tone="warning">
                        {{ t(`sandbox.messages.thread.cantReply`, { name: partner.name }) }}
                    </RowNote>
                </div>
            </div>

            <ContactInfo
                v-if="infoOpen"
                :partner="partner"
                :manages="canShip"
                :threads="summaries"
                class="ui-softscroll min-h-0 w-full shrink-0 overflow-y-auto pt-4 @3xl:w-80 @3xl:border-l @3xl:border-line-subtle @3xl:pl-4"
                @close="toggleInfo"
            />
        </div>

        <!-- Where dropped files go, said while they are carried over the conversation. -->
        <div
            v-if="dragDepth > 0"
            class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-primary-500 bg-primary-500/10"
            data-drop-zone
        >
            <p class="flex items-center gap-2 rounded-full bg-card px-4 py-2 text-sm font-medium text-content shadow-md">
                <Icon name="paperclip" class="text-muted" />{{ t(`sandbox.messages.composer.dropHere`, { name: partner.name }) }}
            </p>
        </div>
    </section>
</template>
