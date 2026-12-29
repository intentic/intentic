<!-- The app's right-click menu: PrimeVue's ContextMenu at house density, with a reserved icon/check gutter that's all-or-nothing per menu. A phone gets the same rows as a sheet (ContextMenuSheet.vue). -->
<script setup lang="ts">
import PrimeContextMenu from "primevue/contextmenu";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeUnmount, ref } from "vue";
import type { IconName } from "../../icons/iconSets.js";
import { useDevice } from "../../composables/useDevice.js";
import { browserOwnsClick } from "../../lib/link.js";
import Icon from "../primitives/Icon.vue";
import ContextMenuSheet from "./ContextMenuSheet.vue";

const {
    model,
    minWidth = 13,
    appendTo,
} = defineProps<{
    model: MenuItem[];
    /** What the rows are about (the file, the sandbox): a phone's sheet covers the thing that was pressed, so it says its name. */
    header?: string | undefined;
    /** rem: the menu's floor, so a short verb list doesn't render as a sliver. */
    minWidth?: number;
    /* Which document the menu opens in, for a caller that draws into one of its own (an iframe). */
    appendTo?: HTMLElement | string;
}>();

// PrimeVue hears Escape only on its own list, and a press only as the click that follows it: a menu whose list never took
// the keyboard stayed open through both, and through every other window that came in front of it. While one is open, the
// first of any of those anywhere closes it.
let closing: AbortController | undefined;
const watchForClosing = (): void => {
    closing?.abort();
    closing = new AbortController();
    const { signal } = closing;
    const hide = (): void => menu.value?.hide();
    window.addEventListener(`blur`, hide, { signal });
    window.addEventListener(
        `keydown`,
        (event) => {
            if (event.key === `Escape`) {
                event.preventDefault();
                event.stopPropagation();
                hide();
            }
        },
        { signal, capture: true },
    );
    window.addEventListener(
        `pointerdown`,
        (event) => {
            if (!event.composedPath().some((target) => target instanceof Element && target.matches(`[data-area="menu"]`))) {
                hide();
            }
        },
        { signal, capture: true },
    );
};
const closed = (): void => {
    closing?.abort();
    emit(`hide`);
};
onBeforeUnmount(() => closing?.abort());

// Forwarded so a caller can drop the state its model is built from: a menu left named keeps rebuilding that model
// on every unrelated change, and a rebuilt model redraws the closed menu.
const emit = defineEmits<{ hide: [] }>();

const menu = ref<{ show: (event: Event) => void; hide: () => void } | undefined>();
const { mobile } = useDevice();
const sheetOpen = ref(false);

// One column for both marks: an item is never both checked and icon-bearing, and reserving two gutters for
// the union would indent every label past a space nothing can occupy. Walks submenus too since one slot renders every level.
const anyGutter = (items: readonly MenuItem[]): boolean =>
    items.some((item) => item[`icon`] !== undefined || `checked` in item || (item.items !== undefined && anyGutter(item.items)));
const hasGutter = computed(() => anyGutter(model));

/** px kept between the menu and the viewport edge; a menu is never wider than the screen less one on each side, so a
 * long hint on a phone truncates instead of pushing the page sideways. */
const edgeGap = 8;

// PrimeVue opens the menu at the pointer and only ever flips it whole, so a model longer than the screen (a fleet's
// worth of conversations) is drawn straight past the bottom edge with no way to reach its last rows. Cap the list to
// the roomier side of the click before it renders — PrimeVue measures after this style lands — and let it scroll.
// A submenu is drawn as an absolutely positioned list nested inside its parent row, so a scrolling root list clips
// it (and grows scrollbars both ways). Menus with submenus therefore stay uncapped; the long ones are flat lists.
const hasSubmenu = computed(() => model.some((item) => (item.items?.length ?? 0) > 0));
const maxHeight = ref<string>();
const capToViewport = (event: Event): void => {
    if (hasSubmenu.value) {
        maxHeight.value = undefined;
        return;
    }
    // Duck-typed, not `instanceof MouseEvent`: an extension's menu is opened by an event from its own iframe realm.
    // A keyboard-opened menu reports no pointer, and 0 is where PrimeVue puts it anyway.
    const y = (event as Partial<MouseEvent>).clientY ?? 0;
    const below = window.innerHeight - y;
    maxHeight.value = `${Math.max(below, y) - edgeGap}px`;
};

defineExpose({
    show: (event: Event): void => {
        if (mobile.value) {
            // As PrimeVue's own does: the press that opened it opens nothing under it, and no browser menu joins it.
            event.preventDefault();
            event.stopPropagation();
            sheetOpen.value = true;
            return;
        }
        capToViewport(event);
        menu.value?.show(event);
    },
    hide: (): void => {
        sheetOpen.value = false;
        menu.value?.hide();
    },
});

const onRowClick = (event: MouseEvent, item: MenuItem): void => {
    if (item.url === undefined) {
        return; // an ordinary command row: nothing here to intercept
    }
    if (browserOwnsClick(event)) {
        // PrimeVue's handler sits on this row's wrapper, so the command runs unless the event stops here:
        // and a command that navigates would move THIS tab while the browser opens another.
        event.stopPropagation();
        menu.value?.hide();
        return;
    }
    // A plain click on a row that has both: the command navigates in-app, so the anchor must not reload.
    if (item.command !== undefined) {
        event.preventDefault();
    }
};
</script>

<template>
    <ContextMenuSheet v-if="mobile" v-model="sheetOpen" :model="model" :header="header" @hide="emit(`hide`)" />
    <PrimeContextMenu
        v-else
        ref="menu"
        :model="model"
        :append-to="appendTo"
        @show="watchForClosing"
        @hide="closed"
        :pt="{
            root: {
                class: `!text-xs !border-line-subtle`,
                style: { minWidth: `min(${minWidth}rem, calc(100vw - ${2 * edgeGap}px))`, maxWidth: `calc(100vw - ${2 * edgeGap}px)` },
                'data-area': `menu`,
            },
            // Its lit row is where the keys are: opened from a field, the list would wear the field's ring round all of it.
            rootList: { 'data-quiet-focus': ``, class: [`!p-1`, !hasSubmenu && `overflow-y-auto overscroll-contain`], style: { maxHeight } },
            itemLink: `!flex !items-center !gap-2 !rounded !px-2 !py-1 !text-xs`,
            separator: `!my-1 !border-line-subtle`,
        }"
    >
        <template #item="{ item, props }">
            <a
                v-bind="`checked` in item ? { ...props.action, role: `menuitemcheckbox`, 'aria-checked': Boolean(item['checked']) } : props.action"
                :href="item.url"
                :target="item.target"
                @click="onRowClick($event, item as MenuItem)"
            >
                <span v-if="hasGutter" class="flex w-3.5 shrink-0 justify-center">
                    <!-- Checkable rows reserve the gutter even when unchecked so labels do not shift. -->
                    <Icon v-if="`checked` in item" v-show="item['checked'] === true" name="check" class="text-sm text-muted" />
                    <Icon v-else-if="item.icon" :name="item.icon as IconName" class="text-sm" />
                </span>
                <!-- The label, and under it the row's own consequence when it has one to state. -->
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate" :class="item['danger'] === true ? `text-danger` : item.disabled === true ? `text-muted` : undefined">{{
                        item.label
                    }}</span>
                    <span v-if="item['hint']" class="truncate text-2xs text-subtle">{{ item["hint"] }}</span>
                </span>
                <Icon v-if="item.items?.length" name="chevron-right" class="text-sm text-muted" />
                <kbd
                    v-if="item['shortcut']"
                    class="shrink-0 rounded border border-line bg-overlay px-1 py-px font-mono text-3xs leading-none text-muted"
                    >{{ item["shortcut"] }}</kbd
                >
            </a>
        </template>
    </PrimeContextMenu>
</template>
