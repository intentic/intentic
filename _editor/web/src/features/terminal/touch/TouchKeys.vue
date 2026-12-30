<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { heldKey, heldKeyLook } from "../../../components/heldKey";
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

const { hold, press, release } = heldKey((key: TouchKey) => send(arrowFor(key.data, applicationKeys())));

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

// Narrow enough that the eighth, the last arrow, is in sight on a small phone with the ninth looking in from the edge.
const WIDTH = `min-w-[calc((100vw-2.5rem)/8.6)] px-1`;
</script>

<template>
    <div
        class="scrollbar-none flex shrink-0 touch-pan-x items-center gap-1 overflow-x-auto overscroll-x-contain border-t border-line bg-card px-1.5 py-1"
        @mousedown.prevent
        @contextmenu.prevent
        @focusin="giveBack"
    >
        <button type="button" :class="heldKeyLook(WIDTH)" :aria-label="KEYS.interrupt.name" @click="press(KEYS.interrupt)">
            {{ KEYS.interrupt.label }}
        </button>
        <button
            type="button"
            :class="heldKeyLook(WIDTH, ctrlArmed)"
            :aria-pressed="ctrlArmed"
            @click="armCtrl"
        >
            {{ t(`terminal.terminalPanel.ctrl`) }}
        </button>
        <button
            v-for="key in KEYS.rest"
            :key="key.label"
            type="button"
            :class="heldKeyLook(WIDTH)"
            @pointerdown="hold(key)"
            @pointercancel="release"
            @pointerleave="release"
            @click="press(key)"
        >
            {{ key.label }}
        </button>
    </div>
</template>
