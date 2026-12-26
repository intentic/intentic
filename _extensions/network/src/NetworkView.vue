<!-- The Network's rail view: the feed alone. An index of what it shows (everything, a kind, the signed, a source, a topic)
     beside one reading column of envelopes (feed/). What it reads, who it follows, what it publishes and how it curates
     are configuration, on the sandbox's Settings (NetworkSettingsView.vue). The order, the scope and the search live in
     the address, so what is on screen can be linked. -->
<script setup lang="ts">
import { Button, Icon, messageOr, NoticeStack, type NoticeModel, SkeletonRows, SplitView } from "@intentic/extension-ui";
import { computed } from "vue";
import FeedRail from "./feed/FeedRail.vue";
import FeedSkeleton from "./feed/FeedSkeleton.vue";
import FeedStream from "./feed/FeedStream.vue";
import type { FeedSelection } from "./feed/useFeed";
import { host } from "./host";
import { t } from "./i18n.js";
import { diagnose, failingSources } from "./diagnosis";
import { CURATE, curateNow } from "./curation";
import { useNetwork } from "./useNetwork";
import { FeedOrderSchema, FeedScopeSchema, type FeedOrder } from "./wire";

const { snapshot, refresh, starter } = useNetwork();

const data = computed(() => snapshot.data.value);
const failing = computed(() => failingSources(data.value?.sources ?? []));
const pressError = computed(() => [refresh, starter].map((press) => press.error.value).find((error) => error !== null));

// The address is the view's state: `?order=latest`, `?scope=source:<id>`, `?q=words`; the defaults leave it bare.
const query = (): Readonly<Record<string, string>> => host().route.query();
const selection = computed<FeedSelection>(() => {
    const order = FeedOrderSchema.safeParse(query()[`order`]);
    const scope = FeedScopeSchema.safeParse(query()[`scope`]);
    return { order: order.success ? order.data : `top`, scope: scope.success ? scope.data : `all`, q: query()[`q`] ?? `` };
});
const setOrder = (order: FeedOrder): void => host().route.setQuery({ order: order === `top` ? undefined : order });
const setQuery = (q: string): void => host().route.setQuery({ q: q.trim() === `` ? undefined : q });
// The rail writes `` for everything, so the bare address is everything.
const railScope = computed({
    get: () => (selection.value.scope === `all` ? `` : selection.value.scope),
    set: (scope: string) => host().route.setQuery({ scope: scope === `` || scope === `all` ? undefined : scope }, { push: true }),
});

// Both at once: each change is made to the address as it stands, so of two in a row the first is lost.
const showEverything = (): void => host().route.setQuery({ scope: undefined, q: undefined });

// The sandbox's Settings page, on this extension's section. The Sources tab leads with what can't be read, so the
// warning's press lands on the fix.
const openSettings = (): void => {
    const api = host();
    api.navigate(api.links.sandboxSettings(`network`, { query: { section: `sources` } }));
};

// One source is named, with why in a sentence; several are counted and named in the detail.
const failingNotice = computed<NoticeModel | undefined>(() => {
    const [first, ...rest] = failing.value;
    if (first === undefined) {
        return undefined;
    }
    const action = { label: t(`view.seeWhy`), run: openSettings };
    if (rest.length === 0) {
        return { tone: `warning`, title: t(`view.failingOne`, { name: first.label }), detail: t(`diagnosis.${diagnose(first.lastError ?? ``)}.reason`), action };
    }
    return { tone: `warning`, title: t(`view.failing`, { count: failing.value.length }, failing.value.length), detail: failing.value.map((source) => source.label).join(`, `), action };
});

const notices = computed<readonly (NoticeModel | undefined)[]>(() => [
    snapshot.error.value === null ? undefined : { tone: `danger`, title: t(`view.couldNotRead`), detail: messageOr(snapshot.error.value, ``) },
    pressError.value === undefined ? undefined : { tone: `danger`, title: t(`view.pressFailed`), detail: messageOr(pressError.value, ``) },
    failingNotice.value,
]);

const curate = host().operations.use(CURATE());
const curateNotice = computed<NoticeModel | undefined>(() => {
    const failure = curate.failure.value;
    return failure === undefined ? undefined : { tone: `danger`, title: failure.title, detail: failure.detail };
});
</script>

<template>
    <SplitView :title="t(`feedTitle`)" scroll="page" :scroll-key="railScope">
        <template #actions>
            <Button v-if="data?.canWrite && data.sources.length > 0" :label="t(`view.refresh`)" size="small" tier="boring" :loading="refresh.isPending.value || data.reading" @click="refresh.mutate(undefined)">
                <template #icon><Icon name="refresh" class="text-2xs" /></template>
            </Button>
            <Button :label="t(`view.sources`)" size="small" tier="quiet" @click="openSettings">
                <template #icon><Icon name="cog" class="text-2xs" /></template>
            </Button>
        </template>

        <template #strips>
            <NoticeStack :of="[...notices, curateNotice]" />
        </template>

        <!-- Drawn while the snapshot is read too, its rows as placeholders: SplitView settles on docking an index from the slots
             it is first given, so a rail that only appeared with the data would never dock. -->
        <template v-if="data === undefined || data.sources.length > 0" #rail>
            <FeedRail v-if="data !== undefined" v-model="railScope" :counts="data.counts" :sources="data.sources" />
            <div v-else class="flex flex-col gap-0.5" aria-busy="true"><SkeletonRows :rows="6" density="dense" /></div>
        </template>

        <template #detail>
            <div v-if="data === undefined" class="mx-auto flex w-full max-w-read-lg flex-col gap-3" role="status" aria-busy="true">
                <FeedSkeleton />
            </div>
            <FeedStream
                v-else
                :selection="selection"
                :sources="data.sources"
                :uncurated="data.uncurated"
                :can-write="data.canWrite"
                :reading="data.reading"
                :curating="curate.busy.value"
                @order="setOrder"
                @query="setQuery"
                @scope="(scope) => (railScope = scope)"
                @clear="showEverything"
                @curate="curateNow"
                @starter="starter.mutate()"
                @sources="openSettings"
            />
        </template>
    </SplitView>
</template>
