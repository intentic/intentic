<!-- Which accounts a role speaks through, picked several at a time in a panel hanging off the list's Add (a sheet on a phone). -->
<script setup lang="ts">
import { Button, Icon, ListFill, ResponsiveOverlay, SearchBar, StatusBadge, ui, useDevice, useListNavigation } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useId, watch } from "vue";
import { RouterLink } from "vue-router";
import AccountMark from "./AccountMark.vue";
import { type AccountLine, findLines } from "./roleAccounts";

// Every account stays in its place, ticked or not, so a second pick is where the eye already is and a wrong one is taken
// back by the same press. The list behind follows each press.

const { lines, picked, icons, connectAt } = defineProps<{
    lines: readonly AccountLine[];
    picked: readonly string[];
    /** Each account's site icon, by its id, where the site has no brand mark here. */
    icons: ReadonlyMap<string, string>;
    /** Where an account not in the list is connected. */
    connectAt: string;
    anchor: HTMLElement | undefined;
}>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ toggle: [id: string] }>();

const t = useT();
const { mobile } = useDevice();
const listId = useId();

// A handful is read faster than it is searched.
const SEARCH_FROM = 8;
const searchable = computed(() => lines.length >= SEARCH_FROM);
const query = ref(``);
const held = computed(() => new Set(picked));
const shown = computed(() => findLines(lines, query.value));
const { activeIndex, activeRow, move, setRowEl } = useListNavigation(shown, (line) => line.id);
const optionId = (index: number): string => `${listId}-${index}`;

const search = ref<{ focus: () => void } | null>(null);
const list = ref<HTMLElement | null>(null);
watch(open, async (now) => {
    if (!now) {
        return;
    }
    query.value = ``;
    activeIndex.value = 0;
    await nextTick();
    // A sheet must not raise the phone's keyboard over the list it just opened.
    if (!mobile.value) {
        (search.value ?? list.value)?.focus();
    }
});

const onKey = (event: KeyboardEvent): void => {
    switch (event.key) {
        case `ArrowDown`:
        case `ArrowUp`:
            event.preventDefault();
            move(event.key === `ArrowDown` ? 1 : -1);
            return;
        case `Enter`:
            // On a link or a button of the panel's foot, Enter is that control's own.
            if (activeRow.value !== undefined && !(event.target instanceof Element && event.target.closest(`a, footer`) !== null)) {
                event.preventDefault();
                emit(`toggle`, activeRow.value.id);
            }
            return;
        case `Escape`:
            // The typed word goes first, so Escape steps back to the whole list before it closes anything.
            if (query.value !== ``) {
                event.stopPropagation();
                query.value = ``;
            }
            return;
        default:
    }
};
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="t(`sandbox.roleForm.speaksThrough`)" side="bottom" cross="end" panel-class="w-80">
        <div class="flex min-h-0 min-w-0 flex-col" @keydown="onKey">
            <SearchBar
                v-if="searchable"
                ref="search"
                v-model="query"
                :placeholder="t(`sandbox.roleIdentity.find`)"
                :aria-label="t(`sandbox.roleIdentity.find`)"
                :aria-controls="listId"
                :aria-activedescendant="activeRow === undefined ? undefined : optionId(activeIndex)"
            />
            <div
                :id="listId"
                ref="list"
                role="listbox"
                aria-multiselectable="true"
                tabindex="-1"
                :aria-label="t(`sandbox.roleForm.speaksThrough`)"
                :aria-activedescendant="activeRow === undefined ? undefined : optionId(activeIndex)"
                class="min-h-0 overflow-y-auto py-1 focus:outline-none md:max-h-80"
            >
                <ListFill :pitch="36" :least="activeIndex + 1">
                    <button
                        v-for="(line, index) in shown"
                        :id="optionId(index)"
                        :key="line.id"
                        :ref="(el) => setRowEl(line.id, el)"
                        type="button"
                        role="option"
                        tabindex="-1"
                        :aria-selected="held.has(line.id)"
                        class="ui-row-select flex w-full items-center gap-2.5 px-3 py-1.5 text-left max-md:min-h-11"
                        :class="{ 'ui-row-cursor': index === activeIndex, 'ui-row-select-on': held.has(line.id) }"
                        @click="emit(`toggle`, line.id)"
                        @mouseenter="activeIndex = index"
                    >
                        <!-- The box a checkbox draws, inside a row that is the press: it says at once that several can be picked. -->
                        <span
                            aria-hidden="true"
                            class="flex size-3.5 shrink-0 items-center justify-center rounded-sm border transition-colors"
                            :class="held.has(line.id) ? `border-primary-fill bg-primary-fill text-fill-content` : `border-line-strong bg-canvas`"
                        >
                            <Icon v-if="held.has(line.id)" name="check" class="text-4xs" />
                        </span>
                        <AccountMark :line="line" :size="24" :favicon="icons.get(line.id)" />
                        <span class="flex min-w-0 flex-1 items-baseline gap-2">
                            <span class="truncate text-sm text-content md:text-xs" data-select-title>{{ line.name }}</span>
                            <span v-if="line.detail !== undefined" class="min-w-0 flex-1 truncate text-2xs text-subtle">{{ line.detail }}</span>
                        </span>
                        <StatusBadge v-if="line.trouble !== undefined" size="xs" :variant="line.trouble.tone" :label="line.trouble.label" class="shrink-0" />
                    </button>
                </ListFill>
                <p v-if="shown.length === 0" class="px-3 py-3 text-center text-2xs text-subtle">{{ t(`ui.pickerPanel.noMatches`) }}</p>
            </div>
            <footer class="flex items-center justify-between gap-2 border-t border-line px-2 py-1.5">
                <RouterLink :to="connectAt" :class="ui.textButton({ tone: `quiet` })">{{ t(`sandbox.roleIdentity.connect`) }}</RouterLink>
                <Button :label="t(`ui.action.done`)" size="small" tier="quiet" @click="open = false" />
            </footer>
        </div>
    </ResponsiveOverlay>
</template>
