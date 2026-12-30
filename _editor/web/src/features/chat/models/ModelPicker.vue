<script setup lang="ts">
import { browserOwnsClick, SearchBar, ui, useDevice, useListNavigation } from "@intentic/ui";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { shortLineLabel, shortModelLabel } from "@intentic/sandbox-contract/models/model-label";
import { accessKnown, hasSignIn, providerReady } from "../../../models/providers/access";
import { formatReset } from "../../../models/providers/usage/usageStatus";
import { providerWithheld } from "../../../models/providers/aiReach";
import { badgeMeta } from "./catalog";
import { latestWords } from "../../../models/providers/modelPins";
import { type CatalogLoadState, providerDisplayLabel, providerModelsState } from "../../../models/providers/providerCatalog";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { useTier } from "../../../client/sandbox/useTier";
import {
    customEntryFor,
    filterEntries,
    foldUnconnected,
    type JobKind,
    lineBlocks,
    lineEntries,
    newerThanEntry,
    normalize,
    type PickerEntry,
    type PickerLane,
    pickerBlocks,
    pickerSections,
    promotesFreeAccess,
    READINESS,
    type Readiness,
    readyFirst,
} from "../../../models/conversations/accounts/modelPickerState";
import { jobSource, pickerSource, readinessOf } from "../../../models/conversations/accounts/pickerSource";
import { readComputerHarnesses } from "../../../models/conversations/accounts/computerSignIn";
import { loadAllProviderModels, loadProviderModels } from "../../../models/conversations/accounts/useChat-catalog";
import { refreshConnections } from "../../../models/conversations/accounts/useChat-accounts";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import PickerFoldRow from "./PickerFoldRow.vue";
import PickerConnectFirst from "./PickerConnectFirst.vue";
import PickerConnectMore from "./PickerConnectMore.vue";
import PickerNothingShared from "./PickerNothingShared.vue";
import PickerRail from "./PickerRail.vue";
import PickerLaneHeader from "./PickerLaneHeader.vue";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { browsingCatalog } from "../../../models/providers/loadBrowsingCatalog";
import PickerCatalogStatus from "./PickerCatalogStatus.vue";
import { useOutsidePick } from "./useOutsidePick";
import { useGlassFoot } from "./useGlassFoot";
import RowStartMark from "./several/RowStartMark.vue";
import type { RowStart } from "../../../models/conversations/session/picks/severalStarts";

const t = useT();

/* THE APP'S ONE MODEL PICKER (search + provider rail + one grouped list), for a sandbox's providers and for the coding
   agents of this computer alike (pickerSource.ts): what it offers and what each needs is the source's to say, and how a
   locked lane is unlocked is its parts' (PickerLaneHeader, PickerCatalogStatus, PickerConnectFirst, PickerConnectMore):
   Sandbox ▸ Models for a sandbox's provider, the coding agent's own set up or sign in, pressed in place, for this
   computer's. */

/* `submit` is the keyboard's way to the `commit` slot, and it is deliberately NOT plain Enter. */
const emit = defineEmits<{ pick: [PickerEntry]; also: [PickerEntry]; submit: []; close: [] }>();
const {
    provider,
    model,
    unpickable,
    leadRows,
    leadSelected,
    helperJobs = false,
    kinds = [],
    lines = false,
    latest = false,
    startOf,
} = defineProps<{
    // The pair the list checkmarks; both, since a model id is only meaningful under the provider that vends it.
    provider: AgentProvider;
    model: string;
    // Rows this caller can't switch to (mid-stream rule): true, or the reason, said where the row's description would be.
    unpickable?: (entry: PickerEntry) => boolean | string;
    // Rows pinned above every provider lane: a MODE rather than a model (Auto). They belong to no lane and no rail.
    leadRows?: readonly PickerEntry[];
    // Which lead row is the current selection, by key. Set, it is the only checkmark in the list: a mode and a model
    // cannot both be what the next turn runs, and two ticks would say they could.
    leadSelected?: string;
    // True where the pick is for one-shot helper jobs (a commit message, a title), the one place a helper-only model
    // may be picked. Everywhere else such a row is listed and refused, saying why.
    helperJobs?: boolean;
    // What the jobs the pick feeds take beside text: the one place a model that does only that is offered at all.
    kinds?: readonly JobKind[];
    // True where a pick is kept as an entry of a list, which may follow a line of models rather than name one release:
    // each line then leads its lane as one row ("Opus", at its latest), and the exact versions wait behind the fold.
    lines?: boolean;
    // Whether the selected pair is such an entry, so its line's row is ticked and not the release it is at.
    latest?: boolean;
    // Given where the pick may be several models at once (a new chat's, severalStarts.ts): what each row can do for the
    // set, beside its own press, which picks that model alone here as everywhere.
    startOf?: (entry: PickerEntry) => RowStart;
}>();

const { mobile } = useDevice();

const query = ref(``);
// The rail filter holds a lane key, not a provider: one chip stands for every locally-run card.
const rail = ref<string | undefined>();
const searchInput = ref<{ focus: () => void } | null>(null);

const searching = computed(() => query.value.trim().length > 0);

// Who answers for the providers: a sandbox, or this computer. What only a sandbox has (prices, the browsing
// catalogue, vendors' terms, a typed model id) is asked of a sandbox alone.
const sandboxSide = computed(() => pickerSource.value.kind === `sandbox`);
const source = computed(() => (kinds.length > 0 && sandboxSide.value ? jobSource(kinds) : pickerSource.value));

// A lead row belongs to no provider, so every provider-shaped question about it has to be short-circuited: readiness
// (or search would sink it below every connected model), and the lock badge below. It is a mode, not a credential.
const isLead = (entry: PickerEntry): boolean => (leadRows ?? []).some((lead) => lead.key === entry.key);
// A model that can only write one-shot jobs on a list picking for a turn is listed, not vanished, and refused with its
// reason where its description would be (the daemon refuses it too).
const isHelperOnly = (entry: PickerEntry): boolean => !helperJobs && entry.helperOnly !== undefined;
// What every order here leads by: whether the READER can run the row now, on a provider connected and theirs to spend
// (Access ▸ People) with allowance left for it. A caller's own refusal (`unpickable`) moves nothing: a setup's taken
// models keep their places while it is being filled.
const readiness = (entry: PickerEntry): Readiness =>
    isLead(entry) ? READINESS.now : isHelperOnly(entry) ? READINESS.refused : readinessOf(source.value, entry);

// A coding agent of this computer names its models by aliases of its own, which have no versions to follow.
const lineRows = computed<readonly PickerEntry[]>(() => (lines && sandboxSide.value ? lineEntries(source.value.entries()) : []));

// Rail lanes: the providers the sections offer, folded by the same rule.
const offered = computed(() => source.value.offered(provider));
const railLanes = computed<readonly PickerLane[]>(() => source.value.lanes(offered.value));

// The free sign-in's chip is lit only for a reader who has connected nothing; after that it states its price in the
// same quiet chip as every other locked row.
const promoteFree = computed(() => sandboxSide.value && promotesFreeAccess(railLanes.value.flatMap((lane) => lane.providers), source.value.runnable));

// Custom-model row appended last to results; targets the railed lane's first provider, else the current one.
const railLane = computed<PickerLane | undefined>(() => railLanes.value.find((lane) => lane.key === rail.value));
// A sandbox's alone: a coding agent of this computer names its models by its own aliases, and takes no other.
const customEntry = computed<PickerEntry | undefined>(() =>
    searching.value && sandboxSide.value ? customEntryFor(source.value.entries(), query.value, railLane.value?.providers[0] ?? provider) : undefined,
);

// Which groups show their full catalog, by lane key; resets with query and rail on every open.
const expanded = ref<ReadonlySet<string>>(new Set());
const toggleExpanded = (target: string): void => {
    const next = new Set(expanded.value);
    if (!next.delete(target)) {
        next.add(target);
    }
    expanded.value = next;
};

// Nothing here is the reader's to run, though something is connected: the one line that says so leads the list.
const nothingYours = computed(() => source.value.nothingShared());

// Lanes the reader cannot run yet stay out of the list once something can (foldUnconnected); search reads them all anyway.
// With nothing of theirs at all, every lane waits there, under the line that says why: a list of rows none of which can be
// picked says less than that line. A lane the rail names is shown whatever it holds, since naming it asked for it.
const othersOpen = ref(false);
const fold = computed(() => {
    const laid = pickerSections(source.value.entries(), provider, rail.value, source.value.runnable, readiness, offered.value, source.value.lanes);
    return nothingYours.value && rail.value === undefined ? { shown: [], folded: laid } : foldUnconnected(laid, provider, source.value.runnable);
});
// The row opens the fold only when everything behind it is withheld from the reader (Access ▸ People), which it names.
// Lanes merely not connected yet get no row: the connect view has doors enough, and search and the rail still reach them.
const foldRow = computed(
    () => !searching.value && fold.value.folded.length > 0 && fold.value.folded.every((section) => section.providers.every(providerWithheld)),
);
// After the last lane shown, else after the lead rows (Auto) where every lane is folded, else first.
const foldAfter = computed(() =>
    foldRow.value ? (fold.value.shown.at(-1)?.key ?? (sections.value[0]?.key === `lead` ? `lead` : undefined)) : undefined,
);
const foldFirst = computed(() => foldRow.value && foldAfter.value === undefined);

// The visible list: one flat section while searching, else one section per lane, blocks latest then older.
const sections = computed<
    readonly {
        key: string;
        // The group header. Absent while searching, where one flat section spans every provider.
        label: string | undefined;
        // The lane's single provider; absent while searching and for the folded local lane (no single account).
        provider: AgentProvider | undefined;
        // Every provider the section draws, for the facts that survive folding: the catalog's load state.
        providers: readonly AgentProvider[];
        blocks: { key: string; label: string | undefined; rows: { entry: PickerEntry; index: number }[] }[];
        rowCount: number;
        hidden: number;
        expanded: boolean;
        collapsible: boolean;
        // Whether the fold holds exact versions under their lines, rather than older ones under the newest.
        lined: boolean;
        // What this provider costs if not connected, or that it is not shared with the reader; undefined while searching,
        // where each row carries its own.
        badge: string | undefined;
        // The reader may not run this provider (Access ▸ People): its chip states that, and no Connect sits beside it.
        withheld: boolean;
    }[]
>(() => {
    let index = 0;
    const withRows = (entries: readonly PickerEntry[]): { entry: PickerEntry; index: number }[] =>
        entries.map((entry) => ({ entry, index: index++ }));
    // An unlabelled section that is one flat run of rows (search results, the lead rows): no provider, nothing folded.
    const flatSection = (key: string, rows: { entry: PickerEntry; index: number }[]) => ({
        key,
        label: undefined,
        provider: undefined,
        providers: [],
        blocks: [{ key, label: undefined, rows }],
        rowCount: rows.length,
        hidden: 0,
        expanded: false,
        collapsible: false,
        lined: false,
        badge: undefined,
        withheld: false,
    });
    if (searching.value) {
        // Lead rows search alongside the catalog rather than being pinned through a query: somebody typing a model
        // name is asking for that model, not for the mode sitting above it.
        // The catalog of a sign-in or key its lane does not draw is not found by name either (one model listed twice,
        // under two ids); every other row keeps search's whole-catalogue reach.
        // A line leads the releases of it a query finds as well.
        const catalog = [...lineRows.value, ...source.value.entries()].filter((entry) => offered.value.includes(entry.provider));
        const matched = filterEntries([...(leadRows ?? []), ...catalog], query.value, rail.value, readiness, source.value.older);
        // Ranked hits first, custom entry last, so Enter takes the real match; search stays flat, no family folding.
        const rows = withRows(customEntry.value === undefined ? matched : [...matched, customEntry.value]);
        return [flatSection(`search`, rows)];
    }
    const leading = rail.value === undefined ? (leadRows ?? []) : [];
    return [
        // Its own section above every lane, unlabelled: a heading over one row would make a mode look like a provider.
        ...(leading.length === 0 ? [] : [flatSection(`lead`, withRows(leading))]),
        ...[...fold.value.shown, ...(othersOpen.value ? fold.value.folded : [])].map((section) => {
            const isExpanded = expanded.value.has(section.key);
            const single = section.providers.length === 1 ? section.providers[0] : undefined;
            // The selected model survives collapse only for the current provider's lane; only that checkmark is real.
            const selected = section.providers.includes(provider) && !latest ? model : undefined;
            const blocks = lines ? lineBlocks(section.groups, lineRows.value, selected, isExpanded) : pickerBlocks(section.groups, selected, isExpanded);
            const rows = blocks.flatMap((block) => block.entries);
            const rowCount = rows.length;
            // The models themselves: a line's row stands for one the fold still holds.
            const models = rows.filter((entry) => entry.latest === undefined).length;
            return {
                key: section.key,
                label: section.label,
                provider: single,
                providers: section.providers,
                blocks: blocks.map((block) => ({ key: block.key, label: block.label, rows: withRows(readyFirst(block.entries, readiness)) })),
                rowCount,
                hidden: section.total - models,
                expanded: isExpanded,
                // Offered only when it would actually change the list, so a short group never grows a dead control.
                collapsible: isExpanded || section.total > models,
                lined: models < rowCount,
                badge: single === undefined ? undefined : source.value.chip(single),
                withheld: single !== undefined && providerWithheld(single),
            };
        }),
    ];
});
const flat = computed<readonly PickerEntry[]>(() =>
    sections.value.flatMap((section) => section.blocks.flatMap((block) => block.rows.map((row) => row.entry))),
);

// The selected row: the caller's current pair (the harness, where a caller has one, is a separate axis).
// A selected lead row takes the tick alone: while a mode is on there is no model pick to confirm, and ticking the one
// it would fall back to would claim a decision nobody has made yet.
const isSelected = (entry: PickerEntry): boolean =>
    leadSelected === undefined
        ? entry.provider === provider && entry.value === model && (entry.latest !== undefined) === latest
        : entry.key === leadSelected;

// A row of a provider the reader may not run (Access ▸ People): listed, dimmed and refused, never offered, since the
// daemon would refuse the turn and nothing the reader can do here changes that. Browsing, the lane's chip says why;
// searching, where the row stands alone, it says so itself, where its description would be.
const isWithheld = (entry: PickerEntry): boolean => !isLead(entry) && providerWithheld(entry.provider);
const isDisabled = (entry: PickerEntry): boolean => (unpickable?.(entry) ?? false) !== false || isHelperOnly(entry) || isWithheld(entry);

// The cursor (`ui-row-cursor`, a wash) opens on the pick (`ui-row-select-on`, ink), as a listbox opens on the value it
// holds; resting on the first row put it on "Auto" while another model was picked (2026-11-24). A pick that cannot run now
// is listed under the ones that can, so the cursor opens on the first of those. A search rests on its best match, so Enter
// takes it.
const home = (rows: readonly PickerEntry[]): number => {
    if (searching.value) {
        return 0;
    }
    const runs = (entry: PickerEntry): boolean => readiness(entry) === READINESS.now && !isDisabled(entry);
    const picked = rows.findIndex(isSelected);
    if (picked < 0 || runs(rows[picked]!)) {
        return picked;
    }
    const next = rows.findIndex((entry) => !isLead(entry) && runs(entry));
    return next < 0 ? picked : next;
};
// What a row's own mark offers the set (RowStartMark): nothing where the caller takes one model, on a mode, and on a row
// the chat could not start on as it stands.
const startMark = (entry: PickerEntry): RowStart | undefined => {
    if (startOf === undefined || isLead(entry)) {
        return undefined;
    }
    const start = startOf(entry);
    return start !== `on` && start !== `sole` && (isDisabled(entry) || isLocked(entry)) ? undefined : start;
};
// Every model of the set is a picked one, so its row wears what the pick's does.
const isPicked = (entry: PickerEntry): boolean => isSelected(entry) || startMark(entry) === `on`;
const { activeIndex, activeRow, move, setRowEl } = useListNavigation(flat, (entry) => entry.key, home);
const refusedWhy = (entry: PickerEntry): string | undefined => {
    const refused = unpickable?.(entry) ?? false;
    if (refused !== true && refused !== false) {
        return refused;
    }
    if (isWithheld(entry)) {
        return searching.value ? t(`common.access.short.notShared`) : undefined;
    }
    const helper = entry.helperOnly === `no-tool-calls` ? t(`chat.modelPicker.helperOnlyNoTools`) : t(`chat.modelPicker.helperOnlyQuickJobs`);
    return isHelperOnly(entry) ? helper : undefined;
};
// A row whose provider has no credential yet; dimmed and lock-marked, never disabled. A lead row has no provider to
// hold a credential, so asking would lock a mode that is always available and make it read as refused. A withheld row
// is not locked: connecting would not make it the reader's.
const isLocked = (entry: PickerEntry): boolean => !isLead(entry) && source.value.locked(entry.provider);

// Nothing in this sandbox can run: every row is locked, so the way to unlock them leads the list (PickerConnectFirst).
// Not when something is connected and none of it is the reader's: connecting is not their way on (PickerNothingShared).
const nothingConnected = computed(() => source.value.nothingRunnable());

// Connecting is Full access's, and that of someone given AI accounts of their own (ChatAccountPanel.vue says why).
const { canShip } = useTier();
const { holds } = useAccess();
const mayConnect = computed(() => canShip.value || holds(`ownAccounts`));
// The provider a search names that nothing of is connected yet ("gemini", "google"): its sign-in is what the reader is
// looking for, whether or not its catalog had a row to match.
const namedUnconnected = computed<AgentProvider | undefined>(() => {
    const tokens = query.value
        .split(/\s+/)
        .map(normalize)
        .filter((token) => token.length > 0);
    if (tokens.length === 0) {
        return undefined;
    }
    return offered.value.find(
        (candidate) =>
            hasSignIn(candidate) &&
            !providerReady(candidate) &&
            !providerWithheld(candidate) &&
            tokens.some((token) => normalize(`${providerLabel(candidate)} ${providerDisplayLabel(candidate)} ${candidate}`).includes(token)),
    );
});
// The way to connect more, at the foot of the list: the lanes nothing can run yet are folded out of it, so without this
// row the picker never said where more models come from. Not where PickerConnectFirst already leads, nor for a reader
// connecting cannot help (PickerNothingShared).
// On this computer nothing is connected on a page: the agents that cannot run yet are the lanes folded away, and the row
// opens them in place, each with its own press.
const connectMore = computed(() =>
    sandboxSide.value
        ? accessKnown.value && mayConnect.value && !nothingYours.value && (searching.value || !nothingConnected.value)
        : !searching.value && !othersOpen.value && fold.value.folded.length > 0,
);

// A plain click closes the picker; a modified one opens elsewhere and must leave this list untouched.
const closeOnPlainClick = (event: MouseEvent): void => {
    if (!browserOwnsClick(event)) {
        emit(`close`);
    }
};

const pick = (entry: PickerEntry): void => {
    if (isDisabled(entry)) {
        return;
    }
    picked(entry.provider);
    emit(`pick`, entry);
};

// Adds the row's model to the set or takes it out: its mark, a click held with a modifier, or Shift+Enter.
const also = (entry: PickerEntry): void => {
    const start = startMark(entry);
    if (start !== `add` && start !== `on`) {
        return;
    }
    emit(`also`, entry);
    // The next one is typed or arrowed to, wherever this one was pressed.
    if (!mobile.value) {
        searchInput.value?.focus();
    }
};
const alsoActive = (): void => {
    if (activeRow.value !== undefined) {
        also(activeRow.value);
    }
};
const press = (entry: PickerEntry, event: MouseEvent): void => {
    const held = event.shiftKey || event.metaKey || event.ctrlKey;
    (held && startOf !== undefined ? also : pick)(entry);
};

const pickActive = (): void => {
    if (activeRow.value !== undefined) {
        pick(activeRow.value);
    }
};

// Esc clears the query first, then closes on a second press; stopPropagation stops the host Popover's own Esc handler
// from closing early.
const onEsc = (event: KeyboardEvent): void => {
    if (query.value.length > 0) {
        event.stopPropagation();
        query.value = ``;
        return;
    }
    emit(`close`);
};

// Rail clicks re-point the filter without ending keyboard flow: focus returns to the search input (desktop only, so
// mobile's keyboard stays down).
const railTo = (target: string | undefined): void => {
    rail.value = target;
    if (!mobile.value) {
        searchInput.value?.focus();
    }
};

// Ticks while the picker is open (it is mounted only then), so a row stops reading "back at 15:04" the moment it is 15:04.
const now = useNow(true, 30_000);
watch(now, () => { if (sandboxSide.value) { void browsingCatalog.refresh(); } }, { immediate: true });

// No account of the reader's can serve this model now: listed after the ones that run, dimmed and stamped, never hidden
// nor disabled, as it comes back on its own. Unlike `isLocked`: a provider with no credential.
const isCooling = (entry: PickerEntry): boolean => source.value.spent(entry) !== undefined;
const coolingBadge = (entry: PickerEntry): string | undefined => {
    const reopensAt = source.value.spent(entry)?.reopensAt;
    return !isCooling(entry) ? undefined : reopensAt === undefined ? t(`chat.modelPicker.unavailable`) : t(`chat.modelPicker.backAt`, { at: formatReset(reopensAt, now.value) });
};

// A version its family has moved past, said on the row: Opus 5 and Opus 5.5 differ by two characters, and a row picked
// by mistake became the model every new chat opened on.
const olderWords = (entry: PickerEntry): readonly string[] => {
    const newer = source.value.older(entry) ? newerThanEntry(entry) : undefined;
    return newer === undefined ? [] : [t(`chat.modelPicker.olderThan`, { newer: newer.label })];
};

const rowAriaLabel = (entry: PickerEntry): string => {
    const cooling = coolingBadge(entry);
    const helperOnly = refusedWhy(entry);
    return [
        entry.label,
        ...(entry.latest === undefined ? [] : [latestWords(entry.latest)]),
        ...(isSelected(entry) ? [t(`chat.modelPicker.currentModel`)] : isPicked(entry) ? [t(`chat.several.picked`)] : []),
        ...(isLocked(entry) ? [source.value.chip(entry.provider) ?? t(`chat.modelPicker.notConnected`)] : []),
        ...(isWithheld(entry) && !searching.value ? [t(`common.access.short.notShared`)] : []),
        ...olderWords(entry),
        ...(cooling === undefined ? [] : [cooling]),
        ...(helperOnly === undefined ? [] : [helperOnly]),
    ].join(`, `);
};

// A folded lane's state is loading/error until every card has answered, error winning; codex/grok have no static floor,
// so an empty catalog would otherwise misread as truly empty.
const stateFor = (providers: readonly AgentProvider[]): CatalogLoadState => {
    const states = providers.map((target) => providerModelsState.value[target]);
    if (states.includes(`error`)) {
        return `error`;
    }
    return states.every((state) => state === `loaded`) ? `loaded` : `loading`;
};

// Retry re-fetches only the cards that failed: a lane's healthy ones already answered.
const retrySection = (providers: readonly AgentProvider[]): void => {
    for (const target of providers.filter((candidate) => providerModelsState.value[candidate] === `error`)) {
        void loadProviderModels(target);
    }
};

const list = ref<HTMLElement>();
const { foot, height: footHeight } = useGlassFoot();
const { picked } = useOutsidePick(() => provider, { el: list, rows: flat, isSelected, query, rail, lanes: railLanes, activeIndex, move });

onMounted(() => {
    if (sandboxSide.value) {
        // The catalogs are daemon-owned and cached there: refresh on every open so search spans warm lists.
        void loadAllProviderModels();
        // Access data (locks, reauth, plan) is only as fresh as the daemon's bound; also refresh on every open.
        void refreshConnections();
    } else {
        // Asked again each time it opens: the reader may have installed or signed in to one beside this window.
        void readComputerHarnesses();
    }
    // Desktop only: on mobile the software keyboard would instantly cover half the sheet.
    if (!mobile.value) {
        void nextTick(() => searchInput.value?.focus());
    }
});
</script>

<template>
    <!-- Flex column with a shrinkable middle, so the panel fits whatever height its host gives (a desktop popover caps to the room around its trigger). -->
    <div class="flex min-h-0 flex-col" role="combobox" aria-haspopup="listbox" aria-expanded="true" :aria-label="t(`chat.modelPicker.modelPicker`)">
        <!-- Keys bind on the bar, not the field: they bubble from the input, and what they mean (Enter picks, Esc clears then closes) is this panel's business. -->
        <SearchBar
            ref="searchInput"
            v-model="query"
            class="shrink-0"
            :placeholder="t(`chat.modelPicker.searchModels`)"
            aria-controls="model-picker-list"
            :aria-activedescendant="flat.length > 0 ? `model-picker-opt-${activeIndex}` : undefined"
            @keydown.down.prevent="move(1)"
            @keydown.up.prevent="move(-1)"
            @keydown.enter.exact.prevent="pickActive"
            @keydown.enter.shift.exact.prevent="alsoActive"
            @keydown.enter.meta.prevent="emit(`submit`)"
            @keydown.enter.ctrl.prevent="emit(`submit`)"
            @keydown.esc="onEsc"
        />

        <!-- Fixed height so the rail's filter states never resize the panel; min-h-40, not 0, since the footer's height depends on what's connected. -->
        <div class="flex h-80 min-h-40 flex-col max-md:h-auto max-md:min-h-0" :style="{ '--picker-foot': `${footHeight}px` }">
            <PickerRail :lanes="railLanes" :rail="rail" :provider="provider" :source="source" @select="railTo" />

            <!-- The list keeps this room and scrolls on under the footer's glass, by exactly the footer's height: its last row, its
                 scrollbar and a row the arrows reach all stop above it. A phone's sheet scrolls everything, so nothing runs under. -->
            <div class="relative min-h-0 min-w-0 flex-1">
                <div
                    id="model-picker-list"
                    ref="list"
                    class="picker-list overflow-y-auto py-1 max-md:overflow-visible md:absolute md:inset-x-0 md:top-0 md:-bottom-(--picker-foot) md:scroll-pb-(--picker-foot) md:pb-[calc(var(--picker-foot)+0.25rem)]"
                    role="listbox"
                    :aria-label="t(`shared.models`)"
                >
                    <PickerConnectFirst v-if="nothingConnected && !searching" @navigate="closeOnPlainClick" />
                    <PickerNothingShared v-else-if="nothingYours && !searching" />
                    <PickerFoldRow v-if="foldFirst" v-model="othersOpen" />
                    <template v-for="section in sections" :key="section.key">
                        <!-- Group header doubles as the access line (cost + way out); absent once connected, since a usable provider needs no annotation. -->
                        <PickerLaneHeader
                            v-if="section.label !== undefined"
                            :label="section.label"
                            :provider="section.provider"
                            :badge="section.badge"
                            :withheld="section.withheld"
                            :promote-free="promoteFree"
                            @navigate="closeOnPlainClick"
                        />
                        <PickerCatalogStatus v-if="!searching && section.label !== undefined" :provider="section.provider" :withheld="section.withheld" :row-count="section.rowCount" :state="stateFor(section.providers)" @retry="retrySection(section.providers)" @navigate="closeOnPlainClick" />
                        <template v-for="block in section.blocks" :key="block.key">
                            <!-- Family header, shown only for older-version blocks; the latest band needs none, since the section header above already names the group. -->
                            <p v-if="block.label !== undefined" class="px-3 pb-0.5 pt-1.5 pl-8 text-2xs text-subtle" role="presentation">
                                {{ shortModelLabel(block.label) }}
                            </p>
                            <div v-for="row in block.rows" :key="row.entry.key" role="presentation" class="relative" @mouseenter="activeIndex = row.index">
                                <button
                                    :id="`model-picker-opt-${row.index}`"
                                    :ref="(el) => setRowEl(row.entry.key, el)"
                                    type="button"
                                    role="option"
                                    :aria-selected="row.index === activeIndex"
                                    :aria-label="rowAriaLabel(row.entry)"
                                    class="ui-row-select ui-off flex w-full items-center gap-2 px-3 py-1.5 text-left max-md:min-h-11"
                                    :class="{
                                        'ui-row-cursor': row.index === activeIndex,
                                        'ui-row-select-on': isPicked(row.entry),
                                        'pr-8': startOf !== undefined && !isLead(row.entry),
                                        'opacity-60': isLocked(row.entry) || isCooling(row.entry) || isHelperOnly(row.entry) || isWithheld(row.entry),
                                    }"
                                    :disabled="isDisabled(row.entry)"
                                    @click="press(row.entry, $event)"
                                >
                                    <!-- A brand mark is a plain svg the kit's pick ink does not reach, so it takes the accent here. -->
                                    <ProviderLogo
                                        :provider="row.entry.provider"
                                        data-select-glyph
                                        class="shrink-0 text-xs"
                                        :class="isPicked(row.entry) ? 'text-accent' : 'text-muted'"
                                    />
                                    <span data-select-title class="max-w-[55%] shrink-0 truncate text-sm text-content md:text-xs">
                                        {{ row.entry.latest === undefined ? shortModelLabel(row.entry.label) : shortLineLabel(row.entry.latest) }}
                                    </span>
                                    <span
                                        v-if="source.older(row.entry)"
                                        class="shrink-0 rounded-sm border border-line px-1 text-2xs leading-4 text-subtle"
                                        aria-hidden="true"
                                        v-tooltip.top="olderWords(row.entry)[0]"
                                        >{{ t(`chat.modelPicker.older`) }}</span
                                    >
                                    <span class="min-w-0 flex-1 truncate text-2xs text-subtle">{{
                                        refusedWhy(row.entry) ?? (row.entry.latest === undefined ? row.entry.description : latestWords(row.entry.latest))
                                    }}</span>
                                    <!-- No account can serve this model until then; the instant, not a dot, since the wait is the decision. -->
                                    <span v-if="isCooling(row.entry)" class="shrink-0 whitespace-nowrap text-2xs text-warning">
                                        {{ coolingBadge(row.entry) }}
                                    </span>
                                    <Icon
                                        v-for="badge in (row.entry.badges ?? []).slice(0, 3)"
                                        :key="badge"
                                        :name="badgeMeta()[badge].icon"
                                        class="shrink-0 text-2xs text-subtle"
                                        :aria-label="badgeMeta()[badge].label"
                                    />
                                    <!-- The per-row lock, redundant with the section chip while browsing; in search the row is all there is to go on. -->
                                    <Icon
                                        v-if="isLocked(row.entry)"
                                        name="lock"
                                        class="shrink-0 text-2xs text-subtle"
                                        v-tooltip.top="source.chip(row.entry.provider)"
                                    />
                                    <Icon v-if="isSelected(row.entry) && startMark(row.entry) === undefined" name="check" class="shrink-0 text-2xs text-accent" aria-hidden="true" />
                                </button>
                                <RowStartMark
                                    v-if="startMark(row.entry) !== undefined"
                                    :start="startMark(row.entry)!"
                                    :model="row.entry.label"
                                    :active="row.index === activeIndex"
                                    @also="also(row.entry)"
                                />
                            </div>
                        </template>
                        <!-- Group disclosure: a group opens at one row per family so Claude's catalog doesn't bury others. -->
                        <button
                            v-if="section.label !== undefined && section.collapsible"
                            type="button"
                            class="ui-row-select flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-2xs text-subtle max-md:min-h-11"
                            :aria-expanded="section.expanded"
                            :aria-label="
                                section.expanded
                                    ? t(`chat.modelPicker.showFewerModels`, { label: section.label })
                                    : section.lined
                                      ? t(`chat.modelPicker.showExactVersions`, { hidden: section.hidden, label: section.label })
                                      : t(`chat.modelPicker.showOlderModels`, { hidden: section.hidden, label: section.label })
                            "
                            @click="toggleExpanded(section.key)"
                        >
                            <Icon :name="section.expanded ? `chevron-up` : `chevron-down`" class="shrink-0 text-[0.6rem]" aria-hidden="true" />
                            <span>{{
                                section.expanded
                                    ? t(`ui.action.showFewer`)
                                    : section.lined
                                      ? t(`chat.modelPicker.exactVersions`, { hidden: section.hidden })
                                      : t(`chat.modelPicker.showOlder`, { hidden: section.hidden })
                            }}</span>
                        </button>
                        <PickerFoldRow v-if="section.key === foldAfter" v-model="othersOpen" />
                    </template>
                    <div v-if="searching && flat.length === 0" class="px-3 py-3 text-center text-2xs text-subtle">
                        <p>{{ t(`chat.modelPicker.noModelsMatch`) }}</p>
                        <button v-if="rail !== undefined" type="button" :class="ui.textButton({ size: `xs`, flush: true }, `mt-1`)" @click="railTo(undefined)">
                            {{ t(`chat.modelPicker.searchAllProviders`) }}
                        </button>
                    </div>
                    <PickerConnectMore v-if="connectMore" :provider="namedUnconnected" @navigate="closeOnPlainClick" @reveal="othersOpen = true" />
                </div>
            </div>
        </div>

        <div class="sr-only" aria-live="polite">{{ t(`chat.modelPicker.models2`, { count: flat.length }) }}</div>

        <!-- FROSTED GLASS over the list (`ui-glass-foot`). No box on a phone: what sticks there sticks to the sheet. -->
        <div
            ref="foot"
            class="ui-glass-foot relative z-1 flex min-h-0 flex-col empty:hidden max-md:contents"
        >
            <!-- Whatever the caller configures beside the model; empty for a caller that only chooses one. -->
            <slot name="footer" />
            <!-- And the press that spends it, for a caller whose answer starts something. See the header. -->
            <slot name="commit" />
        </div>
    </div>
</template>

<style scoped>
@media (min-width: 768px) {
    .picker-list::-webkit-scrollbar-track {
        margin-bottom: var(--picker-foot);
    }
}
</style>
