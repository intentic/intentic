<!-- The app's right-click menu: PrimeVue's ContextMenu at house density, with a strip of labelled glyphs for the verbs everything has (menuModel.ts, which says what belongs in a menu at all) and a reserved icon/check gutter that's all-or-nothing per menu. A phone gets the same rows as a sheet (ContextMenuSheet.vue). -->
<script setup lang="ts">
import PrimeContextMenu from "primevue/contextmenu";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeUnmount, ref, useId } from "vue";
import type { IconName } from "../../icons/iconSets.js";
import { useDevice } from "../../composables/useDevice.js";
import { browserOwnsClick } from "../../lib/link.js";
import Icon from "../primitives/Icon.vue";
import ContextMenuSheet from "./ContextMenuSheet.vue";
import { quickOf } from "./menuModel.js";
import { aimIntoSubmenus } from "./submenuAim.js";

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
    aimIntoSubmenus(window, signal);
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

// What stands over a phone's rows (a session's marks); a menu at the pointer has no room for it.
defineSlots<{ head?: () => unknown }>();

const menu = ref<{ show: (event: Event) => void; hide: () => void } | undefined>();
const { mobile } = useDevice();
const sheetOpen = ref(false);

// THE STRIP is one line to the arrows up and down, and left and right go along it: the glyph they stand on is the one
// Enter presses, since PrimeVue presses whatever wears its `itemlink` in the line the keys are on.
const quickAt = ref(0);
const quickId = useId();
const STRIP = `[data-menu-quick]`;
const onListKeydown = (event: KeyboardEvent): void => {
    const step = event.key === `ArrowRight` ? 1 : event.key === `ArrowLeft` ? -1 : 0;
    const list = event.currentTarget;
    if (step === 0 || !(list instanceof HTMLElement)) {
        return;
    }
    const strip = list.querySelector(`li[data-p-focused="true"] ${STRIP}`);
    if (strip === null) {
        return;
    }
    const count = strip.childElementCount;
    quickAt.value = (quickAt.value + step + count) % count;
    // The keyboard stays on the list, which names the line it is on: along a strip, that is the glyph.
    list.setAttribute(`aria-activedescendant`, `${quickId}-${quickAt.value}`);
    event.preventDefault();
    event.stopImmediatePropagation();
};
const onQuick = (event: MouseEvent, press: MenuItem): void => {
    onRowClick(event, press);
    if (press.disabled !== true && !event.cancelBubble) {
        press.command?.({ originalEvent: event, item: press });
    }
};
// A strip's glyph shows what there is no room to write: its chord, and what the press comes to.
const quickTip = (press: MenuItem) =>
    press[`shortcut`] === undefined && press[`hint`] === undefined ? undefined : { title: String(press.label), keys: press[`shortcut`], note: press[`hint`] };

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
// A submenu scrolls by itself, no taller than half the screen: PrimeVue stands one that would leave the screen on its
// row's bottom edge instead, and half is what then still fits. Where the screen's end turns one to the other side,
// PrimeVue measures by its row, which leaves a wider or narrower list over the menu or away from it: it is hung by its
// far edge here, once PrimeVue has placed it.
const besideRow = ({ el }: { readonly el: unknown }): void => {
    if (!(el instanceof HTMLElement) || !el.matches(`.p-contextmenu-submenu`)) {
        return;
    }
    queueMicrotask(() => {
        if (el.style.insetInlineStart.startsWith(`-`)) {
            el.style.insetInlineStart = `auto`;
            el.style.insetInlineEnd = `100%`;
        }
    });
};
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

// What PrimeVue says of a line as it asks how to dress it.
interface Lit {
    readonly context: { readonly item: MenuItem; readonly focused: boolean };
}

// What a line is to a screen reader, on the element the keyboard's place is told by: a strip says the glyph the keys came
// to, and a row that is on or off says which.
const saidOf = ({ item, focused }: Lit[`context`]): object | undefined => {
    const strip = quickOf(item);
    if (strip !== undefined) {
        return focused ? { 'aria-label': strip[quickAt.value]?.label } : { role: `none`, 'aria-label': undefined };
    }
    return `checked` in item ? { role: `menuitemcheckbox`, 'aria-checked': item[`checked`] === true } : undefined;
};
// Whether the keys stand on a line: `itemLink` below writes it, and the row is handed it back as its own attributes.
const isLit = (action: object | undefined): boolean => action !== undefined && Reflect.get(action, `data-lit`) === true;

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
        quickAt.value = 0;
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
    <ContextMenuSheet v-if="mobile" v-model="sheetOpen" :model="model" :header="header" @hide="emit(`hide`)"><slot name="head" /></ContextMenuSheet>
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
                style: { minWidth: `min(${minWidth}rem, calc(100vw - ${2 * edgeGap}px))`, maxWidth: `min(${Math.max(minWidth, 20)}rem, calc(100vw - ${2 * edgeGap}px))` },
                'data-area': `menu`,
            },
            // Its lit row is where the keys are: opened from a field, the list would wear the field's ring round all of it.
            rootList: {
                'data-quiet-focus': ``,
                class: [`!p-1`, !hasSubmenu && `overflow-y-auto overscroll-contain`],
                style: { maxHeight },
                onKeydownCapture: onListKeydown,
                onVnodeMounted: besideRow,
            },
            submenu: { class: `w-max overflow-y-auto overscroll-contain`, style: { maxHeight: `min(22rem, 50dvh)`, maxWidth: `min(20rem, 90vw)` } },
            // The strip's own glyphs light, not the line they stand on.
            item: ({ context }: Lit) => saidOf(context),
            itemContent: ({ context }: Lit) => (quickOf(context.item) === undefined ? undefined : { class: `!bg-transparent` }),
            itemLink: ({ context }: Lit) => ({ class: `!flex !items-center !gap-2 !rounded !px-2 !py-1 !text-xs`, 'data-lit': context.focused }),
            separator: `!my-1 !border-line-subtle`,
        }"
    >
        <template #item="{ item, props }">
            <div v-if="quickOf(item)" data-menu-quick role="group" class="flex gap-0.5" @click.self.stop>
                <component
                    :is="press.url === undefined ? `button` : `a`"
                    v-for="(press, at) in quickOf(item)"
                    :key="String(press.label)"
                    :type="press.url === undefined ? `button` : undefined"
                    :href="press.url"
                    :target="press.target"
                    :role="`checked` in press ? `menuitemcheckbox` : `menuitem`"
                    :aria-checked="`checked` in press ? Boolean(press[`checked`]) : undefined"
                    :disabled="press.url === undefined ? press.disabled === true : undefined"
                    :id="`${quickId}-${at}`"
                    :data-pc-section="at === quickAt ? `itemlink` : undefined"
                    tabindex="-1"
                    class="ui-off flex min-w-12 flex-auto cursor-pointer flex-col items-center gap-1 rounded px-1 pt-1.5 pb-1 transition-colors hover:bg-(--ui-menu-lit)"
                    :class="[
                        press[`danger`] === true ? `text-danger` : press[`checked`] === true ? `text-link` : `text-content`,
                        at === quickAt && isLit(props.action) ? `bg-(--ui-menu-lit)` : ``,
                    ]"
                    v-tooltip.top="quickTip(press)"
                    @mouseenter="quickAt = at"
                    @click="onQuick($event, press)"
                >
                    <Icon v-if="press.icon" :name="press.icon as IconName" class="text-base" />
                    <span class="max-w-full truncate text-2xs" :class="press[`danger`] === true ? `` : `text-muted`">{{ press.label }}</span>
                </component>
            </div>
            <a
                v-else
                v-bind="props.action"
                :href="item.url"
                :target="item.target"
                @click="onRowClick($event, item as MenuItem)"
            >
                <span v-if="hasGutter" class="flex w-3.5 shrink-0 justify-center">
                    <!-- Checkable rows reserve the gutter even when unchecked so labels do not shift. -->
                    <Icon v-if="item['checked'] === true" name="check" class="text-sm text-muted" />
                    <Icon v-else-if="item.icon" :name="item.icon as IconName" class="text-sm" :class="item['danger'] === true && item.disabled !== true ? `text-danger` : undefined" />
                </span>
                <!-- The label, and under it the row's own consequence when it has one to state. -->
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate" :class="item.disabled === true ? `text-muted` : item['danger'] === true ? `text-danger` : undefined">{{
                        item.label
                    }}</span>
                    <span v-if="item['hint']" class="line-clamp-2 text-2xs text-subtle">{{ item["hint"] }}</span>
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
