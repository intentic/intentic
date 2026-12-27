<!-- ONE THING THE + OFFERS, A PRESS IN TWO PARTS: the thing itself opens it in a tab, as it always has, and the end of it,
     which is as tall and is there once the row is come to, opens it beside what is in front. The end draws where that is. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import PlaceGlyph from "./PlaceGlyph.vue";

const { name, picked, beside, wanted } = defineProps<{
    name: string;
    /** Under the pointer, or where the arrows are. */
    picked: boolean;
    /** Where beside what is in front it would come; none where it cannot. */
    beside: { readonly columns: number; readonly at: number } | undefined;
    /** Shift is held: a press anywhere on it opens it there. */
    wanted: boolean;
}>();
const emit = defineEmits<{
    hover: [];
    open: [beside: boolean];
    /** The pointer is on its end, or has left it. */
    aim: [on: boolean];
}>();

const t = useT();
</script>

<template>
    <div
        role="option"
        :aria-selected="picked"
        class="group/open flex min-w-0 cursor-pointer items-center rounded-lg text-xs text-content select-none"
        :class="picked ? `ui-row-cursor` : ``"
        @pointermove="picked || emit(`hover`)"
        @click="(event) => emit(`open`, event.shiftKey)"
    >
        <!-- As long without an end, so what stands at the end of two rows is in one line. -->
        <span class="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 pl-2.5 pointer-coarse:min-h-11" :class="beside ? `` : `pr-11`"><slot /></span>
        <button
            v-if="beside"
            type="button"
            tabindex="-1"
            class="flex w-11 shrink-0 cursor-pointer items-center justify-center self-stretch rounded-r-lg text-sm transition-colors hover:bg-content/10 hover:text-link pointer-coarse:opacity-100"
            :class="[picked ? `` : `opacity-0`, picked && wanted ? `bg-content/10 text-link` : `text-muted`]"
            :aria-label="t(`local.browser.opener.openBeside`, { name })"
            @click.stop="emit(`open`, true)"
            @pointerenter="emit(`aim`, true)"
            @pointerleave="emit(`aim`, false)"
        >
            <PlaceGlyph :columns="beside.columns" :at="beside.at" />
        </button>
    </div>
</template>
