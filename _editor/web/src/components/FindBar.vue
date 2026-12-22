<!-- The bar that finds words in what is on screen, floated over its top corner so what it lights stays in sight: a field,
     where the reader is among the matches, a step either way, and the way out. The terminal's scrollback and a
     conversation's messages are searched from the same one. -->
<script setup lang="ts">
import { SearchBar, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { keyCap } from "@intentic/ui/keys";
import { useTemplateRef } from "vue";

const { enter, count = `` } = defineProps<{
    placeholder: string;
    /** Names the field for assistive tech. */
    label: string;
    /** Where the reader is among the matches, in words; empty before anything is typed. */
    count?: string | undefined;
    /** What the step up and the step down are called. */
    previous: string;
    next: string;
    /** Which way Enter goes, Shift+Enter going the other: down a terminal, back through a chat. */
    enter: `previous` | `next`;
    /** The chords the two steps answer to, as this platform writes them. */
    keys: { readonly previous: string; readonly next: string };
}>();
const emit = defineEmits<{ previous: []; next: []; close: []; input: [] }>();
const query = defineModel<string>({ required: true });

const t = useT();
const field = useTemplateRef<InstanceType<typeof SearchBar>>(`field`);
defineExpose({ focus: (select?: boolean) => field.value?.focus(select) });

const step = (way: `previous` | `next`): void => (way === `next` ? emit(`next`) : emit(`previous`));
</script>

<template>
    <div class="flex items-center gap-1 rounded-md border border-line bg-card px-1.5 py-1 shadow-md" role="search" data-find-bar @keydown.esc.prevent.stop="emit(`close`)">
        <SearchBar
            ref="field"
            v-model="query"
            variant="field"
            dense
            :placeholder="placeholder"
            :aria-label="label"
            class="w-52 max-md:w-auto max-md:flex-1"
            @input="emit(`input`)"
            @keydown.enter.exact.prevent="step(enter)"
            @keydown.shift.enter.prevent="step(enter === `next` ? `previous` : `next`)"
        />
        <span class="min-w-14 text-center font-mono text-2xs text-muted" aria-live="polite" data-find-count>{{ count }}</span>
        <button type="button" :class="ui.iconButton()" :aria-label="previous" v-tooltip.top="{ title: previous, keys: keys.previous }" data-find-previous @click="emit(`previous`)">
            <Icon name="chevron-up" />
        </button>
        <button type="button" :class="ui.iconButton()" :aria-label="next" v-tooltip.top="{ title: next, keys: keys.next }" data-find-next @click="emit(`next`)">
            <Icon name="chevron-down" />
        </button>
        <button type="button" :class="ui.iconButton()" :aria-label="t(`terminal.terminalPanel.closeFind`)" v-tooltip.top="{ title: t(`ui.action.close`), keys: keyCap(`escape`) }" @click="emit(`close`)">
            <Icon name="times" />
        </button>
    </div>
</template>
