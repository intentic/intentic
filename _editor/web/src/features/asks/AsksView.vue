<!-- ASKS (2026-12-19): everything waiting on a person's answer, from every conversation and every place that asks, as one
     list of lines drawn the way the dock over a composer draws its own (ChatDockRow): what turns are parked on, what agents
     need to work, the calls the guardrails queued, posts and actions prepared for a yes, people asking for access, changes
     to the sandbox. A line opens into the same card its conversation's dock opens, answered here; one at a time, and the
     next one opens as an answered one leaves. A problem found in the work is a finding, the Inbox's, never listed here. -->
<script setup lang="ts">
import { type AskFacet, flattenQuery } from "@intentic/extension-api";
import {
    type ActionItem,
    EmptyState,
    type IconName,
    ListFill,
    type NavGroup,
    NavRail,
    OverflowActions,
    PageAction,
    Picker,
    type PickerOptions,
    Row,
    Section,
    SplitView,
    useDevice,
    useNow,
    useRailMemory,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTier } from "../../client/sandbox/useTier";
import { here, page } from "../../lib/routes/links";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { usePanels } from "../../models/extensions/usePanels";
import { navigation } from "../../workbench/navigation/navigation";
import { detectActivations, extensionPath } from "../../workbench/views/registry";
import ChatAskChild from "../chat/panel/asks/ChatAskChild.vue";
import AskExtensionLine from "./AskExtensionLine.vue";
import AskNeedLine from "./AskNeedLine.vue";
import AskOwnLine from "./AskOwnLine.vue";
import { asksClaim } from "./askSources";
import { ASK_FACETS, type AskItem, type FacetTally, nextAfter } from "./asksList";
import { useAsks } from "./useAsks";

const t = useT();
const route = useRoute();
const router = useRouter();
const now = useNow(true, 60_000);
const { mobile } = useDevice();
const { canReview, canShip } = useTier();

const { items, ordered, tallies, sections } = useAsks();
const total = computed(() => items.value.length);

// The picked filter lives in the address (`?filter=`), so a link can open on it, and is remembered across visits; one
// with nothing in it now falls back to every ask.
const filterQuery = computed<string>({
    get: () => ASK_FACETS.find((known) => known === route.query[`filter`]) ?? ``,
    set: (value) => void router.replace({ query: { ...route.query, filter: value === `` ? undefined : value } }),
});
const picked = useRailMemory(`asks.filter`, filterQuery, () => tallies.value.map((tally) => tally.facet));
const facet = computed<AskFacet | undefined>(() => tallies.value.find((tally) => tally.facet === picked.value)?.facet);
const many = computed(() => tallies.value.length > 1);

const inView = computed(() => (facet.value === undefined ? ordered.value : ordered.value.filter((item) => item.facet === facet.value)));
const groups = computed(() => sections(inView.value));

// THE ONE OPEN ASK, named in the address (`?ask=`) so a link opens on it and Back closes it. Answered, withdrawn or
// released, it leaves the list and the one that took its place opens, which is how a queue of five is cleared in five
// answers.
const openKey = computed(() => {
    const named = flattenQuery(route.query)[`ask`];
    return named === `` ? undefined : named;
});
const setOpen = (key: string | undefined): void => void router.replace({ query: { ...route.query, ask: key } });
// The open ask is drawn from the first frame, however far down: the page opens scrolled to it.
const leastOf = (listed: readonly AskItem[]): number => listed.findIndex((item) => item.key === openKey.value) + 1;
const toggle = (key: string): void => setOpen(openKey.value === key ? undefined : key);
watch(inView, (after, before) => {
    const gone = openKey.value;
    if (gone === undefined || after.some((item) => item.key === gone)) {
        return;
    }
    setOpen(nextAfter(before, after, gone));
});

// What a conversation's ask a reader may answer, as on the board's card: a permission's Allow once and Skip.
const answers = computed(() => canReview.value);

// Each source's own view, as its tile was (its glyph, its name, its address): one glyph each at the top, where what was
// approved is scheduled, edited and looked back on.
const { panels } = usePanels();
const { capabilities } = useCapabilities();
const boards = computed(() =>
    detectActivations(panels.value, capabilities.value)
        .filter(({ owner, extension }) => asksClaim(owner, extension.id))
        .map((active) => ({
            key: `${active.owner}\n${active.extension.id}\n${active.activation.key}`,
            label: active.activation.title,
            // SAFETY: Activation.icon is an open string in the extension API, trusted to name an app icon, as the rail's tiles read it (sectionTiles.ts).
            icon: (active.activation.icon ?? `external-link`) as IconName,
            to: extensionPath(active.extension, active.activation),
        })),
);
const boardLabel = (item: Extract<AskItem, { source: `extension` }>): string =>
    boards.value.find((board) => board.key.startsWith(`${item.entry.owner}\n${item.entry.source.view}\n`))?.label ?? item.entry.source.view;

// The standing answers, every yes already given: the exceptions to the guardrails' posture, and what conversations were
// allowed past their fences. Each is its own page's; here they are a glyph away.
const standing = computed(() =>
    canShip.value
        ? [
              { key: `exceptions`, label: t(`asks.standing.exceptions`), icon: `approvals` as const, to: here(page.sandboxSettings(`guardrails`)) },
              {
                  key: `allowed`,
                  label: t(`asks.standing.allowed`),
                  icon: `shield` as const,
                  to: here(page.sandboxSettings(`access`, { query: { section: `allowed` } })),
              },
          ]
        : [],
);

// Both, named in words behind one ⋯ on a phone, beside the filter: three glyphs there said nothing and took a line.
const doors = computed((): ActionItem[] => [
    ...boards.value.map(({ key, label, icon, to }) => ({ id: key, label, icon, run: () => void navigation().push(to) })),
    ...standing.value.map(({ key, label, icon, to }) => ({ id: key, label, icon, run: () => void navigation().push(to) })),
]);

// The rail: every ask at once (pinned), then each filter with how many it holds, in the warning's ink while an agent
// stands still on one and the danger's while one already broke.
const railGroups = computed<NavGroup<FacetTally>[]>(() => [{ key: `facets`, items: tallies.value }]);
const facetLabel = (key: AskFacet): string => t(`asks.facet.${key}`);
const FACET_ICONS = {
    questions: `comments`,
    connections: `key`,
    actions: `send`,
    queued: `clock`,
    people: `users`,
    sandbox: `box`,
} as const satisfies Record<AskFacet, IconName>;
const ink = (tally: { readonly blocking: boolean; readonly broken: boolean }): string =>
    tally.broken ? `text-danger` : tally.blocking ? `text-warning` : `text-subtle`;
const options = computed<PickerOptions<string>>(() => [
    { options: [{ value: ``, label: t(`asks.all`), description: String(total.value), icon: `check-square` }] },
    {
        options: tallies.value.map((tally) => ({
            value: tally.facet,
            label: facetLabel(tally.facet),
            description: String(tally.total),
            icon: FACET_ICONS[tally.facet],
        })),
    },
]);
const allInk = computed(() => ink({ blocking: tallies.value.some((tally) => tally.blocking), broken: tallies.value.some((tally) => tally.broken) }));
</script>

<template>
    <SplitView :title="t(`asks.title`)" scroll="page" :scroll-key="picked">
        <template v-if="!mobile || !many" #actions>
            <OverflowActions v-if="mobile" :actions="doors" :header="t(`asks.title`)" />
            <PageAction
                v-for="board in mobile ? [] : boards"
                :key="board.key"
                quiet
                :icon="board.icon"
                :label="t(`asks.openIn`, { view: board.label })"
                @click="navigation().push(board.to)"
            />
            <PageAction v-for="link in mobile ? [] : standing" :key="link.key" quiet :icon="link.icon" :label="link.label" @click="navigation().push(link.to)" />
        </template>

        <template v-if="many" #rail>
            <div v-if="mobile" class="flex items-center gap-2">
                <Picker
                    v-model="picked"
                    :options="options"
                    :aria-label="t(`asks.filters`)"
                    :header="t(`asks.filters`)"
                    class="min-w-0 flex-1 text-xs"
                />
                <OverflowActions :actions="doors" :header="t(`asks.title`)" />
            </div>
            <NavRail v-else :aria-label="t(`asks.filters`)" :groups="railGroups">
                <template #pinned>
                    <Row
                        as="button"
                        density="dense"
                        icon="check-square"
                        :title="t(`asks.all`)"
                        :selected="facet === undefined"
                        class="rounded-md"
                        @click="picked = ``"
                    >
                        <template #meta>
                            <span :class="allInk">{{ total }}</span>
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
                            <span :class="ink(tally)">{{ tally.total }}</span>
                        </template>
                    </Row>
                </template>
            </NavRail>
        </template>

        <template #detail>
            <EmptyState v-if="inView.length === 0" icon="check-circle" :title="t(`asks.empty`)" :line="t(`asks.emptyLine`)" />
            <!-- The dock's own measures (chat.css `.chat-dock`), so a line here is the line its conversation's dock draws. -->
            <div v-else class="chat-dock chat-dock-listed @container flex max-w-read flex-col gap-5">
                <Section
                    v-for="section in groups"
                    :key="section.group"
                    :label="t(`asks.group.${section.group}`)"
                    :tone="section.group === `blocking` ? `warning` : `neutral`"
                >
                    <ListFill :least="leastOf(section.items)">
                        <template v-for="item in section.items" :key="item.key">
                            <AskNeedLine
                                v-if="item.source === `need`"
                                :item="item"
                                :open="openKey === item.key"
                                :now="now"
                                @toggle="toggle(item.key)"
                            />
                            <ChatAskChild
                                v-else-if="item.source === `chat`"
                                :agent-id="item.agentId"
                                :kind="item.waits"
                                :can-drive="answers"
                                :ask-key="item.key"
                            />
                            <AskExtensionLine
                                v-else-if="item.source === `extension`"
                                :item="item"
                                :open="openKey === item.key"
                                :now="now"
                                :label="boardLabel(item)"
                                @toggle="toggle(item.key)"
                            />
                            <AskOwnLine v-else :item="item" :now="now" />
                        </template>
                    </ListFill>
                </Section>
            </div>
        </template>
    </SplitView>
</template>
