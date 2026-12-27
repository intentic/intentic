<!-- The address bar's suggestions, hung under the field: what Enter does first, then sandboxes, pages from history, open
     tabs, the search and the engine's suggestions (rank.ts orders them). A listbox the field owns (ARIA's combobox pattern): the
     keyboard stays in the field, which names the highlighted row as its active descendant, and a press on a row never
     takes the focus away from it. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import OmniboxRowFace from "./OmniboxRowFace.vue";
import type { OmniboxRow } from "./rank";

const { rows, highlight, listId, variant = `bar` } = defineProps<{
    rows: readonly OmniboxRow[];
    highlight: number;
    // The listbox's id, which the field's aria-controls names; each row's id is this and its index.
    listId: string;
    variant?: `bar` | `hero`;
}>();

const emit = defineEmits<{ choose: [row: OmniboxRow]; hover: [index: number]; remove: [row: OmniboxRow] }>();

const t = useT();
</script>

<template>
    <div
        :id="listId"
        role="listbox"
        data-over-page
        :aria-label="t(`browsers.omnibox.suggestions`)"
        class="absolute inset-x-0 top-full z-40 mt-1 flex max-h-[min(28rem,60vh)] flex-col gap-px overflow-y-auto rounded-xl border border-line bg-card p-1 shadow-lg"
        @mousedown.prevent
    >
        <div
            v-for="(row, index) in rows"
            :id="`${listId}-${index}`"
            :key="row.id"
            role="option"
            :aria-selected="index === highlight"
            class="ui-row-select group/row flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5"
            :class="[index === highlight ? 'ui-row-cursor' : '', variant === 'hero' ? 'py-2 text-sm' : 'py-1.5 text-xs']"
            @mousemove="index === highlight || emit(`hover`, index)"
            @click="emit(`choose`, row)"
        >
            <OmniboxRowFace :row="row" />
            <!-- Shift+Delete does the same from the keyboard. -->
            <button
                v-if="row.kind === `history`"
                type="button"
                tabindex="-1"
                class="flex size-5 shrink-0 items-center justify-center rounded-full text-subtle opacity-0 transition-opacity hover:bg-content/10 hover:text-content group-hover/row:opacity-100"
                :class="index === highlight ? 'opacity-100' : ''"
                :aria-label="t(`browsers.omnibox.remove`)"
                v-tooltip.bottom="t(`ui.action.remove`)"
                @click.stop="emit(`remove`, row)"
            >
                <Icon name="times" class="text-3xs" />
            </button>
        </div>
    </div>
</template>
