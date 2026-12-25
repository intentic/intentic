<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { onBeforeUnmount } from "vue";
import { arrowFor, type TouchKey, useTouchKeys } from "./useTouchKeys";

// The keys a phone's keyboard has not got, along the terminal's foot. Pressed on the way up, so a swipe along the row
// scrolls it and types nothing; and never taking the focus, so the keyboard stays as it was.

const t = useT();

const { send, applicationKeys, focus } = defineProps<{
    send: (data: string) => void;
    // Whether the program in front asked for the arrows' other spelling.
    applicationKeys: () => boolean;
    // Brings the keyboard up: Ctrl waits for a letter from it.
    focus: () => void;
}>();

const { ctrlArmed, toggleCtrl, KEYS } = useTouchKeys();

// How long a key is held before it repeats, and how fast it then goes (ms).
const HOLD_MS = 350;
const REPEAT_MS = 70;
let repeating: ReturnType<typeof setTimeout> | undefined;
// A hold already typed it: the click that ends it is not one more.
let held = false;

const type = (key: TouchKey): void => send(arrowFor(key.data, applicationKeys()));
const release = (): void => {
    clearTimeout(repeating);
    repeating = undefined;
};
const hold = (key: TouchKey): void => {
    release();
    held = false;
    if (key.repeats === undefined) {
        return;
    }
    const again = (): void => {
        held = true;
        type(key);
        // allow(product-polling): a held key repeats as a keyboard's does, and stops when the finger lifts or the row goes
        repeating = setTimeout(again, REPEAT_MS);
    };
    repeating = setTimeout(again, HOLD_MS);
};
const press = (key: TouchKey): void => {
    release();
    if (!held) {
        type(key);
    }
    held = false;
};
onBeforeUnmount(release);

const armCtrl = (): void => {
    toggleCtrl();
    if (ctrlArmed.value) {
        focus();
    }
};

// A press held long enough to be a menu's moves the focus with no mousedown to stop it, and the keyboard went away under
// an arrow still going: handed straight back, it stays.
const giveBack = (event: FocusEvent): void => {
    const from = event.relatedTarget;
    if (from instanceof HTMLElement && from.matches(`.xterm-helper-textarea`)) {
        from.focus({ preventScroll: true });
    }
};

// 44px high at the screen's bottom edge, where aim is worst, and narrow enough that the eighth, the last arrow, is in
// sight on a small phone with the ninth looking in from the edge.
const KEY = `inline-flex h-11 min-w-[calc((100vw-2.5rem)/8.6)] shrink-0 select-none items-center justify-center rounded-md border px-1 text-xs font-medium active:bg-overlay`;
const PLAIN = `border-line bg-canvas text-content`;
</script>

<template>
    <div
        class="scrollbar-none flex shrink-0 touch-pan-x items-center gap-1 overflow-x-auto overscroll-x-contain border-t border-line bg-card px-1.5 py-1"
        @mousedown.prevent
        @contextmenu.prevent
        @focusin="giveBack"
    >
        <button type="button" :class="[KEY, PLAIN]" :aria-label="KEYS.interrupt.name" @click="press(KEYS.interrupt)">{{ KEYS.interrupt.label }}</button>
        <button
            type="button"
            :class="[KEY, ctrlArmed ? 'border-primary-500/60 bg-primary-500/16 text-accent' : PLAIN]"
            :aria-pressed="ctrlArmed"
            @click="armCtrl"
        >
            {{ t(`terminal.terminalPanel.ctrl`) }}
        </button>
        <button
            v-for="key in KEYS.rest"
            :key="key.label"
            type="button"
            :class="[KEY, PLAIN]"
            @pointerdown="hold(key)"
            @pointercancel="release"
            @pointerleave="release"
            @click="press(key)"
        >
            {{ key.label }}
        </button>
    </div>
</template>
