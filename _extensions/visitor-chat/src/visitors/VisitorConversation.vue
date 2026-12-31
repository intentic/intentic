<script setup lang="ts">
import { Avatar, Await, ConfirmDialog, DropZone, formatDateLong, Icon, messageOr, Notice, noticeOf, SkeletonRows, ui, useNow } from "@intentic/extension-ui";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { host } from "../host";
import { t } from "../i18n.js";
import { countdown, drawn, type DrawnMessage, pressFor, type Standing, standingOf } from "./standing";
import VisitorComposer, { type Written } from "./VisitorComposer.vue";
import VisitorMessage from "./VisitorMessage.vue";
import { chatQuery, forget, liveQuery, pressOn, sayWriting, visitorName, type VisitorPress } from "./visitors";

// ONE VISITOR'S CONVERSATION, read and answered: on the Contacts page under its bar, or in the side panel. What they wrote
// stands on the left, what went back on the right under whoever wrote it, the agent or one of the owner's people
// (VisitorMessage.vue); under it a contact's own composer (VisitorComposer.vue), which says along its foot who has the chat
// and what changes that.
//
// Whoever writes here has the chat: the agent stays out from the first letter while its clock runs, since an answer half
// written that it overtakes is one the visitor reads twice.

const props = defineProps<{ input: { readonly contact?: string | number | boolean } }>();

// The column and the scrollbar's room of a contact's own conversation (the editor's features/contacts), so this one stands on
// the same lines under the same bar. As styles: an extension has only the classes the editor promises it.
const COLUMN = { maxWidth: `44.5rem` };
const GUTTER = { scrollbarGutter: `stable both-edges` };

const api = host();
const queryClient = useQueryClient();
const id = computed(() => String(props.input.contact ?? ``));
const { query, loaded } = api.sandbox.query({ ...chatQuery(id.value) });
const chat = computed(() => query.data.value);
const messages = computed(() => drawn(chat.value?.messages ?? []));
const name = computed(() => (chat.value === undefined ? `` : visitorName(chat.value)));
const standing = computed(() => (chat.value === undefined ? undefined : standingOf(chat.value)));
const now = useNow(() => standing.value === `counting`, 1000);

const problem = ref<string>();
const busy = ref<VisitorPress[`verb`]>();
const act = async (press: VisitorPress): Promise<boolean> => {
    const { verb } = press;
    if (verb !== `read`) {
        busy.value = verb;
        problem.value = undefined;
    }
    try {
        queryClient.setQueryData(chatQuery(id.value).queryKey, await pressOn(id.value, press));
        return true;
    } catch (error) {
        if (verb !== `read`) {
            problem.value = messageOr(error, t(`visitors.failed`));
        }
        return false;
    } finally {
        if (busy.value === verb) {
            busy.value = undefined;
        }
    }
};

const text = ref(``);
const composer = ref<InstanceType<typeof VisitorComposer>>();
const send = ({ text: said, files, answers, edits }: Written): Promise<boolean> =>
    act(edits === undefined ? { verb: `reply`, text: said, files, answers } : { verb: `edit`, seq: edits, text: said });
const answeredBy = ({ answers }: DrawnMessage): DrawnMessage | undefined => (answers === undefined ? undefined : messages.value.find((message) => message.seq === answers));

// Each side sees the other at it. Said at most this often while somebody types.
const SAY_MS = 4_000;
const live = api.sandbox.query(liveQuery(id.value, () => chat.value?.lastAt ?? 0));
const theyWrite = computed(() => live.query.data.value === true);
let saidAt = 0;
const onWrites = (words: string): void => {
    text.value = words;
    if (words !== `` && Date.now() - saidAt > SAY_MS) {
        saidAt = Date.now();
        // it is said again with the next letters
        void sayWriting(id.value).catch(() => undefined);
    }
};

// The first letter stops the agent's clock; the press beside it says so and gives it back.
const claiming = computed(() => standing.value === `counting` && text.value !== ``);
watch(claiming, (claims) => {
    if (claims && busy.value === undefined) {
        void act({ verb: `take` });
    }
});

// Read once it is in front of somebody: a side panel's tab behind another is drawn, and read by nobody.
const root = ref<HTMLElement>();
const markRead = (): void => {
    if ((chat.value?.unread ?? 0) > 0 && document.visibilityState === `visible` && root.value?.checkVisibility() === true) {
        void act({ verb: `read` });
    }
};
watch(() => chat.value?.unread, markRead, { flush: `post` });
onMounted(() => {
    document.addEventListener(`visibilitychange`, markRead);
    markRead();
});
onBeforeUnmount(() => document.removeEventListener(`visibilitychange`, markRead));

// Held at the newest while the reader is there, and left where they scrolled to otherwise.
const scroller = ref<HTMLElement>();
let atBottom = true;
const onScroll = (): void => {
    const at = scroller.value;
    atBottom = at === undefined || at.scrollHeight - at.scrollTop - at.clientHeight < 48;
};
// The composer grew, or the window did: whoever was at the end still is.
const held = typeof ResizeObserver === `function` ? new ResizeObserver(() => atBottom && scroller.value?.scrollTo({ top: scroller.value.scrollHeight })) : undefined;
watch(scroller, (at, before) => {
    if (before !== undefined) {
        held?.unobserve(before);
    }
    if (at !== undefined) {
        held?.observe(at);
    }
});
onBeforeUnmount(() => held?.disconnect());
watch(
    [() => messages.value.at(-1)?.seq, theyWrite],
    async () => {
        const stay = atBottom;
        await nextTick();
        if (stay && scroller.value !== undefined) {
            scroller.value.scrollTop = scroller.value.scrollHeight;
        }
    },
    { immediate: true, flush: `post` },
);

const find = (seq: number): void => {
    const at = scroller.value?.querySelector<HTMLElement>(`[data-seq="${String(seq)}"]`);
    at?.scrollIntoView({ block: `center`, behavior: `smooth` });
    at?.animate?.({ opacity: [1, 0.35, 1] }, { duration: 700, delay: 250 });
};

// Files carried over the chat land in the reply.
const over = ref(0);
const carries = (event: DragEvent): boolean => event.dataTransfer?.types.includes(`Files`) === true;
const onDrag = (event: DragEvent, by: number): void => {
    if (carries(event)) {
        event.preventDefault();
        over.value = Math.max(0, over.value + by);
    }
};
const onDrop = (event: DragEvent): void => {
    if (carries(event)) {
        event.preventDefault();
        over.value = 0;
        composer.value?.pick(event.dataTransfer?.files ?? []);
    }
};

const facts = computed(() => {
    const site = chat.value?.site;
    return [site === undefined ? undefined : new URL(site).host, chat.value?.email].filter((fact) => fact !== undefined && fact !== name.value).join(` · `);
});
const toAgent = computed(() => (chat.value?.conversationId === undefined ? undefined : api.links.agent(chat.value.conversationId)));
const deleting = ref(false);
const gone = ref(false);
const remove = async (): Promise<void> => {
    try {
        await forget(id.value);
        gone.value = true;
    } catch (error) {
        problem.value = messageOr(error, t(`visitors.failed`));
    } finally {
        deleting.value = false;
    }
};

const words = computed(() => ({
    writing: t(`visitors.standing.writing`),
    failed: t(`visitors.standing.failed`),
    counting: t(`visitors.standing.counting`, { left: countdown(chat.value?.agentAt ?? 0, now.value) }),
    person: t(`visitors.standing.person`),
    agent: t(`visitors.standing.agent`),
}) satisfies Record<Standing, string>);
const presses = computed(() => ({
    writing: t(`visitors.press.takeOver`),
    failed: t(`visitors.press.tryAgain`),
    counting: t(`visitors.press.answerMyself`),
    person: t(`visitors.press.letAgent`),
    agent: t(`visitors.press.takeOver`),
}) satisfies Record<Standing, string>);
</script>

<template>
    <section
        ref="root"
        class="relative flex min-h-0 flex-1 flex-col"
        :data-visitor="id"
        @dragenter="onDrag($event, 1)"
        @dragleave="onDrag($event, -1)"
        @dragover="onDrag($event, 0)"
        @drop="onDrop"
    >
        <DropZone v-if="over > 0" :label="t(`visitors.files.drop`)" />
        <div v-if="gone" class="flex flex-1 items-center justify-center p-6 text-xs text-muted" role="status">{{ t(`visitors.deleted`) }}</div>
        <template v-else>
            <!-- In the column the messages' words stand in, under the name on the Contacts page's bar. -->
            <div v-if="chat" class="shrink-0 overflow-hidden px-[calc(var(--ui-page-padding)-6px)]" :style="GUTTER">
                <div class="mx-auto flex min-h-7 w-full items-center gap-1 pl-10 text-2xs text-subtle" :style="COLUMN">
                    <p class="min-w-0 flex-1 truncate" data-visitor-facts>{{ facts }}</p>
                    <a v-if="toAgent" :href="api.href(toAgent)" :class="ui.textButton({ tone: `subtle`, size: `xs` })" data-to-agent @click.prevent="api.navigate(toAgent)">{{ t(`visitors.openAgent`) }}</a>
                    <button type="button" :class="ui.iconButton({ size: `sm` })" :aria-label="t(`visitors.delete`)" v-tooltip.bottom="t(`visitors.delete`)" data-delete @click="deleting = true">
                        <Icon name="trash" />
                    </button>
                </div>
            </div>
            <div ref="scroller" class="ui-softscroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-[calc(var(--ui-page-padding)-6px)]" :style="GUTTER" @scroll.passive="onScroll">
                <div class="mx-auto flex min-h-full w-full flex-col justify-end pt-2 pb-5" :style="COLUMN" role="log" :aria-label="name">
                    <Await :of="loaded">
                        <template #fallback><SkeletonRows :rows="3" density="dense" lead="face" description /></template>
                        <template v-for="message in messages" :key="message.seq">
                            <h3 v-if="message.day" class="pt-6 pb-1 text-center text-2xs font-medium text-subtle">{{ formatDateLong(message.at) }}</h3>
                            <VisitorMessage
                                :chat="id"
                                :name="name"
                                :message="message"
                                :answered="answeredBy(message)"
                                @react="(emoji, on) => act({ verb: `react`, seq: message.seq, emoji, on })"
                                @reply="composer?.take({ kind: `reply`, message })"
                                @edit="composer?.take({ kind: `edit`, message })"
                                @find="find"
                            />
                        </template>
                        <div v-if="theyWrite" class="mt-5 flex items-center gap-x-3" role="status" :aria-label="t(`visitors.writes`, { name })" data-writing>
                            <Avatar :size="28" :name="name" class="shrink-0" />
                            <span class="flex h-7 items-center gap-1" aria-hidden="true"><span v-for="dot in 3" :key="dot" :class="ui.dot({ tone: `neutral`, live: true })" :style="{ animationDelay: `${(dot - 1) * 220}ms` }" /></span>
                        </div>
                    </Await>
                </div>
            </div>
            <div v-if="chat && standing" class="shrink-0 px-(--ui-page-padding) pt-1 pb-(--ui-page-padding)">
                <div class="mx-auto flex w-full flex-col gap-2" :style="COLUMN">
                    <Notice v-if="problem" :of="noticeOf(problem)" />
                    <VisitorComposer ref="composer" :chat="id" :name="name" :sending="busy === `reply` || busy === `edit`" :send="send" @writes="onWrites">
                        <!-- In a narrow pane the press goes under the words, beside a Send about as tall as the two. -->
                        <div class="flex min-w-0 flex-wrap items-baseline gap-x-3 pl-1" :data-standing="standing">
                            <p class="flex min-w-0 items-baseline gap-2" :class="standing === `failed` ? `text-danger` : `text-muted`">
                                <Icon v-if="standing === `writing`" name="spinner" spin class="shrink-0 text-info" aria-hidden="true" />
                                <span class="min-w-0 tabular-nums">{{ words[standing] }}</span>
                            </p>
                            <button
                                type="button"
                                :class="ui.textButton({ size: `xs` }, `touch-target font-medium`)"
                                :disabled="busy === `take` || busy === `hand`"
                                :data-hands-over="pressFor[standing]"
                                @click="act({ verb: pressFor[standing] })"
                            >
                                {{ presses[standing] }}
                            </button>
                        </div>
                    </VisitorComposer>
                </div>
            </div>
        </template>
        <ConfirmDialog
            :open="deleting"
            :header="t(`visitors.deleteAsk`, { name })"
            :description="t(`visitors.deleteWhat`)"
            :confirm-label="t(`visitors.delete`)"
            @cancel="deleting = false"
            @confirm="remove"
        />
    </section>
</template>
