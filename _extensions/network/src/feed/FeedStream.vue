<!-- THE READING COLUMN: the order and search above, then one row per envelope with a hairline between rows, as X and
     Reddit draw a feed (separate cards spent a gap, a padded surface and a rounded edge on every item and boxed what the
     post quotes inside the card), read page by page as the reader nears the end. A run of one sender (one key, or one
     source's byline) folds after its first two rows into a row that opens it, so a feed that posts thirty times does not
     bury everyone else; a source picked in the index never folds. What a poll brings while someone reads is counted in a
     pill at the top instead of pushing the list down under them. j and k move between rows, Enter opens one, `/`
     searches. -->
<script setup lang="ts">
import { AgentRunButton, Avatar, Button, Icon, RowNote, useAgentRunPick } from "@intentic/extension-ui";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { t } from "../i18n.js";
import { pressOf } from "../curation";
import { host } from "../host";
import { type CuratePress, CURATOR_JOB, type FeedOrder, type Item, type Source } from "../wire";
import EnvelopeCard from "./EnvelopeCard.vue";
import { type Face, present } from "./envelope";
import EnvelopePanel from "./EnvelopePanel.vue";
import FeedSkeleton from "./FeedSkeleton.vue";
import FeedToolbar from "./FeedToolbar.vue";
import { faceOfHash } from "@intentic/sandbox-contract/ids/key-face";
import { type FeedSelection, useFeed } from "./useFeed";

const { selection, sources, uncurated, canWrite, reading, curating } = defineProps<{
    selection: FeedSelection;
    sources: readonly Source[];
    uncurated: number;
    canWrite: boolean;
    reading: boolean;
    curating: boolean;
}>();
const emit = defineEmits<{ order: [order: FeedOrder]; query: [q: string]; scope: [scope: string]; clear: []; curate: [press: CuratePress]; starter: []; sources: [] }>();

const { pages, items, fresh, showFresh, replace } = useFeed(() => selection, () => reading);
const picker = useAgentRunPick(() => host().models, CURATOR_JOB);
const byId = computed(() => new Map(sources.map((source) => [source.id, source])));
const enabled = computed(() => sources.filter((source) => source.enabled).length);
const narrowed = computed(() => selection.scope !== `all` || selection.q.trim() !== ``);

// RUNS OF ONE SENDER: a key is one sender whatever name it claims; an unsigned record is its source and its byline.
type Entry =
    | { readonly kind: `card`; readonly key: string; readonly item: Item; readonly index: number }
    | { readonly kind: `fold`; readonly key: string; readonly run: string; readonly hidden: number; readonly face: Face };
const SHOWN_OF_RUN = 2;
const FOLDS_AT = 2;
const senderOf = (item: Item): string =>
    item.proof.status !== `unsigned` && item.proof.signer !== undefined ? `key:${item.proof.signer}` : `${item.sourceId}:${item.record.author?.name ?? ``}`;
const unfolded = ref<ReadonlySet<string>>(new Set());
const unfold = (run: string): void => {
    unfolded.value = new Set([...unfolded.value, run]);
};
const stream = computed<Entry[]>(() => {
    const folding = !selection.scope.startsWith(`source:`);
    const out: Entry[] = [];
    let start = 0;
    while (start < items.value.length) {
        const sender = senderOf(items.value[start]!);
        let end = start + 1;
        while (end < items.value.length && senderOf(items.value[end]!) === sender) {
            end += 1;
        }
        const run = items.value[start]!.id;
        const fold = folding && end - start - SHOWN_OF_RUN >= FOLDS_AT && !unfolded.value.has(run);
        const shownEnd = fold ? start + SHOWN_OF_RUN : end;
        for (let index = start; index < shownEnd; index += 1) {
            const item = items.value[index]!;
            out.push({ kind: `card`, key: item.id, item, index });
        }
        if (fold) {
            const next = items.value[shownEnd]!;
            out.push({ kind: `fold`, key: `fold:${run}`, run, hidden: end - shownEnd, face: present(next, byId.value.get(next.sourceId)).face });
        }
        start = end;
    }
    return out;
});

const order = computed({ get: () => selection.order, set: (value: FeedOrder) => emit(`order`, value) });
const query = computed({ get: () => selection.q, set: (value: string) => emit(`query`, value) });

// The envelope open in the panel, by id, so a check run again shows its new proof.
const opened = shallowRef<Item | undefined>(undefined);
const panelOpen = computed({ get: () => opened.value !== undefined, set: (open) => (opened.value = open ? opened.value : undefined) });
const updated = (next: Item): void => {
    replace(next);
    opened.value = next;
};

// The next page, when the end of the list comes into view.
const end = ref<HTMLElement | null>(null);
let watcher: IntersectionObserver | undefined;
onMounted(() => {
    watcher = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting) && pages.hasNextPage.value && !pages.isFetchingNextPage.value) {
            void pages.fetchNextPage();
        }
    }, { rootMargin: `800px 0px` });
    if (end.value !== null) {
        watcher.observe(end.value);
    }
});
watch(end, (element, before) => {
    if (before !== null) {
        watcher?.unobserve(before);
    }
    if (element !== null) {
        watcher?.observe(element);
    }
});

// j / k between rows, as feed readers do; never while typing, and only while focus is on the feed (or nowhere), so the
// keys still reach every other pane of the editor.
const column = ref<HTMLElement | null>(null);
const typing = (target: HTMLElement): boolean => target.isContentEditable || target.closest(`input, textarea, select, [role="dialog"], [role="menu"]`) !== null;
const step = (event: KeyboardEvent): void => {
    const target = event.target instanceof HTMLElement ? event.target : undefined;
    const onFeed = target === undefined || target === document.body || column.value?.contains(target) === true;
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented || (event.key !== `j` && event.key !== `k`) || !onFeed || (target !== undefined && typing(target))) {
        return;
    }
    const cards = [...(column.value?.querySelectorAll<HTMLElement>(`[data-envelope]`) ?? [])];
    const at = cards.findIndex((card) => card === document.activeElement || card.contains(document.activeElement));
    const next = cards[Math.min(cards.length - 1, Math.max(0, at === -1 ? 0 : at + (event.key === `j` ? 1 : -1)))];
    if (next !== undefined) {
        event.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: `nearest`, behavior: `smooth` });
    }
};
onMounted(() => document.addEventListener(`keydown`, step));
onBeforeUnmount(() => {
    document.removeEventListener(`keydown`, step);
    watcher?.disconnect();
});

// When a read of the sources ends, the list takes what it brought, as it did while it was filling.
watch(
    () => reading,
    (now, before) => {
        if (before && !now) {
            void pages.refetch();
        }
    },
);

const takeFresh = async (): Promise<void> => {
    await showFresh();
    column.value?.scrollIntoView({ block: `start`, behavior: `smooth` });
};
</script>

<template>
    <div ref="column" class="mx-auto flex w-full max-w-read-lg flex-col gap-3">
        <FeedToolbar v-model:order="order" v-model:query="query" />

        <div v-if="fresh > 0" class="sticky top-2 z-10 flex h-0 justify-center">
            <Button :label="t(`stream.fresh`, { count: fresh }, fresh)" size="small" tier="boring" class="shadow-lg" @click="takeFresh">
                <template #icon><Icon name="arrow-up" /></template>
            </Button>
        </div>

        <div v-if="selection.order === `top` && canWrite && uncurated > 0" class="flex items-center gap-3 rounded-xl bg-primary-tint px-4 py-2 text-xs text-content">
            <Icon name="sparkles" class="shrink-0 text-primary-500" />
            <span class="min-w-0 flex-1">{{ t(`stream.unranked`, { count: uncurated }, uncurated) }}</span>
            <AgentRunButton :label="t(`stream.rank`)" size="small" tier="boring" :loading="curating" :picker @run="emit(`curate`, pressOf(picker))" />
        </div>

        <div role="feed" :aria-busy="pages.isFetching.value" :aria-label="t(`feedTitle`)" class="flex flex-col divide-y divide-line">
            <template v-for="entry in stream" :key="entry.key">
                <EnvelopeCard
                    v-if="entry.kind === `card`"
                    :item="entry.item"
                    :source="byId.get(entry.item.sourceId)"
                    :position="entry.index + 1"
                    :size="items.length"
                    @envelope="opened = entry.item"
                    @topic="(label) => emit(`scope`, `topic:${label}`)"
                />
                <!-- The fold is a row of its own: the sender's face small in the faces' column, what it opens beside it. -->
                <button
                    v-else
                    type="button"
                    class="ui-row-select flex w-full items-center gap-3 px-4 py-2 text-left text-xs font-medium text-muted hover:text-content"
                    @click="unfold(entry.run)"
                >
                    <span class="flex w-10 shrink-0 justify-center" aria-hidden="true"
                        ><Avatar :size="20" :name="entry.face.name" :src="entry.face.image ?? faceOfHash(entry.face.seed)"
                    /></span>
                    <span class="min-w-0 truncate">{{ t(`stream.more`, { count: entry.hidden, name: entry.face.name }, entry.hidden) }}</span>
                </button>
            </template>
            <FeedSkeleton v-if="pages.isFetchingNextPage.value" :cards="2" />
        </div>

        <template v-if="items.length === 0">
            <FeedSkeleton v-if="pages.isPending.value" />
            <template v-else-if="reading">
                <RowNote role="status">{{ t(`stream.reading`, { count: enabled }, enabled) }}</RowNote>
                <FeedSkeleton :cards="3" />
            </template>
            <div v-else>
                <RowNote v-if="sources.length === 0" variant="empty" class="flex flex-col items-center gap-2">
                    <span class="text-sm">{{ t(`stream.noSources`) }}</span>
                    <span class="text-2xs text-subtle">{{ t(`sources.starterHint`) }}</span>
                    <div class="flex gap-2">
                        <Button v-if="canWrite" :label="t(`sources.starter`)" size="small" tier="accent" @click="emit(`starter`)" />
                        <Button :label="t(`stream.chooseSources`)" size="small" tier="boring" @click="emit(`sources`)" />
                    </div>
                </RowNote>
                <RowNote v-else-if="narrowed" variant="empty" class="flex flex-col items-center gap-2">
                    <span class="text-sm">{{ t(`stream.noMatch`) }}</span>
                    <Button :label="t(`stream.clear`)" size="small" tier="quiet" @click="emit(`clear`)" />
                </RowNote>
                <RowNote v-else variant="empty" class="flex flex-col items-center gap-2">
                    <span class="text-sm">{{ t(`stream.empty`) }}</span>
                    <Button :label="t(`stream.chooseSources`)" size="small" tier="quiet" @click="emit(`sources`)" />
                </RowNote>
            </div>
        </template>

        <p v-if="items.length > 0 && !pages.hasNextPage.value && !pages.isFetchingNextPage.value" class="py-2 text-center text-2xs text-subtle">
            {{ t(`stream.end`) }}
        </p>
        <div ref="end" aria-hidden="true"></div>

        <EnvelopePanel v-if="opened !== undefined" v-model:open="panelOpen" :item="opened" :source="byId.get(opened.sourceId)" :can-write="canWrite" @updated="updated" />
    </div>
</template>
