<script setup lang="ts">
import { ContextMenu, Icon, type IconName, Modal, ui, useNow, vMiddleclick } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { focusInput } from "@intentic/ui/inline-rename";
import { clickIntent, useMultiSelect } from "../../../lib/multiSelect";
import { commandShortcut, registerCommand, tipWithShortcut } from "../../../workbench/commands/useCommands";
import { KINDS, setTerminalMeta, TERMINAL_COLORS, TERMINAL_ICONS, type TerminalColor, terminalMeta } from "../../../models/terminal/terminalMeta";
import { useTerminalPanel } from "../../../models/terminal/useTerminalPanel";
import { useNotifications } from "../../../workbench/notifications/notifications";
import type { useTerminalFloating } from "../terminalFloating";
import { inactiveTerminals } from "../terminalSweep";
import type { TerminalTab, TerminalTabs } from "../useTerminal";
import { UNDO_MS } from "../../../models/terminal/terminalsQuery";
import { closedTitle, hasWork, sessionsIn } from "./closePlan";
import { panelCommands } from "./panelCommands";
import PillStop from "./PillStop.vue";
import { clearedLabel, cycled, iconFor, labelFor, segmentColor, stripIndex, tooltipFor } from "./stripSegments";
import { type StopView, stopView, terminalStops } from "./terminalStops";

// Every close goes through `close`, so each route to it (×, middle-click, menu, chord, Kill all, the sweep) closes at
// once and says the same receipt, with Undo in place of a question beforehand.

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

const { order, groups, activeName, switchTab, joinTabs, unsplit, newTab, splitTab, closeTabs, reopenTabs, forceQuit } = tabs;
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

const killable = computed(() => order.value.filter((tab) => !KINDS[tab.kind].logs).map((tab) => tab.name));
// The sweep's clock, stamped when a menu opens or a sweep fires, so the row's count and the kill agree without a ticker.
const sweepNow = ref(Date.now());
const inactive = computed(() => inactiveTerminals(order.value, { now: sweepNow.value, focused: activeName.value }));

const { report, warn } = useNotifications();
const { openFocused } = useTerminalPanel();
// What the receipt calls a terminal that ran nothing: its own name, else "Terminal 2".
const calledOf = (tab: TerminalTab): string => terminalMeta(tab.name).label ?? clearedLabel(tab, positions.value.get(tab.name));
// Brings back what a receipt names, focused (and the panel reopened, when closing its last tab put it away); what had
// already ended is said rather than left to look like a press that did nothing.
const undo = async (names: string[]): Promise<void> => {
    const back = (await reopenTabs?.(names)) ?? [];
    const lost = names.length - back.length;
    if (lost > 0) {
        warn(t(`terminal.closePlan.tooLate`, { count: lost }, lost));
    }
    if (back[0] !== undefined) {
        openFocused(back[0]);
    }
};
const close = (names: string[]): void => {
    if (closeTabs === undefined || names.length === 0) {
        return;
    }
    // Named before they go, as their pills said it; a close of nothing but log views says nothing.
    const sessions = sessionsIn(order.value, names);
    const title = sessions.length === 0 ? undefined : closedTitle(sessions, calledOf);
    const back = closeTabs(names);
    selecting.clear();
    if (title === undefined) {
        return;
    }
    report(back.length === 0 ? { title } : { title, lasts: UNDO_MS, actions: [{ label: t(`ui.action.undo`), run: () => undo(back) }] });
};
const sweepInactive = (): void => {
    sweepNow.value = Date.now();
    close(inactive.value.map((tab) => tab.name));
};

// After a Ctrl+C: each pill's stop, on a clock that runs only while one stands.
const stops = computed(() => terminalStops());
const now = useNow(() => Object.keys(stops.value).length > 0, 250);
const stopOf = (name: string): StopView | undefined => stopView(stops.value[name], now.value);
// Force quit acts only on a tab that runs something: at its prompt there is nothing in front to kill.
const forceQuitBusy =
    forceQuit === undefined
        ? undefined
        : (name: string): void => {
              if (hasWork(tabByName.value.get(name))) {
                  forceQuit(name);
              }
          };

// A pill's label edits in place: Enter commits, Esc cancels, blur commits, and an empty name resets to the default.
const renamingName = ref<string | undefined>(undefined);
const renameDraft = ref(``);
const beginRename = (name: string): void => {
    renameDraft.value = terminalMeta(name).label ?? ``;
    renamingName.value = name;
};
const commitRename = (): void => {
    const name = renamingName.value;
    renamingName.value = undefined;
    // Enter already committed it: the blur of the field unmounting must not commit again.
    if (name !== undefined) {
        setTerminalMeta(name, { label: renameDraft.value.trim() === `` ? undefined : renameDraft.value.trim() });
    }
};
// A middle-click is the pill's × pressed, and does nothing where the strip offers no kill or the pill is being renamed.
const middleKill = (name: string): void => {
    if (renamingName.value !== name) {
        close([name]);
    }
};

// Colour and icon overrides live in a dialog: a swatch grid is a picker, with nowhere to sit in a pill.
const customize = ref<{ name: string; mode: `color` | `icon` } | undefined>(undefined);
const openCustomize = (name: string, mode: `color` | `icon`): void => {
    customize.value = { name, mode };
};
const applyCustomize = (meta: { color?: TerminalColor; icon?: IconName }): void => {
    if (customize.value !== undefined) {
        setTerminalMeta(customize.value.name, meta);
    }
    customize.value = undefined;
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
    sweepNow.value = Date.now();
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

// Rows naming no particular pill: the sweep, kill-all, work terminals and pop-out; each absent where it would do nothing.
const stripItems = computed<MenuItem[]>(() => {
    const items: MenuItem[] = [];
    // Above kill-all, as the narrower option.
    if (closeTabs !== undefined && inactive.value.length > 0) {
        items.push({
            label: t(`terminal.terminalStrip.killInactive`, { count: inactive.value.length }, inactive.value.length),
            shortcut: commandShortcut(`terminal.killInactive`),
            command: sweepInactive,
        });
    }
    if (closeTabs !== undefined && killable.value.length > 0) {
        items.push({
            label: t(`terminal.terminalPanel.killAllTerminals`),
            shortcut: commandShortcut(`terminal.killAll`),
            command: () => close(killable.value),
        });
    }
    if (offersWindow) {
        items.push(...(items.length > 0 ? [{ separator: true }] : []), {
            label: floating.floats.value ? t(`terminal.terminalStrip.dockPanelBack`) : t(`terminal.terminalStrip.movePanelToWindow`),
            shortcut: commandShortcut(`terminal.toggleFloating`),
            command: floating.toggle,
        });
    }
    return items;
});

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
    const join: MenuItem = {
        label: t(`terminal.terminalPanel.joinTabs`, { count: selectedGroups.value.length }),
        shortcut: commandShortcut(`terminal.join`),
        command: joinSelected,
    };
    if (closeTabs === undefined) {
        return [join];
    }
    return [
        join,
        { separator: true },
        {
            label: t(`terminal.terminalPanel.killTerminals`, { count: names.length }),
            shortcut: commandShortcut(`terminal.kill`),
            command: () => close(names),
        },
    ];
};

// A single pill's own rows, each with its shortcut.
const pillItems = (name: string, group: readonly string[]): MenuItem[] => {
    const layout: MenuItem[] = [
        ...(splitTab === undefined
            ? []
            : [{ label: t(`terminal.terminalPanel.splitTerminal`), shortcut: commandShortcut(`terminal.split`), command: () => splitTab(name) }]),
        ...(group.length > 1
            ? [{ label: t(`terminal.terminalPanel.unsplitTerminal`), shortcut: commandShortcut(`terminal.unsplit`), command: () => unsplit(name) }]
            : []),
    ];
    const items: MenuItem[] = [
        ...layout,
        ...(layout.length > 0 ? [{ separator: true }] : []),
        { label: t(`ui.action.rename`), shortcut: commandShortcut(`terminal.rename`), command: () => beginRename(name) },
        {
            label: t(`terminal.terminalPanel.changeColor`),
            shortcut: commandShortcut(`terminal.changeColor`),
            command: () => openCustomize(name, `color`),
        },
        {
            label: t(`terminal.terminalPanel.changeIcon`),
            shortcut: commandShortcut(`terminal.changeIcon`),
            command: () => openCustomize(name, `icon`),
        },
    ];
    if (closeTabs === undefined) {
        return items;
    }
    return [
        ...items,
        // Offered while a Ctrl+C is under way, as on the pill: the program is slow to let go.
        ...(forceQuitBusy !== undefined && stopOf(name)?.kind === `stopping`
            ? [{ label: t(`terminal.terminalStops.forceQuit`), shortcut: commandShortcut(`terminal.forceQuit`), command: () => forceQuitBusy(name) }]
            : []),
        { separator: true },
        {
            label: KINDS[tabByName.value.get(name)?.kind ?? `shell`].logs
                ? t(`terminal.terminalStrip.closeLogView`)
                : t(`terminal.terminalPanel.killTerminal`),
            shortcut: commandShortcut(`terminal.kill`),
            // Through `close` like any kill, so it says the same receipt as the ×.
            command: () => close([name]),
        },
    ];
};

const menuItems = computed<MenuItem[]>(() => {
    const target = menuTarget.value;
    if (target === undefined) {
        return stripItems.value;
    }
    const own = selectedGroups.value.length > 1 ? selectionItems() : pillItems(target.name, groups.value[target.groupIndex] ?? [target.name]);
    return [...own, ...stripItems.value];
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
        <!-- One pill per split group, one segment per session, styled like FileTabs: glyph, label, and a hover ×. -->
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
                            @keydown.esc.stop.prevent="renamingName = undefined"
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
                            @click.stop="close([name])"
                            :aria-label="
                                hasWork(tabByName.get(name))
                                    ? t(`terminal.terminalPanel.killTerminalRunning`, { command: tabByName.get(name)?.command })
                                    : t(`terminal.terminalPanel.killTerminal`)
                            "
                        >
                            <Icon
                                name="times"
                                class="absolute rounded text-[0.6rem] opacity-0 transition hover:text-content group-hover:opacity-60"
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

        <!-- One dialog for both pickers; a leading default swatch clears the override. Rename stays inline in the strip. -->
        <Modal
            :open="customize !== undefined"
            size="sm"
            :header="
                customize === undefined
                    ? ''
                    : customize.mode === 'color'
                      ? t(`terminal.terminalStrip.terminalColor`)
                      : t(`terminal.terminalStrip.terminalIcon`)
            "
            @update:open="customize = undefined"
        >
            <template v-if="customize">
                <div v-if="customize.mode === 'color'" class="flex flex-wrap items-center gap-2">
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
                <div v-else class="grid grid-cols-8 gap-1.5">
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
            </template>
        </Modal>
    </div>
</template>
