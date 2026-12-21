<script setup lang="ts">
import { PAGE_MAX_HEIGHT } from "@intentic/sandbox-contract/events/requests";
import { Button, explorerColorClass, iconForEntry, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { outwardLink } from "../../../models/messages/rich/messageMarkdown";
import { buildMessagePage } from "../../../models/messages/rich/messagePages";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { initializeResult, pageRefusal, pageResult, readPageAsk, themeMessage } from "../../chat/transcript/pages/pageBridge";
import { usePageTheme } from "../../chat/transcript/pages/pageTheme";
import { usePageFocus } from "../../chat/transcript/pages/usePageFocus";

// A PAGE A MESSAGE CARRIES (messagePages.ts), as a row naming the file until the reader opens it, and then the page
// itself under that row, in one box that says whose it is. It is another sandbox's page, so it is held to less than an
// agent's own (ChatPageFrame): nothing runs before the press on Open; its files are the message's other files and
// nothing else; and of what a page may ask of the chat around it, only its height is taken on its word. A link it
// follows is not opened: its address is written under the page, whole, for the reader to press or not. Words for a
// composer, an answer, a tool: each is refused in words the page's script can show.

const props = defineProps<{
    /** The message it came with. */
    message: string;
    name: string;
    size: number;
    /** The message's files by name, which the page may name beside itself. */
    beside: readonly string[];
    /** Who sent it, said over the page once it is open; none for one sent from here. */
    from?: string | undefined;
    /** A download of one of the message's files is under way: the row's own waits. */
    busy?: boolean;
}>();
const emit = defineEmits<{ open: [open: boolean]; download: [] }>();

const t = useT();
const api = useMessagesApi();
const theme = usePageTheme();

const open = ref(false);
const srcdoc = ref<string>();
const failed = ref(false);
const loaded = ref(false);
// The address the page last asked to open, for the reader to follow.
const asked = ref<URL>();
watch(open, (now) => emit(`open`, now));

const MIN_HEIGHT = 48;
const PLACEHOLDER = 160;
const reported = ref<number>();
const height = computed(() => Math.min(PAGE_MAX_HEIGHT, Math.max(MIN_HEIGHT, reported.value ?? PLACEHOLDER)));

// Read and sealed on the press, in the theme of the moment; later theme changes are posted to it rather than rebuilding
// it, which would throw away whatever the reader had done on it.
const show = async (): Promise<void> => {
    open.value = true;
    if (srcdoc.value !== undefined) {
        return;
    }
    failed.value = false;
    try {
        const source = await (await api.file(props.message, props.name)).text();
        // allow(silent-catch): a file the page names that cannot be read draws as missing, as a broken link does on the web.
        const load = (path: string): Promise<Blob | undefined> => (props.beside.includes(path) ? api.file(props.message, path).catch(() => undefined) : Promise.resolve(undefined));
        srcdoc.value = await buildMessagePage(source, props.name, load, theme.value);
    } catch {
        failed.value = true;
    }
};
// Folded away, the page is gone with what was done on it; the row opens it afresh.
const fold = (): void => {
    open.value = false;
    srcdoc.value = undefined;
    loaded.value = false;
    reported.value = undefined;
    asked.value = undefined;
};

const frame = useTemplateRef<HTMLIFrameElement>(`frame`);
const { pressedHere } = usePageFocus(frame);
const post = (message: unknown): void => {
    frame.value?.contentWindow?.postMessage(message, `*`);
};
watch(theme, (next) => post(themeMessage(next)));
const onLoad = (): void => {
    loaded.value = true;
    post(themeMessage(theme.value));
};

const onMessage = (event: MessageEvent): void => {
    if (frame.value === null || event.source !== frame.value.contentWindow) {
        return;
    }
    const ask = readPageAsk(event.data);
    switch (ask?.kind) {
        case `size`:
            reported.value = Math.ceil(ask.height);
            return;
        case `openLink`: {
            const pressed = pressedHere();
            const url = pressed ? outwardLink(ask.url) : undefined;
            asked.value = url ?? asked.value;
            if (ask.id !== undefined) {
                post(url === undefined ? pageRefusal(ask.id, t(pressed ? `sandbox.messages.page.refused` : `chat.chatPages.needsPress`)) : pageResult(ask.id));
            }
            return;
        }
        // A page written as an MCP app waits on this before it draws: told the theme, and that this host does nothing
        // for it but follow a link.
        case `initialize`:
            post(pageResult(ask.id, { ...initializeResult(theme.value), hostCapabilities: { openLinks: {} } }));
            return;
        case `message`:
        case `submit`:
        case `oversize`:
        case `toolCall`:
            post(pageRefusal(ask.id, t(`sandbox.messages.page.refused`)));
            return;
        case `acknowledge`:
            post(pageResult(ask.id, ask.result));
            return;
        default:
    }
};
onMounted(() => window.addEventListener(`message`, onMessage));
onBeforeUnmount(() => window.removeEventListener(`message`, onMessage));
</script>

<template>
    <div class="flex min-w-0 flex-col overflow-hidden rounded-lg" :class="open ? `ring-1 ring-line` : `bg-overlay`" data-message-page :data-open="open">
        <div class="flex min-w-0 items-center gap-2 py-1 pl-2.5 pr-1" :class="open ? `border-b border-line-subtle bg-overlay` : ``">
            <span class="flex min-w-0 flex-1 items-baseline gap-1.5 text-xs">
                <Icon :name="iconForEntry(name, `file`)" class="size-3.5 shrink-0" :class="explorerColorClass(name, `file`, false)" />
                <span class="truncate font-medium text-content">{{ name }}</span>
                <span v-if="open && from" class="min-w-0 truncate text-subtle" data-page-from>{{ t(`sandbox.messages.page.from`, { name: from }) }}</span>
                <span v-else-if="!open" class="shrink-0 tabular-nums text-subtle">{{ formatBytes(size) }}</span>
            </span>
            <Button v-if="!open" :label="t(`sandbox.messages.page.open`)" size="small" tier="quiet" data-page-open @click="show">
                <template #icon><Icon name="expand" /></template>
            </Button>
            <button
                type="button"
                :class="ui.iconButton({ size: `sm` })"
                :disabled="busy"
                :aria-label="t(`sandbox.messages.thread.download`, { name })"
                v-tooltip.bottom="t(`sandbox.messages.thread.download`, { name })"
                data-attachment
                @click="emit(`download`)"
            >
                <Icon name="download" class="text-xs" />
            </button>
            <button v-if="open" type="button" :class="ui.iconButton({ size: `sm` })" :aria-label="t(`sandbox.messages.page.close`)" v-tooltip.bottom="t(`sandbox.messages.page.close`)" data-page-close @click="fold">
                <Icon name="times" class="text-xs" />
            </button>
        </div>
        <template v-if="open">
            <!-- The box holds a height from the first frame, loaded or not, and then the one the page says it needs. -->
            <div class="relative w-full bg-canvas" :style="{ height: `${height}px` }">
                <iframe
                    v-if="srcdoc !== undefined && !failed"
                    ref="frame"
                    :srcdoc="srcdoc"
                    :title="name"
                    sandbox="allow-scripts allow-forms"
                    referrerpolicy="no-referrer"
                    class="absolute inset-0 block size-full border-0 transition-opacity duration-150"
                    :class="loaded ? `opacity-100` : `opacity-0`"
                    :style="{ colorScheme: loaded ? theme.appearance : `light` }"
                    @load="onLoad"
                />
                <p v-if="failed" class="flex size-full items-center justify-center text-2xs text-subtle">{{ t(`chat.chatPages.unavailable`) }}</p>
                <span v-else-if="!loaded" class="absolute inset-0 flex items-center justify-center text-muted"><Icon name="spinner" spin /></span>
            </div>
            <!-- Where a link on the page goes, whole, for the reader to follow or not. -->
            <p v-if="asked" class="flex items-baseline gap-1.5 border-t border-line-subtle bg-overlay px-2.5 py-1.5 text-xs text-muted" data-page-link>
                <Icon name="external-link" class="size-3 shrink-0" />
                <a :href="asked.href" target="_blank" rel="noopener noreferrer nofollow" class="min-w-0 break-all text-link hover:underline">{{ asked.href }}</a>
            </p>
        </template>
    </div>
</template>
