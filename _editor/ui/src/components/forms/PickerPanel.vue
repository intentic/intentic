<!-- The picker supports wrapped arrow navigation, Enter to pick, and Escape to clear and close. -->
<script setup lang="ts" generic="T extends string">
import { computed, nextTick, onMounted, ref } from "vue";
import { useDevice } from "../../composables/useDevice.js";
import { useListNavigation } from "../../composables/useListNavigation.js";
import { FACE_SIZES } from "../brand/roleFace.js";
import RoleFace from "../brand/RoleFace.vue";
import { ListFill } from "../rows/fill/listFill.js";
import SectionHeader from "../rows/SectionHeader.vue";
import SearchBar from "./SearchBar.vue";
import { filterPickerGroups, nextPickerId, normalizePickerGroups, type PickerOption, type PickerOptions } from "./picker.js";
import { useT } from "../../i18n/index.js";

const t = useT();

const {
    options,
    selectedValue,
    searchThreshold = 8,
    autofocus = false,
    listLabel,
    labelClass,
} = defineProps<{
    options: PickerOptions<T>;
    selectedValue: T | undefined;
    /** Show the filter box once the option count reaches this (0 = always). */
    searchThreshold?: number;
    /** Desktop hosts focus the panel on open; the mobile sheet must not summon the soft keyboard. */
    autofocus?: boolean;
    listLabel?: string;
    /** Extra classes on every option label in the panel rows. */
    labelClass?: string;
}>();

const emit = defineEmits<{ pick: [option: PickerOption<T>]; close: [] }>();

const panelId = nextPickerId();

const query = ref(``);
const groups = computed(() => normalizePickerGroups(options));
const optionCount = computed(() => groups.value.reduce((count, group) => count + group.options.length, 0));
// A phone's sheet stands as tall as its rows, so a filter earns its place there only once they outgrow the screen.
const PHONE_ROWS = 12;
const { mobile } = useDevice();
const searchable = computed(
    () => optionCount.value >= (mobile.value && searchThreshold > 0 ? Math.max(searchThreshold, PHONE_ROWS) : searchThreshold),
);

// What the filter leaves (picker.ts filterPickerGroups); each row keeps its visual index for the keyboard.
const shown = computed(() => {
    let index = 0;
    return filterPickerGroups(groups.value, query.value).map((group, groupIndex) => ({
        key: group.label ?? `group-${groupIndex}`,
        label: group.label,
        rows: group.options.map((option) => ({ option, index: index++ })),
    }));
});
const flat = computed<readonly PickerOption<T>[]>(() => shown.value.flatMap((group) => group.rows.map((row) => row.option)));

// Any hinted row makes the whole list top-align, so icons and checks don't step up and down row by row.
const hinted = computed(() => flat.value.some((option) => option.hint !== undefined));

// Same rule for row height: any faced row makes the whole list use the taller height, evenly across filters.
// It also buys the face its box out of the rows' own padding, so a faced list is no taller than `min-h-10` already made it.
const faced = computed(() => flat.value.some((option) => option.face !== undefined));

const { activeIndex, activeRow, move, setRowEl } = useListNavigation(
    flat,
    (option) => option.value,
    (rows) => rows.findIndex((option) => option.value === selectedValue),
    (option) => option.disabled === true,
);
const activeDescendant = computed(() => (flat.value.length > 0 ? `${panelId}-opt-${activeIndex.value}` : undefined));
// A long list (every time zone) is drawn a screenful first, and always as far down as the highlight, which it scrolls to.
const leastOf = (rows: readonly { index: number }[]): number => activeIndex.value - (rows[0]?.index ?? 0) + 1;

const searchInput = ref<{ focus: () => void } | null>(null);
const listEl = ref<HTMLElement | null>(null);

const pick = (option: PickerOption<T>): void => {
    if (option.disabled === true) {
        return;
    }
    emit(`pick`, option);
};

const onKeydown = (event: KeyboardEvent): void => {
    switch (event.key) {
        case `ArrowDown`:
            event.preventDefault();
            move(1);
            return;
        case `ArrowUp`:
            event.preventDefault();
            move(-1);
            return;
        case `Enter`:
            event.preventDefault();
            if (activeRow.value !== undefined) {
                pick(activeRow.value);
            }
            return;
        case `Escape`:
            // Esc clears the query first; stopPropagation keeps the host popover's own Esc handler from closing it too.
            if (query.value.length > 0) {
                event.stopPropagation();
                query.value = ``;
                return;
            }
            emit(`close`);
            return;
        default:
    }
};

onMounted(() => {
    // Open on the current choice, not the top: the highlight is the panel's answer to "what is it set to".
    const selectedIndex = flat.value.findIndex((option) => option.value === selectedValue);
    if (selectedIndex > 0) {
        activeIndex.value = selectedIndex;
    }
    void nextTick(() => {
        move(0); // a zero-step move scrolls the highlight into view
        if (autofocus) {
            (searchable.value ? searchInput.value : listEl.value)?.focus();
        }
    });
});
</script>

<template>
    <div class="flex min-h-0 min-w-0 flex-col" @keydown="onKeydown">
        <SearchBar
            v-if="searchable"
            ref="searchInput"
            v-model="query"
            class="max-md:sticky max-md:-top-2 max-md:z-10 max-md:bg-card"
            :aria-controls="`${panelId}-list`"
            :aria-activedescendant="activeDescendant"
        />
        <!-- In a phone's sheet the sheet is the scroller: a list scrolling inside it showed a third of the screen of names, and a
             finger pulling that list back down to its top put the whole sheet away. -->
        <div
            :id="`${panelId}-list`"
            ref="listEl"
            role="listbox"
            :aria-label="listLabel"
            :aria-activedescendant="!searchable ? activeDescendant : undefined"
            tabindex="-1"
            class="min-h-0 min-w-0 py-1 focus:outline-none md:max-h-72 md:overflow-y-auto"
        >
            <template v-for="group in shown" :key="group.key">
                <SectionHeader v-if="group.label !== undefined" :label="group.label" density="dense" class="px-3 pb-1 pt-2" role="presentation" />
                <ListFill :pitch="28" :least="leastOf(group.rows)">
                    <button
                        v-for="row in group.rows"
                        :id="`${panelId}-opt-${row.index}`"
                        :key="row.option.value"
                        :ref="(el) => setRowEl(row.option.value, el)"
                        type="button"
                        role="option"
                        tabindex="-1"
                        :aria-selected="row.option.value === selectedValue"
                        class="ui-row-select ui-off flex w-full gap-2 px-3 text-left max-md:min-h-12 max-md:gap-3 max-md:rounded-lg"
                        :class="[
                            { 'ui-row-cursor': row.index === activeIndex, 'ui-row-select-on': row.option.value === selectedValue },
                            hinted ? `items-start` : `items-center`,
                            faced ? `min-h-10 py-0.5` : hinted ? `py-2` : `py-1.5`,
                        ]"
                        :disabled="row.option.disabled === true"
                        @click="pick(row.option)"
                        @mouseenter="row.option.disabled !== true && (activeIndex = row.index)"
                    >
                        <slot name="icon" :option="row.option">
                            <!-- A row naming a person wears their face, bigger than the trigger's: a form field must not grow, a panel row can. -->
                            <RoleFace v-if="row.option.face !== undefined" :role="row.option.face" :size="FACE_SIZES.row" />
                            <Icon
                                v-else-if="row.option.icon !== undefined"
                                :name="row.option.icon"
                                class="shrink-0 text-xs"
                                :class="row.option.value === selectedValue ? `` : `text-muted`"
                                data-select-glyph
                                aria-hidden="true"
                            />
                        </slot>
                        <!-- Label and hint share one column, under the words they explain, not the icon; a check must clear both lines. -->
                        <span class="flex min-w-0 shrink flex-col gap-0.5">
                            <span
                                class="truncate text-sm text-content md:text-xs"
                                :class="[row.option.mono === true ? `font-mono` : ``, labelClass]"
                                data-select-title
                                >{{ row.option.label }}</span
                            >
                            <!-- Wraps on purpose: a sentence cut off mid-clause teaches nothing, and height is the only room left to spend. -->
                            <span v-if="row.option.hint !== undefined" class="text-2xs leading-snug text-subtle">{{ row.option.hint }}</span>
                        </span>
                        <span v-if="row.option.description !== undefined" class="min-w-0 flex-1 truncate text-right text-2xs text-subtle">{{
                            row.option.description
                        }}</span>
                        <Icon
                            v-if="row.option.value === selectedValue"
                            name="check"
                            class="ml-auto shrink-0 text-2xs text-accent"
                            aria-hidden="true"
                        />
                    </button>
                </ListFill>
            </template>
            <p v-if="flat.length === 0" class="px-3 py-3 text-center text-2xs text-subtle">{{ t(`ui.pickerPanel.noMatches`) }}</p>
        </div>
        <div class="sr-only" aria-live="polite">{{ t(`ui.pickerPanel.options`, { count: flat.length }, flat.length) }}</div>
    </div>
</template>
