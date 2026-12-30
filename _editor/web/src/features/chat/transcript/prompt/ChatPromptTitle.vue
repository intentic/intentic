<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { canAnimate, FOLD_EASE, FOLD_MS, lessMotion } from "@intentic/ui/motion";
import { computed, nextTick, ref, useTemplateRef, watch, watchEffect } from "vue";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatPinnedAttachments from "../attachments/ChatPinnedAttachments.vue";
import ChatPromptAuthor from "../ChatPromptAuthor.vue";
import { watchClamp } from "../clampWatch";
import { useBarLine } from "../../panel/line/barLine";
import ChatPromptEdit from "./ChatPromptEdit.vue";
import { readSeat, type Seat, watchSeat } from "./titleSeat";

/* A prompt as the title of its turn: one line at the transcript's top edge from when its bubble has rolled up there until its
   answer has passed (promptPins.ts), and all of it at a press. It lies over the turn in a track of its own, so coming, going
   and opening move nothing in the transcript. It is drawn clear before it is needed: the bubble takes this very place and
   shape as it is scrolled up, and the title is lit on top of it on the way (chat.css `--chat-roll`). */

const { message, text, attachments, trailer, held, dock, frame } = defineProps<{
    message: ChatMessage;
    // The prompt as the reader sees it (ChatMessageView `promptText`).
    text: string;
    attachments: readonly { readonly name: string; readonly path: string; readonly previewUrl?: string }[];
    // What else keeps this turn going, as under the prompt itself.
    trailer?: string | undefined;
    // It stands at the edge, for its bubble; until then it takes no press.
    held: boolean;
    // The row its bubble stands in, and the bubble (titleSeat.ts).
    dock: HTMLElement | null;
    frame: HTMLElement | null;
}>();
const t = useT();

// More than one line holds in the widest pane; a pasted log is not laid out whole for the start of it.
const TITLE_CHARS = 400;
const open = ref(false);
// Whether all of it is laid out, which on the way shut it still is.
const whole = ref(false);
const shown = computed(() => (whole.value ? text : text.slice(0, TITLE_CHARS)));
const surface = useTemplateRef<HTMLElement>(`surface`);
const words = useTemplateRef<HTMLElement>(`words`);

// It grows to its words and shrinks back to its line: the words are laid out once, as wide as they are open, and the box is
// played over them from the size it has to the one it will have. Its line has less over it than an open box does, which the
// words make up on the way.
let growing: Animation | undefined;
const headroom = (): number => (words.value === null ? 0 : Number.parseFloat(getComputedStyle(words.value).paddingTop) || 0);
const unfold = async (to: boolean): Promise<void> => {
    const box = surface.value;
    const [from, over] = [box?.getBoundingClientRect(), headroom()];
    growing?.cancel();
    growing = undefined;
    [open.value, whole.value] = [to, to];
    if (!canAnimate(box) || from === undefined || lessMotion()) {
        return;
    }
    await nextTick();
    const [end, under] = [box.getBoundingClientRect(), headroom()];
    if (!to) {
        whole.value = true;
        await nextTick();
    }
    // Turned round while this was laid out.
    if (open.value !== to) {
        return;
    }
    const timing = { duration: FOLD_MS, easing: FOLD_EASE };
    const width = `${Math.max(from.width, end.width)}px`;
    const rise = `0 ${to ? over - under : under - over}px`;
    words.value?.animate({ width: [width, width], translate: to ? [rise, `0 0`] : [`0 0`, rise] }, timing);
    const run = box.animate({ height: [`${from.height}px`, `${end.height}px`], width: [`${from.width}px`, `${end.width}px`], overflow: [`clip`, `clip`] }, timing);
    growing = run;
    run.onfinish = (): void => {
        if (growing === run) {
            growing = undefined;
            whole.value = to;
        }
    };
};
// Open or not, it goes back as the one line it came as.
watch(
    () => held,
    (now) => !now && open.value && unfold(false),
);

// Open, the box holds everything there is, which is no answer to whether one line does.
const cut = ref(false);
watch(
    words,
    (element, _previous, onCleanup) => {
        if (element !== null) {
            onCleanup(
                watchClamp(element, ({ overflowing }) => {
                    if (!whole.value) {
                        cut.value = overflowing;
                    }
                }),
            );
        }
    },
    { immediate: true, flush: `post` },
);

// Anything else sticky inside the turn parks below the title (`--chat-pin`, chat.css). Left standing once the title goes:
// nothing in the turn reads it until the next one, and every write restyles the whole turn.
const title = useTemplateRef<HTMLElement>(`title`);
watch(
    title,
    (element, _previous, onCleanup) => {
        const turn = element?.closest<HTMLElement>(`.chat-pin-host`);
        if (!element || !turn) {
            return;
        }
        const observer = new ResizeObserver(() => {
            const cover = `${element.offsetHeight}px`;
            if (turn.style.getPropertyValue(`--chat-pin`) !== cover) {
                turn.style.setProperty(`--chat-pin`, cover);
            }
        });
        observer.observe(element);
        onCleanup(() => observer.disconnect());
    },
    { immediate: true, flush: `post` },
);

const track = useTemplateRef<HTMLElement>(`track`);
const seat = computed((): Seat | undefined => {
    const turn = track.value?.closest<HTMLElement>(`.chat-pin-host`);
    return track.value && turn && dock ? { turn, dock, frame, track: track.value, surface: surface.value } : undefined;
});
watchEffect((onCleanup) => seat.value && onCleanup(watchSeat(seat.value)), { flush: `post` });
// The bar's corner growing or shrinking moves a title without resizing it.
const line = useBarLine();
watch(
    () => line?.place.value,
    () => seat.value && readSeat(seat.value),
    { flush: `post` },
);

// One direction only, and not at the end of a drag over the words.
const onWords = (): void => {
    const selection = words.value?.ownerDocument.defaultView?.getSelection();
    if (cut.value && !open.value && selection?.isCollapsed !== false) {
        void unfold(true);
    }
};
const toggle = (): void => {
    if (open.value && words.value !== null) {
        words.value.scrollTop = 0;
    }
    void unfold(!open.value);
};
</script>

<template>
    <div ref="track" class="chat-title-track" :class="{ 'chat-title-held': held }" :inert="!held">
        <div ref="title" class="chat-title flex flex-col items-end" :class="{ 'chat-prompt-open': whole }">
            <div class="chat-title-line group relative flex items-center gap-1">
                <ChatPinnedAttachments v-if="attachments.length > 0" :attachments="attachments" class="mr-1 self-start" />
                <!-- One nowrap line's min-content is the whole prompt; `min-w-0` lets the bubble shrink to the line's own width. -->
                <div v-if="text" ref="surface" class="chat-surface relative min-w-0" :class="{ 'chat-prompt-clamped': cut && !whole }">
                    <!-- The prompt itself, a scroll above, is what a screen reader reads. -->
                    <div
                        ref="words"
                        aria-hidden="true"
                        class="chat-prompt-text whitespace-pre-wrap px-4 py-2.5 text-xs leading-relaxed text-content"
                        :class="{ 'cursor-pointer': cut && !open }"
                        @click="onWords"
                    >
                        {{ shown }}
                    </div>
                    <button
                        v-if="cut"
                        type="button"
                        class="chat-prompt-toggle touch-target"
                        :aria-expanded="open"
                        :aria-label="open ? t(`chat.chatMessageView.collapseMessage`) : t(`chat.chatMessageView.expandMessage`)"
                        @click="toggle"
                    >
                        <Icon :name="open ? 'chevron-up' : 'chevron-down'" class="text-2xs" />
                    </button>
                </div>
                <ChatPromptAuthor :message="message" />
                <ChatPromptEdit :message="message" />
            </div>
            <!-- As far under the title as under the bubble, whose own it is drawn over on the way. -->
            <span v-if="trailer" class="mt-(--chat-gap) text-2xs text-subtle">{{ trailer }}</span>
        </div>
    </div>
</template>
