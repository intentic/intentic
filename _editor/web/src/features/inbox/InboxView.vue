<!-- THE INBOX (2026-12-19): the problems found in the work, from every source that finds them, in one list. What the owner's
     users hit, the forges' issues and pull requests, CI, PostHog, other sandboxes' reports: each source's rows read the
     same way (InboxRow.vue), grouped by whose move it is, the reader's first. A rail narrows to one source; each source's
     own board keeps its detail and opens from a row, or from its glyph at the top. A decision waiting on a person's yes is
     an ask, not a finding, and is not drawn here. -->
<script setup lang="ts">
import type { InboxFacet, InboxMove } from "@intentic/extension-api";
import {
    EmptyState,
    type IconName,
    type NavGroup,
    NavRail,
    Notice,
    PageAction,
    Picker,
    type PickerOptions,
    Row,
    RowGroup,
    SplitView,
    useDevice,
    useNow,
    useRailMemory,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { usePanels } from "../../models/extensions/usePanels";
import { navigation } from "../../workbench/navigation/navigation";
import { useOperations } from "../../workbench/operations/operations";
import { detectActivations, extensionPath } from "../../workbench/views/registry";
import { FACET_ICONS } from "./inboxFacets";
import InboxRow from "./InboxRow.vue";
import { type FacetTally, facetTallies, INBOX_FACETS, INBOX_FIXES, inboxClaims, inboxRowsOf, inboxSources } from "./inboxSources";

const t = useT();
const route = useRoute();
const router = useRouter();
const now = useNow();
const { mobile } = useDevice();

const rows = computed(() => inboxRowsOf(inboxSources()));
const tallies = computed(() => facetTallies(rows.value));
const owedAll = computed(() => tallies.value.reduce((sum, tally) => sum + tally.owed, 0));

// The picked source lives in the address (`?source=`), so a link can open on it, and is remembered across visits; one with
// nothing in it now falls back to every source.
const sourceQuery = computed<string>({
    get: () => INBOX_FACETS.find((known) => known === route.query[`source`]) ?? ``,
    set: (value) => void router.replace({ query: { ...route.query, source: value === `` ? undefined : value } }),
});
const picked = useRailMemory(`inbox.source`, sourceQuery, () => tallies.value.map((tally) => tally.facet));
const facet = computed<InboxFacet | undefined>(() => tallies.value.find((tally) => tally.facet === picked.value)?.facet);
const many = computed(() => tallies.value.length > 1);

const inView = computed(() => (facet.value === undefined ? rows.value : rows.value.filter((row) => row.finding.facet === facet.value)));

// One bright press on the page, the topmost trouble nobody is on: each source's board drew its own loud rows, and side by
// side they would light half the list. The rest of the loud presses are quiet, as every other one is.
const bright = computed(() => inView.value.find((row) => row.finding.fix?.loud === true)?.key);

const MOVES: readonly InboxMove[] = [`you`, `agent`, `others`];
const sections = computed(() => MOVES.map((move) => ({ move, rows: inView.value.filter((row) => row.finding.move === move) })).filter((section) => section.rows.length > 0));

// Each source's own board, as its tile was (its glyph, its name, its address): one glyph each at the top, so a board with
// nothing failing (Pipelines' runs and runners) is still a press away.
const { panels } = usePanels();
const { capabilities } = useCapabilities();
const boards = computed(() =>
    detectActivations(panels.value, capabilities.value)
        .filter(({ owner, extension }) => inboxClaims(owner, extension.id))
        .map((active) => ({
            key: `${active.owner}\n${active.extension.id}\n${active.activation.key}`,
            label: active.activation.title,
            // SAFETY: Activation.icon is an open string in the extension API, trusted to name an app icon, as the rail's tiles read it (sectionTiles.ts).
            icon: (active.activation.icon ?? `external-link`) as IconName,
            to: extensionPath(active.extension, active.activation),
        })),
);

// The rail: every source at once (pinned), then each facet by what it owes the reader.
const groups = computed<NavGroup<FacetTally>[]>(() => [{ key: `facets`, items: tallies.value }]);
const facetLabel = (key: InboxFacet): string => t(`inbox.facet.${key}`);
const ink = (tally: { readonly owed: number; readonly danger: boolean }): string => (tally.danger ? `text-danger` : tally.owed > 0 ? `text-warning` : `text-subtle`);
const options = computed<PickerOptions<string>>(() => [
    { options: [{ value: ``, label: t(`inbox.all`), description: String(owedAll.value), icon: `inbox` }] },
    { options: tallies.value.map((tally) => ({ value: tally.facet, label: facetLabel(tally.facet), description: String(tally.owed), icon: FACET_ICONS[tally.facet] })) },
]);

// The newest press that did not start an agent, whichever row it was on: the rows' runs are the ledger's (InboxRow.vue).
const fixes = useOperations(INBOX_FIXES);
const newest = computed(() => fixes.all.value.at(-1));
const notice = computed(() => newest.value?.failure);
</script>

<template>
    <SplitView :title="t(`inbox.title`)" scroll="page" :scroll-key="picked">
        <template #actions>
            <PageAction v-for="board in boards" :key="board.key" quiet :icon="board.icon" :label="t(`inbox.openBoard`, { board: board.label })" @click="navigation().push(board.to)" />
        </template>

        <template v-if="notice !== undefined" #strips>
            <Notice :of="notice" size="sm" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="fixes.dismiss(newest?.tag)" />
        </template>

        <template v-if="many" #rail>
            <Picker v-if="mobile" v-model="picked" :options="options" :aria-label="t(`inbox.sources`)" :header="t(`inbox.sources`)" class="w-full text-xs" />
            <NavRail v-else :aria-label="t(`inbox.sources`)" :groups="groups">
                <template #pinned>
                    <Row as="button" density="dense" icon="inbox" :title="t(`inbox.all`)" :selected="facet === undefined" class="rounded-md" @click="picked = ``">
                        <template #meta>
                            <span :class="ink({ owed: owedAll, danger: tallies.some((tally) => tally.danger) })">{{ owedAll }}</span>
                        </template>
                    </Row>
                </template>
                <template #row="{ item: tally }">
                    <Row
                        :key="tally.facet"
                        as="button"
                        density="dense"
                        :icon="FACET_ICONS[tally.facet]"
                        :title="facetLabel(tally.facet)"
                        :selected="facet === tally.facet"
                        class="rounded-md"
                        @click="picked = tally.facet"
                    >
                        <template #meta>
                            <span :class="ink(tally)">{{ tally.owed }}</span>
                        </template>
                    </Row>
                </template>
            </NavRail>
        </template>

        <template #detail>
            <EmptyState v-if="inView.length === 0" icon="inbox" :title="t(`inbox.empty`)" :line="t(`inbox.emptyLine`)" />
            <div v-else class="flex flex-col gap-4">
                <RowGroup v-for="section in sections" :key="section.move" :label="t(`inbox.move.${section.move}`)">
                    <InboxRow v-for="row in section.rows" :key="row.key" :row="row" :now="now" :bright="row.key === bright" />
                </RowGroup>
            </div>
        </template>
    </SplitView>
</template>
