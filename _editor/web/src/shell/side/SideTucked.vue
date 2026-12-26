<script setup lang="ts">
import { vMiddleclick } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, useTemplateRef } from "vue";
import type { SideStripItem } from "./SideStrip.vue";

// WHAT WAS OPENED BESIDE, TUCKED AWAY: one icon per tab, in a strip where the tabs stood between the page and the open
// chat, or, at the window's edge (`edge`), in the bookmark halfway down it (sideLayout.ts `sideTuckedStrip`). A press brings
// the column back on that tab; the bodies never left, so it comes back as it was. Resting on one shows the tab itself in a
// card beside it (sideGlance.ts), which is why an icon has no tooltip. A column of picks, so the tab on screen
// wears the skin's picked-row mark at its leading edge, as an index column's row does. Presentational, like SideStrip: the
// panel owns the list and answers every gesture. As a strip it keeps the band of the desktop window's own buttons clear
// should it ever reach their corner (`--window-band`, workbench/window/controlsReserve.ts); the bookmark never does.

const {
    tabs,
    active,
    edge = false,
} = defineProps<{
    tabs: readonly SideStripItem[];
    active: string | undefined;
    // Riding in the bookmark on the window's edge (SideBookmark.vue), which draws the chrome, rather than standing as a strip.
    edge?: boolean;
}>();
const emit = defineEmits<{
    reveal: [id: string];
    close: [id: string];
    contextmenu: [id: string | undefined, event: MouseEvent];
    // The pointer rests on a tab's icon, or (`now`) the arrow keys landed on it; and nothing does any more.
    glance: [id: string, icon: HTMLElement, now: boolean];
    unglance: [];
}>();

const t = useT();

const buttonEls = new Map<string, HTMLElement>();
const setButtonEl = (id: string, el: Element | ComponentPublicInstance | null): void => {
    if (el instanceof HTMLElement) {
        buttonEls.set(id, el);
    } else {
        buttonEls.delete(id);
    }
};

// Up and Down walk the icons, as the strip's arrows walk its tabs; only the focused tab's icon is a Tab stop.
const onKeydown = (event: KeyboardEvent, id: string): void => {
    if (event.key === `Escape`) {
        emit(`unglance`);
        return;
    }
    const step = event.key === `ArrowDown` ? 1 : event.key === `ArrowUp` ? -1 : 0;
    if (step === 0) {
        return;
    }
    event.preventDefault();
    const at = tabs.findIndex((tab) => tab.id === id);
    const next = tabs[(at + step + tabs.length) % tabs.length];
    const icon = next === undefined ? undefined : buttonEls.get(next.id);
    if (next !== undefined && icon !== undefined) {
        icon.focus();
        emit(`glance`, next.id, icon, true);
    }
};
// A mouse at rest, not a finger (whose press opens the tab) nor something dragged across.
const onPointerenter = (event: PointerEvent, id: string): void => {
    if (event.pointerType !== `touch` && event.buttons === 0 && event.currentTarget instanceof HTMLElement) {
        emit(`glance`, id, event.currentTarget, false);
    }
};
const onFocusout = (event: FocusEvent): void => {
    if (!(event.relatedTarget instanceof Node && root.value?.contains(event.relatedTarget) === true)) {
        emit(`unglance`);
    }
};

const root = useTemplateRef<HTMLElement>(`root`);
// The panel hands the keyboard here when it tucks the column away from a press inside it.
const focusActive = (): void => {
    (buttonEls.get(active ?? ``) ?? root.value?.querySelector(`button`))?.focus();
};
defineExpose({ focusActive });
</script>

<template>
    <div
        ref="root"
        :data-window-band="edge ? undefined : ``"
        class="side-tucked scrollbar-none flex flex-col items-center gap-1 overflow-y-auto"
        :class="edge ? `min-h-0 w-full py-1.5` : `w-8 shrink-0 bg-card pt-[calc(var(--window-band)+0.375rem)] pb-1.5`"
        role="toolbar"
        aria-orientation="vertical"
        :aria-label="t(`shell.sidePanel.tuckedTabs`)"
        @contextmenu.self="emit('contextmenu', undefined, $event)"
        @focusout="onFocusout"
    >
        <button
            v-for="tab in tabs"
            :key="tab.id"
            :ref="(el) => setButtonEl(tab.id, el)"
            type="button"
            :tabindex="tab.id === active ? 0 : -1"
            :aria-label="t(`shell.sidePanel.showTab`, { title: tab.label.title })"
            :aria-current="tab.id === active ? `true` : undefined"
            class="touch-target ui-row-select flex shrink-0 items-center justify-center rounded-md"
            :class="[edge ? `size-6` : `size-7`, tab.id === active ? `ui-row-select-on text-content` : `text-muted hover:text-content`]"
            v-middleclick="() => emit('close', tab.id)"
            @click="emit('reveal', tab.id)"
            @keydown="onKeydown($event, tab.id)"
            @pointerenter="onPointerenter($event, tab.id)"
            @pointerleave="emit('unglance')"
            @contextmenu.prevent="emit('contextmenu', tab.id, $event)"
        >
            <!-- In the glyph's own colour (a file's type), as on the strip: on a column of icons alone, it tells them apart. -->
            <Icon :name="tab.label.icon" class="text-xs" :class="tab.label.iconClass" data-select-glyph />
        </button>
    </div>
</template>
