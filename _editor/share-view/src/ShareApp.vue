<script setup lang="ts">
import { PAGE_BRIDGE } from "@intentic/sandbox-contract/text/pages";
import { PAGE_MAX_HEIGHT } from "@intentic/sandbox-contract/events/requests";
import type { SharePayload, TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import Icon from "@intentic/ui/icon";
import Markdown from "@intentic/ui/markdown-view";
import { formatDate, formatDateTime } from "@intentic/ui/format";
import { CHAT_SURFACE } from "@intentic/web/models/conversations/tools/chatToolSurface";
import { dayMarksOf, turnsOf } from "@intentic/web/models/conversations/transcript/transcript";
import ChatToolCard from "@intentic/web/features/chat/tools/ChatToolCard.vue";
import ChatReviewCard from "@intentic/web/features/chat/transcript/review/ChatReviewCard.vue";
import { computed, onBeforeUnmount, onMounted, provide, ref } from "vue";
import { type PayloadResult, readPayload } from "./payload";
import { publishedHost, type ShareHost } from "./shareHost";
import { useT } from "@intentic/ui/i18n";

// Renders the published conversation using the app's own markdown engine and tool card, adding only the bubble,
// thinking fold and day markers around them. Deliberately not ChatMessageView (the live row): a record has no
// pending card, no streaming, nobody to answer anything.

// Published, the page reads the conversation from its own document and its pictures sit beside it. Mounted by another
// page (mount.ts, for a shared link), that page hands over the parsed conversation and says where its files are.
const { payload: given, host = publishedHost } = defineProps<{ payload?: SharePayload; host?: ShareHost }>();

const t = useT();

const result: PayloadResult = given === undefined ? readPayload() : { ok: true, payload: given };
const payload = computed(() => (result.ok ? result.payload : undefined));

// Tool cards here reach nothing beyond their own pictures — the whole difference from the app's live transcript.
provide(CHAT_SURFACE, { imageUrl: host.picture });

// Each page frame is handed its content once, by a host that frames pages itself.
const framed = new WeakSet<HTMLIFrameElement>();
const onPageLoad = (event: Event, path: string): void => {
    const frame = event.currentTarget;
    if (frame instanceof HTMLIFrameElement && !framed.has(frame)) {
        framed.add(frame);
        host.page.loaded?.(frame, path);
    }
};

// The shared prose renderer gets no file-link decorator here (there's no workspace to link into) but keeps
// everything else, including figures, so a diagram-focused share still shows its diagram.

const subtitle = computed(() => {
    const shared = payload.value;
    if (shared === undefined) {
        return "";
    }
    const count = shared.messages.length;
    return t(`share.shareApp.subtitle`, { count, date: formatDate(shared.sharedAt) }, count);
});

// Marks where the day changes, the app's own rule (a turn's answers belong to the day it was asked). Rows are keyed by
// their index here, so a turn's id is its opening row's index, which is what the template looks up. A conversation
// from before timestamps existed just gets no markers, not guesses.
const dayMarks = computed(() =>
    dayMarksOf(turnsOf((payload.value?.messages ?? []).map((message, index) => ({ ...message, id: index })))),
);

// Always false: a settled record has nothing in flight, so no card may animate.
const LIVE = false;

// Tool calls arrive in the contract's own shape, the same one the app's card renders.
const toolsOf = (message: TranscriptRow): readonly TranscriptTool[] => message.tools ?? [];

// A page's frame fits the height the page says it needs (its published copy reports it), up to the cap the agent set.
const pageHeights = ref<Record<string, number>>({});
const pageHeight = (page: NonNullable<TranscriptRow["page"]>): number =>
    Math.min(page.height ?? PAGE_MAX_HEIGHT, Math.max(48, pageHeights.value[page.path] ?? page.measured ?? 320));
const onPageMessage = (event: MessageEvent): void => {
    if (event.origin !== `null` || event.source === null) {
        return;
    }
    const height = (event.data as { method?: unknown; params?: { height?: unknown } } | null)?.params?.height;
    if ((event.data as { method?: unknown } | null)?.method !== PAGE_BRIDGE.sizeChanged || typeof height !== `number` || !Number.isFinite(height)) {
        return;
    }
    const frame = [...document.querySelectorAll<HTMLIFrameElement>(`iframe[data-share-page]`)].find((candidate) => candidate.contentWindow === event.source);
    const path = frame?.dataset[`sharePage`];
    if (path !== undefined) {
        pageHeights.value = { ...pageHeights.value, [path]: Math.ceil(height) };
    }
};
onMounted(() => window.addEventListener(`message`, onPageMessage));
onBeforeUnmount(() => window.removeEventListener(`message`, onPageMessage));

// Folded by default even on a full share: reasoning is the longest, least-read part of a transcript.
const openThinking = ref<Record<number, boolean>>({});
const toggleThinking = (index: number): void => {
    openThinking.value = { ...openThinking.value, [index]: !openThinking.value[index] };
};
</script>

<template>
    <div class="mx-auto flex min-h-dvh w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
        <template v-if="payload">
            <header class="flex flex-col gap-1 border-b border-line pb-4">
                <h1 class="text-lg font-semibold text-content">{{ payload.title }}</h1>
                <p class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-subtle">
                    <span v-tooltip.bottom="formatDateTime(payload.sharedAt)">{{ subtitle }}</span>
                    <!-- Says plainly when work is left out, or a messages-only share reads as an agent that did nothing. -->
                    <span aria-hidden="true">·</span>
                    <span>{{ payload.detail === "messages" ? t(`share.shareApp.messagesOnly`) : t(`share.shareApp.agentsWork`) }}</span>
                </p>
            </header>

            <!-- `chat-turns`/`chat-markdown` are the app's own stylesheet classes, so a shared page's type and spacing match the chat exactly. -->
            <!-- No copy delegation here: <Markdown> binds its own code-block button; a second listener would double it. -->
            <main class="chat-turns flex flex-1 flex-col">
                <template v-for="(message, index) in payload.messages" :key="index">
                    <div v-if="dayMarks.get(index)" class="flex items-center gap-2 py-1 text-2xs text-subtle">
                        <span class="h-px flex-1 bg-line"></span>
                        <span>{{ dayMarks.get(index) }}</span>
                        <span class="h-px flex-1 bg-line"></span>
                    </div>

                    <div v-if="message.role === 'user'" class="chat-stack flex flex-col items-end">
                        <div class="chat-surface max-w-[85%] rounded-lg px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap text-content">
                            {{ message.text }}
                        </div>
                        <!-- Published beside the page: these are the actual bytes the agent looked at, not a filename standing in. -->
                        <div v-if="message.attachments?.length" class="flex flex-wrap justify-end gap-1">
                            <template v-for="path in message.attachments" :key="path">
                                <img v-if="host.picture(path)" :src="host.picture(path)" :alt="path" class="max-h-40 rounded border border-line object-contain" />
                            </template>
                        </div>
                    </div>

                    <div v-else-if="message.role === 'notice'" class="flex items-center justify-center gap-1.5 py-0.5 text-2xs text-subtle">
                        <Icon name="info-circle" class="text-2xs" />
                        <span>{{ message.text }}</span>
                    </div>

                    <div v-else class="chat-stack flex w-full flex-col">
                        <div v-if="message.thinking" class="w-full overflow-hidden rounded-lg">
                            <button
                                type="button"
                                class="flex w-full items-center gap-1.5 px-2 py-1 text-2xs tracking-wide uppercase text-subtle"
                                :aria-expanded="openThinking[index] === true"
                                @click="toggleThinking(index)"
                            >
                                <Icon class="text-2xs" :name="openThinking[index] === true ? 'chevron-down' : 'chevron-right'" />
                                <span>{{ t(`share.shareApp.thinking`) }}</span>
                            </button>
                            <div
                                v-if="openThinking[index] === true"
                                class="max-h-64 overflow-auto px-3 pb-2 text-xs leading-relaxed whitespace-pre-wrap text-muted"
                            >
                                {{ message.thinking }}
                            </div>
                        </div>

                        <div v-if="toolsOf(message).length" class="flex w-full flex-col gap-1">
                            <ChatToolCard v-for="tool in toolsOf(message)" :key="tool.id" :tool="tool" :live="LIVE" />
                        </div>

                        <Markdown
                            v-if="message.text"
                            :source="message.text"
                            class="chat-markdown chat-surface-assistant w-full rounded-lg px-3.5 py-2.5"
                        />

                        <!-- A page the agent showed, published beside this one: its scripts run, sealed off from this page and the network. -->
                        <div v-if="message.page && host.page.src(message.page.path)" class="px-3.5">
                            <iframe
                                :src="host.page.src(message.page.path)"
                                :title="message.page.title"
                                sandbox="allow-scripts"
                                referrerpolicy="no-referrer"
                                loading="lazy"
                                class="block w-full border-0"
                                :style="{ height: `${pageHeight(message.page)}px` }"
                                :data-share-page="message.page.path"
                                @load="onPageLoad($event, message.page.path)"
                            />
                        </div>

                        <!-- A review's findings, drawn as the chat draws them: places as text, nothing to press. -->
                        <ChatReviewCard v-if="message.review" :review="message.review" />
                    </div>
                </template>
            </main>
        </template>

        <!-- Empty state matches the outbox's own status pages: say what happened, offer one useful action. -->
        <div v-else class="flex flex-1 flex-col items-center justify-center gap-2 text-center">
            <h1 class="text-sm font-semibold text-content">{{ t(`share.shareApp.nothingToShow`) }}</h1>
            <p class="text-xs text-muted">{{ result.ok ? "" : result.reason }}</p>
        </div>

        <!-- Same attribution volume as the outbox's status pages, placed after the content rather than before it. -->
        <footer v-if="host.footer" class="chat-footer mt-2 border-t border-line pt-3 text-center text-2xs text-subtle">
            <a href="https://intentic.dev" target="_blank" rel="noopener" class="text-link hover:underline">
                {{ t(`share.shareApp.shared`) }} <b>Intentic</b>{{ t(`share.shareApp.runOwnAgents`) }}
            </a>
        </footer>
    </div>
</template>
