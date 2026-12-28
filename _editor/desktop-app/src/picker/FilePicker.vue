<script setup lang="ts">
import { Button, formatBytes, formatTimestamp, freshness, Icon, Notice, SectionHeader, ui, useUniformRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { primaryHeld } from "@intentic/ui/keys";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { clearForCardShadow } from "../cardShadow";
import { dragWindow } from "../dragWindow";
import {
    alsoChosen,
    chosenOf,
    countWords,
    entryIcon,
    joinPath,
    keyAction,
    nameOf,
    PLACE_ICON,
    pickerAnswer,
    pickerList,
    pickerPlaces,
    placeLabel,
    placeOf,
    refusalWords,
    selectable,
    titleOf,
    typedTo,
    type PickCard,
    type PickerEntry,
    type PickerListing,
    type PickerPlace,
} from "./picker";

/* THE APP'S OWN FILE PICKER (picker.ts words it, src-tauri/src/picker.rs reads the disk): the places down the side, the
   folder's path over its entries, the answer under them. A dense list, not a file manager: it goes into folders, goes
   up, takes a typed path, and answers with one folder or one file. */

const { card, framed = false } = defineProps<{
    card: PickCard;
    /** The card is its window (windows/picker_card.rs): its header moves the window, and on Linux it stands in a gutter
     *  of its own shadow. Off in a page that lays it over itself (the dev stand-in). */
    framed?: boolean;
}>();

const t = useT();
const want = card.want;

const ownShadow = framed && clearForCardShadow();

const listing = ref<PickerListing | undefined>(undefined);
const places = ref<readonly PickerPlace[]>([]);
const at = ref(-1);
/** The rows chosen at once, in a pick of many: more than the one with the keyboard. */
const also = ref<ReadonlySet<number>>(new Set());
const showHidden = ref(false);
const loading = ref(false);
const trouble = ref<string | undefined>(undefined);
const typed = ref(``);
const list = ref<HTMLElement | undefined>(undefined);
const rows = ref<HTMLElement | undefined>(undefined);
const pathField = ref<HTMLInputElement | undefined>(undefined);

const entries = computed(() => listing.value?.entries ?? []);
const selected = computed((): PickerEntry | undefined => entries.value[at.value]);
const target = computed(() => chosenOf(want, listing.value, selected.value));
const isChosen = (index: number): boolean => index === at.value || also.value.has(index);
const chooseLabel = computed(() => {
    if (want === `folder`) {
        return t(`desktop.picker.choose`, { name: nameOf(target.value ?? ``) });
    }
    return also.value.size > 1 ? t(`desktop.picker.openMany`, { count: also.value.size }) : t(`desktop.picker.open`);
});
// Any other row the keyboard or a plain press comes to is the one chosen.
watch(at, () => {
    if (!also.value.has(at.value)) {
        also.value = new Set();
    }
});
const litPlace = computed(() => (listing.value === undefined ? undefined : placeOf(places.value, listing.value.path)));
const rowId = (index: number): string => `picker-row-${index}`;

// Only the rows in sight are drawn: a folder can hold thousands (picker.rs MOST_ENTRIES), and each arrow press redraws
// the list. ROW_PX stands until the first row is measured.
const ROW_PX = 22;
const { first, last, holder, onScroll, show, toTop } = useUniformRows(list, rows, () => entries.value.length, ROW_PX);
const drawn = computed(() => entries.value.slice(first.value, last.value).map((entry, index) => ({ entry, index: first.value + index })));

const scrollToRow = async (): Promise<void> => {
    await nextTick();
    if (at.value >= 0) {
        await show(at.value);
        document.getElementById(rowId(at.value))?.scrollIntoView({ block: `nearest` });
    }
};

const answer = async (...paths: readonly string[]): Promise<void> => {
    const answered = await pickerAnswer(paths);
    if (!answered.ok) {
        trouble.value = refusalWords(answered.refusal, want);
    }
};

// Only the newest read lands: a folder answering late must not replace the one the reader has moved on to.
let reads = 0;
/** Show the folder at `path` (typed, or pressed), with the row named `select` selected (the folder Up came from).
 *  Whether it is shown now; one that could not be is said over the list, which keeps the folder it showed. */
const go = async (path: string, select?: string): Promise<boolean> => {
    reads += 1;
    const read = reads;
    loading.value = true;
    const listed = await pickerList(path, listing.value?.path ?? null, showHidden.value);
    if (read !== reads) {
        return false;
    }
    loading.value = false;
    if (listed.ok) {
        const next = listed.value;
        const moved = next.path !== listing.value?.path;
        trouble.value = undefined;
        listing.value = next;
        also.value = new Set();
        typed.value = next.path;
        at.value = select === undefined ? -1 : next.entries.findIndex((entry) => entry.name === select && selectable(entry, want));
        if (moved) {
            toTop();
        }
        void scrollToRow();
        return true;
    }
    const { refusal } = listed;
    // A file's path typed into a file pick is that file chosen.
    if (refusal.kind === `notFolder` && want === `file`) {
        await answer(refusal.path);
        return false;
    }
    trouble.value = refusalWords(refusal, want);
    console.warn(`[picker] ${refusal.path}: ${refusal.detail}`);
    return false;
};

const up = (): void => {
    const shown = listing.value;
    if (shown?.parent != null) {
        void go(shown.parent, nameOf(shown.path));
    }
};

/** Into the folder selected, or a file selected chosen. */
const open = (index = at.value): void => {
    const entry = entries.value[index];
    const shown = listing.value;
    if (entry === undefined || shown === undefined || !selectable(entry, want)) {
        return;
    }
    if (entry.kind === `folder`) {
        void go(joinPath(shown.path, entry.name));
    } else {
        void answer(joinPath(shown.path, entry.name));
    }
};

const choose = async (): Promise<void> => {
    const shown = listing.value;
    if (also.value.size > 1 && shown !== undefined) {
        const names = [...also.value].sort((one, other) => one - other).flatMap((index) => entries.value[index]?.name ?? []);
        await answer(...names.map((name) => joinPath(shown.path, name)));
    } else if (target.value !== undefined) {
        await answer(target.value);
    }
};

// Nothing chosen, as Escape, the × or Cancel says: the app closes the card and the caller hears nothing.
const cancel = (): Promise<void> => answer();

const toggleHidden = (): void => {
    showHidden.value = !showHidden.value;
    const shown = listing.value;
    if (shown !== undefined) {
        void go(shown.path, selected.value?.name);
    }
};

const focusList = (): void => list.value?.focus();

const press = (index: number, event: MouseEvent): void => {
    const entry = entries.value[index];
    if (entry !== undefined && selectable(entry, want)) {
        const adds = card.many && (event.shiftKey || primaryHeld(event));
        also.value = adds ? alsoChosen(entries.value, also.value, at.value, index, event.shiftKey) : new Set();
        at.value = also.value.size > 0 && !also.value.has(index) ? Math.min(...also.value) : index;
        focusList();
    }
};

// Letters typed in a quick run jump to the name they start; a pause starts the run again.
let run = ``;
let runAt = 0;
const RUN_GAP_MS = 800;

/** The list's keys, and every other but the path field's (keyAction says which does what). */
const onKey = (event: KeyboardEvent): void => {
    const on = event.target;
    if (on instanceof HTMLInputElement) {
        return;
    }
    // A focused button presses itself.
    if (on instanceof HTMLButtonElement && (event.key === `Enter` || event.key === ` `)) {
        return;
    }
    const action = keyAction(event, entries.value, want, at.value);
    switch (action.kind) {
        case `none`:
            return;
        case `move`:
            at.value = action.to;
            void scrollToRow();
            break;
        case `open`:
            open();
            break;
        case `up`:
            up();
            break;
        case `choose`:
            void choose();
            break;
        case `cancel`:
            void cancel();
            break;
        case `path`:
            typed.value = action.typed === `` ? (listing.value?.path ?? ``) : action.typed;
            void nextTick(() => {
                pathField.value?.focus();
                if (action.typed === ``) {
                    pathField.value?.select();
                }
            });
            break;
        case `hidden`:
            toggleHidden();
            break;
        case `type`: {
            const now = Date.now();
            run = now - runAt > RUN_GAP_MS ? action.letter : run + action.letter;
            runAt = now;
            const to = typedTo(entries.value, want, run, at.value);
            if (to >= 0) {
                at.value = to;
                void scrollToRow();
            }
            break;
        }
    }
    event.preventDefault();
};

/** The path field's own keys: Enter goes to what it says, Escape puts it back (and cancels when nothing was changed). */
const onPathKey = (event: KeyboardEvent): void => {
    if (event.key === `Enter`) {
        event.preventDefault();
        // The list takes the keys again once the path is shown; a path refused stays in the field to be corrected.
        void go(typed.value).then((shown) => shown && focusList());
    } else if (event.key === `Escape`) {
        event.preventDefault();
        if (typed.value !== (listing.value?.path ?? ``)) {
            typed.value = listing.value?.path ?? ``;
            focusList();
        } else {
            void cancel();
        }
    }
};

const goPlace = (place: PickerPlace): void => {
    void go(place.path).then(focusList);
};

const sizeOf = (entry: PickerEntry): string => (entry.size === null ? `` : formatBytes(entry.size));

onMounted(async () => {
    focusList();
    const [read] = await Promise.allSettled([pickerPlaces(), go(card.start ?? `~`)]);
    if (read.status === `fulfilled`) {
        places.value = read.value;
    }
});
</script>

<template>
    <div class="text-content" :class="framed ? [`h-dvh`, ownShadow ? `p-6` : `bg-canvas`] : `h-full`" @keydown="onKey">
        <div
            class="flex h-full flex-col overflow-hidden bg-canvas"
            :class="{ 'rounded-lg border border-line shadow-lg': ownShadow || !framed }"
            role="dialog"
            aria-modal="true"
            :aria-label="titleOf(card)"
        >
            <!-- The header is the title bar: every press on it that isn't the × moves the window (dragWindow.ts). -->
            <header class="flex items-center gap-3 px-4 pt-3 pb-2 select-none" @mousedown="framed ? dragWindow($event) : undefined">
                <h1 class="min-w-0 flex-1 truncate text-sm font-semibold">{{ titleOf(card) }}</h1>
                <button type="button" :class="ui.iconButton({ size: `md` })" :aria-label="t(`ui.action.cancel`)" @click="cancel">
                    <Icon name="times" />
                </button>
            </header>

            <!-- Where this is: up a folder, the path to type over, and whether hidden files show. -->
            <div class="flex items-center gap-1.5 px-4 pb-2">
                <button
                    type="button"
                    :class="ui.iconButton({ size: `lg` })"
                    :disabled="listing?.parent == null"
                    :aria-label="t(`desktop.picker.up`)"
                    v-tooltip.bottom="t(`desktop.picker.up`)"
                    data-test="picker-up"
                    @click="up"
                >
                    <Icon name="arrow-up" />
                </button>
                <input
                    ref="pathField"
                    v-model="typed"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    :aria-label="t(`desktop.picker.path`)"
                    :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)"
                    data-test="picker-path"
                    @keydown="onPathKey"
                />
                <button
                    type="button"
                    :class="ui.iconButton({ size: `lg`, on: showHidden })"
                    :aria-pressed="showHidden"
                    :aria-label="t(`desktop.picker.hiddenFiles`)"
                    v-tooltip.bottom="t(`desktop.picker.hiddenFiles`)"
                    @click="toggleHidden"
                >
                    <Icon :name="showHidden ? `eye` : `eye-slash`" />
                </button>
            </div>

            <div v-if="trouble !== undefined" class="px-4 pb-2">
                <Notice tone="danger" class="text-xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="trouble = undefined">{{ trouble }}</Notice>
            </div>

            <div class="flex min-h-0 flex-1 border-y border-line-subtle">
                <!-- Where a pick can start: home, each drive plugged in, the whole file system. -->
                <nav
                    class="flex w-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line-subtle p-2"
                    :aria-label="t(`desktop.picker.places`)"
                >
                    <SectionHeader :label="t(`desktop.picker.places`)" density="dense" class="px-2 py-1" />
                    <button
                        v-for="place in places"
                        :key="place.path"
                        type="button"
                        class="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors"
                        :class="litPlace?.path === place.path ? `ui-row-select-on text-link` : `hover:bg-content/5`"
                        :title="place.path"
                        @click="goPlace(place)"
                    >
                        <Icon
                            :name="PLACE_ICON[place.kind]"
                            class="shrink-0 text-sm"
                            :class="litPlace?.path === place.path ? `text-link` : `text-muted`"
                        />
                        <span class="min-w-0 flex-1 truncate">{{ placeLabel(place) }}</span>
                    </button>
                </nav>

                <!-- The folder's entries, folders first; in a folder pick its files show, dimmed, so the folder is
                     recognised by what it holds. -->
                <div
                    ref="list"
                    class="min-w-0 flex-1 overflow-y-auto p-1 outline-none transition-opacity"
                    :class="{ 'opacity-60': loading }"
                    role="listbox"
                    :aria-multiselectable="card.many"
                    tabindex="0"
                    data-quiet-focus
                    :aria-label="listing?.path"
                    :aria-busy="loading"
                    :aria-activedescendant="at >= first && at < last ? rowId(at) : undefined"
                    data-test="picker-list"
                    @scroll.passive="onScroll"
                >
                    <div ref="rows" role="presentation" :style="holder">
                        <div
                            v-for="{ entry, index } in drawn"
                            :id="rowId(index)"
                            :key="entry.name"
                            role="option"
                            :aria-setsize="entries.length"
                            :aria-posinset="index + 1"
                            :aria-selected="isChosen(index)"
                            :aria-disabled="!selectable(entry, want)"
                            class="flex items-center gap-2 rounded-md px-2 py-0.5 text-xs"
                            :class="[
                                isChosen(index) ? `ui-row-select-on text-link` : selectable(entry, want) ? `hover:bg-content/5` : ``,
                                selectable(entry, want) ? `cursor-default` : `text-subtle opacity-60`,
                            ]"
                            :title="entry.broken ? t(`desktop.picker.brokenLink`) : undefined"
                            @click="press(index, $event)"
                            @dblclick="open(index)"
                        >
                            <Icon
                                :name="entryIcon(entry)"
                                class="shrink-0 text-sm"
                                :class="isChosen(index) ? `text-link` : entry.kind === `folder` ? `text-muted` : `text-subtle`"
                            />
                            <span class="min-w-0 flex-1 truncate" :class="{ 'text-subtle': entry.broken }">{{ entry.name }}</span>
                            <Icon v-if="entry.link && !entry.broken" name="link" class="shrink-0 text-2xs text-subtle" />
                            <span class="w-16 shrink-0 text-right text-2xs text-subtle tabular-nums">{{ sizeOf(entry) }}</span>
                            <span
                                class="w-20 shrink-0 text-right text-2xs text-subtle"
                                :title="entry.modified === null ? undefined : formatTimestamp(entry.modified)"
                                >{{ entry.modified === null ? `` : freshness(entry.modified) }}</span
                            >
                        </div>
                    </div>
                    <p v-if="listing !== undefined && entries.length === 0" class="px-2 py-6 text-center text-xs text-subtle">
                        {{ t(`desktop.picker.empty`) }}
                    </p>
                </div>
            </div>

            <!-- How much is here, and the answer: Cancel, and the one press this card is open for. -->
            <footer class="flex items-center gap-2 px-4 py-3">
                <span class="min-w-0 flex-1 truncate text-2xs text-subtle" data-test="picker-count">
                    <template v-if="loading">{{ t(`desktop.picker.loading`) }}</template>
                    <template v-else-if="listing !== undefined">
                        {{ countWords(listing)
                        }}<template v-if="listing.truncated"> · {{ t(`desktop.picker.truncated`, { count: entries.length }) }}</template>
                    </template>
                </span>
                <Button tier="quiet" size="small" :label="t(`ui.action.cancel`)" @click="cancel" />
                <Button tier="accent" size="small" :label="chooseLabel" :disabled="target === undefined" data-test="picker-choose" @click="choose" />
            </footer>
        </div>
    </div>
</template>
