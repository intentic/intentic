<!-- THE READING COLUMN: the order and search above, then one surface of cards separated by hairlines, read page by page as
     the reader nears the end. What a poll brings while someone reads is counted in a pill at the top instead of pushing
     the list down under them. j and k move between cards, Enter opens one, `/` searches. -->
<script setup lang="ts">
import { Button, Icon, RowNote } from "@intentic/extension-ui";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { t } from "../i18n.js";
import type { FeedOrder, Item, Source } from "../wire";
import EnvelopeCard from "./EnvelopeCard.vue";
import EnvelopePanel from "./EnvelopePanel.vue";
import FeedSkeleton from "./FeedSkeleton.vue";
import FeedToolbar from "./FeedToolbar.vue";
import { type FeedSelection, useFeed } from "./useFeed";

const { selection, sources, uncurated, canWrite, reading, curating } = defineProps<{
    selection: FeedSelection;
    sources: readonly Source[];
    uncurated: number;
    canWrite: boolean;
    reading: boolean;
    curating: boolean;
}>();
const emit = defineEmits<{ order: [order: FeedOrder]; query: [q: string]; scope: [scope: string]; curate: []; starter: []; sources: [] }>();

const { pages, items, fresh, showFresh, replace } = useFeed(() => selection, () => reading);
const byId = computed(() => new Map(sources.map((source) => [source.id, source])));
const enabled = computed(() => sources.filter((source) => source.enabled).length);
const narrowed = computed(() => selection.scope !== `all` || selection.q.trim() !== ``);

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

// j / k between cards, as feed readers do; never while typing, and only while focus is on the feed (or nowhere), so the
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

        <div class="overflow-hidden rounded-xl bg-card shadow-sm">
            <div v-if="selection.order === `top` && canWrite && uncurated > 0" class="flex items-center gap-3 border-b border-line-subtle bg-primary-tint px-4 py-2 text-xs text-content">
                <Icon name="sparkles" class="shrink-0 text-primary-500" />
                <span class="min-w-0 flex-1">{{ t(`stream.unranked`, { count: uncurated }, uncurated) }}</span>
                <Button :label="t(`stream.rank`)" size="small" tier="boring" :loading="curating" @click="emit(`curate`)" />
            </div>

            <div role="feed" :aria-busy="pages.isFetching.value" :aria-label="t(`feedTitle`)" class="divide-y divide-line-subtle">
                <EnvelopeCard
                    v-for="(item, index) in items"
                    :key="item.id"
                    :item="item"
                    :source="byId.get(item.sourceId)"
                    :position="index + 1"
                    :size="items.length"
                    @envelope="opened = item"
                    @topic="(label) => emit(`scope`, `topic:${label}`)"
                />
            </div>

            <template v-if="items.length === 0">
                <FeedSkeleton v-if="pages.isPending.value" />
                <template v-else-if="reading">
                    <RowNote role="status">{{ t(`stream.reading`, { count: enabled }, enabled) }}</RowNote>
                    <FeedSkeleton :cards="3" />
                </template>
                <RowNote v-else-if="sources.length === 0" variant="empty" class="flex flex-col items-center gap-2">
                    <span class="text-sm">{{ t(`stream.noSources`) }}</span>
                    <span class="text-2xs text-subtle">{{ t(`sources.starterHint`) }}</span>
                    <div class="flex gap-2">
                        <Button v-if="canWrite" :label="t(`sources.starter`)" size="small" tier="accent" @click="emit(`starter`)" />
                        <Button :label="t(`stream.chooseSources`)" size="small" tier="boring" @click="emit(`sources`)" />
                    </div>
                </RowNote>
                <RowNote v-else-if="narrowed" variant="empty" class="flex flex-col items-center gap-2">
                    <span class="text-sm">{{ t(`stream.noMatch`) }}</span>
                    <Button :label="t(`stream.clear`)" size="small" tier="quiet" @click="emit(`scope`, ``), emit(`query`, ``)" />
                </RowNote>
                <RowNote v-else variant="empty" class="flex flex-col items-center gap-2">
                    <span class="text-sm">{{ t(`stream.empty`) }}</span>
                    <Button :label="t(`stream.chooseSources`)" size="small" tier="quiet" @click="emit(`sources`)" />
                </RowNote>
            </template>

            <FeedSkeleton v-if="pages.isFetchingNextPage.value" :cards="2" />
            <p v-else-if="items.length > 0 && !pages.hasNextPage.value" class="border-t border-line-subtle px-4 py-3 text-center text-2xs text-subtle">{{ t(`stream.end`) }}</p>
            <div ref="end" aria-hidden="true"></div>
        </div>

        <EnvelopePanel v-if="opened !== undefined" v-model:open="panelOpen" :item="opened" :source="byId.get(opened.sourceId)" :can-write="canWrite" @updated="updated" />
    </div>
</template>
