<script setup lang="ts">
import { Avatar, Await, Button, ConfirmDialog, formatClock, formatDateLong, formatDateTime, Icon, messageOr, Notice, noticeOf, SkeletonRows, ui, useNow } from "@intentic/extension-ui";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { host } from "../host";
import { t } from "../i18n.js";
import { VISITOR_TEXT_MAX } from "../wire";
import { countdown, drawn, pressFor, type Standing, standingOf } from "./standing";
import { chatQuery, forget, pressOn, visitorName, type VisitorPress } from "./visitors";

// ONE VISITOR'S CONVERSATION, read and answered: on the Contacts page under its bar, or in the side panel. What they wrote
// stands on the left, what went back on the right under whoever wrote it, the agent or one of the owner's people. The
// composer is a contact's own (the editor's ChatComposer.vue): the words, and along the foot what holds for them, here who
// has the chat and what changes that, with Send at its end. Until 2026-12-31 that stood on a line over a one-row box, whose
// filled press outweighed Send and whose Send, smaller than every other composer's, hung low in the row.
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
const field = ref<HTMLTextAreaElement>();
const ready = computed(() => text.value.trim() !== `` && busy.value !== `reply`);
const send = async (): Promise<void> => {
    if (ready.value && (await act({ verb: `reply`, text: text.value.trim() }))) {
        text.value = ``;
    }
};
// As tall as its words up to its cap, from the moment it is drawn.
watch(
    [field, text],
    () => {
        if (field.value !== undefined) {
            field.value.style.height = `auto`;
            field.value.style.height = `${field.value.scrollHeight}px`;
        }
    },
    { flush: `post` },
);
const onEnter = (event: KeyboardEvent): void => {
    if (!event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void send();
    }
};
// The first letter stops the agent's clock; the press beside it says so and gives it back.
const claiming = computed(() => standing.value === `counting` && text.value.trim() !== ``);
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
watch(
    () => messages.value.at(-1)?.seq,
    async () => {
        const stay = atBottom;
        await nextTick();
        if (stay && scroller.value !== undefined) {
            scroller.value.scrollTop = scroller.value.scrollHeight;
        }
    },
    { immediate: true, flush: `post` },
);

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
    <section ref="root" class="flex min-h-0 flex-1 flex-col" :data-visitor="id">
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
                            <article v-if="message.from === `visitor`" class="flex min-w-0 gap-x-3" :class="message.opens ? `mt-5` : `mt-2`" :data-from="message.from">
                                <div class="w-7 shrink-0"><Avatar v-if="message.opens" :size="28" :name="name" aria-hidden="true" /></div>
                                <div class="flex min-w-0 flex-1 flex-col gap-2">
                                    <p v-if="message.opens" class="flex min-w-0 items-baseline gap-2 text-2xs text-subtle">
                                        <span class="truncate text-xs font-semibold text-content">{{ name }}</span>
                                        <time class="shrink-0 tabular-nums" :title="formatDateTime(message.at)">{{ formatClock(message.at) }}</time>
                                    </p>
                                    <p class="text-xs leading-relaxed break-words whitespace-pre-wrap text-content">{{ message.text }}</p>
                                </div>
                            </article>
                            <article v-else class="flex min-w-0 flex-col items-end gap-1 pl-10" :class="message.opens ? `mt-5` : `mt-1`" :data-from="message.from">
                                <p v-if="message.opens" class="flex max-w-full items-baseline gap-2 px-1 text-2xs text-subtle">
                                    <span class="truncate">{{ message.from === `agent` ? t(`visitors.agent`) : (message.by ?? t(`visitors.team`)) }}</span>
                                    <time class="shrink-0 tabular-nums" :title="formatDateTime(message.at)">{{ formatClock(message.at) }}</time>
                                </p>
                                <p class="chat-surface max-w-full px-4 py-2.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-content">{{ message.text }}</p>
                            </article>
                        </template>
                    </Await>
                </div>
            </div>
            <div v-if="chat && standing" class="shrink-0 px-(--ui-page-padding) pt-1 pb-(--ui-page-padding)">
                <div class="mx-auto flex w-full flex-col gap-2" :style="COLUMN">
                    <Notice v-if="problem" :of="noticeOf(problem)" />
                    <form class="ui-field-shell composer-frame flex flex-col rounded-2xl border-line-strong bg-overlay shadow-sm" data-reply @submit.prevent="send">
                        <textarea
                            ref="field"
                            v-model="text"
                            rows="1"
                            :maxlength="VISITOR_TEXT_MAX"
                            :placeholder="t(`visitors.writeTo`, { name })"
                            :aria-label="t(`visitors.writeTo`, { name })"
                            class="field-bare block max-h-40 w-full resize-none px-4 pt-3 pb-2 leading-relaxed md:text-xs"
                            @keydown.enter="onEnter"
                        />
                        <div class="flex items-center gap-3 pr-2 pb-2 pl-4 text-2xs" :data-standing="standing">
                            <!-- In a narrow pane the press goes under the words, beside a Send about as tall as the two. -->
                            <div class="flex min-w-0 flex-wrap items-baseline gap-x-3">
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
                            <Button type="submit" tier="accent" class="composer-send ml-auto shrink-0 self-end" :disabled="!ready" :aria-label="t(`visitors.send`)" v-tooltip.top="t(`visitors.send`)" data-send>
                                <Icon :name="busy === `reply` ? `spinner` : `send`" :spin="busy === `reply`" class="text-sm" />
                            </Button>
                        </div>
                    </form>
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
