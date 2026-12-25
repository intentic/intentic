<!-- The bar that finds words in what is on screen: a field, where the reader is among the matches, a step either way, and
     the way out. The terminal's scrollback is searched from one floated over its top corner, a conversation's messages from
     one standing in the conversation's own bar (`inline`), where it covers none of them. -->
<script setup lang="ts">
import { SearchBar, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { keyCap } from "@intentic/ui/keys";
import { computed, useTemplateRef } from "vue";

const {
    enter,
    count = ``,
    inline = false,
} = defineProps<{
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
    /** Part of a bar and as wide as it is given, with no frame of its own. */
    inline?: boolean;
}>();
const emit = defineEmits<{ previous: []; next: []; close: []; input: [] }>();
const query = defineModel<string>({ required: true });

const t = useT();
const field = useTemplateRef<InstanceType<typeof SearchBar>>(`field`);
defineExpose({ focus: (select?: boolean) => field.value?.focus(select) });

// The size of the presses beside it, in a bar.
const size = computed(() => (inline ? `md` : `sm`));
const step = (way: `previous` | `next`): void => (way === `next` ? emit(`next`) : emit(`previous`));
</script>

<template>
    <div class="flex items-center gap-1" :class="inline ? `min-w-0` : `rounded-md border border-line bg-card px-1.5 py-1 shadow-md`" role="search" data-find-bar @keydown.esc.prevent.stop="emit(`close`)">
        <SearchBar
            ref="field"
            v-model="query"
            variant="field"
            dense
            :placeholder="placeholder"
            :aria-label="label"
            :class="inline ? `flex-1 max-md:h-10` : `w-52 max-md:w-auto max-md:flex-1`"
            @input="emit(`input`)"
            @keydown.enter.exact.prevent="step(enter)"
            @keydown.shift.enter.prevent="step(enter === `next` ? `previous` : `next`)"
        />
        <span class="min-w-14 shrink-0 text-center empty:max-md:hidden font-mono text-2xs text-muted" aria-live="polite" data-find-count>{{ count }}</span>
        <button type="button" :class="ui.iconButton({ size })" :aria-label="previous" v-tooltip.top="{ title: previous, keys: keys.previous }" data-find-previous @click="emit(`previous`)">
            <Icon name="chevron-up" />
        </button>
        <button type="button" :class="ui.iconButton({ size })" :aria-label="next" v-tooltip.top="{ title: next, keys: keys.next }" data-find-next @click="emit(`next`)">
            <Icon name="chevron-down" />
        </button>
        <button type="button" :class="ui.iconButton({ size })" :aria-label="t(`terminal.terminalPanel.closeFind`)" v-tooltip.top="{ title: t(`ui.action.close`), keys: keyCap(`escape`) }" @click="emit(`close`)">
            <Icon name="times" />
        </button>
    </div>
</template>
