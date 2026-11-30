<script setup lang="ts">
import type { S2sSentBy } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Await, Button, RowNote, ui } from "@intentic/ui";
import { formatDayHeading, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuth } from "../../../client/auth/useAuth";
import { useTier } from "../../../client/sandbox/useTier";
import { identityHue } from "../../../lib/identityHue";
import { here, page } from "../../../lib/routes/links";
import { type ByLine, type ChatPartner, replyThread, timelineOf, unreadThreadsOf } from "../../../models/messages/conversations";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { tasksOfContact } from "../../../models/messages/messagesView";
import { threadsChanged, useContactTasks, useConversation } from "../../../models/messages/useMessages";
import { useAgents } from "../../../models/fleet/useAgents";
import ContactInfo from "../contacts/ContactInfo.vue";
import ChatComposer from "./ChatComposer.vue";
import ChatMessage from "./ChatMessage.vue";
import TaskCard from "./TaskCard.vue";

// THE CONVERSATION WITH ONE CONTACT, the way a chat app draws one: who it is at the top, with Info beside it; every thread
// with it as one timeline (conversations.ts `timelineOf`), received messages on the reading edge and sent ones on the far
// edge, a topic line where a thread with a subject takes over, and the tasks it handed this sandbox as cards at the moment
// they were asked; the composer at the foot. Opening it marks what was unread read. It opens at its newest message and
// follows new ones while the reader is at the bottom. Info (`?info`) opens beside the timeline where the pane has room,
// in its place where it has not.

const props = defineProps<{
    partner: ChatPartner;
    /** The pane is folded to one column: the way back to the list is drawn here. */
    compact?: boolean;
}>();
const emit = defineEmits<{ closed: [] }>();

const t = useT();
const api = useMessagesApi();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();
const { user } = useAuth();
const { agentById } = useAgents();

const { loaded, summaries, threads } = useConversation(() => props.partner.id);
const { tasks } = useContactTasks();
const handed = computed(() => tasksOfContact(tasks.value, props.partner.id));
const entries = computed(() => timelineOf(threads.value, handed.value));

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

// Read once seen, every thread with something unread, once per answer that has some: a refetch while it stays open marks
// what arrived since.
watch(
    threads,
    async (shown) => {
        const unread = unreadThreadsOf(shown);
        if (unread.length === 0) {
            return;
        }
        try {
            await Promise.all(unread.map((id) => api.markRead(id)));
            await threadsChanged();
            // allow(silent-catch): left unread, the next read of the conversation tries again; nothing the reader asked for failed.
        } catch {
            return;
        }
    },
    { immediate: true },
);

// THE TIMELINE'S SCROLL: at the newest message on opening, and following new ones while the reader is near the bottom.
// Measured before the new entries are drawn (`pre`), so a reader scrolled up to read is left there; moved once they are
// drawn and laid out (the next frame), since the timeline appears only when its read has answered.
const scroller = useTemplateRef<HTMLElement>(`scroller`);
const NEAR_BOTTOM_PX = 120;
let opened = false;
watch(
    () => [entries.value.length, loaded.value.state] as const,
    async ([count]) => {
        const element = scroller.value;
        const near = element === null || element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
        if (count === 0 || (opened && !near)) {
            return;
        }
        await nextTick();
        requestAnimationFrame(() => {
            if (scroller.value !== null) {
                scroller.value.scrollTop = scroller.value.scrollHeight;
                opened = true;
            }
        });
    },
    { immediate: true },
);

const infoOpen = computed(() => route.query[`info`] !== undefined);
const toggleInfo = (): void => void router.replace({ query: { ...route.query, info: infoOpen.value ? undefined : `1` } });
// A sent message lands in the timeline once the daemon has filed it; bring the reader to it.
const sent = async (): Promise<void> => {
    opened = false;
    await threadsChanged();
};
</script>

<template>
    <section class="@container flex min-h-0 flex-1 flex-col" :data-conversation="partner.id">
        <!-- Who it is with; Back only where the list is not beside it; Info beside. -->
        <header class="flex shrink-0 items-center gap-3 border-b border-line-subtle pb-3">
            <button v-if="compact" type="button" :class="ui.iconButton({ size: `md` }, `-ml-1 shrink-0`)" :aria-label="t(`sandbox.messages.chat.back`)" @click="emit(`closed`)">
                <Icon name="arrow-left" />
            </button>
            <Avatar :size="36" :name="partner.name" :hue="identityHue(partner.id)" />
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
                <RowNote v-if="contact?.state === `key-changed`" icon="exclamation-triangle" tone="danger" class="mt-3 shrink-0" data-key-changed>
                    <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>{{ t(`sandbox.messages.contacts.keyChanged`, { name: partner.name }) }}</span>
                        <Button v-if="!infoOpen" :label="t(`sandbox.messages.chat.checkKey`)" size="small" tier="accent" tone="danger" @click="toggleInfo" />
                    </span>
                </RowNote>

                <div ref="scroller" class="ui-softscroll min-h-0 flex-1 overflow-y-auto py-4 pr-1" data-timeline>
                    <Await :of="loaded">
                        <div class="flex flex-col gap-1.5">
                            <template v-for="entry in entries" :key="entry.key">
                                <p v-if="entry.kind === `day`" class="py-2 text-center text-2xs font-medium text-subtle">{{ formatDayHeading(entry.day) }}</p>
                                <p v-else-if="entry.kind === `topic`" class="my-2 flex items-center gap-3 text-2xs text-subtle" data-topic>
                                    <span class="h-px flex-1 bg-line-subtle" />
                                    <span class="max-w-[70%] truncate">{{ entry.subject === undefined ? t(`sandbox.messages.chat.noTopic`) : t(`sandbox.messages.chat.topic`, { subject: entry.subject }) }}</span>
                                    <span class="h-px flex-1 bg-line-subtle" />
                                </p>
                                <TaskCard v-else-if="entry.kind === `task`" :task="entry.task" :manages="canShip" />
                                <ChatMessage
                                    v-else
                                    :message="entry.message"
                                    :read="entry.read"
                                    :by="entry.opens && entry.message.direction === `out` ? byLine(entry.message.by) : undefined"
                                    :contact-name="partner.name"
                                    :can-resend="canReply"
                                    :class="entry.opens ? `mt-2` : ``"
                                    @resent="sent"
                                />
                            </template>
                            <p v-if="entries.length === 0" class="py-10 text-center text-xs text-subtle">
                                {{ canReply ? t(`sandbox.messages.chat.empty`, { name: partner.name }) : t(`sandbox.messages.chat.nothing`) }}
                            </p>
                        </div>
                    </Await>
                </div>

                <ChatComposer v-if="canReply" :to="partner.id" :thread="replyThread(summaries)" :contact-name="partner.name" class="shrink-0" @sent="sent" />
                <RowNote v-else-if="contact?.state === `pending-out`" icon="clock" class="shrink-0">
                    {{ t(`sandbox.messages.chat.notYet`, { name: partner.name }) }}
                </RowNote>
                <RowNote v-else icon="lock" tone="warning" class="shrink-0">
                    {{ t(`sandbox.messages.thread.cantReply`, { name: partner.name }) }}
                </RowNote>
            </div>

            <ContactInfo
                v-if="infoOpen"
                :partner="partner"
                :manages="canShip"
                :threads="summaries"
                class="ui-softscroll min-h-0 w-full shrink-0 overflow-y-auto pt-4 @3xl:w-80 @3xl:border-l @3xl:border-line-subtle @3xl:pl-4"
                @close="toggleInfo"
                @removed="emit(`closed`)"
            />
        </div>
    </section>
</template>
