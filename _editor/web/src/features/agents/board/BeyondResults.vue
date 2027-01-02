<script setup lang="ts">
import { Button, fillClock, Fold, FoldMark, nextStep, ResizeSeam, ui, useDevice } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import type { BoardSnippet } from "./useAgentFilter";
import { useAuth } from "../../../client/auth/useAuth";
import { presenceOthers } from "../../../workbench/presence/usePresence";
import MatchEvidence from "../../../components/match/MatchEvidence.vue";
import OwnerMark from "./session/OwnerMark.vue";
import MarkedText from "../../../components/match/MarkedText.vue";
import { sessionMark } from "../../../models/agent-status/ownership";
import { agentDisplayTitle, agentStandingMeta, cornerInk } from "../../../models/agent-status/agentStatus-meta";
import { sandboxNow } from "../../../models/agent-status/sandboxClock";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import type { ChatSession } from "../../../models/conversations/run/useChat-sessions";
import type { IdMatch } from "./idMatch";
import { byDay, filedAt, newestFirst, togetherFirst } from "./beyondDays";
import { useBeyondHeight } from "./view/beyondHeight";

// What the board's filter found OFF the board, docked under the lanes: the archive's hits and conversations no agent
// carries. Open from the first letters, since that is where a search is nearly always headed. A search result list, not a
// second board, read as an agenda: one column, newest first, each calendar day
// named once beside its rows (beyondDays.ts), so the order reads top to bottom and no row repeats a date. A row is what
// to recognise a hit by (its standing, its title, whose) and the line saying why it matched. Model, branch, diff and
// parent are what the agent's page is for; on every row of a hundred hits they buried the one fact the reader came for.
// Conversations that hold the query's words only apart from each other follow the ones that say them together, under a
// line that says so. Archived agents and earlier chats share the timeline, told apart by their glyph: the reader is after a conversation
// they remember, not after which store kept it. Frosted glass like Usage left (`board-plate`, sunset.css), lifted over
// the board's light layer (`relative`) so the picture stays calmed behind the rows.

const props = defineProps<{
    agents: readonly FleetAgent[];
    sessions: readonly ChatSession[];
    // The counts, as one line: the header the panel folds under.
    label: string;
    open: boolean;
    // Nothing on the board matched: the list stands in the lanes' place, right under the search, with nothing to fold.
    fill: boolean;
    // Part of the page (a phone's), which scrolls it, rather than docked at the board's foot in a scroller of its own. Its bar
    // is held at the foot of the screen until the list is reached, or a dozen matching cards hid that there was one.
    flow: boolean;
    // Each day in a gutter beside its rows where the board is wide enough, as a heading over them on a narrow board.
    narrow: boolean;
    needle: string;
    matchCase: boolean;
    snippetOf: (agent: FleetAgent) => BoardSnippet | undefined;
    idMatchOf: (agent: FleetAgent) => IdMatch | undefined;
    // Whether the agent matched directly (`hit`) or is shown for matching archived children (`kin`).
    foundAs?: (agent: FleetAgent) => "hit" | "kin" | undefined;
    // Matching archived children collapsed under this parent row.
    matchingChildren?: (agent: FleetAgent) => readonly FleetAgent[];
    // The row whose chat is on screen is marked as the open one.
    ringed: (id: string) => boolean;
    busy: (agent: FleetAgent) => boolean;
}>();
const emit = defineEmits<{
    toggle: [];
    open: [agent: FleetAgent, event: MouseEvent];
    changes: [agent: FleetAgent];
    restore: [agent: FleetAgent];
    menu: [agent: FleetAgent, event: MouseEvent];
    openSession: [id: string];
    // How many of the rows are drawn, once more of them are.
    shown: [rows: number];
}>();

const t = useT();
const { coarse } = useDevice();
const { user } = useAuth();
// Only the day names follow it ("Today" turning into "Yesterday" at midnight), never what the rows hold.
const now = useNow(true, 60_000);

// Docked, its top edge is dragged as the terminal's is, down into its bar and back out of it.
const docked = computed(() => !props.fill && !props.flow);
const height = useBeyondHeight({
    panel: useTemplateRef<HTMLElement>(`panel`),
    docked: () => docked.value,
    open: () => props.open,
    setOpen: () => emit(`toggle`),
});
const { seam, min: seamMin, max: seamMax, style: heightStyle } = height;

// A page at a time. Drawn whole, a broad query ("test") put 1,733 rows and 35,000 nodes on screen in one 4-second task;
// the reader scans the first screenful and refines the words, so the rest waits behind one press. A new query starts
// over at one page.
const PAGE = 40;
const shown = ref(PAGE);
// Archived parents whose matching archived children the reader unrolled in place.
const expanded = ref<ReadonlySet<string>>(new Set());
const toggleChildren = (id: string): void => {
    const next = new Set(expanded.value);
    if (!next.delete(id)) {
        next.add(id);
    }
    expanded.value = next;
};
// OF A PAGE, FIRST WHAT IS IN SIGHT. Every letter of a query is another page, and ten of its rows are over the foot of the
// panel: the rest are drawn a few at a time once the typing has paused, as the lanes' cards are (view/laneFill.ts), behind a
// spacer as tall as they will be. The next letter finds only a screenful to change.
const LEAST_ROW_PX = 34;
const ROW_PX = 52;
const STEP_MOST = 16;
const rowsInSight = (): number => Math.ceil(height.inSight() / LEAST_ROW_PX);
const drawn = ref(rowsInSight());
let size = STEP_MOST / 2;
const clock = fillClock(() => {
    const started = performance.now();
    const step = clock.stepOf(size);
    drawn.value += step;
    void nextTick(() => {
        size = nextStep(step, performance.now() - started, STEP_MOST);
        fillRest();
    });
});
const waiting = computed(() => Math.max(0, Math.min(shown.value, props.agents.length + props.sessions.length) - drawn.value));
const fillRest = (): void => {
    if (waiting.value > 0) {
        clock.next();
    }
};
watch(
    () => [props.needle, props.matchCase],
    () => {
        shown.value = PAGE;
        expanded.value = new Set();
        drawn.value = rowsInSight();
        clock.moving();
    },
);
clock.moving();
// More of them than are drawn, from other words or another answer to these: drawn when the page has a moment.
watch(waiting, (rows, was) => rows > 0 && (was === undefined || rows > was) && void nextTick(fillRest), { immediate: true });

const agentView = (agent: FleetAgent) => {
    const meta = agentStandingMeta(agent);
    return {
        agent,
        key: agent.id,
        title: agentDisplayTitle(agent),
        standing: { ...meta, class: cornerInk(meta.class) },
        owner: sessionMark(agent, user.value?.email, presenceOthers.value),
        snippet: props.snippetOf(agent),
        idMatch: props.idMatchOf(agent),
        ringed: props.ringed(agent.id),
        busy: props.busy(agent),
    };
};
// Both kinds on one clock, newest first: what is sorted is only an id, a time and the item, so a query with a thousand
// hits sorts cheaply and only the page on screen is read for its facts.
const found = computed(() =>
    togetherFirst(
        newestFirst([
            ...props.agents.map((agent) => {
                const foundKind = props.foundAs?.(agent);
                const children = props.matchingChildren?.(agent) ?? [];
                const apart =
                    props.snippetOf(agent)?.apart === true ||
                    (foundKind === `kin` && children.length > 0 && children.every((child) => props.snippetOf(child)?.apart === true));
                return { kind: `agent` as const, at: filedAt(agent), apart, agent, foundKind, children };
            }),
            ...props.sessions.map((session) => ({
                kind: `session` as const,
                at: session.updatedAt,
                apart: session.snippet?.apart === true,
                session,
            })),
        ]),
        (hit) => hit.apart,
    ),
);
const apartCount = computed(() => found.value.filter((hit) => hit.apart).length);
// Every fact a row draws, read once per row rather than once per binding, and only for the rows on screen.
const rows = computed(() =>
    found.value.slice(0, Math.min(shown.value, drawn.value)).map((hit) => {
        if (hit.kind === `session`) {
            const { session } = hit;
            return { ...hit, key: `session:${session.id}`, title: session.title, snippet: session.snippet };
        }
        const isOpen = hit.children.length > 0 && expanded.value.has(hit.agent.id);
        return {
            ...hit,
            ...agentView(hit.agent),
            expanded: isOpen,
            childRows: isOpen ? hit.children.map(agentView) : [],
        };
    }),
);
const sections = computed(() =>
    [false, true].flatMap((apart) => {
        const days = byDay(
            rows.value.filter((row) => row.apart === apart),
            sandboxNow(now.value),
        );
        return days.length === 0 ? [] : [{ apart, days }];
    }),
);
const showMore = (): void => {
    shown.value += PAGE;
    emit(`shown`, shown.value);
};
const hidden = computed(() => Math.max(0, found.value.length - shown.value));
const restoreLabel = computed(() => t(`agents.agentCard.restoreAgent`));
const earlierChat = computed(() => t(`agents.beyondResults.earlierChat`));
// The restore press is mounted only on the row under the pointer or holding focus (every row on touch): a kit Button with
// its tooltip and ripple on each of forty rows was the largest share of drawing a page, for a press nobody sees at rest.
// Its seat is always there and the press floats in it, so nothing on the row moves when it appears.
const live = ref<string>();
const pressable = (id: string): boolean => coarse.value || live.value === id;

// A day: its name in a gutter where the board is wide (pinned while its rows scroll past), over its rows where narrow.
const DAY = `grid min-w-0 grid-cols-[7rem_minmax(0,1fr)] gap-x-2 border-t border-line py-1.5 first:border-t-0`;
const GUTTER = `sticky top-0 flex flex-col self-start px-2.5 py-1 leading-4`;
const HEADING = `beyond-day-head sticky top-0 z-10 -mx-2 flex items-baseline gap-1.5 bg-card/70 px-4.5 pb-1 pt-3 backdrop-blur-xl backdrop-saturate-150`;
// Two pixels between rows, so two hovered rows' washes never touch. The open row is the kit's pick: its title inked, no
// fill, so it never reads as one more hover.
const ROW = `ui-row-select group relative flex min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-1`;
// The title is the row's press, stretched over the whole row; the row's own presses sit above it (`relative`).
const PRESS = `min-w-0 truncate rounded-sm text-left text-xs font-medium text-content outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-primary-500/60`;
// The line over the conversations that hold the words apart.
const APART = `flex items-baseline gap-1.5 border-t border-line px-2.5 pb-1 pt-3 text-2xs text-subtle first:border-t-0`;
// In the page, the bar held at the foot of the screen is the way down to the list: pressed there it goes to it, opening it
// first if it was folded. Standing over the list, it folds it.
const list = ref<HTMLElement | null>(null);
const toList = (): void => list.value?.scrollIntoView({ block: `start` });
const pressBar = async (event: MouseEvent): Promise<void> => {
    const bar = event.currentTarget instanceof HTMLElement ? event.currentTarget.getBoundingClientRect().bottom : 0;
    if (props.flow && list.value !== null && list.value.getBoundingClientRect().top > bar + 1) {
        toList();
        return;
    }
    const opens = props.flow && !props.open;
    emit(`toggle`);
    if (opens) {
        await nextTick();
        toList();
    }
};
// The bar the panel folds into: one slim line under the lanes.
const BAR = `flex h-8 w-full shrink-0 items-center gap-2 px-4 text-left text-2xs`;
</script>

<template>
    <div
        ref="panel"
        :style="heightStyle"
        :class="
            flow
                ? 'contents'
                : [
                      'board-plate relative flex flex-col border-t border-line bg-card/70 backdrop-blur-xl backdrop-saturate-150 motion-safe:animate-[ui-fade-in_0.15s_ease-out]',
                      fill ? 'min-h-0 flex-1' : 'shrink-0 shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.35)]',
                  ]
        "
        data-beyond
    >
        <ResizeSeam
            v-if="docked"
            v-model="seam"
            axis="y"
            place="edge"
            pane="after"
            :min="seamMin"
            :max="seamMax"
            :title="t(`ui.resizeSeam.doubleClickResets`)"
            @dblclick="height.reset"
            @keydown.enter.prevent="height.reset"
        />
        <div v-if="fill" :class="[BAR, flow ? 'border-t border-line bg-card' : '']">
            <Icon name="search" class="shrink-0 text-subtle" />
            <span class="min-w-0 flex-1 truncate font-medium text-content">{{ label }}</span>
        </div>
        <!-- allow(folds): the bar of a docked pane its reader sizes by its top edge, as the terminal's is, not a head over its rows. -->
        <button
            v-else
            type="button"
            :class="[BAR, flow ? 'sticky bottom-0 z-20 min-h-11 border-t border-line bg-card' : 'transition-colors hover:bg-overlay']"
            :aria-expanded="open"
            @click="pressBar"
        >
            <Icon name="search" class="shrink-0 text-subtle" />
            <span class="min-w-0 flex-1 truncate font-medium text-content">{{ label }}</span>
            <Icon :name="open ? 'chevron-down' : 'chevron-up'" class="shrink-0 text-subtle" />
        </button>
        <div
            v-if="open"
            ref="list"
            class="flex flex-col border-t border-line pb-2"
            :class="[narrow ? 'px-2' : 'px-3', flow ? 'flex-auto scroll-mt-11 bg-card' : 'min-h-0 overflow-auto']"
        >
            <template v-for="{ apart, days } in sections" :key="String(apart)">
                <p v-if="apart" :class="APART" data-apart>
                    <span class="font-medium text-content">{{ t(`agents.beyondResults.apart`) }}</span>
                    <span class="tabular-nums">{{ apartCount }}</span>
                </p>
                <section v-for="day in days" :key="day.key" :class="narrow ? 'flex min-w-0 shrink-0 flex-col' : DAY" data-day>
                    <h3 :class="narrow ? HEADING : GUTTER">
                        <span class="text-xs font-medium text-content">{{ day.head }}</span>
                        <span class="text-2xs tabular-nums text-subtle">{{ day.date }}</span>
                    </h3>
                    <ul class="flex min-w-0 flex-col gap-0.5">
                        <template v-for="row in day.rows" :key="row.key">
                            <li v-if="row.kind === `agent`" class="min-w-0">
                                <Fold v-slot="{ open: unrolled, press }" :open="row.expanded" body="flex min-w-0 flex-col gap-0.5" @update:open="toggleChildren(row.agent.id)">
                                    <div
                                        :class="[ROW, row.ringed ? 'ui-row-select-on' : '', row.busy ? 'opacity-60' : '']"
                                        @contextmenu.prevent="(event) => emit(`menu`, row.agent, event)"
                                        @pointerenter="live = row.key"
                                        @focusin="live = row.key"
                                    >
                                        <span class="flex h-6 shrink-0 items-center">
                                            <Icon
                                                :name="row.standing.icon"
                                                v-tooltip.top="row.standing.label"
                                                :aria-label="row.standing.label"
                                                role="img"
                                                class="relative text-sm"
                                                :class="row.standing.class"
                                            />
                                        </span>
                                        <div class="flex min-w-0 flex-1 flex-col">
                                            <div class="flex h-6 min-w-0 items-center gap-2">
                                                <button
                                                    type="button"
                                                    v-tooltip.top.overflow="row.title"
                                                    :class="[PRESS, row.foundKind === `kin` ? `text-muted` : ``]"
                                                    @click="(event) => emit(`open`, row.agent, event)"
                                                    @dblclick="emit(`changes`, row.agent)"
                                                >
                                                    <!-- The status glyph keeps its own colour and shape: the title alone takes the pick's ink. -->
                                                    <span data-select-title><MarkedText :text="row.title" :needle="needle" :match-case="matchCase" /></span>
                                                </button>
                                                <span class="relative ml-auto flex shrink-0 items-center gap-2 empty:hidden">
                                                    <button
                                                        v-if="row.children.length > 0"
                                                        v-bind="press"
                                                        v-tooltip.top="t(`agents.childRows.matching`)"
                                                        :class="ui.textButton({ tone: row.foundKind === `kin` ? `quiet` : `subtle`, size: `xs` }, `tabular-nums`)"
                                                        data-beyond-children
                                                    >
                                                        <span class="sr-only">{{ t(`agents.childRows.matching`) }}</span>
                                                        <Icon name="subagents" class="text-2xs" />{{ row.children.length }}<FoldMark :open="unrolled" class="text-2xs" />
                                                    </button>
                                                    <OwnerMark
                                                        v-if="row.owner !== undefined"
                                                        :mark="row.owner"
                                                        class="shrink-0 text-2xs text-subtle"
                                                    />
                                                </span>
                                            </div>
                                            <MatchEvidence
                                                :id-match="row.idMatch"
                                                :snippet="row.snippet"
                                                :needle="needle"
                                                :match-case="matchCase"
                                                :lines="1"
                                                class="pb-0.5"
                                            />
                                        </div>
                                        <!-- Repeated down every row, so quiet, and only under the pointer where there is one. -->
                                        <span class="relative flex size-6 shrink-0 items-center justify-center">
                                            <Button
                                                v-if="pressable(row.key)"
                                                tier="quiet"
                                                size="small"
                                                :disabled="row.busy"
                                                :aria-label="restoreLabel"
                                                v-tooltip.top="restoreLabel"
                                                class="absolute"
                                                @click.stop="emit(`restore`, row.agent)"
                                            >
                                                <template #icon><Icon name="undo" /></template>
                                            </Button>
                                        </span>
                                    </div>
                                    <ul v-if="row.childRows.length > 0" class="flex min-w-0 flex-col gap-0.5 pl-6" data-beyond-child-list data-fold-rows>
                                        <li
                                            v-for="child in row.childRows"
                                            :key="child.key"
                                            :class="[ROW, child.ringed ? 'ui-row-select-on' : '']"
                                            @contextmenu.prevent="(event) => emit(`menu`, child.agent, event)"
                                        >
                                            <span class="flex h-6 shrink-0 items-center">
                                                <Icon
                                                    :name="child.standing.icon"
                                                    v-tooltip.top="child.standing.label"
                                                    :aria-label="child.standing.label"
                                                    role="img"
                                                    class="relative text-sm"
                                                    :class="child.standing.class"
                                                />
                                            </span>
                                            <div class="flex min-w-0 flex-1 flex-col">
                                                <div class="flex h-6 min-w-0 items-center gap-2">
                                                    <button
                                                        type="button"
                                                        v-tooltip.top.overflow="child.title"
                                                        :class="PRESS"
                                                        @click="(event) => emit(`open`, child.agent, event)"
                                                        @dblclick="emit(`changes`, child.agent)"
                                                    >
                                                        <span data-select-title><MarkedText :text="child.title" :needle="needle" :match-case="matchCase" /></span>
                                                    </button>
                                                </div>
                                                <MatchEvidence
                                                    :id-match="child.idMatch"
                                                    :snippet="child.snippet"
                                                    :needle="needle"
                                                    :match-case="matchCase"
                                                    :lines="1"
                                                    class="pb-0.5"
                                                />
                                            </div>
                                            <span class="size-6 shrink-0" aria-hidden="true"></span>
                                        </li>
                                    </ul>
                                </Fold>
                            </li>
                            <!-- Conversations no agent entry owns: no card to draw, so they open as tabs, the act the History menu performs. -->
                            <li v-else :class="ROW">
                                <span class="flex h-6 shrink-0 items-center">
                                    <Icon
                                        name="history"
                                        v-tooltip.top="earlierChat"
                                        :aria-label="earlierChat"
                                        role="img"
                                        class="relative text-sm text-faint"
                                    />
                                </span>
                                <div class="flex min-w-0 flex-1 flex-col">
                                    <div class="flex h-6 min-w-0 items-center">
                                        <button
                                            type="button"
                                            v-tooltip.top.overflow="row.title"
                                            :class="PRESS"
                                            @click="emit(`openSession`, row.session.id)"
                                        >
                                            <MarkedText :text="row.title" :needle="needle" :match-case="matchCase" />
                                        </button>
                                    </div>
                                    <MatchEvidence :snippet="row.snippet" :needle="needle" :match-case="matchCase" :lines="1" class="pb-0.5" />
                                </div>
                                <!-- The restore press's seat, so every row's right edge holds. -->
                                <span class="size-6 shrink-0" aria-hidden="true"></span>
                            </li>
                        </template>
                    </ul>
                </section>
            </template>
            <!-- Where the rows not drawn yet will stand. -->
            <div
                v-if="waiting > 0"
                :ref="clock.attach"
                class="shrink-0"
                :style="{ height: `${waiting * ROW_PX}px` }"
                aria-hidden="true"
                data-beyond-rest
            />
            <!-- One-way, as the archive's own tail is: folding back would lose the reader's place mid-search. -->
            <Button v-if="hidden > 0" tier="quiet" size="small" class="mt-1 shrink-0 self-center" @click="showMore">
                <Icon name="chevron-down" />{{ t(`agents.beyondResults.showMore`, { count: Math.min(PAGE, hidden), hidden }) }}
            </Button>
        </div>
    </div>
</template>
