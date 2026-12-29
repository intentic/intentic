<script setup lang="ts">
import type { AutomationSummary, AutomationTemplate } from "@intentic/sandbox-contract/schemas/automations";
import {
    Await,
    ConfirmDialog,
    Icon,
    leftOpen,
    Notice,
    noticeOf,
    PageAction,
    RowGroup,
    SearchBar,
    Section,
    SegmentedControl,
    SkeletonRows,
    SplitView,
    ui,
    useDevice,
    useRemembered,
} from "@intentic/extension-ui";
import { computed, nextTick, ref, watch } from "vue";
import BlockRow from "./blocked/BlockRow.vue";
import { blockMatches } from "./blocked/blockWords";
import { useBlocks } from "./blocked/useBlocks";
import AutomationCalendar from "./calendar/AutomationCalendar.vue";
import AutomationDraft from "./draft/AutomationDraft.vue";
import { NEW_AUTOMATION } from "./draft/keptDraft";
import { switchedOffBadge } from "./attention";
import AutomationRail, { type RailShelf } from "./shelves/AutomationRail.vue";
import BadgeChip from "./shelves/BadgeChip.vue";
import AutomationRow from "./AutomationRow.vue";
import { host } from "./host";
import { availableTemplates, glyph, shareCatalog, withAvailability } from "./catalog";
import { shareRoleList } from "./role/useRoleReach";
import { shareServices } from "./service/useServices";
import { openVisitorChatInstall, shareReaderZone, shareSandboxZone, shareTargetNames, useAutomations } from "./useAutomations";
import { gistOf, isFailing, switchedOffForFailing } from "./shelves/grouping";
import { useShelves } from "./shelves/useShelves";
import StandingRow from "./standing/StandingRow.vue";
import { type Standing, standingMatches } from "./standing/standing";
import { useStanding } from "./standing/useStanding";
import { t } from "./i18n.js";

// Automations: trigger, then optional guard, then the prompt the agent wakes with; the daemon fires them and records
// history. Beside them, on a shelf of their own, what conversations armed on themselves: their condition watches and
// their loops (standing/), the same one kind of thing said in the same grammar (when · what runs | how long), though
// each lives on its conversation rather than in the automations file. The page lists what's standing, filed on shelves by what the jobs are for (grouping.ts), and what else could
// be (the offers below). A rail names the shelves once there are two, so fifty automations are a handful of places to
// go rather than one long scroll. Creating and editing happen inline, never in a dialog.
//
// Two lenses on the automations. The Calendar opens by default: what wakes when this week, what piles onto the same
// night, what ran and failed. The List shows every trigger kind with its state and controls. Only clock-driven
// automations have a place on the calendar.
//
// Over either lens, what the sandbox switched off itself for failing: the tile's number, answered at the top of the page
// it opens. No week shows a job that is not coming, and in the list it was the last, dimmest row of its shelf.

const { automations, loaded, setEnabled, remove, run } = useAutomations();
const { standing, stop: stopStanding, ending, open: openStanding } = useStanding();
const { blocks, mayChange: mayChangeBlocks, keep: keepBlock, lift: liftBlock } = useBlocks();
// A list that never answered says so in its own place; up here, only one whose last answer still stands.
const listError = computed(() => (loaded.value.state === `ready` ? loaded.value.refreshError : undefined));
const { sources, templates, error: catalogError } = shareCatalog();
// What each row reads besides, read once here for all of them (sharedRead.ts).
shareServices();
shareRoleList();
shareSandboxZone();
shareReaderZone();
const wakes = (kind: string): boolean => automations.value.some((automation) => automation.target?.kind === kind);
shareTargetNames(
    computed(() => wakes(`conversation`)),
    computed(() => wakes(`assistant`)),
);
// Resolved once here and handed down, so the row, draft and shelves all read the one answer.
const listenerSources = computed(() => withAvailability(sources.value, host().workspace.capabilities()));
const offered = computed(() => availableTemplates(templates.value, host().workspace.capabilities()));

// Below this count, scanning by eye is instant and the filter bar is just chrome.
const FILTER_FROM = 6;

type View = `all` | `on` | `off` | `failing`;

const createOpen = ref(leftOpen(NEW_AUTOMATION));
// List-action errors (toggle/delete/run): the dialog carries its own submit error.
const actionError = ref<string | undefined>(undefined);
// Rows with their detail unfolded.
const openRows = useRemembered<string[]>(`automations.open`, [], `place`);
const expanded = computed(() => new Set(openRows.value));
const expand = (id: string): void => {
    if (!expanded.value.has(id)) {
        openRows.value = [...openRows.value, id];
    }
};
// A Visitor chat's embed code opens in the visitor-chat extension's own panel; without that extension on, the row says so.
const openInstall = (id: string): void => {
    actionError.value = undefined;
    openVisitorChatInstall(id).catch(() => {
        actionError.value = t(`automationsView.visitorChatOff`);
    });
};
// Awaiting a confirmed delete: its whole run history goes too, and nothing restores it.
const confirmRemoveId = ref<string | undefined>(undefined);
const search = useRemembered(`automations.query`, ``, `filter`);
const view = useRemembered<View>(`automations.state`, `all`, `filter`, [`all`, `on`, `off`, `failing`]);
const filtering = computed(() => search.value.trim() !== `` || view.value !== `all`);

// Which lens, remembered per browser: somebody who plans by the week opens on the week. A phone starts on the list, since a
// week's seven columns are not read at its width.
type Lens = `list` | `calendar`;
const LENS_KEY = `intentic.automations.lens`;
const readLens = (): Lens => {
    const first: Lens = useDevice().mobile.value ? `list` : `calendar`;
    try {
        const saved = localStorage.getItem(LENS_KEY);
        return saved === `list` || saved === `calendar` ? saved : first;
    } catch {
        // allow(silent-catch): storage refused (a locked-down browser) is the first lens, every time.
        return first;
    }
};
const lens = ref<Lens>(readLens());
watch(lens, (next) => {
    // A row the calendar opened belongs to the calendar; the list opens its own rows.
    openedId.value = undefined;
    try {
        localStorage.setItem(LENS_KEY, next);
    } catch {
        // allow(silent-catch): not remembering the lens costs one click next time, nothing more.
    }
});
const lensOptions = computed(() => [
    { label: t(`automationsView.list`), value: `list` as const, icon: `bars` as const },
    { label: t(`automationsView.calendar`), value: `calendar` as const, icon: `calendar` as const },
]);
// A moment clicked on the calendar, which the draft opens on as a one-time wake.
const createAt = ref<number | undefined>(undefined);
// The automation the calendar opened, drawn above it as its own row, open: every value of it is changed where it is shown,
// exactly as in the list. The list opens its rows in place instead.
const openedId = useRemembered<string | undefined>(`automations.calendar.open`, undefined, `place`);
// One switched off for failing already stands over the calendar, and opens there.
const openedAutomation = computed(() => automations.value.find((automation) => automation.id === openedId.value && !switchedOffForFailing(automation)));
// The card a press further down opened, brought into view: a slot of the calendar can be a screen below it, and a
// suggestion under the list is always several, where the press seemed to do nothing. That one is shown from its top:
// the draft is taller than a phone, and `nearest` would stop at its end.
const topCard = ref<HTMLElement>();
const stoppedCard = ref<HTMLElement>();
const revealTop = (block: ScrollLogicalPosition = `nearest`): void =>
    void nextTick(() => (topCard.value ?? stoppedCard.value)?.scrollIntoView({ block, behavior: `smooth` }));

const topError = computed(() => actionError.value ?? listError.value ?? catalogError.value);

// The shelves, and the one the page stands on: `?shelf=` in the URL, so a shelf is linkable and Back works. The rail
// earns its column only once there are two shelves to choose between; with one, the page is that shelf. What
// conversations armed on themselves is a shelf of its own, after every automation's, there while anything is armed.
const { shelves, shelfLabelOf } = useShelves(automations);
const CONVERSATIONS_SHELF = `@conversations`;
const standingShelf = computed<RailShelf | undefined>(() =>
    standing.value.length === 0
        ? undefined
        : { key: CONVERSATIONS_SHELF, label: t(`standing.shelf`), kind: `conversation` },
);
// Whom no agent is started on by itself (blocked/), last, there while anybody is: none of it is work that runs, so it is in
// no other shelf.
const BLOCKED_SHELF = `@blocked`;
const blockedShelf = computed<RailShelf | undefined>(() =>
    blocks.value.length === 0 ? undefined : { key: BLOCKED_SHELF, label: t(`blocked.shelf`), kind: `blocked` },
);
const ownShelves = computed<RailShelf[]>(() => [standingShelf.value, blockedShelf.value].filter((shelf) => shelf !== undefined));
const railed = computed(() => shelves.value.length + ownShelves.value.length > 1 || blockedShelf.value !== undefined);
const shelfParam = computed<string>({
    get: () => host().route.query()[`shelf`] ?? ``,
    set: (value) => host().route.setQuery({ shelf: value === `` ? undefined : value }),
});
// A linked shelf that is gone (its last automation deleted or refiled, the last watch fired) falls back to everything.
const activeShelf = computed(() => (railed.value ? shelves.value.find((shelf) => shelf.key === shelfParam.value) : undefined));
const onStanding = computed(() => railed.value && standingShelf.value !== undefined && shelfParam.value === CONVERSATIONS_SHELF);
const onBlocked = computed(() => blockedShelf.value !== undefined && shelfParam.value === BLOCKED_SHELF);
const railShelf = computed<string>({
    get: () => (onBlocked.value ? BLOCKED_SHELF : onStanding.value ? CONVERSATIONS_SHELF : (activeShelf.value?.key ?? ``)),
    set: (value) => (shelfParam.value = value),
});
const railShelves = computed<RailShelf[]>(() => [
    ...shelves.value.map((shelf) => ({
        key: shelf.key,
        label: shelf.label,
        kind: shelf.kind,
        badge: switchedOffBadge(shelf.automations),
        failing: shelf.automations.some(isFailing),
    })),
    ...ownShelves.value,
]);
// What the page stands on, for the list and the calendar alike: one shelf's automations, or every one. The
// conversations' shelf holds none of them, and nothing of it has a place on the calendar.
const inShelf = computed(() => (onStanding.value ? [] : (activeShelf.value?.automations ?? automations.value)));
// What the tile counts, first on the page and in no other group of it. Over the filters, since none of them may hide it.
const stopped = computed(() => (onBlocked.value ? [] : inShelf.value.filter(switchedOffForFailing)));
const listed = computed(() => inShelf.value.filter((automation) => !switchedOffForFailing(automation)));
// The rest of it, on a shelf the page does not stand on: a phone's folded rail has no row to say so.
const stoppedElsewhere = computed(() => switchedOffBadge(automations.value.filter((automation) => !stopped.value.includes(automation))));
// What conversations armed on themselves, where the page shows them: on their own shelf and on everything's.
const standingInShelf = computed<readonly Standing[]>(() => (activeShelf.value === undefined ? standing.value : []));

const matchesSearch = (automation: AutomationSummary): boolean => {
    const needle = search.value.trim().toLowerCase();
    return (
        needle === `` ||
        [automation.id, automation.note ?? ``, automation.prompt].some((text) => text.toLowerCase().includes(needle))
    );
};
const searched = computed(() => listed.value.filter(matchesSearch));
// Armed is on: neither kind is switched off, and a failure of either is said in its conversation.
const searchedStanding = computed(() => standingInShelf.value.filter((each) => standingMatches(each, search.value)));
// The Errors tab appears only once something fails, so its presence is itself the alert; it stays while active so a
// fixed run can't strand the filter.
const viewOptions = computed<{ label: string; value: View }[]>(() => [
    { label: t(`automationsView.all`), value: `all` },
    { label: t(`automationsView.on`), value: `on` },
    { label: t(`automationsView.off`), value: `off` },
    ...(searched.value.some(isFailing) || view.value === `failing` ? [{ label: t(`automationsView.errors`), value: `failing` as const }] : []),
]);

// Fixed order (enabled, then name), so a row never moves under the cursor when a run lands; the Errors filter finds
// what needs attention instead.
const shown = computed(() =>
    searched.value
        .filter((automation) =>
            view.value === `all` ? true : view.value === `failing` ? isFailing(automation) : automation.enabled === (view.value === `on`),
        )
        .toSorted((a, b) => Number(b.enabled) - Number(a.enabled) || a.id.localeCompare(b.id)),
);

// Its own shelf has no on and off to filter by, so it hides the state filter and shows every one it holds.
const shownStanding = computed(() => (onStanding.value || view.value === `all` || view.value === `on` ? searchedStanding.value : []));

// Nothing left under the filter, said only where the filter is what left nothing: not of a shelf whose one automation stands
// over it, nor of words that found that one.
const nothingMatches = computed(
    () =>
        shown.value.length + shownStanding.value.length === 0 &&
        listed.value.length + standingInShelf.value.length > 0 &&
        !(search.value.trim() !== `` && stopped.value.some(matchesSearch)),
);

const shownBlocks = computed(() => blocks.value.filter((block) => blockMatches(block, search.value)));

// The rows as the page lays them out: one group per shelf, in the shelves' own order, each keeping the fixed row order
// above. A heading only where there is more than one shelf on the page; a picked shelf is named by the rail beside it.
const groups = computed(() => {
    const picked = activeShelf.value;
    return shelves.value
        .filter((shelf) => !onStanding.value && (picked === undefined || shelf.key === picked.key))
        .map((shelf) => {
            const ids = new Set(shelf.automations.map((automation) => automation.id));
            return { key: shelf.key, label: picked === undefined && railed.value ? shelf.label : undefined, rows: shown.value.filter((automation) => ids.has(automation.id)) };
        })
        .filter((group) => group.rows.length > 0);
});
// A chore recipe with no automation of that id yet. Matching on id, not trigger, so a user's own second review chore
// doesn't hide the stock one.
const availableChores = computed(() =>
    offered.value.filter((template) => template.offer === `create` && !automations.value.some((automation) => automation.id === template.id)),
);

// Templates marked `configure` (today just Visitor chat): picking one opens the draft prefilled, not a silent save,
// since an unconfigured Visitor chat would admit nobody.
const availableSuggestions = computed(() =>
    offered.value.filter((template) => template.offer === `configure` && !automations.value.some((automation) => automation.id === template.id)),
);
// Which recipe the draft opens on, when it was opened from a suggestion rather than from "New".
const createPrefill = ref<AutomationTemplate | undefined>(undefined);
const openFromSuggestion = (recipe: AutomationTemplate): void => {
    createPrefill.value = recipe;
    createOpen.value = true;
    revealTop(`start`);
};
const closeComposer = (): void => {
    createOpen.value = false;
    createPrefill.value = undefined;
    createAt.value = undefined;
};
const createAtSlot = (at: number): void => {
    openedId.value = undefined;
    createPrefill.value = undefined;
    createAt.value = at;
    createOpen.value = true;
    revealTop();
};
const openFromCalendar = (id: string): void => {
    closeComposer();
    openedId.value = id;
    if (stopped.value.some((automation) => automation.id === id)) {
        expand(id);
    }
    revealTop();
};
const openNew = (): void => {
    openedId.value = undefined;
    createOpen.value = true;
};
// The calendar speaks in ids; the list's own handlers take the row.
const byId = (id: string): AutomationSummary | undefined => automations.value.find((automation) => automation.id === id);
const runById = (id: string): void => {
    const automation = byId(id);
    if (automation !== undefined) {
        void runNow(automation);
    }
};
const toggleById = (id: string, enabled: boolean): void => {
    const automation = byId(id);
    if (automation !== undefined) {
        void toggle(automation, enabled);
    }
};

// A press on a row: a refusal is said over the page, in the daemon's words where it has any. Answers whether it went through.
const attempt = async (press: () => Promise<unknown>, refusal: string): Promise<boolean> => {
    actionError.value = undefined;
    try {
        await press();
        return true;
    } catch (err) {
        actionError.value = err instanceof Error ? err.message : refusal;
        return false;
    }
};

// Enablement is its own mutation: a switch changes one fact and never serializes the automation around it.
const toggle = (automation: AutomationSummary, enabled: boolean): Promise<boolean> =>
    attempt(() => setEnabled.mutateAsync({ id: automation.id, enabled }), t(`automationsView.couldntUpdate`));

// Switched back on, it leaves the top of the page for its own place. Read open over the calendar, it stays open there: a week
// has no row for it to be open in.
const switchBackOn = (automation: AutomationSummary): Promise<boolean> => {
    if (lens.value === `calendar` && expanded.value.has(automation.id)) {
        openedId.value = automation.id;
    }
    return toggle(automation, true);
};

// Only confirms the fire started; the daemon runs it detached, same as its own cron would, so the outcome shows up
// later in the run history.
const runNow = (automation: AutomationSummary): Promise<boolean> => {
    // Open the row, so the run appears where the user is already looking instead of behind a disclosure.
    expand(automation.id);
    return attempt(() => run.mutateAsync(automation.id), t(`automationsView.couldntRun`));
};

// A chore opens as a draft, never creates directly: a recipe can't know which providers are connected, so the
// person picks the model instead of it guessing one or creating a row that can't fire.

const removeAutomation = async (): Promise<void> => {
    const id = confirmRemoveId.value;
    if (id !== undefined && (await attempt(() => remove.mutateAsync(id), t(`automationsView.couldntRemove`)))) {
        confirmRemoveId.value = undefined;
    }
};

// A watch stopped or a loop's last round set, from its row: the board's own presses.
const stopArmed = (armed: Standing): Promise<boolean> => attempt(() => stopStanding.mutateAsync(armed), t(`standing.couldntStop`));

// A block ended or kept, from its row.
const changeBlock = (change: () => Promise<unknown>): Promise<boolean> => attempt(change, t(`blocked.couldntChange`));

const toggleDetail = (id: string): void => {
    if (expanded.value.has(id)) {
        openRows.value = openRows.value.filter((open) => open !== id);
    } else {
        expand(id);
    }
};
</script>

<template>
    <SplitView :title="t(`automationsView.automations`)" width="wide" scroll="page" :scroll-key="railShelf">
        <template #actions>
            <SegmentedControl v-if="!onBlocked" v-model="lens" :options="lensOptions" />
            <PageAction icon="plus" :label="t(`automationsView.newAutomation`)" primary @click="openNew" />
        </template>

        <template v-if="topError" #strips>
            <Notice :of="noticeOf(topError)" />
        </template>

        <!-- The rail narrows rather than selects, so on a phone it folds above the list instead of covering it. Drawn while the
             list is read too, its shelves as placeholders: a page someone comes back to has its jobs on shelves, and the rail
             arriving with them moved the title and the whole column sideways. -->
        <template v-if="railed || loaded.state === `waiting`" #rail>
            <AutomationRail v-model="railShelf" :shelves="railShelves" :elsewhere="stoppedElsewhere" :reading="loaded.state === `waiting`" />
        </template>

        <template #detail>
            <div class="flex flex-col gap-6">
                <!-- Keyed on the prefill and the slot, so picking a different suggestion or moment while open remounts fresh
                     instead of keeping stale fields. -->
                <div v-if="createOpen" ref="topCard">
                    <AutomationDraft
                        :templates="offered"
                        :key="`${createPrefill?.id ?? `blank`}@${createAt ?? ``}`"
                        :prefill="createPrefill"
                        :at="createAt"
                        :listener-sources="listenerSources"
                        @created="expand($event)"
                        @close="closeComposer"
                    />
                </div>

                <!-- What the tile counts, under its number, whichever lens is on. On everything's page a row's line keeps the shelf its
                     note opens with, since no heading over it says it. -->
                <div v-if="stopped.length > 0" ref="stoppedCard">
                    <RowGroup :label="t(`automationsView.switchedOffForFailing`)" tone="danger">
                        <template #info><BadgeChip :badge="switchedOffBadge(stopped)" /></template>
                        <AutomationRow
                            v-for="automation in stopped"
                            :key="automation.id"
                            :automation="automation"
                            :gist="gistOf(automation, activeShelf?.label)"
                            :listener-sources="listenerSources"
                            :templates="offered"
                            :expanded="expanded.has(automation.id)"
                            :busy="setEnabled.isPending.value || run.isPending.value"
                            @toggle="switchBackOn(automation)"
                            @expand="toggleDetail(automation.id)"
                            @remove="confirmRemoveId = automation.id"
                            @run="runNow(automation)"
                            @install="openInstall(automation.id)"
                        />
                    </RowGroup>
                </div>

                <!-- The automation a calendar slot opened: its own row, open, the same one the list draws, so its schedule, prompt and
                     check are changed where they are read rather than in a form. Pressing its head folds it away, as in the list. -->
                <div v-if="lens === `calendar` && openedAutomation" ref="topCard" :key="openedAutomation.id">
                    <RowGroup>
                        <template #actions>
                            <button type="button" :class="ui.iconButton()" :aria-label="t(`automationComposer.close`)" @click="openedId = undefined">
                                <Icon name="times" class="text-xs" />
                            </button>
                        </template>
                        <AutomationRow
                            :automation="openedAutomation"
                            :gist="gistOf(openedAutomation, shelfLabelOf(openedAutomation))"
                            :listener-sources="listenerSources"
                            :templates="offered"
                            expanded
                            :busy="setEnabled.isPending.value || run.isPending.value"
                            @toggle="toggle(openedAutomation, $event)"
                            @expand="openedId = undefined"
                            @remove="confirmRemoveId = openedAutomation.id"
                            @run="runNow(openedAutomation)"
                            @install="openInstall(openedAutomation.id)"
                        />
                    </RowGroup>
                </div>

                <div v-if="onBlocked" class="flex flex-col gap-6">
                    <SearchBar
                        v-if="blocks.length >= FILTER_FROM || search !== ``"
                        v-model="search"
                        variant="field"
                        clearable
                        :aria-label="t(`blocked.filter`)"
                        :placeholder="t(`blocked.filter`)"
                        class="w-56 max-w-sm"
                    />
                    <RowGroup v-if="shownBlocks.length > 0" class="@container">
                        <BlockRow
                            v-for="block in shownBlocks"
                            :key="block.id"
                            :block="block"
                            :may-change="mayChangeBlocks"
                            :busy="keepBlock.isPending.value || liftBlock.isPending.value"
                            :open="expanded.has(block.id)"
                            @update:open="toggleDetail(block.id)"
                            @keep="changeBlock(() => keepBlock.mutateAsync(block.id))"
                            @lift="(handOver: boolean) => changeBlock(() => liftBlock.mutateAsync({ id: block.id, handOver }))"
                        />
                    </RowGroup>
                    <div v-else :class="ui.emptyState('py-5')">
                        {{ t(`automationsView.nothingMatchesFilter`) }}
                        <button type="button" class="cursor-pointer text-link hover:underline" @click="search = ``">
                            {{ t(`automationsView.showAll`) }}
                        </button>
                    </div>
                </div>

                <!-- Skeletons distinguish the pending list from a true empty state. -->
                <Await
                    v-else
                    :of="loaded"
                    :imprint="lens === `calendar` ? `automations.calendar` : `automations.list`"
                    :label="t(`automationsView.readingAutomations`)"
                >
                    <!-- The list as it draws with a rail beside it: the filter field and the state filter, then the shelves' own groups,
                         of which a rail means there are at least two. -->
                    <template #fallback>
                        <div class="flex flex-col gap-6" role="status" aria-busy="true">
                            <span class="sr-only">{{ t(`automationsView.readingAutomations`) }}</span>
                            <div v-if="lens === `list`" class="flex flex-wrap items-center gap-x-3 gap-y-2" aria-hidden="true">
                                <SearchBar
                                    model-value=""
                                    variant="field"
                                    :placeholder="t(`automationsView.filterByNamePrompt`)"
                                    class="w-56 min-w-0 max-w-sm grow"
                                    disabled
                                />
                                <span class="skeleton ml-auto block h-7 w-60 rounded-md" />
                            </div>
                            <RowGroup v-for="rows in [3, 2]" :key="rows">
                                <template #label><span class="skeleton block h-2.5" :class="rows === 3 ? `w-24` : `w-32`" aria-hidden="true" /></template>
                                <SkeletonRows :rows="rows" description control />
                            </RowGroup>
                        </div>
                    </template>

                    <!-- The week of whatever the rail stands on: one shelf's wakes, or every one. -->
                    <AutomationCalendar
                        v-if="lens === `calendar`"
                        :automations="inShelf"
                        :busy="setEnabled.isPending.value || run.isPending.value"
                        :draft="createOpen ? createAt : undefined"
                        @create="createAtSlot"
                        @open="openFromCalendar"
                        @run="runById"
                        @toggle="toggleById"
                        @list="lens = `list`"
                    />

                    <!-- The header names both navigation destinations without adding another button. The second sentence points at the
                         offers section below, which is itself conditional: with nothing on offer here (a workspace whose capabilities
                         match no template) it sent the reader to look for a list that is not on the page. -->
                    <div v-else-if="automations.length === 0 && standing.length === 0" :class="ui.emptyState('flex flex-col items-center gap-1 py-6')">
                        <span class="text-sm text-content">{{ t(`automationsView.nothingRunsOnOwn`) }}</span>
                        <span v-if="availableChores.length > 0 || availableSuggestions.length > 0">
                            {{ t(`automationsView.takeOneOffersBelow`) }} <b class="font-medium text-muted">{{ t(`automationsView.newAutomation`) }}</b
                            >.
                        </span>
                        <span v-else
                            >{{ t(`automationsView.buildOne`) }} <b class="font-medium text-muted">{{ t(`automationsView.newAutomation`) }}</b
                            >.</span
                        >
                    </div>
                    <div v-else class="flex flex-col gap-6">
                        <!-- Filter by words and by state, within the shelf the rail stands on. -->
                        <div v-if="automations.length + standing.length >= FILTER_FROM || filtering" class="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <SearchBar
                                v-model="search"
                                variant="field"
                                clearable
                                :aria-label="t(`automationsView.filterAutomations`)"
                                :placeholder="t(`automationsView.filterByNamePrompt`)"
                                class="w-56 min-w-0 max-w-sm grow"
                            />
                            <SegmentedControl v-if="!onStanding" v-model="view" :options="viewOptions" class="ml-auto" />
                        </div>

                        <div v-if="nothingMatches" :class="ui.emptyState('py-5')">
                            {{ t(`automationsView.nothingMatchesFilter`) }}
                            <button
                                type="button"
                                class="cursor-pointer text-link hover:underline"
                                @click="
                                    search = '';
                                    view = 'all';
                                "
                            >
                                {{ t(`automationsView.showAll`) }}
                            </button>
                        </div>

                        <RowGroup v-for="group in groups" :key="group.key" :label="group.label">
                            <AutomationRow
                                v-for="automation in group.rows"
                                :key="automation.id"
                                :automation="automation"
                                :gist="gistOf(automation, shelfLabelOf(automation))"
                                :listener-sources="listenerSources"
                                :templates="offered"
                                :expanded="expanded.has(automation.id)"
                                :busy="setEnabled.isPending.value || run.isPending.value"
                                @toggle="toggle(automation, $event)"
                                @expand="toggleDetail(automation.id)"
                                @remove="confirmRemoveId = automation.id"
                                @run="runNow(automation)"
                                @install="openInstall(automation.id)"
                            />
                        </RowGroup>

                        <!-- What conversations armed on themselves, after every automation's shelf, as the rail lists it. -->
                        <RowGroup v-if="shownStanding.length > 0" :label="railed && !onStanding ? t(`standing.shelf`) : undefined">
                            <StandingRow
                                v-for="armed in shownStanding"
                                :key="armed.key"
                                :standing="armed"
                                :busy="stopStanding.isPending.value"
                                :ending="ending.has(armed.key)"
                                @open="openStanding(armed)"
                                @stop="stopArmed(armed)"
                            />
                        </RowGroup>
                    </div>
                </Await>

                <!-- What else could run here, offered on the everything shelf only: a picked shelf is a place to work, not to browse. -->
                <section
                    v-if="lens === `list` && activeShelf === undefined && !onStanding && !onBlocked && (availableChores.length > 0 || availableSuggestions.length > 0)"
                    class="@container"
                >
                    <Section class="mb-2.5 px-1" :label="t(`automationsView.addAutomation`)" />
                    <div class="grid gap-1.5 @xl:grid-cols-2 @3xl:grid-cols-3">
                        <!-- A chevron, not a plus: each opens the draft prefilled, never a one-click create. -->
                        <button
                            v-for="recipe in [...availableChores, ...availableSuggestions]"
                            :key="recipe.id"
                            type="button"
                            :class="ui.addTile(`w-full items-start justify-start gap-2 px-3 py-2 text-left`)"
                            v-tooltip.top="recipe.description"
                            @click="openFromSuggestion(recipe)"
                        >
                            <Icon :name="glyph(recipe.icon) ?? `bolt`" class="shrink-0 text-2xs" />
                            <span class="min-w-0 flex-1">
                                <span class="block truncate font-medium">{{ recipe.title }}</span>
                                <span class="mt-0.5 block truncate text-2xs text-subtle">{{ recipe.note ?? recipe.description }}</span>
                            </span>
                            <Icon name="chevron-right" class="shrink-0 text-2xs text-subtle" />
                        </button>
                    </div>
                </section>

                <!-- Deleting takes the run history with it and the daemon keeps no copy: the one action here with no undo. -->
                <ConfirmDialog
                    :open="confirmRemoveId !== undefined"
                    :header="t(`automationsView.deleteAutomation`)"
                    :confirm-label="t(`automationsView.delete`)"
                    confirm-icon="trash"
                    :loading="remove.isPending.value"
                    @cancel="confirmRemoveId = undefined"
                    @confirm="removeAutomation"
                >
                    <template #description>
                        {{ t(`automationsView.delete`) }} <b>{{ confirmRemoveId }}</b> {{ t(`automationsView.runHistoryCantUndone`) }}
                    </template>
                </ConfirmDialog>
            </div>
        </template>
    </SplitView>
</template>
