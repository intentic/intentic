<script setup lang="ts">
import { useLoaded } from "@intentic/extension-api";
import { Await, type Tip, ui } from "@intentic/ui";
import { useRowReveal } from "@intentic/ui/motion";
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useCapacityFold } from "./capacityFold";
import ChatCapacityRow from "./ChatCapacityRow.vue";
import { type CapacityBlocked, type CapacityLane, type CapacityOut, type CapacityProvider, type CapacityRow, chatCapacity } from "./chatCapacity";
import { accountsLoaded } from "../../../../models/providers/providerAccounts";
import { formatRunOut } from "../../../../models/providers/capacity/usagePace";
import { formatRemaining, formatReset, meterTint, remainingFigure, usageTone } from "../../../../models/providers/usage/usageStatus";
import { freshenPlanLimits, heldAccounts, refreshConnections } from "../../../../models/conversations/accounts/useChat-accounts";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { onScreen } from "../../../../workbench/window/onScreen";
import { useT } from "@intentic/ui/i18n";
import { useRailMark } from "./railCarries";
import { useRailPicks } from "./railPicks";

// Headroom rail in chat pop-out: displays runnable provider capacity without full Usage tab reconciliation.

const t = useT();

// The chat this rail stands beside (ChatSideRail, or the board's corner beside it, Agents.vue): its account's row is
// marked as the reader's own, and a press on another puts its next turn there (railPicks.ts).
// `fold`: what it stands under needs the height (the board's Finished lane scrolling past its window, cornerFit.ts), so
// it is drawn as one row until pressed.
// `still`: its first rows are simply there, as on the board, which opens as one picture (boardOpening.ts).
const { conversation, fold = false, still = false } = defineProps<{ conversation?: Conversation | undefined; fold?: boolean; still?: boolean }>();
const { mine, pressOf, pick } = useRailPicks(() => conversation);

// IT KEEPS ITSELF CURRENT, so nothing on it has to be pressed to be believed: pools are account-wide and other apps spend
// them, so it asks as it arrives, as the window is come back to, as it is opened from its one row, and as an account is
// picked to spend from (freshenPlanLimits; the daemon reads after every turn by itself). The press that forces it is the
// chat's own row (ChatCapacityRow). Until 2026-12-27 a refresh button and a warning mark rode its first row, the owner
// wanting neither: what the mark listed (spent providers, accounts that can't serve or be read) is on Usage and Models.
onMounted(() => void refreshConnections());
watch(onScreen, (shown) => {
    if (shown) {
        void freshenPlanLimits();
    }
});

// At the verdict clock (chatCapacity's own when none is given), not a bare Date.now(): read once, that left a pool that
// reset drawn spent until some reading moved the rail (verdictClock.ts).
const capacity = computed(() => chatCapacity(mine.value));
// Unread isn't empty: until the accounts are read, the rail must not claim the fleet has nothing.
const reading = useLoaded(() => ({ data: accountsLoaded.value ? capacity.value : undefined, error: undefined, fetching: false, wanted: true }));

const measuredProviders = computed(() => capacity.value.providers.filter((entry) => entry.rows.some((row) => row.lanes.length > 0)));

const unmeasuredProviders = computed(() => capacity.value.providers.filter((entry) => entry.rows.every((row) => row.lanes.length === 0)));

// The marked row with figures on it, told to the panel, so the chat's own composer chip steps aside while this says it
// (railCarries.ts). A marked row with no lanes says nothing the chip would, so it is not reported.
const railMark = useRailMark();
watchEffect(() => {
    if (railMark !== undefined) {
        railMark.value = measuredProviders.value.flatMap((entry) => entry.rows).find((row) => row.mine && row.lanes.length > 0)?.id;
    }
});
onBeforeUnmount(() => {
    if (railMark !== undefined) {
        railMark.value = undefined;
    }
});

// FOLDED, IT IS ONE ROW: each provider's figure for its roomiest account, a spent provider at 0%, so
// "can I start one more" is still answered at a glance while the cards above it have the height. The press opens the
// whole column in the same place, and it folds again by a chevron where the row's own stood or the next time the cards above need the room.
// Nothing moves to another column: Usage left stays where the reader learned it is (2026-11-23).
const opened = ref(false);
watch(
    () => fold,
    () => {
        opened.value = false;
    },
);
const folded = computed(() => fold && !opened.value);
const open = (): void => {
    opened.value = true;
    void freshenPlanLimits();
};
interface Glance {
    readonly provider: CapacityProvider["provider"];
    readonly label: string;
    readonly percent: number;
    readonly stale: boolean;
    readonly spent: boolean;
}
const glance = computed((): readonly Glance[] => [
    // The roomiest account's headline lane, the one the open column draws first under the provider, so folding and opening
    // never disagree. Not the row's `percent`: on a pooled provider it is the worst pool any account brought, which read
    // 0% for a provider still serving turns.
    ...measuredProviders.value.flatMap((entry) => {
        const row = entry.rows.find((candidate) => candidate.serves && candidate.lanes.length > 0);
        const lead = row?.lanes[0];
        return row === undefined || lead === undefined
            ? []
            : [{ provider: entry.provider, label: entry.label, percent: lead.percent, stale: row.stale, spent: false }];
    }),
    ...capacity.value.out.map((entry) => ({ provider: entry.provider, label: entry.label, percent: 100, stale: false, spent: true })),
]);
const glanceLabel = computed(() =>
    [t(`chat.chatCapacityRail.allowanceLeft`), glance.value.map((item) => `${item.label} ${formatRemaining(item.percent, item.stale)}`).join(`, `)]
        .filter((part) => part !== ``)
        .join(`: `),
);

// Whose row is the chat's own is drawn as the plate it stands on, and said in words to the screen reader only: "This chat"
// at a row's right end took width from the names. The provider's first row says it when no row of its own does: on Auto.
const autoHere = (entry: CapacityProvider): boolean => entry.mine && !entry.rows.some((row) => row.mine);

// Full row as one sentence (hover + screen reader): every lane in drawn order, reset in parentheses per lane.
// Provider name omitted: the row puts it first.
// A nested lane says which allowance holds it.
const laneDetail = (lane: CapacityLane, row: CapacityRow): string =>
    `${lane.label} ${formatRemaining(lane.percent, row.stale)}${
        lane.pace?.runsOutAt === undefined ? `` : `, ${t(`common.usageRing.runsOut`, { when: formatRunOut(lane.pace.runsOutAt) })}`
    }${
        lane.resetsAt === undefined ? `` : ` (${t(`chat.chatCapacityRail.resets`, { when: formatReset(lane.resetsAt) })})`
    }${
        lane.within === undefined ? `` : `, ${t(`chat.chatCapacityRail.within`, { name: lane.within })}`
    }`;

const rowDetail = (row: CapacityRow, entry: CapacityProvider): string =>
    [row.mine ? t(`chat.chatCapacityRail.thisChat`) : undefined, row.label, row.identity, ...(row.lanes.length === 0 ? [row.note] : row.lanes.map((lane) => laneDetail(lane, row)))]
        .filter((part) => part !== undefined)
        .join(` · `);

// Both what holds a provider back and when waiting fixes it: a bare timestamp says nothing about what happens
// then, and a bare "spent" leaves the real question unanswered. "back Mon 11:00", not "· Mon 11:00": a bare date beside
// "spent" read as when it was spent.
const outNote = (entry: { readonly reason: string; readonly reopensAt: number | undefined }): string =>
    entry.reopensAt === undefined ? entry.reason : `${entry.reason} · ${t(`chat.chatCapacityRail.backAt`, { when: formatReset(entry.reopensAt) })}`;

// Says what the ratio counts, which is the only place a credential held out of it is accounted for on this line.
const countDetail = (entry: CapacityProvider): string =>
    [
        t(`chat.chatCapacityRail.accountsHaveRoom`, { ready: entry.ready, total: entry.total }),
        ...(entry.blocked === 0 ? [] : [t(`chat.chatCapacityRail.moreCantServe`, { count: entry.blocked })]),
        ...(entry.pooled ? [t(`chat.chatCapacityRail.turnsSpread`)] : []),
    ].join(` · `);

const plural = (count: number): string => t(`chat.chatCapacityRail.accountCount`, { count }, count);

// The account badge's hover: accounts with room the column draws no row for, or, on a provider with nothing to measure,
// every one its one line stands for.
const moreTip = (count: number): Tip => ({ title: t(`chat.chatCapacityRail.moreAccounts`, { count }, count), note: t(`chat.chatCapacityRail.withRoom`) });
const roomTip = (count: number): Tip => ({ title: plural(count), note: t(`chat.chatCapacityRail.withRoom`) });

// Everything the one-line blocked row leaves out: which accounts, what each provider said, and who can fix it.
const fixWhere = (entry: CapacityBlocked): string | undefined =>
    entry.fix === `reconnect`
        ? t(`chat.chatCapacityRail.reconnectOnAgentTab`)
        : entry.fix === `verify`
          ? t(`chat.chatCapacityRail.verifyOnAgentTab`)
          : entry.fix === `admin`
            ? t(`chat.chatCapacityRail.seatFromAdmin`)
            : undefined;
const blockedDetail = (entry: CapacityBlocked): string =>
    [...entry.labels, fixWhere(entry)].filter((part) => part !== undefined).join(` · `);

// The same as a hover card: the fix as its headline, where it is made, and which accounts.
const blockedTip = (entry: CapacityBlocked): Tip => {
    const note = entry.fix === `reconnect` || entry.fix === `verify` ? t(`chat.chatCapacityRail.onAgentTab`) : undefined;
    const title =
        entry.fix === `reconnect`
            ? t(`ui.action.reconnect`)
            : entry.fix === `verify`
              ? t(`chat.chatCapacityRail.fixVerify`)
              : entry.fix === `admin`
                ? t(`chat.chatCapacityRail.fixAdmin`)
                : t(`chat.chatCapacityRail.fixWait`);
    const names = entry.names.length <= 3 ? entry.names.join(`, `) : entry.count;
    return { title, tone: `warning`, rows: [{ label: t(`chat.chatCapacityRail.accounts`), value: names }], note };
};
// THE COLUMN IS ITS BARS. A provider with nothing to measure, one spent outright and a credential that can't serve are
// left to Usage and Models while any bar is drawn (the folded row still counts a spent one, at 0%), except the one the
// chat is on: why its next turn waits is the first thing its reader looks here for. With no bars at all the providers are
// the column, a line each, and with none of those either, what can't serve is.
const asideInline = computed(() => measuredProviders.value.length === 0);
const drawnOut = computed(() => capacity.value.out.filter((entry) => asideInline.value || entry.mine));
const blockedInline = computed(() => asideInline.value && unmeasuredProviders.value.length === 0 && capacity.value.out.length === 0);

/** One row of the column, whoever it stands for. */
interface Line {
    readonly provider: CapacityProvider["provider"];
    readonly label: string;
    readonly row: CapacityRow;
    readonly lead: boolean;
    readonly out: boolean;
    readonly spoken: string;
    readonly heldUntil: number | undefined;
    // Accounts with room this row's provider draws no row for.
    readonly badge: { readonly text: string; readonly tip: Tip } | undefined;
}

// The provider reads no account it is holding off, whoever presses. A pool's row is many accounts, none of which speaks
// for the rest.
const heldUntil = (row: CapacityRow, pooled: boolean): number | undefined =>
    pooled ? undefined : heldAccounts.value.find((entry) => `${entry.provider}:${entry.account}` === row.id && entry.resumesAt * 1000 > Date.now())?.resumesAt;

const outRow = (entry: CapacityOut): CapacityRow => ({
    id: `out:${entry.provider}`,
    account: undefined,
    label: undefined,
    identity: undefined,
    percent: undefined,
    lanes: [],
    note: outNote(entry),
    stale: false,
    measuredAt: undefined,
    mine: entry.mine,
    serves: false,
});

const lines = computed((): readonly Line[] => [
    ...measuredProviders.value.flatMap((entry) =>
        entry.rows.map((row, at): Line => {
            const lead = at === 0;
            return {
                provider: entry.provider,
                label: entry.label,
                row,
                lead,
                out: false,
                // How many accounts have room is the screen reader's: drawn, "24/32" beside every name was a column of
                // fractions the bars already answer (a spent account has no bar).
                spoken: [
                    rowDetail(row, entry),
                    ...(lead && autoHere(entry) ? [t(`chat.chatCapacityRail.thisChat`)] : []),
                    ...(lead && entry.total > 1 ? [countDetail(entry)] : []),
                    ...(lead && entry.hidden > 0 ? [t(`chat.chatCapacityRail.moreRoom`, { hidden: entry.hidden })] : []),
                ].join(` · `),
                heldUntil: heldUntil(row, entry.pooled),
                badge: lead && entry.hidden > 0 ? { text: `+${entry.hidden}`, tip: moreTip(entry.hidden) } : undefined,
            };
        }),
    ),
    // One line stands for every account of a provider with nothing to measure, so its count is how many it has with room.
    ...(asideInline.value ? unmeasuredProviders.value : []).flatMap((entry) =>
        entry.rows.slice(0, 1).map(
            (row): Line => ({
                provider: entry.provider,
                label: entry.label,
                row: { ...row, label: undefined },
                lead: true,
                out: false,
                spoken: [rowDetail(row, entry), ...(entry.ready > 1 ? [`${plural(entry.ready)} ${t(`chat.chatCapacityRail.withRoom`)}`] : [])].join(` · `),
                heldUntil: undefined,
                badge: entry.ready > 1 ? { text: String(entry.ready), tip: roomTip(entry.ready) } : undefined,
            }),
        ),
    ),
    // Warning, not danger: waiting fixes it.
    ...drawnOut.value.map((entry): Line => {
        const row = outRow(entry);
        return {
            provider: entry.provider,
            label: entry.label,
            row,
            lead: true,
            out: true,
            spoken: [t(`chat.chatCapacityRail.unavailable`), ...(entry.mine ? [t(`chat.chatCapacityRail.thisChat`)] : []), row.note].join(` · `),
            heldUntil: undefined,
            badge: undefined,
        };
    }),
]);
// Only the rows a turn can be put on, and the chat's own, take a press: a line that stands for a whole provider picks nothing.
const pressOn = (line: Line) => (line.row.lanes.length > 0 || line.row.mine ? pressOf(line.provider, line.row) : undefined);
const pickLine = (line: Line): void => {
    pick(line.provider, line.row);
    void freshenPlanLimits();
};

// THE COLUMNS EVERY ROW STANDS ON: the name, the limit, its bar, what is left and when it refills. A row is a subgrid of
// them, so the bars and figures of all of them line up whatever a language makes of "2h 53m". The name gives before the
// bar does, and on a narrow column (the chat's own rail) it is the provider's mark alone.
const GRID = `grid grid-cols-[auto_auto_minmax(1.5rem,1fr)_auto_auto] gap-x-1.5 @2xs:grid-cols-[fit-content(6.5rem)_auto_minmax(1.75rem,1fr)_auto_auto]`;
// THE READINGS REPLACE THEIR SKELETON ROW BY ROW, as the chat's checklist above it opens (ChatRailChecklist.vue,
// reveal.ts): account by account, down the column, so it resolves in the order it is read
// instead of popping in whole, and a row a later re-read adds plays in on its own. The rows it was already drawing slide
// only as the panel's height does, off its foot (capacityFold.ts): until 2026-11-23 a re-read's rows moved from wherever
// they had been drawn, which in the board's corner, laid out before its lane had a height, flew them in from the column's
// top-left.
const column = ref<HTMLElement>();
const drawnRows = (): string =>
    [accountsLoaded.value, ...lines.value.map((line) => `${line.row.id}:${line.row.lanes.length}`), ...(blockedInline.value ? capacity.value.blocked.map((entry) => entry.fix) : [])].join(`,`);
// Before the reveal, so a row that has just arrived is measured where it stands, not where it starts from.
const panel = ref<HTMLElement>();
const folding = useCapacityFold({ panel, column, rows: drawnRows });
useRowReveal(column, { key: drawnRows, arrivals: true, opening: !still });

const foldPress = ui.iconButton({ size: `xs` }, `absolute right-1.75 bottom-1.5`);

// The usage column's outline while the accounts are read: the lanes each of two providers' accounts usually carries
// (a week and its session; one monthly pool).
const OUTLINE_LANES = [[`week`, `session`], [`month`]] as const;
</script>

<template>
    <!-- No surface of its own: whitespace marks it as a region, not a panel with a border or fill. -->
    <!-- Placed and sized by ChatSideRail, which owns the strip this shares with the chat's checklist. -->
    <section ref="panel" class="relative flex min-h-0 flex-col" :aria-label="t(`chat.chatCapacityRail.planHeadroom`)">
        <Transition :css="false" @before-leave="folding.beforeLeave" @leave="folding.leave" @enter="folding.enter">
            <!-- One press target, the whole row: a figure alone is too small to aim at, and every one opens the same column. The
                 press lies over the figures, and says them in words. -->
            <div v-if="folded" class="relative shrink-0" data-capacity-glance>
                <div class="flex items-center gap-3 px-3 py-2" aria-hidden="true">
                    <span v-if="!accountsLoaded" class="skeleton block h-2.5 w-20" />
                    <span class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                        <span v-for="item in glance" :key="item.provider" class="flex items-center gap-1">
                            <ProviderLogo :provider="item.provider" class="shrink-0 text-2xs" :class="item.spent ? `text-subtle` : `text-muted`" />
                            <span class="text-2xs font-medium tabular-nums" :class="usageTone(item.percent)" :style="meterTint(item.percent)">{{
                                remainingFigure(item.percent, item.stale)
                            }}</span>
                        </span>
                    </span>
                    <Icon name="chevron-up" class="shrink-0 text-[0.6rem] text-subtle" />
                </div>
                <button
                    v-tooltip.left="t(`chat.chatCapacityRail.showAll`)"
                    type="button"
                    class="absolute inset-0 rounded-[inherit] transition-colors hover:bg-content/4 motion-reduce:transition-none"
                    :aria-label="glanceLabel"
                    aria-expanded="false"
                    @click="open"
                />
            </div>
            <!-- The width the rows go by is measured here rather than on their column, which a row fading out has already left (capacityFold.ts). -->
            <div v-else class="@container flex min-h-0 flex-1 flex-col">
                <!-- Drawn as the shape that's coming while the accounts are read, not stated in words: two providers, each its
                     name beside the lanes of one account (a label, a bar, the figure and its reset), in the column's own grid. -->
                <Await :of="reading" imprint="chat.capacity" :label="t(`sandbox.words.readingConnections`)">
                    <template #fallback>
                        <div class="min-h-0 flex-1 px-3 py-2.5" role="status" aria-busy="true" :aria-label="t(`sandbox.words.readingConnections`)">
                            <div class="gap-y-1" :class="GRID" aria-hidden="true">
                                <div v-for="(lanes, index) in OUTLINE_LANES" :key="index" class="col-span-full grid grid-cols-subgrid items-center py-0.5">
                                    <span class="flex h-4 items-center gap-1.5 self-start" :style="{ gridRow: `1 / span ${lanes.length}` }">
                                        <span class="skeleton block size-3 shrink-0" />
                                        <span class="skeleton hidden h-2.5 w-16 @2xs:block" />
                                    </span>
                                    <template v-for="lane in lanes" :key="lane">
                                        <span class="flex h-4 items-center"><span class="skeleton block h-2 w-4" /></span>
                                        <span class="skeleton block h-1 rounded-full" />
                                        <span class="flex h-4 items-center justify-end"><span class="skeleton block h-2.5 w-6" /></span>
                                        <span class="flex h-4 items-center justify-end"><span class="skeleton block h-2 w-8" /></span>
                                    </template>
                                </div>
                            </div>
                        </div>
                    </template>
                    <!-- `fold`: a strip at the right end for the chevron that folds it again, so it covers no reset. -->
                    <div ref="column" class="min-h-0 flex-1 overflow-y-auto py-2.5 pl-3" :class="fold ? `pr-8` : `pr-3`">
                        <!-- Only when there is no line at all to say it: a spent provider's own line says it, and when it is back. -->
                        <p v-if="lines.length === 0 && !blockedInline" class="text-2xs text-muted">{{ t(`chat.chatCapacityRail.nothingRoomRightNow`) }}</p>

                        <div class="gap-y-1" :class="GRID">
                            <!-- One lane per allowance (the 5-hour session and the week run out separately; one tightest-of-two bar couldn't say which). -->
                            <ChatCapacityRow
                                v-for="line in lines"
                                :key="line.row.id"
                                :row="line.row"
                                :provider="line.provider"
                                :provider-label="line.label"
                                :lead="line.lead"
                                :out="line.out"
                                :spoken="line.spoken"
                                :press="pressOn(line)"
                                :held-until="line.heldUntil"
                                data-reveal
                                @pick="pickLine(line)"
                            >
                                <template v-if="line.badge !== undefined" #badge>
                                    <span v-tooltip.left="line.badge.tip" class="flex shrink-0 items-center gap-0.5 text-3xs text-subtle tabular-nums" data-more-room>
                                        <Icon name="users" class="text-[0.6rem]" />{{ line.badge.text }}
                                    </span>
                                </template>
                            </ChatCapacityRow>

                            <!-- Counted, not listed, one line per condition. Which accounts, the provider's own words and the fix ride the
                                 hover: this rail says what can't run, the Agent tab is where it's fixed. -->
                            <div
                                v-for="entry in blockedInline ? capacity.blocked : []"
                                :key="`fix:${entry.fix}`"
                                class="col-span-full flex items-center gap-1.5"
                                data-reveal
                            >
                                <div v-tooltip.left="blockedTip(entry)" class="flex min-w-0 flex-1 items-center gap-1.5" aria-hidden="true">
                                    <Icon name="exclamation-triangle" class="shrink-0 text-2xs text-warning" />
                                    <span class="min-w-0 flex-1 truncate text-2xs text-subtle">{{
                                        t(`chat.chatCapacityRail.cantServe`, { count: entry.count })
                                    }}</span>
                                    <span class="shrink-0 text-2xs text-warning">{{ entry.reason }}</span>
                                </div>
                                <span class="sr-only"
                                    >{{ t(`chat.chatCapacityRail.cantServe`, { count: entry.count }) }} · {{ entry.reason }} ·
                                    {{ blockedDetail(entry) }}</span
                                >
                            </div>
                        </div>
                    </div>
                </Await>
                <!-- Where the folded row's own chevron stood, so a second press in the same place folds it again. -->
                <button
                    v-if="fold"
                    v-tooltip.left="t(`chat.chatCapacityRail.showLess`)"
                    type="button"
                    :class="foldPress"
                    :aria-label="t(`chat.chatCapacityRail.showLess`)"
                    aria-expanded="true"
                    @click="opened = false"
                >
                    <Icon name="chevron-down" class="text-[0.6rem]" />
                </button>
            </div>
        </Transition>
    </section>
</template>
