<script setup lang="ts">
import { ContextMenu, foldRows, Icon, type IconName, menuGroups, Modal, quickRow, ui, vMiddleclick } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { focusInput } from "@intentic/ui/inline-rename";
import { clickIntent, useMultiSelect } from "../../../lib/multiSelect";
import { commandShortcut, registerCommand, tipWithShortcut } from "../../../workbench/commands/useCommands";
import { KINDS, setTerminalMeta, TERMINAL_COLORS, TERMINAL_ICONS, type TerminalColor, terminalMeta } from "../../../models/terminal/terminalMeta";
import type { useTerminalFloating } from "../terminalFloating";
import type { TerminalTabs } from "../useTerminal";
import { hasWork } from "./closePlan";
import { panelCommands } from "./panelCommands";
import PillStop from "./PillStop.vue";
import { clearedLabel, cycled, iconFor, labelFor, segmentColor, stripIndex, tooltipFor } from "./stripSegments";
import { usePillRename } from "./usePillRename";
import { useStripClosing } from "./useStripClosing";

const { tabs, floating, vertical, offersWindow = true } = defineProps<{
    tabs: Pick<
        TerminalTabs,
        | `order`
        | `groups`
        | `answer`
        | `remembered`
        | `activeName`
        | `switchTab`
        | `joinTabs`
        | `unsplit`
        | `newTab`
        | `splitTab`
        | `closeTabs`
        | `reopenTabs`
        | `forceQuit`
    >;
    floating: Pick<ReturnType<typeof useTerminalFloating>, `floats` | `toggle`>;
    vertical: boolean;
    // False where the panel cannot have a window of its own (a phone): the menu then offers no pop-out.
    offersWindow?: boolean;
}>();

const { order, groups, activeName, switchTab, joinTabs, unsplit, newTab, splitTab, closeTabs } = tabs;
const tabByName = computed(() => new Map(order.value.map((tab) => [tab.name, tab])));
const positions = computed(() => stripIndex(groups.value));
const segmentLabel = (name: string): string => labelFor(name, tabByName.value.get(name), positions.value.get(name));

// Skeleton of the strip's last-known shape while its list is in flight: unlabelled and inert, capped at six groups.
const placeholders = computed(() => (tabs.answer.value === `waiting` && groups.value.length === 0 ? tabs.remembered.value.slice(0, 6) : []));

// A group is keyed by its first session. The strip's multi-selection (VSCode's) is the app's one model (useMultiSelect)
// over those keys; it feeds only the context menu's mass actions, so a plain press, which switches, leaves nothing
// selected.
const groupKey = (group: readonly string[]): string => group[0] ?? ``;
const keys = computed(() => groups.value.map(groupKey));
const selecting = useMultiSelect(keys);
const selectedGroups = computed(() => groups.value.filter((group) => selecting.selection.value.has(groupKey(group))));
const selects = (group: readonly string[]): boolean => selecting.selection.value.has(groupKey(group));
// Flattened in strip order, so a joined pane reads left to right as the strip did.
const selectedNames = computed(() => selectedGroups.value.flat());
const activeGroupIndex = computed(() => groups.value.findIndex((group) => activeName.value !== undefined && group.includes(activeName.value)));
// Picked: the group on screen, or one in the marked set.
const picks = (group: readonly string[], index: number): boolean => selects(group) || index === activeGroupIndex.value;

const onSegmentClick = (event: MouseEvent, groupIndex: number, name: string): void => {
    const kind = clickIntent(event);
    const key = keys.value[groupIndex] ?? ``;
    if (kind === `single`) {
        selecting.clear();
        selecting.anchor.value = key;
        switchTab(name);
        return;
    }
    // A Shift range with nothing pressed yet runs from the group on screen.
    if (kind === `range` && selecting.anchor.value === null) {
        selecting.anchor.value = keys.value[activeGroupIndex.value] ?? key;
    }
    selecting.select(key, event);
};

const { killable, inactive, close, stampSweep, sweepInactive, stopOf, forceQuitBusy } = useStripClosing({
    tabs,
    positions,
    closed: () => selecting.clear(),
});
const { renamingName, renameDraft, beginRename, commitRename, cancelRename } = usePillRename();
// A middle-click is the pill's × pressed, and does nothing where the strip offers no kill or the pill is being renamed.
const middleKill = (name: string): void => {
    if (renamingName.value !== name) {
        close([name]);
    }
};

// Colour and icon overrides live in a dialog: a swatch grid is a picker, with nowhere to sit in a pill.
// The menu opens both under each other, a command the one it names; with both, a pick is worn at once and the dialog stays.
const customize = ref<{ name: string; mode: `color` | `icon` | undefined } | undefined>(undefined);
const openCustomize = (name: string, mode?: `color` | `icon`): void => {
    customize.value = { name, mode };
};
const customizeTitle = computed(() => {
    const mode = customize.value?.mode;
    return mode === undefined ? t(`terminal.terminalPanel.look`) : mode === `color` ? t(`terminal.terminalStrip.terminalColor`) : t(`terminal.terminalStrip.terminalIcon`);
});
const applyCustomize = (meta: { color?: TerminalColor; icon?: IconName }): void => {
    const { value: open } = customize;
    if (open === undefined) {
        return;
    }
    setTerminalMeta(open.name, meta);
    if (open.mode !== undefined) {
        customize.value = undefined;
    }
};
const colorOptions = Object.entries(TERMINAL_COLORS) as [TerminalColor, string][];
// A swatch's name, said by its tooltip and to a screen reader; built when read so it follows the language.
const colorName = (color: TerminalColor): string =>
    ({
        red: t(`terminal.terminalStrip.colors.red`),
        orange: t(`terminal.terminalStrip.colors.orange`),
        yellow: t(`terminal.terminalStrip.colors.yellow`),
        green: t(`terminal.terminalStrip.colors.green`),
        cyan: t(`terminal.terminalStrip.colors.cyan`),
        blue: t(`terminal.terminalStrip.colors.blue`),
        purple: t(`terminal.terminalStrip.colors.purple`),
        pink: t(`terminal.terminalStrip.colors.pink`),
    })[color];

const menu = ref<{ show: (event: Event) => void } | undefined>();
// The pill a right-click landed on; undefined for empty bar space, whose menu is the strip-wide rows alone.
const menuTarget = ref<{ groupIndex: number; name: string } | undefined>(undefined);
const openMenu = (event: MouseEvent, target: { groupIndex: number; name: string } | undefined): void => {
    stampSweep();
    menuTarget.value = target;
    menu.value?.show(event);
};
const openTabMenu = (event: MouseEvent, groupIndex: number, name: string): void => {
    // Inside the selection a right-click acts on all of it; outside, it retargets it (VSCode's list behaviour).
    const key = keys.value[groupIndex] ?? ``;
    if (!selecting.selection.value.has(key)) {
        selecting.selectSingle(key);
    }
    openMenu(event, { groupIndex, name });
};
const onBarContextMenu = (event: MouseEvent): void => {
    if (event.target instanceof Element && event.target.closest(`button, [data-term-tab]`) !== null) {
        return;
    }
    event.preventDefault();
    openMenu(event, undefined);
};

// Rows naming no particular pill: the sweep and kill-all, each absent where it would do nothing.
const sweeps = computed<MenuItem[]>(() => [
    // Above kill-all, as the narrower option.
    ...(closeTabs !== undefined && inactive.value.length > 0
        ? [
              {
                  label: t(`terminal.terminalStrip.killInactive`, { count: inactive.value.length }, inactive.value.length),
                  icon: `clock`,
                  shortcut: commandShortcut(`terminal.killInactive`),
                  command: sweepInactive,
              },
          ]
        : []),
    // One terminal is closed by its own row.
    ...(closeTabs !== undefined && killable.value.length > 1
        ? [
              {
                  label: t(`terminal.terminalPanel.killAllTerminals`),
                  icon: `trash`,
                  shortcut: commandShortcut(`terminal.killAll`),
                  command: () => close(killable.value),
              },
          ]
        : []),
]);
// The bar's own, beside its button: a pill's menu is about terminals and has no row for where the panel stands.
const windowRow = computed<MenuItem[]>(() =>
    offersWindow
        ? [
              {
                  label: floating.floats.value ? t(`terminal.terminalStrip.dockPanelBack`) : t(`terminal.terminalStrip.movePanelToWindow`),
                  icon: floating.floats.value ? `sign-in` : `external-link`,
                  shortcut: commandShortcut(`terminal.toggleFloating`),
                  command: floating.toggle,
              },
          ]
        : [],
);

// Joins the selection when it spans more than one group; a mass action leaves nothing selected.
const joinSelected = (): void => {
    if (selectedGroups.value.length > 1) {
        joinTabs(selectedNames.value);
        selecting.clear();
    }
};

// Mass actions for a selection of several groups.
const selectionItems = (): MenuItem[] => {
    const names = selectedNames.value;
    return [
        {
            label: t(`terminal.terminalPanel.joinTabs`, { count: selectedGroups.value.length }),
            icon: `join-tabs`,
            shortcut: commandShortcut(`terminal.join`),
            command: joinSelected,
        },
        ...(closeTabs === undefined
            ? []
            : [
                  {
                      label: t(`terminal.terminalPanel.killTerminals`, { count: names.length }),
                      icon: `times`,
                      shortcut: commandShortcut(`terminal.kill`),
                      command: () => close(names),
                  },
              ]),
    ];
};

// What any pill has done to it, side by side: a split, its name, how it looks.
const pillStrip = (name: string): MenuItem[] => [
    ...(splitTab === undefined
        ? []
        : [{ label: t(`terminal.terminalPanel.split`), icon: `split-columns`, shortcut: commandShortcut(`terminal.split`), command: () => splitTab(name) }]),
    { label: t(`ui.action.rename`), icon: `pencil`, shortcut: commandShortcut(`terminal.rename`), command: () => beginRename(name) },
    { label: t(`terminal.terminalPanel.changeLook`), icon: `palette`, command: () => openCustomize(name) },
];
// A single pill's own ends: out of its split, and stopped.
const pillItems = (name: string, group: readonly string[]): MenuItem[] => [
    ...(group.length > 1
        ? [
              {
                  label: t(`terminal.terminalPanel.unsplitTerminal`),
                  icon: `separate-tabs`,
                  shortcut: commandShortcut(`terminal.unsplit`),
                  command: () => unsplit(name),
              },
          ]
        : []),
    // Offered while a Ctrl+C is under way, as on the pill: the program is slow to let go.
    ...(closeTabs !== undefined && forceQuitBusy !== undefined && stopOf(name)?.kind === `stopping`
        ? [{ label: t(`terminal.terminalStops.forceQuit`), icon: `stop`, shortcut: commandShortcut(`terminal.forceQuit`), command: () => forceQuitBusy(name) }]
        : []),
    ...(closeTabs === undefined
        ? []
        : [
              {
                  label: KINDS[tabByName.value.get(name)?.kind ?? `shell`].logs
                      ? t(`terminal.terminalStrip.closeLogView`)
                      : t(`terminal.terminalPanel.killTerminal`),
                  icon: `times`,
                  shortcut: commandShortcut(`terminal.kill`),
                  // Through `close` like any kill, so it says the same receipt as the ×.
                  command: () => close([name]),
              },
          ]),
];

// A pill's menu is that pill's: what is done to all of them is behind one row there, and the whole of the bar's own menu.
const menuItems = computed<MenuItem[]>(() => {
    const target = menuTarget.value;
    if (target === undefined) {
        return [...sweeps.value, ...windowRow.value];
    }
    const wide = foldRows({ label: t(`terminal.terminalStrip.allTerminals`), icon: `terminal` }, sweeps.value);
    return selectedGroups.value.length > 1
        ? menuGroups(selectionItems(), wide)
        : menuGroups(quickRow(pillStrip(target.name)), pillItems(target.name, groups.value[target.groupIndex] ?? [target.name]), wide);
});

const cycleTab = (delta: number): void => {
    const next = cycled(groups.value, activeName.value, delta);
    if (next !== undefined) {
        switchTab(next);
    }
};

let commandDisposables: readonly { dispose: () => void }[] = [];
onMounted(() => {
    commandDisposables = panelCommands({
        activeName,
        renamingName,
        selectedNames,
        killable,
        beginRename,
        openCustomize,
        joinSelected,
        close,
        sweepInactive,
        cycleTab,
        unsplit,
        splitTab,
        forceQuit: forceQuitBusy,
        canKill: closeTabs !== undefined,
    }).map((entry) => registerCommand(entry));
});
onBeforeUnmount(() => {
    for (const disposable of commandDisposables) {
        disposable.dispose();
    }
});
</script>

<template>
    <!-- Across the top when docked, down the left edge floating (`vertical`); same pills, toolbar, and menu either way. -->
    <div
        class="flex shrink-0 gap-1 border-line bg-card"
        :class="vertical ? 'w-40 flex-col items-stretch border-r px-1 py-1.5' : 'items-center border-b px-2 py-0.5'"
        @contextmenu="onBarContextMenu"
    >
        <!-- One pill per split group, one segment per session, styled like FileTabs: glyph, label, and a hover ×. A finger
             hovers nothing: it gets the × of the terminal on screen, and no unseen one to hit on the others. -->
        <div
            class="flex min-w-0 flex-1 gap-x-0.5 gap-y-1 overflow-x-hidden overflow-y-auto"
            :class="vertical ? 'min-h-0 flex-col items-stretch' : 'max-h-13 flex-wrap items-center'"
        >
            <!-- The group on screen and the groups of a marked set are both the kit's pick: glyphs and labels inked, no plate. -->
            <div
                v-for="(group, gi) in groups"
                :key="groupKey(group)"
                data-term-tab
                :data-marked="selects(group) || undefined"
                class="ui-row-select group flex h-6 shrink-0 select-none items-center rounded-md"
                :class="[
                    vertical ? 'w-full min-w-0' : '',
                    selects(group) || gi === activeGroupIndex ? 'ui-row-select-on text-content' : 'text-muted hover:text-content',
                ]"
            >
                <template v-for="(name, si) in group" :key="name">
                    <span v-if="si > 0" class="h-3.5 w-px shrink-0 bg-line"></span>
                    <div
                        class="flex h-full items-center gap-1.5 pl-2 pr-1.5 text-2xs"
                        :class="[vertical ? 'min-w-0 flex-1' : '', { 'opacity-60': tabByName.get(name)?.running === false }]"
                        v-tooltip.top="renamingName === name ? undefined : tooltipFor(tabByName.get(name))"
                        v-middleclick="() => middleKill(name)"
                        @click="onSegmentClick($event, gi, name)"
                        @dblclick.prevent.stop="beginRename(name)"
                        @contextmenu.prevent.stop="openTabMenu($event, gi, name)"
                    >
                        <!-- A colour of its own outlasts the pick's accent; the pick still fills the glyph. -->
                        <Icon
                            :name="iconFor(name, tabByName.get(name))"
                            data-select-glyph
                            class="text-2xs"
                            :class="
                                segmentColor(name) !== undefined || picks(group, gi)
                                    ? undefined
                                    : tabByName.get(name)?.kind === 'agent'
                                      ? 'text-link'
                                      : 'text-muted'
                            "
                            :style="segmentColor(name) === undefined ? undefined : { color: segmentColor(name) }"
                        />
                        <!-- The strip keeps a fixed pill width and owns its clicks. -->
                        <input
                            v-if="renamingName === name"
                            v-model="renameDraft"
                            type="text"
                            maxlength="40"
                            :aria-label="t(`terminal.terminalPanel.terminalName`)"
                            :placeholder="clearedLabel(tabByName.get(name), positions.get(name))"
                            class="ui-field-box ui-field-inline w-24 min-w-0 select-text px-1 text-2xs"
                            @click.stop
                            @dblclick.stop
                            @keydown.enter.stop.prevent="commitRename"
                            @keydown.esc.stop.prevent="cancelRename"
                            @blur="commitRename"
                            @vue:mounted="focusInput"
                        />
                        <!-- The invisible line after the label is the label in the pick's weight, so the pill is as wide picked or not. -->
                        <span
                            v-else
                            data-select-title
                            :data-label="segmentLabel(name)"
                            class="block whitespace-nowrap after:invisible after:block after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)]"
                            :class="vertical ? 'min-w-0 flex-1 truncate text-left' : undefined"
                            >{{ segmentLabel(name) }}</span
                        >
                        <!-- The pill identifies the live terminal target. -->
                        <span
                            v-if="hasWork(tabByName.get(name)) && (vertical || group.length === 1)"
                            class="min-w-0 max-w-24 shrink truncate font-mono text-[0.6rem] text-muted"
                            >{{ tabByName.get(name)?.command }}</span
                        >
                        <!-- After Ctrl+C the stop stands in for the busy dot: stopping, then briefly how it ended. -->
                        <PillStop
                            v-if="stopOf(name) !== undefined"
                            :view="stopOf(name)!"
                            :can-force="forceQuitBusy !== undefined"
                            @force-quit="forceQuitBusy?.(name)"
                        />
                        <span v-else-if="hasWork(tabByName.get(name))" class="size-1.5 shrink-0 rounded-full bg-link" aria-hidden="true"></span>
                        <span
                            v-if="closeTabs !== undefined && renamingName !== name"
                            class="relative flex h-3 w-3 shrink-0 items-center justify-center"
                            :class="{ 'pointer-coarse:hidden': name !== activeName }"
                            @click.stop="close([name])"
                            :aria-label="
                                hasWork(tabByName.get(name))
                                    ? t(`terminal.terminalPanel.killTerminalRunning`, { command: tabByName.get(name)?.command })
                                    : t(`terminal.terminalPanel.killTerminal`)
                            "
                        >
                            <Icon
                                name="times"
                                class="absolute rounded text-[0.6rem] opacity-0 transition hover:text-content group-hover:opacity-60 pointer-coarse:opacity-60"
                            />
                        </span>
                    </div>
                </template>
            </div>
            <!-- Remembered terminals keep their own placeholder blocks until sessions load. -->
            <div
                v-for="(group, gi) in placeholders"
                :key="`held-${gi}`"
                class="flex h-6 shrink-0 items-center rounded-md bg-overlay/50 opacity-40"
                :class="vertical ? 'w-full min-w-0' : ''"
                aria-hidden="true"
            >
                <template v-for="(name, si) in group" :key="name">
                    <span v-if="si > 0" class="h-3.5 w-px shrink-0 bg-line"></span>
                    <div class="flex h-full items-center px-2" :class="vertical ? 'min-w-0 flex-1' : ''">
                        <span class="h-2 w-8 rounded-full bg-line"></span>
                    </div>
                </template>
            </div>
            <button
                v-if="newTab !== undefined"
                type="button"
                class="flex h-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-content"
                :class="vertical ? 'w-full' : 'w-6'"
                @click="newTab()"
                v-tooltip.top="tipWithShortcut(t(`terminal.terminalPanel.newTerminal`), 'terminal.new')"
                :aria-label="t(`terminal.terminalPanel.newTerminal`)"
            >
                <Icon name="plus" class="text-2xs" />
            </button>
        </div>
        <!-- Toolbar: trailing the pills across the top, wrapped under them in the rail. -->
        <div class="flex shrink-0 items-center gap-1" :class="vertical ? 'flex-wrap justify-center border-t border-line pt-1.5' : undefined">
            <slot />
        </div>

        <ContextMenu ref="menu" :model="menuItems" :min-width="14" />

        <!-- One dialog for both pickers, together or the one a command asked for; a leading default swatch clears the override. Rename stays inline in the strip. -->
        <Modal
            :open="customize !== undefined"
            size="sm"
            :header="customizeTitle"
            @update:open="customize = undefined"
        >
            <div v-if="customize" class="flex flex-col gap-4">
                <div v-if="customize.mode !== `icon`" class="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        :class="ui.addTile(`h-7 w-7 rounded-full text-subtle`)"
                        v-tooltip.top="t(`terminal.terminalPanel.default`)"
                        :aria-label="t(`terminal.terminalPanel.defaultColor`)"
                        @click="applyCustomize({ color: undefined })"
                    >
                        <Icon name="times" class="text-2xs" />
                    </button>
                    <button
                        v-for="[key, hex] in colorOptions"
                        :key="key"
                        type="button"
                        class="h-7 w-7 rounded-full transition-transform hover:scale-110"
                        :class="{ 'ring-2 ring-line-strong ring-offset-2 ring-offset-card': terminalMeta(customize.name).color === key }"
                        :style="{ background: hex }"
                        v-tooltip.top="colorName(key)"
                        :aria-label="colorName(key)"
                        @click="applyCustomize({ color: key })"
                    ></button>
                </div>
                <div v-if="customize.mode !== `color`" class="grid grid-cols-8 gap-1.5">
                    <button
                        type="button"
                        :class="ui.addTile(`h-8 w-8 text-subtle`)"
                        v-tooltip.top="t(`terminal.terminalPanel.default`)"
                        :aria-label="t(`terminal.terminalPanel.defaultIcon`)"
                        @click="applyCustomize({ icon: undefined })"
                    >
                        <Icon name="times" class="text-2xs" />
                    </button>
                    <button
                        v-for="icon in TERMINAL_ICONS"
                        :key="icon"
                        type="button"
                        :class="ui.iconButton({ on: terminalMeta(customize.name).icon === icon, size: `lg` })"
                        :aria-label="icon"
                        @click="applyCustomize({ icon })"
                    >
                        <Icon :name="icon" class="text-sm" />
                    </button>
                </div>
            </div>
        </Modal>
    </div>
</template>
