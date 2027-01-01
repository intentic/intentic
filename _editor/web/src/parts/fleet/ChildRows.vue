<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { type ComponentPublicInstance, computed, inject } from "vue";
import { agentDisplayTitle } from "../../models/agent-status/agentStatus-meta";
import { stackNameOf } from "../../models/agent-status/extensionRuns";
import type { FleetAgent } from "../../models/fleet/useAgents-fleet";
import {
    FINISHED_FOLD,
    inProcess,
    reportsTo,
    stackedRuns,
    startersIn,
    startingChild,
    type TrayChild,
    type TrayGroup,
    trayOf,
} from "../../models/fleet/board/childFold";
import { Fold, ListFill } from "@intentic/ui";
import { trayFold } from "@intentic/ui/motion";
import ChildGroupRow from "./ChildGroupRow.vue";
import ChildRow from "./ChildRow.vue";
import ChildStartingRow from "./ChildStartingRow.vue";
import ScriptRunRow from "./ScriptRunRow.vue";
import { isRemote } from "../../models/fleet/fleetScope";
import { pressStopFamily } from "../../models/fleet/presses/familyStop";
import { CHILD_ROWS, type ChildFind } from "../../models/fleet/board/childRows";

// Show spawned conversations and runtime subagents in a card's unboxed tray: reader asks, active work, grouped stopped reasons, then folded history.
// Active work includes spawned children still starting (no conversation yet), each a dashed stand-in (ChildStartingRow)
// that opens like an in-process subagent's row: in this card's column, on what it was asked.
// Require CHILD_ROWS and actual children. Open trays for focused cards, visible children or active filters; otherwise show stable ChildCount.
// Reader-only asks remain visible even under unfocused cards because chat cards have no other place to show that news.
// The workflow runs the card's agent started (ScriptRunRow) open with the tray, over the agents they start. Under a card the
// reader is not on, a run is no news (2026-12-28: its row there read as one more session): the lit ChildCount says agents
// are at work, and the card's menu has Stop everything (familyStop.ts).
// A grandchild rides here too, never as the card's own: a step in under its starter's row where that row is in its section,
// else flush with "via <starter>" (childFold.TrayLine). 2026-11-24: a tray drew 11 agents flat under an orchestrator that
// had started 6, and its owner took all 11 for its own.

const props = defineProps<{
    agent: FleetAgent;
    // The card is a raised one rather than a row of its lane's sheet (AgentCard's `sheet`), whose padding is a step
    // wider.
    raised?: boolean;
    // Hung from a chat list's card (RailCard) rather than the board's, whose gap is a step tighter.
    rail?: boolean;
    // Hung from a compact board card (boardGrid.ts `CardFit`), whose padding is a step tighter.
    compact?: boolean;
    // The card this hangs from is the one the reader is on (its ring), which opens the tray.
    focused: boolean;
}>();

const t = useT();
const board = inject(CHILD_ROWS, undefined);

// Two steps, so a roster tick that moved nothing under this card wakes nothing here: the list is the fold's steady one
// (steadyFold), and the tray is only re-read when the list, the folds, the filter or the ring moved.
const children = computed(() => board?.childrenOf(props.agent) ?? []);
const subagents = computed(() => board?.subagentsOf(props.agent) ?? []);
const tray = computed(() => (board === undefined ? undefined : trayOf(children.value, board.stateOf(props.agent), subagents.value)));
const title = computed(() => agentDisplayTitle(props.agent));
const filtering = computed(() => board?.stateOf(props.agent).filtering ?? false);
// Its runs, where its Stop reaches them: another sandbox's card is that sandbox's to stop, from its own board. Not among a
// query's results, which a run is none of.
const runs = computed(() => (isRemote(props.agent) || filtering.value ? [] : (props.agent.scriptRuns ?? [])));
// An automation's or an extension's earlier runs are named for it, not as agents its latest run started.
const automation = computed(() => (children.value.length > 0 && stackedRuns(children.value).length === children.value.length ? stackNameOf(props.agent) : undefined));
// Who started each rider that its card did not: a grandchild rides the card its parent rides, and must not read as the card's.
const starters = computed(() => startersIn(children.value));
// The tray's name claims the card started its rows only while it started every one of them.
const label = computed(() => {
    if (automation.value !== undefined) {
        return t(`agents.childRows.runsOf`, { automation: automation.value });
    }
    return starters.value.size === 0 ? t(`agents.childRows.startedBy`, { title: title.value }) : t(`agents.childRows.startedByFamily`, { title: title.value });
});
// Where a row sits under the rider that started it (childFold.TrayLine), as ChildRow's props; nothing for the card's own.
const lineOf = (child: TrayChild): { depth?: number; starter?: string; via?: boolean } => {
    const line = tray.value?.lines.get(child.id);
    return line === undefined ? {} : { depth: line.depth, starter: agentDisplayTitle(line.starter), via: line.via };
};
// Why a query kept a row, as ChildRow's props: an empty find for one it kept by its title, nothing while there is no query.
const foundOf = (child: TrayChild): { found?: ChildFind } => {
    if (!filtering.value) {
        return {};
    }
    return { found: inProcess(child) ? {} : { idMatch: board?.idMatchOf(child), snippet: board?.snippetOf?.(child) } };
};
// An ending the reader has not opened, as ChildRow's prop; an in-process subagent's is its parent's to hear.
const newsOf = (child: TrayChild): { news?: boolean } => (inProcess(child) || board?.stateOf(props.agent).news(child) !== true ? {} : { news: true });
// Everything a row wears for where it stands and why it is here.
const wornBy = (child: TrayChild) => ({ ...lineOf(child), ...foundOf(child), ...newsOf(child) });
// Whom a stop group's children report to, by name: the card, and any rider that started some of them.
const startersOf = (group: TrayGroup): readonly string[] => reportsTo(group.members, starters.value, props.agent).map((agent) => agentDisplayTitle(agent));
// Whose news a group is, in its hover.
const tipOf = (group: TrayGroup) => {
    const parents = startersOf(group);
    return {
        title: t(`agents.childRows.parentNotified`),
        rows: [{ label: t(`agents.childRows.parent`, {}, parents.length), value: parents.join(`, `) }],
        note: t(`agents.childRows.yoursIfStops`),
    };
};
// The press of a fold in the tray, its chevron in the rows' own glyph column, where a row has its standing. A step lower than
// a row: it is a count of them, and under most cards the whole tray. Under a finger it keeps a row's height.
const FOLD = `child-fold ui-row-select min-h-6 gap-2 rounded-md px-2 text-2xs text-subtle max-md:min-h-10`;
// Whether one of the rows is on screen: its chat in a pane, or its transcript in this card's column.
const childOnScreen = computed(
    () =>
        board !== undefined &&
        (children.value.some((child) => board.selected(child.id)) || subagents.value.some((session) => board.selected(session.id))),
);
// Drawn as `data-tray` over a `data-tray-fold` box, by which Finished's fit leaves an open tray out of which cards it draws
// (cornerCut.ts). While filtering, trays stay shut until the parent is selected, a child is already on screen, or the query
// names a child whole by its id.
const exactChild = computed(() => board !== undefined && filtering.value && children.value.some((child) => board.exact?.(child) === true));
const shown = computed(() => props.focused || childOnScreen.value || exactChild.value);
// A tray that opens for a pasted child id arrives without motion; a user selecting a parent gets the normal fold.
const openTray = (box: Element, done: () => void): void => (exactChild.value ? trayFold.arrive : trayFold.enter)(box, done);

// A conversation's row answers the card's own presses for itself; an in-process subagent's shows its transcript in this
// card's chat, and joins no motion, being no card that could fly to a lane of its own.
const open = (child: TrayChild, event: MouseEvent): void => {
    if (inProcess(child)) {
        board?.openSubagent(props.agent, child);
        return;
    }
    board?.open(child, event);
};
const selected = (child: TrayChild): boolean => board?.selected(child.id) === true;
// An orchestrator's tray holds every agent it ever started, and stands open whenever its card is the one being read: its
// rows draw a screenful first (ListFill), down to the one on screen, which the board scrolls to.
const ROW_PX = 31;
const leastOf = (rows: readonly TrayChild[]): number => rows.findLastIndex(selected) + 1;
const setRow = (child: TrayChild, el: Element | ComponentPublicInstance | null): void => {
    if (!inProcess(child)) {
        board?.setRowEl(child.id, el);
    }
};
const review = (child: TrayChild): void => {
    if (!inProcess(child)) {
        board?.review(child);
    }
};
const menu = (child: TrayChild, event: MouseEvent): void => {
    if (!inProcess(child)) {
        board?.menu?.(child, event);
    }
};
// A shut tray with nothing in it draws nothing: not its frosted strip on a wallpaper (wallpapers.css), which on an empty
// box still painted a sliver under the card. Worn from the render that shuts the fold, so a shutting fold, pinned
// outside the flow (trayFold), has already left the column its final height.
const drawn = computed(() => shown.value || (tray.value?.asks.length ?? 0) > 0);
// Where the rows start: the card's title edge (its border, padding, mark and the gap after it), where the board's
// trays start their names (styles.css `[data-tray]`). A raised AgentCard: 1 + 16 + 18 + 10; a compact one, a sheet's row and a
// panel's: 1 + 12 + 18 + 10. RailCard: 1 + 12 + 18 + 8, less a row's own `px-2`, so the name, not the hover wash, lines up.
const inset = computed(() => (props.rail ? `ml-7.75` : props.raised && !props.compact ? `ml-11.25` : `ml-10.25`));
</script>

<template>
    <div
        v-if="board !== undefined && tray !== undefined"
        :role="drawn ? `group` : undefined"
        :aria-label="drawn ? label : undefined"
        :data-tray="shown ? `open` : `shut`"
        class="relative flex flex-col"
        :class="[inset, { 'child-tray pt-1': drawn }]"
    >
        <!-- A child asking the reader keeps its row under any card: the one row that is news whichever card is looked at. -->
        <div v-if="tray.asks.length > 0" class="flex flex-col">
            <ChildRow
                v-for="child in tray.asks"
                :key="child.id"
                :ref="(el) => setRow(child, el)"
                :child="child"
                :selected="selected(child)"
                :provider="agent.provider"
                :needle="board.needle.value"
                :match-case="board.matchCase.value"
                :menus="board.menu !== undefined"
                :peeks="board.peeks === true"
                v-bind="wornBy(child)"
                @open="(event) => open(child, event)"
                @review="review(child)"
                @menu="(event) => menu(child, event)"
            />
        </div>
        <!-- The rest folds open and shut (trayFold): the box takes its height at once and the rows slide out from under the card, on the compositor. -->
        <Transition :css="false" @enter="openTray" @leave="trayFold.leave">
            <div v-if="shown" data-tray-fold>
                <div class="flex flex-col">
                    <!-- What keeps starting the rows below, with the Stop that ends it. -->
                    <ScriptRunRow v-for="run in runs" :key="run.id" :run="run" @stop="pressStopFamily(agent, run)" />
                    <ListFill :pitch="ROW_PX" :least="leastOf(tray.lead)">
                        <template v-for="child in tray.lead" :key="child.id">
                            <!-- A spawned child whose first turn has not begun: a stand-in where its row will arrive, whose press
                                 shows what it was asked and why it waits in this card's chat, as an in-process one's does. -->
                            <ChildStartingRow
                                v-if="startingChild(child)"
                                :child="child"
                                :selected="selected(child)"
                                :provider="agent.provider"
                                :needle="board.needle.value"
                                :match-case="board.matchCase.value"
                                :found="filtering"
                                :peeks="board.peeks === true"
                                @open="board.openSubagent(agent, child)"
                            />
                            <ChildRow
                                v-else
                                :ref="(el) => setRow(child, el)"
                                :child="child"
                                :selected="selected(child)"
                                :provider="agent.provider"
                                :needle="board.needle.value"
                                :match-case="board.matchCase.value"
                                :menus="board.menu !== undefined"
                                :peeks="board.peeks === true"
                                v-bind="wornBy(child)"
                                @open="(event) => open(child, event)"
                                @review="review(child)"
                                @menu="(event) => menu(child, event)"
                            />
                        </template>
                    </ListFill>
                    <Fold
                        v-for="group in tray.groups"
                        :key="group.key"
                        :open="group.open"
                        mark="lead"
                        :head="FOLD"
                        :tip="tipOf(group)"
                        @update:open="board?.toggle(agent, group.key)"
                    >
                        <!-- One child alone is its own row: a fold of one would be a press to read a single line. -->
                        <template v-if="group.members.length > 1" #head><ChildGroupRow :group="group" /></template>
                        <ListFill :pitch="ROW_PX" :least="leastOf(group.shown)">
                            <ChildRow
                                v-for="child in group.shown"
                                :key="child.id"
                                :ref="(el) => setRow(child, el)"
                                :child="child"
                                :selected="selected(child)"
                                :provider="agent.provider"
                                :needle="board.needle.value"
                                :match-case="board.matchCase.value"
                                :menus="board.menu !== undefined"
                                :peeks="board.peeks === true"
                                v-bind="wornBy(child)"
                                @open="(event) => open(child, event)"
                                @review="review(child)"
                                @menu="(event) => menu(child, event)"
                            />
                        </ListFill>
                    </Fold>
                    <Fold :open="tray.open" mark="lead" :head="FOLD" @update:open="board.toggle(agent, FINISHED_FOLD)">
                        <template v-if="tray.folded > 0" #head>
                            <span class="min-w-0 flex-1 truncate">{{ t(`agents.childRows.finished`, { count: tray.folded }, tray.folded) }}</span>
                        </template>
                        <ListFill :pitch="ROW_PX" :least="leastOf(tray.tail)">
                            <ChildRow
                                v-for="child in tray.tail"
                                :key="child.id"
                                :ref="(el) => setRow(child, el)"
                                :child="child"
                                :selected="selected(child)"
                                :provider="agent.provider"
                                :needle="board.needle.value"
                                :match-case="board.matchCase.value"
                                :menus="board.menu !== undefined"
                                :peeks="board.peeks === true"
                                v-bind="wornBy(child)"
                                @open="(event) => open(child, event)"
                                @review="review(child)"
                                @menu="(event) => menu(child, event)"
                            />
                        </ListFill>
                    </Fold>
                </div>
            </div>
        </Transition>
    </div>
</template>
