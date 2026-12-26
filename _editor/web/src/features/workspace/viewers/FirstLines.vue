<script setup lang="ts">
import { computed } from "vue";
import { editorType } from "../files/useMonaco";
import { digitsOf, firstLinesOf, TAB } from "./firstLines";

// A file's first screenful, its own words in the editor's own places, while the editor itself is still loading: the
// session's first file waits for Monaco and a grammar after its text has arrived, 2-3 seconds on a slow phone, and the
// text is what was asked for. Uncoloured, since the colours are what is being waited on.

const { code, touch } = defineProps<{
    code: string;
    /** Under a finger the editor has a slimmer gutter (CodeView's pointerOptions). */
    touch: boolean;
}>();

const lines = computed(() => firstLinesOf(code));
const type = editorType();
// Monaco's own sum: room for the digits, never fewer than the least it is told, then the marks' column, with the folding
// marks in it for a pointer.
const digits = computed(() => Math.max(touch ? 2 : 5, digitsOf(code)));
// The editor's own `padding` (CodeView).
const PAD_PX = 12;
const after = touch ? 10 : 26;
</script>

<template>
    <!-- Not for selecting: it is gone in a moment, and its text holds breaks the file does not. -->
    <div
        class="pointer-events-none select-none overflow-hidden font-mono text-content"
        :style="{ paddingBlock: `${PAD_PX}px`, fontSize: `${type.fontSize}px`, lineHeight: `${type.lineHeight}px`, tabSize: TAB }"
    >
        <div v-for="(line, index) in lines" :key="index" class="flex">
            <span class="shrink-0 text-right text-subtle" aria-hidden="true" :style="{ width: `${digits}ch`, marginInlineEnd: `${after}px` }">{{
                index + 1
            }}</span>
            <!-- A line that wraps goes on under its own first letter, as the editor wraps it. -->
            <span
                class="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere"
                :style="{ paddingInlineStart: `${line.indent}ch`, textIndent: `-${line.indent}ch` }"
                >{{ line.text }}</span
            >
        </div>
    </div>
</template>
