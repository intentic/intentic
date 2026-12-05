<!-- This sandbox's own log: write a post, an article or a blog post (it goes to Approvals first), see what waits for a
     yes, what its intentic-network/2 log holds and where anyone reads and verifies it, withdraw an entry, and the
     intentic-network/1 log it published to before, still readable. -->
<script setup lang="ts">
import { Button, InfoHint, Row, RowGroup, RowNote, SegmentedControl, StatusBadge, timeAgo, ui, useNow } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "./i18n.js";
import type { PublishedEntry, Publishing } from "./wire";

type Kind = `SocialMediaPosting` | `Article` | `BlogPosting`;
const { publishing, canWrite, busy } = defineProps<{ publishing: Publishing; canWrite: boolean; busy: boolean }>();
const emit = defineEmits<{
    publish: [type: Kind, headline: string, text: string, keywords: readonly string[]];
    // An entry of the intentic-network/2 log, and one of the intentic-network/1 log.
    retract: [seq: number];
    withdraw: [seq: number];
}>();
const now = useNow();

const type = ref<Kind>(`SocialMediaPosting`);
const types = computed(() => [
    { value: `SocialMediaPosting` as const, label: t(`published.post`) },
    { value: `Article` as const, label: t(`published.article`) },
    { value: `BlogPosting` as const, label: t(`published.blogPost`) },
]);
// What a person may take back: what they wrote (the node keeps its catalog, and reactions are the agent's tools').
const AUTHORED: ReadonlySet<string> = new Set([`SocialMediaPosting`, `Article`, `BlogPosting`, `Comment`, `Person`]);
const headline = ref(``);
const text = ref(``);
const keywords = ref(``);

const submit = (): void => {
    if (text.value.trim() === ``) {
        return;
    }
    const words = keywords.value.split(`,`).map((word) => word.trim()).filter((word) => word !== ``);
    emit(`publish`, type.value, headline.value.trim(), text.value.trim(), words);
    headline.value = ``;
    text.value = ``;
    keywords.value = ``;
};

// A withdrawal reads as the earlier log's does: what it took back by number, when that entry is listed, else its key.
const titleOf = (row: PublishedEntry): string => {
    if (row.op === `del`) {
        return t(`published.tombstone`);
    }
    return row.erased ? t(`published.withdrawn`) : (row.headline ?? row.type);
};

const describe = (row: PublishedEntry): string => {
    const when = timeAgo(Date.parse(row.at), { now: now.value });
    if (row.op === `del`) {
        const taken = publishing.published.find((other) => other.key === row.key && other.op === `put` && other.seq < row.seq);
        return taken === undefined ? t(`published.removedNote`, { key: row.key, when }) : t(`published.withdrawNote`, { seq: taken.seq, when });
    }
    const replaced = row.current || row.erased ? `` : ` · ${t(`published.replaced`)}`;
    return `#${row.seq} · ${row.type} · ${when}${replaced}`;
};

const describeEarlier = (row: Publishing[`earlier`][`published`][number]): string => {
    const when = timeAgo(Date.parse(row.publishedAt), { now: now.value });
    if (row.tombstoneOf !== null) {
        return t(`published.withdrawNote`, { seq: row.tombstoneOf, when });
    }
    return `#${row.seq} · ${row.type ?? ``} · ${when}`;
};
</script>

<template>
    <div class="flex flex-col gap-4">
        <RowGroup v-if="canWrite" :label="t(`published.compose`)">
            <RowNote variant="block"><div class="flex flex-col gap-2">
                <SegmentedControl v-model="type" :options="types" size="xs" :aria-label="t(`published.kind`)" />
                <input v-if="type !== `SocialMediaPosting`" v-model="headline" :class="ui.input({ size: `sm` })" :placeholder="t(`published.headline`)" maxlength="300" />
                <textarea v-model="text" :class="ui.input({}, `min-h-24`)" :placeholder="t(`published.text`)" maxlength="20000" />
                <input v-model="keywords" :class="ui.input({ size: `sm` })" :placeholder="t(`published.keywords`)" />
                <div class="flex items-center gap-3">
                    <Button class="shrink-0" :label="t(`published.submit`)" size="small" tier="accent" :loading="busy" :disabled="text.trim() === ``" @click="submit" />
                    <span class="text-2xs text-subtle">{{ t(`published.approvalNote`) }}</span>
                </div>
            </div></RowNote>
        </RowGroup>

        <RowGroup v-if="publishing.waiting.length > 0" :label="t(`published.waiting`)">
            <Row
                v-for="draft in publishing.waiting"
                :key="draft.id"
                :title="draft.headline"
                :description="draft.kind === `publish` ? t(`published.waitingPublish`, { when: timeAgo(draft.createdAt, { now }) }) : t(`published.waitingWithdraw`, { when: timeAgo(draft.createdAt, { now }) })"
            >
                <template #meta>
                    <StatusBadge v-if="draft.cosign === `required`" variant="warning" :label="t(`published.passkeyRequired`)" size="sm" />
                </template>
            </Row>
        </RowGroup>

        <RowGroup :label="t(`published.title`, { count: publishing.size }, publishing.size)">
            <template #info>
                <a v-if="publishing.logUrl" :href="publishing.logUrl" target="_blank" rel="noopener" class="text-2xs text-muted underline">{{ t(`published.publicLog`) }}</a>
            </template>
            <Row v-for="row in publishing.published" :key="row.seq" :title="titleOf(row)" :description="describe(row)">
                <template #meta>
                    <StatusBadge v-if="row.cosigned" variant="success" :label="t(`published.cosigned`)" size="sm" />
                </template>
                <template v-if="canWrite && row.current && AUTHORED.has(row.type)" #control>
                    <Button :label="t(`published.withdraw`)" size="small" tier="quiet" :disabled="busy" @click="emit(`retract`, row.seq)" />
                </template>
            </Row>
            <RowNote v-if="publishing.published.length === 0">{{ t(`published.empty`) }}</RowNote>
        </RowGroup>

        <RowGroup v-if="publishing.earlier.size > 0" :label="t(`published.earlier`, { count: publishing.earlier.size }, publishing.earlier.size)">
            <template #info>
                <span class="flex items-center gap-2">
                    <InfoHint :label="t(`published.earlierTitle`)">
                        <span class="block text-sm font-medium text-content">{{ t(`published.earlierTitle`) }}</span>
                        <span class="mt-1 block text-xs text-muted">{{ t(`published.earlierNote`) }}</span>
                    </InfoHint>
                    <a v-if="publishing.earlier.catalogUrl" :href="publishing.earlier.catalogUrl" target="_blank" rel="noopener" class="text-2xs text-muted underline">{{ t(`published.publicLink`) }}</a>
                </span>
            </template>
            <Row v-for="row in publishing.earlier.published" :key="row.seq" :title="row.withdrawn ? t(`published.withdrawn`) : (row.headline ?? t(`published.tombstone`))" :description="describeEarlier(row)">
                <template #meta>
                    <StatusBadge v-if="row.cosigned" variant="success" :label="t(`published.cosigned`)" size="sm" />
                </template>
                <template v-if="canWrite && !row.withdrawn && row.tombstoneOf === null" #control>
                    <Button :label="t(`published.withdraw`)" size="small" tier="quiet" :disabled="busy" @click="emit(`withdraw`, row.seq)" />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
