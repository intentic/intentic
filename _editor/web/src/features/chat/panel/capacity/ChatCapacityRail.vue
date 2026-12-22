<script setup lang="ts">
import { useLoaded } from "@intentic/extension-api";
import { Await, type Tip, type TipRow } from "@intentic/ui";
import { useRowReveal } from "@intentic/ui/motion";
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import type { CapacityMark } from "./capacityMark";
import { useCapacityFold } from "./capacityFold";
import ChatCapacityControls from "./ChatCapacityControls.vue";
import ChatCapacityLane from "./ChatCapacityLane.vue";
import {
    type CapacityBlocked,
    type CapacityLane,
    type CapacityMine,
    type CapacityProvider,
    type CapacityRow,
    type CapacityUnread,
    chatCapacity,
} from "./chatCapacity";
import { accountsLoaded } from "../../../../models/providers/providerAccounts";
import { formatAge, formatRemaining, formatReset, meterTint, remainingFigure, usageTone } from "../../../../models/providers/usage/usageStatus";
import { verdictNow } from "../../../../models/providers/capacity/verdictClock";
import { heldAccounts, refreshConnections } from "../../../../models/conversations/accounts/useChat-accounts";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import { useT } from "@intentic/ui/i18n";
import { useRailMark } from "./railCarries";

// Headroom rail in chat pop-out: displays runnable provider capacity without full Usage tab reconciliation.

// Refreshes on mount: pools are account-wide, shared across apps, so a stale window shows stale numbers.
const t = useT();

// The chat this rail stands beside (ChatSideRail, or the board's corner beside it, Agents.vue): its account's row is
// marked as the reader's own.
// `fold`: what it stands under needs the height (the board's Finished lane scrolling past its window, cornerFit.ts), so
// it is drawn as one row until pressed.
const { mine, fold = false } = defineProps<{ mine?: CapacityMine | undefined; fold?: boolean }>();

onMounted(() => void refreshConnections());

// Held accounts ride in so the age below counts only what a press could actually move; the line under it says the rest.
// At the verdict clock, not a bare Date.now(): read once, that left a pool that reset drawn spent until some reading
// moved the rail (verdictClock.ts).
const capacity = computed(() => chatCapacity(heldAccounts.value, verdictNow(), mine));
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
// whole column in the same place, and it folds again by its own chevron or the next time the cards above need the room.
// Nothing moves to another column: Usage left stays where the reader learned it is (2026-11-23).
const opened = ref(false);
watch(
    () => fold,
    () => {
        opened.value = false;
    },
);
const folded = computed(() => fold && !opened.value);
const panel = ref<HTMLElement>();
const folding = useCapacityFold(panel, () => !fold);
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
        const row = entry.rows.find((candidate) => candidate.lanes.length > 0);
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
// at a row's right end took width from the names and, since 2026-12-22, from the controls on the first of them. The
// heading says it when no row below does: on Auto, or the one unlabeled row a lone account or a pool draws.
const headingMine = (entry: CapacityProvider): boolean => entry.mine && !entry.rows.some((row) => row.mine && row.label !== undefined);

// THE READINGS REPLACE THEIR SKELETON ROW BY ROW, as the chat's checklist above it opens (ChatRailChecklist.vue,
// reveal.ts): each provider's heading, then its accounts, down the column, so it resolves in the order it is read
// instead of popping in whole, and a row a later re-read adds plays in on its own. Nothing slides: until 2026-11-23 a
// re-read's rows moved from where they had been drawn (a FLIP), which in the board's corner, laid out before its lane
// had a height, flew them in from the column's top-left.
const column = ref<HTMLElement>();
useRowReveal(column, {
    key: () =>
        [
            accountsLoaded.value,
            ...measuredProviders.value.flatMap((entry) => [entry.provider, ...entry.rows.map((row) => row.id)]),
            ...unmeasuredProviders.value.map((entry) => entry.provider),
            ...capacity.value.out.map((entry) => entry.provider),
            ...capacity.value.blocked.map((entry) => entry.fix),
        ].join(`,`),
    arrivals: true,
});

// Full row as one sentence (hover + screen reader): every lane in drawn order, reset in parentheses per lane.
// Provider name omitted — already said by the heading above.
// A nested lane says which allowance holds it, and that its room waits on that one when the holder is spent.
const laneDetail = (lane: CapacityLane, row: CapacityRow): string =>
    `${lane.label} ${formatRemaining(lane.percent, row.stale)}${
        lane.pace?.runsOutAt === undefined ? `` : `, ${t(`common.usageRing.runsOut`, { when: formatReset(lane.pace.runsOutAt) })}`
    }${
        lane.resetsAt === undefined ? `` : ` (${t(`chat.chatCapacityRail.resets`, { when: formatReset(lane.resetsAt) })})`
    }${
        lane.within === undefined
            ? ``
            : `, ${lane.capped ? t(`chat.chatCapacityRail.unusableUntil`, { name: lane.within }) : t(`chat.chatCapacityRail.within`, { name: lane.within })}`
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

// Readings a re-read could not reach: the provider holding reads off, or refusing them ("Verify your account to
// continue"). Worth knowing, since the age above leaves them out and their bars are older than it says, but not worth
// the column's height: this rail is not where accounts are fixed. So the drawn form is a count on the column's mark
// beside the age, and every sentence rides the hover and the screen reader.
const staleNote = computed((): { readonly count: number; readonly detail: string } | undefined => {
    const { held } = capacity.value;
    const lines = [
        ...(held === undefined
            ? []
            : [
                  t(`chat.chatCapacityRail.cantReReadYet`, {
                      who: held.labels.length === held.count ? held.labels.join(`, `) : plural(held.count),
                      when: formatReset(held.resumesAt),
                  }),
              ]),
        ...capacity.value.unread.map((entry: CapacityUnread) =>
            [
                t(`chat.chatCapacityRail.cantReRead`, {
                    who: entry.count <= 2 && entry.labels.length === entry.count ? entry.labels.join(`, `) : plural(entry.count),
                }),
                entry.reason.replace(/\.$/, ``),
                ...(entry.lastReadAt === undefined ? [] : [t(`chat.chatCapacityRail.lastReadAge`, { age: formatAge(entry.lastReadAt) })]),
            ].join(` · `),
        ),
    ];
    const count = (held?.count ?? 0) + capacity.value.unread.reduce((sum, entry) => sum + entry.count, 0);
    return lines.length === 0 ? undefined : { count, detail: lines.join(`. `) };
});

const plural = (count: number): string => t(`chat.chatCapacityRail.accountCount`, { count }, count);

// The account badge's hover: accounts with room the column draws no row for, or, on a provider with nothing to measure,
// every one its one line stands for.
const moreTip = (count: number): Tip => ({ title: t(`chat.chatCapacityRail.moreAccounts`, { count }, count), note: t(`chat.chatCapacityRail.withRoom`) });
const roomTip = (count: number): Tip => ({ title: plural(count), note: t(`chat.chatCapacityRail.withRoom`) });

// Who a row of the hover card means: the names while there are few enough to read, else how many.
const whoOf = (labels: readonly string[], count: number): string | number => (labels.length === count && count <= 2 ? labels.join(`, `) : count);

// The card's rows on them: how many readings are stuck and why, and how old they are; the sentence stays the screen reader's.
const staleRows = computed((): readonly TipRow[] => {
    const { held } = capacity.value;
    const unread = capacity.value.unread;
    const refused = unread.reduce((sum, entry) => sum + entry.count, 0);
    const lastReads = unread.flatMap((entry) => (entry.lastReadAt === undefined ? [] : [entry.lastReadAt]));
    return [
        ...(held === undefined
            ? []
            : [
                  { label: t(`chat.chatCapacityRail.rateLimited`), value: whoOf(held.labels, held.count) },
                  { label: t(`chat.chatCapacityRail.retry`), value: formatReset(held.resumesAt) },
              ]),
        ...(refused === 0
            ? []
            : [
                  {
                      label: t(`chat.chatCapacityRail.refused`),
                      value: whoOf(
                          unread.flatMap((entry) => entry.labels),
                          refused,
                      ),
                  },
                  { label: t(`chat.chatCapacityRail.lastRead`), value: lastReads.length === 0 ? `` : formatAge(Math.min(...lastReads)) },
              ]),
    ];
});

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
// WHAT HAS NO BAR RIDES ONE MARK BESIDE THE AGE: providers with nothing to measure, providers spent outright and
// credentials that can't serve each took a line of the column under the bars, a line per fact the reader rarely acts on
// here. Since 2026-11-25 they are one icon with every line on its hover card (and its sentences the screen reader's), so
// the column is only bars. With no bars at all the providers ARE the column, so they stay drawn, one line each;
// credentials that can't serve still ride the mark, since this rail is not where they are fixed. The readings a re-read
// could not reach had a second icon beside it until 2026-12-22: on one provider's row, two of the same "!" read as two
// faults of that provider.
const asideInline = computed(() => measuredProviders.value.length === 0);
// What the mark's card lists: everything without a bar while bars are drawn, only what can't serve once the providers
// are the column themselves.
const markUnmeasured = computed(() => (asideInline.value ? [] : unmeasuredProviders.value));
const markOut = computed(() => (asideInline.value ? [] : capacity.value.out));
const hasAside = computed(() => markUnmeasured.value.length > 0 || markOut.value.length > 0 || capacity.value.blocked.length > 0);
// Nothing at all to draw but credentials that can't serve: then they are the column, not a mark.
const blockedInline = computed(() => asideInline.value && unmeasuredProviders.value.length === 0 && capacity.value.out.length === 0);
const thisChat = (label: string, isMine: boolean): string => (isMine ? `${label} · ${t(`chat.chatCapacityRail.thisChat`)}` : label);
const asideTip = computed((): Tip => {
    const { blocked } = capacity.value;
    const out = markOut.value;
    const fixes = [...new Set(blocked.flatMap((entry) => fixWhere(entry) ?? []))];
    return {
        title: out.length > 0 || blocked.length > 0 ? t(`chat.chatCapacityRail.unavailable`) : t(`chat.chatCapacityRail.otherProviders`),
        tone: out.length > 0 || blocked.length > 0 ? `warning` : undefined,
        rows: [
            ...markUnmeasured.value.map((entry) => ({
                label: thisChat(entry.label, entry.mine),
                value: [entry.rows[0]?.note, entry.ready > 1 ? plural(entry.ready) : undefined].filter((part) => part !== undefined).join(` · `),
            })),
            ...out.map((entry) => ({ label: thisChat(entry.label, entry.mine), value: outNote(entry), tone: `warning` as const })),
            ...blocked.map((entry) => ({
                label: t(`chat.chatCapacityRail.cantServe`, { count: entry.count }),
                value: entry.reason,
                tone: `warning` as const,
            })),
        ],
        note: fixes.length === 0 ? undefined : fixes.join(` · `),
    };
});
// The card as one sentence for the screen reader, with which accounts can't serve, which the card only counts.
const asideSpoken = computed(() =>
    [
        asideTip.value.title,
        ...(asideTip.value.rows ?? []).map((row) => `${row.label} · ${row.value}`),
        ...capacity.value.blocked.map((entry) => entry.labels.join(` · `)),
        asideTip.value.note,
    ]
        .filter((part) => part !== undefined && part !== ``)
        .join(`. `),
);
const mark = computed((): CapacityMark | undefined => {
    const stale = staleNote.value;
    const aside = hasAside.value && !blockedInline.value;
    if (!aside) {
        return stale === undefined
            ? undefined
            : {
                  tip: { title: t(`chat.chatCapacityRail.notReRead`), tone: `warning`, rows: staleRows.value },
                  spoken: stale.detail,
                  warns: true,
                  count: stale.count,
              };
    }
    if (stale === undefined) {
        // Warning while anything on the card can't run (spent included: waiting fixes it, so not danger), quiet when it
        // only lists providers that publish no limits.
        return { tip: asideTip.value, spoken: asideSpoken.value, warns: asideTip.value.tone === `warning`, count: 0 };
    }
    return {
        tip: {
            ...asideTip.value,
            tone: `warning`,
            rows: [...(asideTip.value.rows ?? []), { label: t(`chat.chatCapacityRail.notReRead`), value: stale.count, tone: `warning` }, ...staleRows.value],
        },
        spoken: `${asideSpoken.value}. ${stale.detail}`,
        warns: true,
        count: stale.count,
    };
});

// THE COLUMN HAS NO HEADING: its bars say what it is, and its controls ride the first row it draws, whoever's that is.
const lead = computed(
    () => measuredProviders.value[0] ?? unmeasuredProviders.value[0] ?? capacity.value.out[0] ?? capacity.value.blocked[0],
);
const controls = computed(() => ({
    mark: mark.value,
    measuredAt: capacity.value.measuredAt,
    ageless: asideInline.value && lead.value !== undefined,
    foldable: fold,
    onFold: () => {
        opened.value = false;
    },
}));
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
                    <Icon v-if="staleNote !== undefined" name="exclamation-circle" class="shrink-0 text-[0.6rem] text-warning" />
                    <Icon name="chevron-up" class="shrink-0 text-[0.6rem] text-subtle" />
                </div>
                <button
                    v-tooltip.left="t(`chat.chatCapacityRail.showAll`)"
                    type="button"
                    class="absolute inset-0 rounded-[inherit] transition-colors hover:bg-content/4 motion-reduce:transition-none"
                    :aria-label="glanceLabel"
                    aria-expanded="false"
                    @click="opened = true"
                />
            </div>
            <div v-else class="flex min-h-0 flex-1 flex-col">
                <!-- Drawn as the shape that's coming while the accounts are read, not stated in words: two providers, each its
                     name over the lanes of one account (a label, a bar, the figure and its reset), in the column's own grid. -->
                <Await :of="reading" imprint="chat.capacity" :label="t(`sandbox.words.readingConnections`)">
                    <template #fallback>
                        <div
                            class="flex min-h-0 flex-1 flex-col gap-4 p-3"
                            role="status"
                            aria-busy="true"
                            :aria-label="t(`sandbox.words.readingConnections`)"
                        >
                            <div v-for="(lanes, index) in OUTLINE_LANES" :key="index" class="flex flex-col gap-2.5">
                                <div class="flex items-center gap-1.5 text-2xs">
                                    <span class="skeleton block size-3 shrink-0" />
                                    <span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-20" /></span>
                                    <ChatCapacityControls v-if="index === 0" v-bind="controls" />
                                </div>
                                <div class="grid grid-cols-[auto_minmax(2.5rem,1fr)_minmax(0,auto)] items-center gap-x-2 gap-y-1" aria-hidden="true">
                                    <template v-for="lane in lanes" :key="lane">
                                        <span class="flex h-[1lh] items-center text-3xs"><span class="skeleton block h-2 w-5" /></span>
                                        <span class="skeleton block h-1 rounded-full" />
                                        <span class="flex h-[1lh] items-center justify-end text-2xs"><span class="skeleton block h-2.5 w-16" /></span>
                                    </template>
                                </div>
                            </div>
                        </div>
                    </template>
                    <!-- Gap widens with nesting depth (lane < account < provider); it must grow with lane count or multi-bar accounts read as one long ladder. -->
                    <div ref="column" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
                        <!-- Only when there is no line at all to say it: a spent provider's own line says it, and when it is back. -->
                        <div v-if="lead === undefined" class="flex items-center gap-1.5">
                            <p class="min-w-0 text-2xs text-muted">{{ t(`chat.chatCapacityRail.nothingRoomRightNow`) }}</p>
                            <ChatCapacityControls v-bind="controls" />
                        </div>

                        <!-- One block per provider: the provider is the reader's actual choice here (accounts within it balance automatically). -->
                        <div class="flex flex-col gap-4">
                            <div v-for="entry in measuredProviders" :key="entry.provider" class="flex flex-col gap-2.5">
                                <div class="flex items-center gap-1.5" data-reveal>
                                    <ProviderLogo :provider="entry.provider" class="shrink-0 text-2xs text-muted" />
                                    <span class="min-w-0 truncate text-2xs font-medium text-content">{{ entry.label }}</span>
                                    <span
                                        v-if="entry.hidden > 0"
                                        v-tooltip.left="moreTip(entry.hidden)"
                                        class="flex shrink-0 items-center gap-0.5 text-3xs text-subtle tabular-nums"
                                        aria-hidden="true"
                                        data-more-room
                                    >
                                        <Icon name="users" class="text-[0.6rem]" />+{{ entry.hidden }}
                                    </span>
                                    <span v-if="entry.hidden > 0" class="sr-only">{{ t(`chat.chatCapacityRail.moreRoom`, { hidden: entry.hidden }) }}</span>
                                    <span v-if="headingMine(entry)" class="sr-only">{{ t(`chat.chatCapacityRail.thisChat`) }}</span>
                                    <!-- How many accounts have room is the screen reader's: drawn, "24/32" beside every name was a column of
                                     fractions the bars already answer (a spent account has no bar). -->
                                    <span v-if="entry.total > 1" class="sr-only">{{ countDetail(entry) }}</span>
                                    <ChatCapacityControls v-if="entry === lead" v-bind="controls" />
                                </div>

                                <!-- One lane per allowance (the 5-hour session and the week run out separately; one tightest-of-two bar couldn't say which). -->
                                <!-- Drawn row is decoration, the sentence below is the content (same split as UsageMeter): a bar means nothing to a screen reader. -->
                                <div class="flex flex-col gap-2.5">
                                    <div
                                        v-for="row in entry.rows"
                                        :key="row.id"
                                        class="-mx-1.5 -my-1 flex flex-col gap-1 rounded-lg px-2.5 py-1"
                                        :class="{ 'ui-row-select-on': row.mine }"
                                        :data-mine="row.mine || undefined"
                                        data-reveal
                                    >
                                        <!-- The bar keeps a floor and the figure column gives first: a long reset ("za 4 godz. 59 min") once took every
                                         pixel but the bars' own, leaving slivers no one could read. -->
                                        <div
                                            class="grid grid-cols-[auto_minmax(2.5rem,1fr)_minmax(0,auto)] items-center gap-x-2 gap-y-1"
                                            aria-hidden="true"
                                        >
                                            <span
                                                v-if="row.label !== undefined"
                                                data-select-title
                                                class="col-span-3 min-w-0 truncate text-2xs text-muted"
                                                >{{ row.label }}</span
                                            >

                                            <ChatCapacityLane v-for="lane in row.lanes" :key="lane.id" :lane="lane" :row="row" />

                                            <span v-if="row.lanes.length === 0" class="col-span-3 text-2xs text-subtle">
                                                {{ row.note }}
                                            </span>
                                        </div>
                                        <span class="sr-only">{{ rowDetail(row, entry) }}</span>
                                    </div>
                                </div>

                            </div>
                        </div>

                        <!-- One line each, grouped: providers with nothing to measure, then what cannot run. -->
                        <!-- Drawn only while no bars stand above them; otherwise they ride the column's mark (asideTip). -->
                        <div v-if="asideInline" class="flex flex-col gap-1.5">
                            <!-- One line stands for every account of a provider with nothing to measure, so its count is how many it
                             has with room, as a quiet badge on that line: until 2026-11-25 a second line said "+N more with room"
                             under it, N leaving out the rows a capped list would have drawn and this line never does. -->
                            <div v-for="entry in unmeasuredProviders" :key="entry.provider" data-reveal>
                                <div class="flex items-center gap-1.5">
                                    <ProviderLogo :provider="entry.provider" class="shrink-0 text-2xs text-muted" aria-hidden="true" />
                                    <span class="min-w-0 truncate text-2xs font-medium text-content" aria-hidden="true">{{ entry.label }}</span>
                                    <span
                                        v-if="entry.ready > 1"
                                        v-tooltip.left="roomTip(entry.ready)"
                                        class="flex shrink-0 items-center gap-0.5 text-3xs text-subtle tabular-nums"
                                        aria-hidden="true"
                                        data-more-room
                                    >
                                        <Icon name="users" class="text-[0.6rem]" />{{ entry.ready }}
                                    </span>
                                    <span class="flex-1" />
                                    <span class="shrink-0 text-2xs text-subtle" aria-hidden="true">{{ entry.rows[0]?.note }}</span>
                                    <ChatCapacityControls v-if="entry === lead" v-bind="controls" />
                                </div>
                                <span class="sr-only">{{ entry.rows[0] ? rowDetail(entry.rows[0], entry) : entry.label }}</span>
                                <span v-if="entry.ready > 1" class="sr-only">{{ plural(entry.ready) }} {{ t(`chat.chatCapacityRail.withRoom`) }}</span>
                            </div>

                            <!-- WHAT CANNOT RUN IS SAID BY TONE, NOT A HEADING: the name dimmed, what holds it in the danger ink (spent) or the
                             warning ink (a fix someone must make), on the same one line as the rows above. Until 2026-11-23 a rule and an
                             "Unavailable" heading took two rows of the column for it; the word is still the screen reader's. -->
                            <span v-if="capacity.out.length > 0 || blockedInline" class="sr-only">{{
                                t(`chat.chatCapacityRail.unavailable`)
                            }}</span>
                            <!-- Warning, not danger, as the mark is: waiting fixes it. -->
                            <div v-for="entry in capacity.out" :key="`out:${entry.provider}`" class="flex items-center gap-1.5" data-reveal>
                                <ProviderLogo :provider="entry.provider" class="shrink-0 text-2xs text-subtle" />
                                <span v-tooltip.left.overflow="entry.label" class="min-w-0 flex-1 truncate text-2xs" :class="entry.mine ? `text-muted` : `text-subtle`">{{
                                    entry.label
                                }}</span>
                                <span v-if="entry.mine" class="sr-only">{{ t(`chat.chatCapacityRail.thisChat`) }}</span>
                                <span class="shrink-0 text-2xs text-warning">{{ outNote(entry) }}</span>
                                <ChatCapacityControls v-if="entry === lead" v-bind="controls" />
                            </div>
                            <!-- Counted, not listed, one line per condition. Which accounts, the provider's own words and the fix ride the
                             hover: this rail says what can't run, the Agent tab is where it's fixed. -->
                            <div
                                v-for="entry in blockedInline ? capacity.blocked : []"
                                :key="`fix:${entry.fix}`"
                                class="flex items-center gap-1.5"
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
                                <ChatCapacityControls v-if="entry === lead" v-bind="controls" />
                            </div>
                        </div>
                    </div>
                </Await>
            </div>
        </Transition>
    </section>
</template>
