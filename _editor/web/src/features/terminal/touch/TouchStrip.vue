<script setup lang="ts">
import { ContextMenu, Icon, menuGroups, quickRow, ui, usePageBack } from "@intentic/ui";
import { focusInput } from "@intentic/ui/inline-rename";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { KINDS } from "../../../models/terminal/terminalMeta";
import { hasWork } from "../panel/closePlan";
import PillStop from "../panel/PillStop.vue";
import { clearedLabel, iconFor, labelFor, segmentColor, stripIndex } from "../panel/stripSegments";
import { usePillRename } from "../panel/usePillRename";
import { useStripClosing } from "../panel/useStripClosing";
import RunningNow from "../running/RunningNow.vue";
import type { TerminalTabs } from "../useTerminal";

// The terminal's bar on a phone, in place of TerminalStrip: the way back, the terminals on one line that swipes, and the
// rest in words behind the ⋯. A split has no room here, so its panes stand as terminals of their own, and joining,
// splitting, colours and glyphs stay the desktop's. A press on a terminal leaves the keyboard as it is.

const t = useT();

const { tabs, find, selectText } = defineProps<{
    tabs: Pick<
        TerminalTabs,
        `order` | `groups` | `answer` | `remembered` | `activeName` | `switchTab` | `newTab` | `closeTabs` | `reopenTabs` | `forceQuit` | `restart`
    >;
    find: () => void;
    // Opens a terminal's output as text a finger can select.
    selectText: (name: string) => void;
}>();
const { order, groups, activeName, switchTab, newTab, closeTabs, restart } = tabs;
const back = usePageBack();

const tabByName = computed(() => new Map(order.value.map((tab) => [tab.name, tab])));
const positions = computed(() => stripIndex(groups.value));
const names = computed(() => groups.value.flat());
const placeholders = computed(() => (tabs.answer.value === `waiting` && names.value.length === 0 ? tabs.remembered.value.flat().slice(0, 3) : []));

const { killable, inactive, close, stampSweep, sweepInactive, stopOf, forceQuitBusy } = useStripClosing({ tabs, positions });
const { renamingName, renameDraft, beginRename, commitRename, cancelRename } = usePillRename();

// The terminal on screen is in sight on the bar too: opened from elsewhere, or new at the far end.
const line = useTemplateRef<HTMLElement>(`line`);
watch(
    [activeName, () => names.value.length],
    async () => {
        await nextTick();
        line.value?.querySelector(`[aria-current="true"]`)?.scrollIntoView({ block: `nearest`, inline: `nearest` });
    },
    { flush: `post` },
);

const menu = ref<{ show: (event: Event) => void } | undefined>();
const openMenu = (event: Event): void => {
    stampSweep();
    menu.value?.show(event);
};
// A long press is the ⋯ of the terminal under it, which comes on screen first.
const openPillMenu = (event: Event, name: string): void => {
    if (name !== activeName.value) {
        switchTab(name);
    }
    openMenu(event);
};

// What is reached for while a terminal is on screen, side by side under the thumb.
const reached = (name: string | undefined): MenuItem[] => [
    ...(newTab === undefined ? [] : [{ label: t(`terminal.terminalPanel.newTerminal`), icon: `plus`, command: () => newTab() }]),
    ...(name === undefined
        ? []
        : [
              { label: t(`terminal.terminalPanel.find`), icon: `search`, command: find },
              { label: t(`chat.messageMenu.selectText`), icon: `copy`, command: () => selectText(name) },
              { label: t(`ui.action.rename`), icon: `pencil`, command: () => beginRename(name) },
          ]),
];
const onActive = (name: string): MenuItem[] => {
    const kind = tabByName.value.get(name)?.kind ?? `shell`;
    return [
        ...(restart !== undefined && kind === `shell` ? [{ label: t(`terminal.terminalPanel.restartShell`), icon: `refresh`, command: restart }] : []),
        ...(forceQuitBusy !== undefined && stopOf(name)?.kind === `stopping`
            ? [{ label: t(`terminal.terminalStops.forceQuit`), icon: `stop`, command: () => forceQuitBusy(name) }]
            : []),
        ...(closeTabs === undefined
            ? []
            : [
                  {
                      label: KINDS[kind].logs ? t(`terminal.terminalStrip.closeLogView`) : t(`terminal.terminalPanel.killTerminal`),
                      icon: `times`,
                      command: () => close([name]),
                  },
              ]),
    ];
};
const onAll = (): MenuItem[] => [
    ...(closeTabs !== undefined && inactive.value.length > 0
        ? [{ label: t(`terminal.terminalStrip.killInactive`, { count: inactive.value.length }, inactive.value.length), icon: `clock`, command: sweepInactive }]
        : []),
    // One terminal is closed by its own row.
    ...(closeTabs !== undefined && killable.value.length > 1
        ? [{ label: t(`terminal.terminalPanel.killAllTerminals`), icon: `trash`, danger: true, command: () => close(killable.value) }]
        : []),
];
const menuItems = computed<MenuItem[]>(() => {
    const { value: name } = activeName;
    return menuGroups(quickRow(reached(name)), name === undefined ? [] : onActive(name), onAll());
});
</script>

<template>
    <div class="flex min-h-12 shrink-0 items-center border-b border-line bg-card px-1">
        <button v-if="back" type="button" :class="ui.iconButton({ size: `xl` })" :aria-label="back.label" @click="back.go()">
            <Icon name="arrow-left" class="text-lg" />
        </button>
        <div ref="line" class="scrollbar-none flex min-w-0 flex-1 touch-pan-x items-center gap-0.5 overflow-x-auto overscroll-x-contain px-1">
            <div
                v-for="name in names"
                :key="name"
                class="ui-row-select flex h-10 shrink-0 select-none items-center rounded-lg"
                :class="name === activeName ? 'ui-row-select-on text-content' : 'text-muted'"
                :aria-current="name === activeName || undefined"
            >
                <input
                    v-if="renamingName === name"
                    v-model="renameDraft"
                    type="text"
                    maxlength="40"
                    enterkeyhint="done"
                    :aria-label="t(`terminal.terminalPanel.terminalName`)"
                    :placeholder="clearedLabel(tabByName.get(name), positions.get(name))"
                    class="ui-field-box ui-field-sm mx-1 w-36 min-w-0 select-text"
                    @keydown.enter.stop.prevent="commitRename"
                    @keydown.esc.stop.prevent="cancelRename"
                    @blur="commitRename"
                    @vue:mounted="focusInput"
                />
                <button
                    v-else
                    type="button"
                    class="flex h-full items-center gap-2 pl-3 text-xs"
                    :class="[name === activeName && closeTabs !== undefined ? 'pr-1' : 'pr-3', { 'opacity-60': tabByName.get(name)?.running === false }]"
                    @mousedown.prevent
                    @click="switchTab(name)"
                    @contextmenu.prevent.stop="openPillMenu($event, name)"
                >
                    <Icon
                        :name="iconFor(name, tabByName.get(name))"
                        data-select-glyph
                        class="text-xs"
                        :style="segmentColor(name) === undefined ? undefined : { color: segmentColor(name) }"
                    />
                    <span class="max-w-36 truncate" data-select-title>{{
                        labelFor(name, tabByName.get(name), positions.get(name))
                    }}</span>
                    <span
                        v-if="hasWork(tabByName.get(name)) && stopOf(name) === undefined"
                        class="size-1.5 shrink-0 rounded-full bg-link"
                        aria-hidden="true"
                    ></span>
                </button>
                <PillStop
                    v-if="stopOf(name) !== undefined"
                    :view="stopOf(name)!"
                    :can-force="forceQuitBusy !== undefined"
                    class="px-1"
                    @force-quit="forceQuitBusy?.(name)"
                />
                <button
                    v-if="name === activeName && closeTabs !== undefined && renamingName !== name"
                    type="button"
                    class="flex h-full w-9 items-center justify-center text-muted"
                    :aria-label="t(`terminal.terminalPanel.killTerminal`)"
                    @mousedown.prevent
                    @click="close([name])"
                >
                    <Icon name="times" class="text-xs" />
                </button>
            </div>
            <span v-for="name in placeholders" :key="`held-${name}`" class="h-8 w-20 shrink-0 rounded-lg bg-overlay/50 opacity-40" aria-hidden="true"></span>
            <button
                v-if="newTab !== undefined"
                type="button"
                :class="ui.iconButton({ size: `xl` })"
                :aria-label="t(`terminal.terminalPanel.newTerminal`)"
                @click="newTab()"
            >
                <Icon name="plus" class="text-sm" />
            </button>
        </div>
        <RunningNow :shown="activeName" />
        <button type="button" :class="ui.iconButton({ size: `xl` })" :aria-label="t(`ui.action.moreActions`)" @click="openMenu">
            <Icon name="ellipsis" class="text-base" />
        </button>
        <ContextMenu ref="menu" :model="menuItems" :min-width="14" />
    </div>
</template>
