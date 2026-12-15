<script setup lang="ts">
import { keyCap } from "@intentic/ui/keys";
import { Button, ContextMenu, EmptyState, formatCount, Icon, Modal, ResizeSeam, SearchBar, type Tip, toneTint, ui, useDevice } from "@intentic/ui";
import type { Disposable } from "@intentic/extension-api";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { registerBuiltin } from "../../workbench/commands/builtinCommands";
import { commandShortcut, tipWithShortcut, withShortcut } from "../../workbench/commands/useCommands";
import { formatChord, isApplePlatform } from "../../workbench/commands/keybindings";
import { postTurnControl } from "../../client/sandbox/streams/turnStream";
import { useSandbox } from "../../client/sandbox/useSandbox";
import BackgroundProcesses from "./BackgroundProcesses.vue";
import TerminalBookmark from "./panel/TerminalBookmark.vue";
import TerminalStrip from "./panel/TerminalStrip.vue";
import WorkTerminals from "./WorkTerminals.vue";
import { useTerminalFloating } from "./terminalFloating";
import { fetchScrollback } from "./terminalScrollback";
import { useTerminalsQuery } from "../../models/terminal/terminalsQuery";
import { runnerTerminalHelp } from "../../models/terminal/runnerTerminals";
import { useChat } from "../../models/conversations/run/useChat";
import { createTerminalTabs, type TerminalTabsSource, terminalSessionOf } from "./useTerminal";
import {
    clearTerminalRequest,
    consumeSpawnRequest,
    registerTerminalSpawn,
    setTerminalTucked,
    terminalTucked,
    type TerminalRequest,
} from "../../models/terminal/useTerminalPanel";
import { labelFor, stripIndex } from "./panel/stripSegments";
import { DEFAULT_HEIGHT, usePanelHeight } from "./panel/usePanelHeight";
import { usePanelWait } from "./panel/usePanelWait";
import { useScrollbackView } from "./panel/useScrollbackView";
import { useTerminalFind } from "./panel/useTerminalFind";
import { useTerminalHelp } from "./panel/useTerminalHelp";
import { useTouchKeys } from "./panel/useTouchKeys";

// Terminal panel, mounted once below every view: each tab is a tmux session in the shared cache, so scrollback survives
// unmount, navigation and reload. The bar is TerminalStrip; find, the scrollback view, the touch keys, the handover ask
// and the empty panel's wait are wired here over ./panel; poppable into its own window, bar on the left edge.

const t = useT();

const {
    source,
    storageKey,
    initial,
    surfaced,
    resizable = true,
    poppable = true,
} = defineProps<{
    source: TerminalTabsSource;
    storageKey: string;
    initial?: TerminalRequest;
    // Session to relist as a tab without focusing it (the agent's live terminal); distinct from `initial`.
    surfaced?: { readonly name: string };
    resizable?: boolean;
    // Whether this view offers to move the panel into a window of its own. A phone has no windows: there the offer
    // opened a second browser tab holding a second copy of the terminal (seen in a replay, 2026-10-21).
    poppable?: boolean;
}>();
const emit = defineEmits<{ close: [] }>();

const tabs = createTerminalTabs(source, storageKey, () => emit(`close`));
const { order, groups, answer, activeName, pending, newTab, splitTab, restart } = tabs;
// Whether Restart applies: a fresh shell replaces a killed one, which means nothing for a dev-server tab.
const activeShell = computed(() => order.value.find((tab) => tab.name === activeName.value)?.kind === `shell`);
const floating = useTerminalFloating();
// The bar becomes a left rail while the panel has a window of its own.
const vertical = computed(() => floating.here.value);
// Docking back is always offered: a panel already floating must be able to come home.
const offersWindow = computed(() => poppable || floating.floats.value);
const floatWords = computed(() => (floating.floats.value ? t(`terminal.terminalPanel.dockBack`) : t(`terminal.terminalPanel.newWindow`)));
const floatHint = computed(() => withShortcut(floatWords.value, `terminal.toggleFloating`));
const floatTip = computed(() => tipWithShortcut(floatWords.value, `terminal.toggleFloating`));
// Dismissal, not a kill: sessions outlive every view; docked it hides the panel, floating it closes the window.
const closeWords = computed(() => (floating.here.value ? t(`terminal.terminalPanel.closeWindow`) : t(`terminal.terminalPanel.hidePanel`)));
const closeHint = computed(() => withShortcut(closeWords.value, `terminal.toggle`));
const closeTip = computed((): Tip => ({
    title: closeWords.value,
    keys: commandShortcut(`terminal.toggle`),
    note: t(`terminal.terminalPanel.terminalsKeepRunning`),
}));
// The find bar's keys, spelled the way this platform spells them.
const findKeys = { previous: formatChord(`Shift+Enter`, isApplePlatform()), next: formatChord(`Enter`, isApplePlatform()) };

// Sessions change with no client action; watching the shared list catches what imperative relists miss. Keyed on every
// field the strip decides with: `command` drives the busy dot and the stop after Ctrl+C, and with `activityAt` the inactive
// sweep. Keyed on name and running alone, a shell back at its prompt (the daemon's push frame from the zsh hook) kept its
// last command until some other session started or ended. What the source lists beyond that list moves on its own too
// (a computer saying what its shell now runs). A dropped refresh is the strip's own to retry, and nothing here awaits it.
const listed = useTerminalsQuery();
watch(
    () =>
        [
            ...listed.sessions.value.map((session) => `${session.name}:${session.running}:${session.command ?? ``}:${session.activityAt}`),
            ...(source.changes?.() ?? []),
        ].join(`\n`),
    () => void tabs.refresh().catch(() => undefined),
);
// Reachability regained catches an outage longer than the refused-list retries cover: an unreachable daemon reports no
// session change at all.
watch(useSandbox().reachable, (isReachable) => {
    if (isReachable) {
        void tabs.refresh().catch(() => undefined);
    }
});

const { help, helpNote, resolveHelp } = useTerminalHelp({
    sessions: listed.sessions,
    activeName,
    helpOf: (name) => runnerTerminalHelp(name, (id) => useChat().conversations.value.find((open) => open.conversationId === id)?.transcript.messages.value),
    reply: (body) => postTurnControl(undefined, `reply`, body),
});
const {
    scrollbackName,
    scrollback,
    scrollbackFailed,
    scrollbackPending,
    scrollbackText,
    closeScrollback,
    copyScrollback,
    gridMenu,
    gridItems,
    onGridContextMenu,
} = useScrollbackView({ sessionOf: terminalSessionOf, read: fetchScrollback, splitTab });
const scrollbackLabel = computed(() =>
    scrollbackName.value === undefined
        ? ``
        : labelFor(
              scrollbackName.value,
              order.value.find((tab) => tab.name === scrollbackName.value),
              stripIndex(groups.value).get(scrollbackName.value),
          ),
);
const { finding, findQuery, findInput, findLabel, runFind, findNext, findPrevious, openFind, closeFind, unbindFind } = useTerminalFind({
    activeName,
    sessionOf: terminalSessionOf,
});
onBeforeUnmount(unbindFind);
// Docked, the panel tucks into its bookmark on the window's bottom edge when its top edge is dragged past half its floor
// (usePanelHeight.ts). Tucked, it keeps its height out of sight under the page, never resized, so its shells keep their
// grid and it comes back as it was left; only its bookmark stands above the edge.
const tucked = computed(() => resizable && terminalTucked.value);
// In a window of its own the panel is the terminal, never tucked: a fold left from the docked panel would have the rail
// tile and Ctrl+` bring it "out" rather than close it.
watch(
    () => floating.here.value,
    (here) => here && setTerminalTucked(false),
    { immediate: true },
);
const { height, seamHeight, minHeight, maxHeight } = usePanelHeight(storageKey, { tucked, setTucked: setTerminalTucked });
// Tucked, the seam lies on the window's bottom edge, out of reach till the panel is back, except to the drag that tucked
// it, which may still draw it back out.
const seamDragging = ref(false);
const panelEl = useTemplateRef<HTMLElement>(`panelEl`);
const bookmark = useTemplateRef<InstanceType<typeof TerminalBookmark>>(`bookmark`);
// Tucked from the keyboard's own place (a terminal, the strip), the keyboard follows to the bookmark rather than typing
// into a shell no one sees.
watch(tucked, async (now) => {
    if (now && panelEl.value?.contains(document.activeElement)) {
        await nextTick();
        bookmark.value?.focus();
    }
});
const untuck = async (): Promise<void> => {
    setTerminalTucked(false);
    await nextTick();
    if (activeName.value !== undefined) {
        terminalSessionOf(activeName.value)?.term.focus();
    }
};
const { coarse } = useDevice();
const { ctrlArmed, EXTRA_KEYS } = useTouchKeys(tabs.sendInput);
// One class for the Ctrl toggle and the keys beside it, in the kit's own style (lib/ui.ts). 44px: they exist only on a
// coarse pointer, the most repeatedly pressed controls on a phone, at the screen's bottom edge where aim is worst.
const KEY_CLASS = `inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-md border border-line bg-canvas px-[0.6rem] font-mono text-[0.8125rem] text-content active:bg-overlay`;
const { about, waited, named, emptyHint, openRequested } = usePanelWait({ tabs, initial });

const container = ref<HTMLElement>();
let commandDisposables: readonly Disposable[] = [];
// The spawn hook's disposer, registered before the relist awaits, so a rejected list cannot break New Terminal.
let disposeSpawn: (() => void) | undefined;
// A v-if can tear the panel down and reopen it, so async work checks it is still live before acting.
let live = true;

onMounted(async () => {
    // Cmd+F on a Mac, Ctrl+F elsewhere, gated to this panel so the page's own find keeps the chord everywhere else.
    commandDisposables = [
        registerBuiltin(`terminal.find`, openFind),
        // ⌘K on a Mac, as Terminal.app and iTerm clear: the screen and the scrollback, the prompt kept.
        registerBuiltin(`terminal.clear`, () => (activeName.value === undefined ? undefined : terminalSessionOf(activeName.value)?.term.clear())),
    ];
    const pane = container.value;
    if (pane === undefined) {
        // Nothing to attach to: both requests are module state, spent here rather than handed to the next mount.
        consumeSpawnRequest();
        clearTerminalRequest();
        return;
    }
    // `initial` at mount means the panel opened FOR that session: the attach skips the empty panel's shell for it.
    // Spent before the attach, whose empty-panel shell then IS that terminal; a later press reaches the hook below.
    const spawnAsked = consumeSpawnRequest();
    const attaching = tabs.attach(pane, initial?.name, spawnAsked?.cwd);
    if (newTab !== undefined) {
        disposeSpawn = registerTerminalSpawn(newTab);
    }
    const autoCreated = await attaching;
    if (live && newTab !== undefined && spawnAsked !== undefined && !autoCreated) {
        newTab(spawnAsked.cwd);
    }
    if (live && initial !== undefined) {
        await openRequested(initial);
    }
});
onBeforeUnmount(() => {
    live = false;
    tabs.detach();
    for (const disposable of commandDisposables) {
        disposable.dispose();
    }
    commandDisposables = [];
    disposeSpawn?.();
    disposeSpawn = undefined;
});
// Parent-driven focus (a row's button while already open): a fresh object re-focuses even the same session.
watch(
    () => initial,
    (request) => {
        if (request !== undefined) {
            void openRequested(request);
        }
    },
);
// Parent-driven surfacing (the agent started Bash): relists without focusing; meaningless once closed.
watch(
    () => surfaced,
    (request) => {
        if (request !== undefined) {
            void tabs.surface();
        }
    },
);
</script>

<template>
    <!-- Docked, a floor of the notification lane (laneSeat.ts): toasts stand on its top edge, never over the output being
         read, and ride up and down with it as it opens, closes or is dragged. The card fill backs the top rule: the line
         token is translucent, so over the bare canvas it vanished into the strip, where the strip's own rule reads. -->
    <!-- Tucked, it hangs just under the page's bottom edge (the main area clips it), at the size it had. -->
    <div
        ref="panelEl"
        :data-lane-floor="resizable && !tucked ? `` : undefined"
        data-area="terminal"
        class="term flex min-h-0 shrink-0 border-t border-line bg-card"
        :class="[vertical ? 'flex-row' : 'flex-col', tucked ? 'absolute inset-x-0 bottom-0 translate-y-full' : 'relative', { 'h-full': !resizable }]"
        :style="resizable ? { height: `${height}px` } : undefined"
    >
        <TerminalBookmark
            v-if="tucked"
            ref="bookmark"
            class="absolute right-6 bottom-full"
            :count="order.length"
            :asking="help !== undefined"
            @reveal="untuck"
        />
        <!-- Seam rides the panel's top edge in flow; its negative margin gives back the height it takes. -->
        <ResizeSeam
            v-if="resizable"
            v-model="seamHeight"
            axis="y"
            pane="after"
            :min="minHeight"
            :max="maxHeight"
            :reset="DEFAULT_HEIGHT"
            :title="t(`ui.resizeSeam.doubleClickResets`)"
            :class="{ 'pointer-events-none': tucked && !seamDragging }"
            @pointerdown="seamDragging = true"
            @pointerup="seamDragging = false"
            @pointercancel="seamDragging = false"
        />
        <TerminalStrip :inert="tucked || undefined" :tabs="tabs" :floating="floating" :vertical="vertical" :offers-window="offersWindow">
            <WorkTerminals />
            <BackgroundProcesses />
            <button
                v-if="restart !== undefined && activeShell"
                type="button"
                :class="ui.iconButton()"
                @click="restart()"
                v-tooltip.top="t(`terminal.terminalPanel.restartShell`)"
                :aria-label="t(`terminal.terminalPanel.restartShell`)"
            >
                <Icon name="refresh" class="text-xs" />
            </button>
            <button
                v-else
                type="button"
                :class="ui.iconButton()"
                @click="tabs.refresh().catch(() => undefined)"
                v-tooltip.top="t(`terminal.terminalPanel.refreshSessions`)"
                :aria-label="t(`terminal.terminalPanel.refreshSessions`)"
            >
                <Icon name="refresh" class="text-xs" />
            </button>
            <!-- Keep the pop-out action beside close because both change the window. -->
            <button v-if="offersWindow" type="button" :class="ui.iconButton()" @click="floating.toggle()" v-tooltip.top="floatTip" :aria-label="floatHint">
                <Icon :name="floating.floats.value ? 'arrow-down-left' : 'external-link'" class="text-xs" />
            </button>
            <button type="button" :class="ui.iconButton()" @click="emit(`close`)" v-tooltip.top="closeTip" :aria-label="closeHint">
                <Icon :name="floating.here.value ? 'times' : 'chevron-down'" class="text-xs" />
            </button>
        </TerminalStrip>
        <!-- Panes and the touch keys under them: always a column, whichever side the bar is on. -->
        <div class="relative flex min-h-0 min-w-0 flex-1 flex-col" :inert="tucked || undefined">
            <!-- Agent requests appear above the prompt they concern. -->
            <div v-if="help" :class="toneTint(`warning`, `strong`, `flex shrink-0 flex-col gap-2 border-b px-3 py-2`)">
                <div class="flex items-start gap-2 text-xs">
                    <Icon name="exclamation-triangle" class="shrink-0 text-sm text-warning" />
                    <div class="min-w-0 flex-1 text-xs text-content">
                        <span class="font-medium">{{ t(`chat.words.agentNeedsHelp`) }}</span>
                        {{ help.message }}
                        <span class="text-muted">{{ t(`terminal.terminalPanel.typeBelowHandBack`) }}</span>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <input
                        v-model="helpNote"
                        type="text"
                        :placeholder="t(`chat.words.optionalNoteBackTo`)"
                        class="ui-field-box ui-field-sm min-w-40 flex-1"
                        @keydown.enter="resolveHelp(true)"
                    />
                    <Button tier="accent" size="small" class="shrink-0" @click="() => resolveHelp(true)"> {{ t(`chat.words.doneHandBack`) }} </Button>
                    <Button size="small" tier="quiet" class="shrink-0" @click="() => resolveHelp(false)">
                        {{ t(`chat.words.cantHelpNow`) }}
                    </Button>
                </div>
            </div>
            <!-- xterm sizes to this container; each split's fit observer fills its own cell. -->
            <!-- Every press here is the terminal's: xterm selects under its own cursor rules (workbench/window/windowGesture.ts). -->
            <div
                ref="container"
                class="term-body flex min-h-0 min-w-0 flex-1 bg-terminal p-2"
                data-window-no-drag
                @contextmenu="onGridContextMenu"
            ></div>
            <!-- Find sits over the pane's top-right corner (VSCode's placement) so highlighted rows stay visible under it. -->
            <div
                v-if="finding"
                class="absolute top-1 right-4 z-10 flex items-center gap-1 rounded-md border border-line bg-card px-1.5 py-1 shadow-md"
                @keydown.esc.prevent="closeFind"
            >
                <SearchBar
                    ref="findInput"
                    v-model="findQuery"
                    variant="field"
                    dense
                    :placeholder="t(`terminal.terminalPanel.find`)"
                    :aria-label="t(`terminal.terminalPanel.findInTerminal`)"
                    class="w-52"
                    @input="runFind(true)"
                    @keydown.enter.exact.prevent="findNext"
                    @keydown.shift.enter.prevent="findPrevious"
                />
                <span class="min-w-14 text-center font-mono text-2xs text-muted" aria-live="polite">{{ findLabel }}</span>
                <button
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="t(`terminal.terminalPanel.previousMatch`)"
                    v-tooltip.top="{ title: t(`terminal.terminalPanel.previousMatch`), keys: findKeys.previous }"
                    @click="findPrevious"
                >
                    <Icon name="chevron-up" />
                </button>
                <button
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="t(`terminal.terminalPanel.nextMatch`)"
                    v-tooltip.top="{ title: t(`terminal.terminalPanel.nextMatch`), keys: findKeys.next }"
                    @click="findNext"
                >
                    <Icon name="chevron-down" />
                </button>
                <button
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="t(`terminal.terminalPanel.closeFind`)"
                    v-tooltip.top="{ title: t(`ui.action.close`), keys: keyCap(`escape`) }"
                    @click="closeFind"
                >
                    <Icon name="times" />
                </button>
            </div>
            <!-- State explicitly when the selected session has no terminals. -->
            <EmptyState
                v-if="order.length === 0 && pending !== undefined && !waited"
                icon="spinner"
                spin
                role="status"
                class="pointer-events-none absolute inset-0 p-6"
            >
                <template #title>
                    <template v-if="about?.title">{{ about.title }}…</template>
                    <template v-else
                        >{{ t(`terminal.terminalPanel.opening`) }} <span class="font-mono text-content">{{ named }}</span
                        >…</template
                    >
                </template>
                <!-- Command behind it, so a check that opened this terminal can say what it's running, not just its name. -->
                <template v-if="about?.detail" #line>
                    <span class="block max-w-md truncate font-mono">{{ about.detail }}</span>
                </template>
            </EmptyState>
            <!-- Show a distinct state while the daemon identifies the terminals. -->
            <EmptyState
                v-else-if="order.length === 0 && answer === 'waiting'"
                icon="spinner"
                spin
                role="status"
                :title="t(`terminal.terminalPanel.lookingSandboxsTerminals`)"
                class="pointer-events-none absolute inset-0 p-6"
            />
            <EmptyState
                v-else-if="order.length === 0"
                :icon="answer === 'refused' ? 'exclamation-triangle' : 'desktop'"
                :line="emptyHint"
                class="pointer-events-none absolute inset-0 p-6"
            >
                <template #title>
                    <template v-if="about?.title">{{ about.title }}</template>
                    <template v-else-if="about">
                        <span class="font-mono text-content">{{ named }}</span>
                        {{ pending === undefined ? t(`terminal.terminalPanel.isntRunning`) : `` }}
                    </template>
                    <!-- 'Nothing runs here' and 'this sandbox never answered' are different sentences; only one is about the terminals. -->
                    <template v-else>{{
                        answer === "refused" ? t(`terminal.terminalPanel.couldntReachSandbox`) : t(`terminal.terminalPanel.noTerminalsOpen`)
                    }}</template>
                </template>
                <template v-if="newTab !== undefined" #actions>
                    <Button class="pointer-events-auto" :label="t(`terminal.terminalPanel.newTerminal`)" size="small" tier="accent" @click="newTab()">
                        <template #icon><Icon name="plus" class="text-2xs" /></template>
                    </Button>
                </template>
            </EmptyState>
            <!-- Touch extra keys preserve terminal focus while the keyboard is open. -->
            <div v-if="coarse" class="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-line bg-card px-1.5 py-1.5">
                <button
                    type="button"
                    :class="[KEY_CLASS, ctrlArmed ? 'border-primary-500/60 bg-primary-500/16 text-accent' : '']"
                    @pointerdown.prevent="ctrlArmed = !ctrlArmed"
                >
                    {{ t(`terminal.terminalPanel.ctrl`) }}
                </button>
                <button v-for="key in EXTRA_KEYS" :key="key.label" type="button" :class="KEY_CLASS" @pointerdown.prevent="tabs.sendInput(key.data)">
                    {{ key.label }}
                </button>
            </div>
        </div>

        <!-- Right-click inside a terminal: clipboard verbs and the deeper scrollback. -->
        <ContextMenu ref="gridMenu" :model="gridItems" :min-width="12" />

        <!-- Scrollback replays a bounded history beyond the live grid. -->
        <Modal
            :open="scrollbackName !== undefined"
            size="xl"
            :scroll="false"
            :header="scrollbackName === undefined ? '' : t(`terminal.terminalPanel.scrollback`, { scrollbackName: scrollbackLabel })"
            @update:open="closeScrollback"
        >
            <!-- The pre element scrolls; its parent only provides the layout height. -->
            <div class="flex h-panel-lg min-h-0 flex-col gap-2">
                <div class="flex shrink-0 items-center gap-2 text-xs text-muted">
                    <template v-if="scrollback">
                        <span>{{ t(`terminal.terminalPanel.lines`, { toLocaleString: formatCount(scrollback.lines) }) }}</span>
                        <span v-if="scrollback.truncated">{{ t(`terminal.terminalPanel.olderLinesBeyondStill`) }}</span>
                        <Button
                            class="ml-auto"
                            size="small"
                            tier="boring"
                            :label="t(`terminal.terminalPanel.copyAll`)"
                            @click="copyScrollback"
                        />
                    </template>
                    <span v-else-if="scrollbackFailed">{{ t(`terminal.terminalPanel.couldntReadTerminalsScrollback`) }}</span>
                    <span v-else-if="scrollbackPending">{{ t(`ui.status.reading`) }}</span>
                </div>
                <pre
                    v-if="scrollback"
                    ref="scrollbackText"
                    class="min-h-0 flex-1 overflow-auto rounded-md bg-terminal p-3 font-mono text-xs whitespace-pre text-content select-text"
                    >{{ scrollback.text }}</pre>
            </div>
        </Modal>
    </div>
</template>

<style scoped>
/* Split cells (plain elements from useTerminal's mount, hence :deep): equal flex columns with a hairline between. */
.term-body :deep(.term-cell) {
    display: flex;
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
}
.term-body :deep(.term-cell + .term-cell) {
    border-left: 1px solid var(--color-line);
    margin-left: 0.5rem;
    padding-left: 0.5rem;
}
.term-body.term-split :deep(.term-cell:focus-within) {
    box-shadow: inset 0 2px 0 0 color-mix(in srgb, var(--color-primary-500) 55%, transparent);
}
</style>
