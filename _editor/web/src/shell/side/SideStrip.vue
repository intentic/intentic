<script setup lang="ts">
import { type Tip, ui, vMiddleclick } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, nextTick, onScopeDispose, useTemplateRef, watch } from "vue";
import type { SideViewLabel } from "../../workbench/side/sideViews";

// The side panel's strip: one tab per thing opened beside, in the workspace file strip's idiom (FileTabs.vue) so the two
// read as one habit. Presentational: the panel owns the list and answers every gesture. The peek draws italic until
// kept, by the double-click or its menu's Keep open.

export interface SideStripItem {
    readonly id: string;
    readonly label: SideViewLabel;
}

const { tabs, active, peek, domId } = defineProps<{
    tabs: readonly SideStripItem[];
    active: string | undefined;
    peek: string | null;
    // Each tab's element id; its body's is the same with `-body`, so a tab names the panel it controls.
    domId: (id: string) => string;
}>();
const emit = defineEmits<{
    select: [id: string];
    keep: [id: string];
    close: [id: string];
    // `id` undefined: the strip's empty space, past the last tab.
    contextmenu: [id: string | undefined, event: MouseEvent];
}>();

const t = useT();

// A hover card only when the tab carries more than its visible title (path, whose copy, an extension's note). The peek
// adds how to keep it; truncated titles use overflow on the label span instead of repeating the same words here.
const hint = (tab: SideStripItem): Tip | undefined => {
    if (tab.id === peek) {
        const base = tab.label.tip;
        const keep = t(`shell.sidePanel.doubleClickToKeep`);
        return base === undefined ? { title: tab.label.title, note: keep } : { ...base, note: keep };
    }
    return tab.label.tip;
};

const scroller = useTemplateRef<HTMLElement>(`scroller`);
// Each tab's element by id, for focusing and revealing one; a tab's id is JSON, no fit for a selector.
const tabEls = new Map<string, HTMLElement>();
const setTabEl = (id: string, el: Element | ComponentPublicInstance | null): void => {
    if (el instanceof HTMLElement) {
        tabEls.set(id, el);
    } else {
        tabEls.delete(id);
    }
};

// A wheel over the strip scrolls it sideways, the only way it can move.
const onWheel = (event: WheelEvent): void => {
    const strip = scroller.value;
    if (strip === null || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) {
        return;
    }
    strip.scrollLeft += event.deltaY;
    event.preventDefault();
};

// Arrow keys walk the tabs from one that has focus, the way a tablist moves.
const onKeydown = (event: KeyboardEvent, id: string): void => {
    const at = tabs.findIndex((tab) => tab.id === id);
    const step = event.key === `ArrowRight` ? 1 : event.key === `ArrowLeft` ? -1 : 0;
    if (step !== 0) {
        const next = tabs[(at + step + tabs.length) % tabs.length];
        if (next !== undefined) {
            event.preventDefault();
            emit(`select`, next.id);
            void nextTick(() => tabEls.get(next.id)?.focus());
        }
        return;
    }
    if (event.key === `Enter` || event.key === ` `) {
        event.preventDefault();
        emit(`select`, id);
        return;
    }
    if (event.key === `Delete`) {
        event.preventDefault();
        closeKeepingFocus(id);
    }
};

// Closing from the keyboard (Delete on a tab, or its × button) leaves focus where the reader can carry on: on the tab the
// panel moved to (`active`, once it answers), or, with the strip gone, on the main area rather than nowhere.
const closeKeepingFocus = (id: string): void => {
    const hadFocus = scroller.value?.contains(document.activeElement) === true;
    emit(`close`, id);
    if (!hadFocus) {
        return;
    }
    void nextTick(() => {
        const next = active === undefined ? undefined : tabEls.get(active);
        (next ?? document.getElementById(`main-content`))?.focus();
    });
};

const onClose = (event: Event, id: string): void => {
    // The × sits inside the tab's box, so the press must not also select it.
    event.stopPropagation();
    closeKeepingFocus(id);
};

// A tab just opened past the strip's end is brought into view, and so is the tab on screen when the strip narrows under
// it: the tools of the tab on screen share the bar (sideBar.ts), and arrive after the tab does.
// The tab's whole box, its close press with it.
const reveal = (): void => {
    const tab = active === undefined ? undefined : tabEls.get(active);
    (tab?.parentElement ?? tab)?.scrollIntoView?.({ block: `nearest`, inline: `nearest` });
};
watch(
    () => active,
    async () => {
        await nextTick();
        reveal();
    },
    { immediate: true },
);
const resized = new ResizeObserver(() => reveal());
watch(scroller, (element, before) => {
    if (before) {
        resized.unobserve(before);
    }
    if (element) {
        resized.observe(element);
    }
});
onScopeDispose(() => resized.disconnect());
</script>

<template>
    <!-- allow(substitutes): the side panel's open documents, each closable: documents, not the parts of one view -->
    <!-- Never narrower than about one tab: the tools of the tab on screen share the bar (sideBar.ts) and give way first. -->
    <div ref="scroller" class="scrollbar-none flex min-w-24 flex-1 items-stretch overflow-x-auto" role="tablist" :aria-label="t(`shell.sidePanel.label`)" @wheel="onWheel" @contextmenu.self="emit('contextmenu', undefined, $event)">
        <!-- The tab and its close press side by side in one box: a role="tab" makes its children presentational, so a
             button inside it would be no button at all to a screen reader. The box carries the pointer gestures. -->
        <!-- allow(substitutes): one of the documents above -->
        <div
            v-for="tab in tabs"
            :key="tab.id"
            role="presentation"
            class="group flex max-w-48 shrink-0 items-center gap-1.5 border-r border-r-line pl-3 pr-2 text-xs"
            :class="ui.tab(tab.id === active, tab.id === active ? `ui-row-select-on` : `hover:bg-content/6`)"
            v-tooltip.bottom="hint(tab)"
            v-middleclick="() => emit('close', tab.id)"
            @click="emit('select', tab.id)"
            @dblclick="emit('keep', tab.id)"
            @contextmenu.prevent="emit('contextmenu', tab.id, $event)"
        >
            <div
                :ref="(el) => setTabEl(tab.id, el)"
                role="tab"
                :id="domId(tab.id)"
                :aria-selected="tab.id === active"
                :aria-controls="`${domId(tab.id)}-body`"
                :tabindex="tab.id === active ? 0 : -1"
                class="flex min-w-0 items-center gap-1.5 self-stretch rounded-sm outline-offset-[-2px]"
                @keydown="onKeydown($event, tab.id)"
            >
                <Icon
                    :name="tab.label.icon"
                    class="shrink-0 text-2xs"
                    :class="tab.label.iconClass ?? (tab.id === active ? `` : `text-muted`)"
                    data-select-glyph
                />
                <!-- Italic slants past its box; the padding keeps truncation from clipping the last glyph. -->
                <span
                    class="min-w-0 truncate"
                    :class="tab.id === peek ? `pr-[0.2em] italic` : ``"
                    data-select-title
                    v-tooltip.bottom.overflow="hint(tab) === undefined ? tab.label.title : undefined"
                    >{{ tab.label.title }}</span
                >
            </div>
            <!-- In the Tab order for the tab on screen only (one stop after it, not one per tab); Delete closes any tab
                 from the strip itself. Drawn on hover, on the active tab, and whenever it has the keyboard's focus. -->
            <button
                type="button"
                :tabindex="tab.id === active ? 0 : -1"
                :aria-label="t(`shell.sidePanel.closeTab`, { title: tab.label.title })"
                :class="ui.iconButton({ size: `xs` }, `shrink-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-60 ${tab.id === active ? `opacity-60` : `opacity-0`}`)"
                @click="onClose($event, tab.id)"
            >
                <Icon name="times" class="text-[0.6rem] hover:text-content" />
            </button>
        </div>
    </div>
</template>
