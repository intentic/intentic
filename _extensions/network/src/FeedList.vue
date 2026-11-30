<!-- The feed: best curator score first, then newest; each item says which source it came from, and wears a badge only when
     its proof says something (signed, or a signature that failed). -->
<script setup lang="ts">
import { Button, Icon, Row, RowGroup, RowNote, SkeletonRows, StatusBadge, timeAgo, useNow } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "./i18n.js";
import type { Item, Source } from "./wire";

const { items, sources, uncurated, canWrite, curating, reading } = defineProps<{
    items: readonly Item[];
    sources: readonly Source[];
    uncurated: number;
    canWrite: boolean;
    curating: boolean;
    reading: boolean;
}>();
const emit = defineEmits<{ curate: []; starter: []; sources: [] }>();
const now = useNow();

const labels = computed(() => new Map(sources.map((source) => [source.id, source.label])));
const enabled = computed(() => sources.filter((source) => source.enabled).length);

// A signed item says so, and one whose signature failed says that louder; unsigned is what most feeds are, so it says
// nothing.
interface ProofBadge {
    readonly variant: `success` | `danger`;
    readonly label: string;
}
const proofOf = (item: Item): ProofBadge | undefined => {
    if (item.verification === `signature-valid`) {
        return { variant: `success`, label: t(`feed.signed`) };
    }
    return item.verification === `signature-invalid` ? { variant: `danger`, label: t(`feed.invalid`) } : undefined;
};

// A Nostr author is named by a bare key; the source's own name says more than 64 hex digits.
const KEY = /^[0-9a-f]{64}$/u;
const descriptionOf = (item: Item): string => {
    const record = item.record;
    const source = labels.value.get(item.sourceId) ?? record.sdPublisher.name.replace(`intentic.network/`, ``);
    const author = record.author?.name ?? ``;
    const by = author === `` || author === source || KEY.test(author) ? `` : ` · ${author}`;
    const when = timeAgo(record.datePublished === undefined ? item.fetchedAt : Date.parse(record.datePublished), { now: now.value });
    const summary = item.summary ?? (record.text ?? record.articleBody ?? ``).slice(0, 220);
    return `${source}${by} · ${when}${summary === `` ? `` : ` — ${summary}`}`;
};

const open = (item: Item): void => {
    const url = item.record.url ?? item.nativeUrl;
    if (url !== undefined) {
        window.open(url, `_blank`, `noopener`);
    }
};
</script>

<template>
    <RowGroup :label="enabled === 0 ? undefined : t(`feed.fromSources`, { count: enabled }, enabled)">
        <template #actions>
            <Button
                v-if="canWrite && uncurated > 0"
                :label="t(`feed.curate`, { count: uncurated }, uncurated)"
                size="small"
                tier="quiet"
                :loading="curating"
                @click="emit(`curate`)"
            >
                <template #icon><Icon name="sparkles" class="text-2xs" /></template>
            </Button>
        </template>
        <Row
            v-for="item in items"
            :key="item.id"
            :title="item.record.headline || t(`feed.untitled`)"
            :description="descriptionOf(item)"
            as="button"
            interactive
            @click="open(item)"
        >
            <template #meta>
                <span v-if="item.score !== null" class="text-2xs text-muted tabular-nums">{{ Math.round(item.score) }}</span>
                <StatusBadge v-for="label in item.labels.slice(0, 3)" :key="label" variant="info" :label="label" size="sm" />
                <StatusBadge v-if="proofOf(item) !== undefined" :variant="proofOf(item)!.variant" :label="proofOf(item)!.label" size="sm" />
            </template>
        </Row>
        <template v-if="items.length === 0">
            <template v-if="reading">
                <RowNote role="status">{{ t(`feed.reading`, { count: enabled }, enabled) }}</RowNote>
                <SkeletonRows :rows="4" description />
            </template>
            <RowNote v-else-if="sources.length === 0" variant="empty" class="flex flex-col items-center gap-2">
                <span class="text-sm">{{ t(`feed.noSources`) }}</span>
                <span class="text-2xs text-subtle">{{ t(`sources.starterHint`) }}</span>
                <div class="flex gap-2">
                    <Button v-if="canWrite" :label="t(`sources.starter`)" size="small" tier="accent" @click="emit(`starter`)" />
                    <Button :label="t(`feed.chooseSources`)" size="small" tier="boring" @click="emit(`sources`)" />
                </div>
            </RowNote>
            <RowNote v-else variant="empty" class="flex flex-col items-center gap-2">
                <span class="text-sm">{{ t(`feed.empty`) }}</span>
                <Button :label="t(`feed.chooseSources`)" size="small" tier="quiet" @click="emit(`sources`)" />
            </RowNote>
        </template>
    </RowGroup>
</template>
