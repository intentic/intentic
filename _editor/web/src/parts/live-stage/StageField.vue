<script setup lang="ts">
import type { StageField } from "../../models/browsers/stageField";

// The hidden field a live picture is typed into (models/browsers/stageField.ts), and trackpad mode's cursor, which the
// picture carries none of: what every live stage draws for input. Typing, an input method's candidates, dictation, a
// paste and a phone's keyboard all land here and go to the far end.
defineProps<{
    readonly field: StageField;
    // The field's name for a screen reader.
    readonly label: string;
    // What each event means there: the stage's own keys, or the sink's (inputSink.ts).
    readonly listeners: {
        readonly keydown: (event: KeyboardEvent) => void;
        readonly keyup?: (event: KeyboardEvent) => void;
        readonly beforeinput: (event: InputEvent) => void;
        readonly input: (event: Event) => void;
        readonly compositionupdate: (event: CompositionEvent) => void;
        readonly compositionend: (event: CompositionEvent) => void;
        readonly paste: (event: ClipboardEvent) => void;
    };
    readonly dot?: { readonly left: string; readonly top: string } | undefined;
}>();
</script>

<template>
    <!-- allow(inputs): never seen, a field only so the person's browser has somewhere to type; the design system's fields are for what a reader sees -->
    <textarea
        :ref="field.bindSink"
        data-zooms-own-page
        tabindex="-1"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        :inputmode="field.inputMode.value"
        :aria-label="label"
        class="pointer-events-none absolute z-0 h-px w-px resize-none overflow-hidden opacity-0"
        :style="field.sinkAt.value"
        v-on="listeners"
    />
    <div
        v-if="dot"
        class="pointer-events-none absolute z-[2] h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-black/60 shadow"
        :style="dot"
    />
</template>
