<!-- The phone board's line, where a new agent is asked for in place, and the sheet it unrolls into. -->
<script setup lang="ts">
import { overlayEntries, ui, useBackDismiss, useDevice } from "@intentic/ui";
import { loadChunk } from "@intentic/ui/chunk";
import { useT } from "@intentic/ui/i18n";
import FocusTrap from "primevue/focustrap";
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { localFace } from "../../../../app/environments/local";
import { holdInLine, lineAsk, lineDrawn } from "../../../../models/conversations/drafts/lineDraft";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { conversations, focusComposer } from "../../../../models/conversations/tabs/useChat-tabs";
import { startAgent, summonComposer } from "../../../../models/fleet/agentActions";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { usePullDown } from "./pullDown";
import { type AskParts, flyOff, rollUp, unroll } from "./unroll";

// One composer, folded: a line of words over the board's foot, and the chat's own composer with all it can choose once
// the line is pressed (ChatPane.vue `sheet`). A New agent button stood here before, and a press on it left the board for
// an empty chat before a word was written. The line keeps what was written and not sent, so closing the sheet loses
// nothing, and a new agent starts as a card on the board the reader never left.

const emit = defineEmits<{ sent: [id: string] }>();

const t = useT();
const words = useVocabulary();
const { keyboardInset, keyboardOpen } = useDevice();
const vFocustrap = FocusTrap;

// The composer is most of the chat, so it is fetched once the board is drawn and idle, not with it.
const composer = () => import("../../../chat/panel/ChatPane.vue");
const ChatPane = defineAsyncComponent(() => loadChunk(composer));
onMounted(() => {
    lineDrawn(true);
    if (`requestIdleCallback` in globalThis) {
        requestIdleCallback(() => void composer().catch(() => undefined), { timeout: 4000 });
    }
});
onBeforeUnmount(() => lineDrawn(false));

// A page on this computer hears nobody: its voice is the app's (useComposerVoice.ts voiceOffered).
const hears = localFace() === undefined;

const written = computed(() => {
    const held = lineAsk.value;
    const said = held?.draft.value.trim().replaceAll(/\s+/g, ` `);
    return said === undefined || said === `` ? held?.attachments.value[0]?.name : said;
});

const line = ref<HTMLElement | null>(null);
const lineWords = ref<HTMLElement | null>(null);
const lineMic = ref<HTMLElement | null>(null);
const press = ref<HTMLElement | null>(null);
const keys = ref<HTMLInputElement | null>(null);
const sheet = ref<HTMLElement | null>(null);
const scrim = ref<HTMLElement | null>(null);
const pane = shallowRef<{ listen: () => void } | null>(null);

// What the sheet is writing, for as long as any of it is on screen; `open` ends sooner, when it starts to go.
const asking = shallowRef<Conversation>();
const open = ref(false);
useBackDismiss(open);

const parts = (): AskParts | undefined =>
    line.value === null || lineWords.value === null || sheet.value === null || scrim.value === null
        ? undefined
        : { line: line.value, words: lineWords.value, mic: lineMic.value ?? undefined, sheet: sheet.value, scrim: scrim.value };

// What was left unsent, or a new agent of the reader's own defaults.
const ask = (): Conversation | undefined => {
    const held = lineAsk.value;
    if (held !== undefined && written.value !== undefined) {
        summonComposer(held);
        return held;
    }
    const id = startAgent(undefined, undefined, undefined, { inPlace: true });
    return conversations.value.find((conversation) => conversation.conversationId === id);
};

let dictates = false;
const write = (dictate: boolean): void => {
    if (asking.value !== undefined) {
        return;
    }
    dictates = dictate;
    if (!dictate) {
        // An iPhone raises its keyboard only for a field focused inside the press, and the composer is a moment away:
        // this one takes the keyboard and hands it on.
        keys.value?.focus({ preventScroll: true });
    }
    const conversation = ask();
    if (conversation === undefined) {
        return;
    }
    holdInLine(conversation);
    asking.value = conversation;
    open.value = true;
};

// The composer is on the page: the sheet is as tall as it will be, and can be cut out of the line.
const drawn = ref(false);
watch(pane, async (now) => {
    if (now === null || drawn.value) {
        return;
    }
    drawn.value = true;
    await nextTick();
    if (dictates) {
        now.listen();
    } else {
        focusComposer();
    }
    const all = parts();
    if (all !== undefined) {
        unroll(all);
    }
});

// The composer behind a send is a running agent's at once, asking to steer it: the sheet goes without it.
const sent = ref(false);
const gone = async (how: (all: AskParts) => Promise<void>): Promise<void> => {
    const all = parts();
    if (document.activeElement instanceof HTMLElement && sheet.value?.contains(document.activeElement)) {
        document.activeElement.blur();
    }
    if (drawn.value && all !== undefined) {
        await how(all);
    }
    asking.value = undefined;
    drawn.value = false;
    sent.value = false;
    await nextTick();
    press.value?.focus({ preventScroll: true });
};

watch(open, (up) => {
    if (!up) {
        void gone(sent.value ? flyOff : rollUp);
    }
});
// Sent, by any of the composer's ways: what the line held is an agent now.
watch(lineAsk, (held) => {
    const conversation = asking.value;
    if (open.value && conversation !== undefined && held !== conversation) {
        sent.value = true;
        open.value = false;
        emit(`sent`, conversation.conversationId);
    }
});

const onEscape = (event: KeyboardEvent): void => {
    // The composer's own Escape comes first (a list it had open, a voice it was hearing), and so does a menu over the sheet.
    if (!event.defaultPrevented && overlayEntries.value <= 1) {
        open.value = false;
    }
};
const pull = usePullDown({ sheet, close: () => (open.value = false) });
</script>

<template>
    <!-- One root for the board's own layout; the sheet stands over the whole page. -->
    <div class="absolute inset-x-3 bottom-3">
        <div
            ref="line"
            data-lane-floor
            data-board-ask
            class="@container relative flex h-13 items-center rounded-full border border-line bg-card/85 shadow-lg backdrop-blur-md"
        >
            <input ref="keys" type="text" tabindex="-1" aria-hidden="true" class="pointer-events-none absolute left-4 h-px w-px border-0 p-0 opacity-0" />
            <button
                ref="press"
                type="button"
                class="flex h-full min-w-0 flex-1 cursor-pointer items-center rounded-[inherit] pl-4 text-left"
                :class="{ 'pr-4': !hears }"
                aria-haspopup="dialog"
                :aria-label="written ?? words.newAgentAsk"
                :aria-expanded="open"
                @click="write(false)"
            >
                <span ref="lineWords" class="min-w-0 flex-1 text-xs @min-[15.8rem]:text-sm" :class="written === undefined ? `text-subtle` : `text-content`">
                    <span v-if="written !== undefined" class="block truncate">{{ written }}</span>
                    <!-- The question where the line has room for all of it, what it makes where it has not (a longer
                         language): one row of a wrapping line, which the question leaves for a row nobody sees when it does not fit. -->
                    <span v-else class="flex h-lh flex-wrap overflow-hidden" aria-hidden="true">
                        <span class="w-0 grow truncate">{{ words.newAgent }}</span>
                        <span class="grow-9999 whitespace-nowrap">{{ words.newAgentAsk }}</span>
                    </span>
                </span>
            </button>
            <button
                v-if="hears"
                ref="lineMic"
                type="button"
                :class="ui.iconButton({ size: `xl`, round: true }, `mr-1.5`)"
                :aria-label="t(`chat.composerVoice.dictateNewAgent`)"
                @click="write(true)"
            >
                <Icon name="microphone" />
            </button>
        </div>
        <Teleport to="body">
            <div v-if="asking !== undefined" class="fixed inset-0 z-40 flex flex-col justify-end" :class="{ invisible: !drawn }">
                <div ref="scrim" class="ui-scrim absolute inset-0" @click="open = false"></div>
                <section
                    ref="sheet"
                    v-focustrap
                    role="dialog"
                    aria-modal="true"
                    data-area="sheet"
                    data-lane-floor
                    :aria-label="words.newAgent"
                    class="relative flex max-h-[85dvh] flex-col rounded-t-3xl border-t border-line bg-card"
                    :class="{ 'pb-[env(safe-area-inset-bottom)]': !keyboardOpen }"
                    :style="keyboardInset > 0 ? { marginBottom: `${keyboardInset}px` } : undefined"
                    @keydown.esc="onEscape"
                >
                    <div
                        data-ask-part
                        class="shrink-0 cursor-grab touch-none pb-2 pt-1 before:mx-auto before:mt-2 before:block before:h-1 before:w-9 before:rounded-full before:bg-line-strong active:cursor-grabbing"
                        @pointerdown="pull.down"
                        @pointermove="pull.move"
                        @pointerup="pull.up"
                        @pointercancel="pull.up"
                    ></div>
                    <ChatPane ref="pane" sheet :invite="words.newAgentAsk" :class="{ invisible: sent }" :conversation="asking" :focused="true" :closable="false" />
                </section>
            </div>
        </Teleport>
    </div>
</template>
