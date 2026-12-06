<!-- What this sandbox publishes: write a post, an article or a blog post (it goes to Approvals first), see what waits
     for a yes, the intentic-network/4 envelopes its author signed and where anyone reads and verifies them (its signed
     catalog), its shelters (where what it publishes is pushed so it can be read while this sandbox sleeps, and where what
     it is sent waits), withdraw one, and what it published before: its intentic-network/3 author and intentic-network/2
     log, read-only, and the intentic-network/1 log, whose entries can still be withdrawn. -->
<script setup lang="ts">
import { Button, InfoHint, Row, RowGroup, RowNote, SegmentedControl, StatusBadge, timeAgo, ui, useNow } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "./i18n.js";
import type { PublishedEntry, Publishing } from "./wire";

type Kind = `SocialMediaPosting` | `Article` | `BlogPosting`;
const { publishing, canWrite, busy } = defineProps<{ publishing: Publishing; canWrite: boolean; busy: boolean }>();
const emit = defineEmits<{
    publish: [type: Kind, headline: string, text: string, keywords: readonly string[]];
    // An envelope of this author's, by its envelope id, and an entry of the intentic-network/1 log, by its position.
    retract: [id: string];
    withdraw: [seq: number];
    // This author's shelters, first preferred: its profile filed with them, for a yes.
    shelters: [urls: readonly string[]];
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

// The shelters as the owner names them: hosts or door addresses, separated by spaces, commas or lines.
const shelterText = ref(publishing.shelters.map((shelter) => shelter.url).join(`\n`));
const shelterWords = computed(() => shelterText.value.split(/[\s,]+/u).filter((word) => word !== ``));
const sheltersChanged = computed(() => shelterWords.value.join(` `) !== publishing.shelters.map((shelter) => shelter.url).join(` `));
const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).host : url);
const describeShelter = (shelter: Publishing[`shelters`][number]): string => {
    const parts = [t(`published.shelters.holds`, { held: shelter.held, known: shelter.known })];
    parts.push(shelter.pushedAt === null ? t(`published.shelters.notPushed`) : t(`published.shelters.pushed`, { when: timeAgo(shelter.pushedAt, { now: now.value }) }));
    if (shelter.pulledAt !== null) {
        parts.push(t(`published.shelters.pulled`, { count: shelter.pulled, when: timeAgo(shelter.pulledAt, { now: now.value }) }, shelter.pulled));
    }
    return parts.join(` · `);
};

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

// The current author's v4 envelopes; the earlier v3 author and v2 log keep their old operation and erasure shape.
type V2Entry = Publishing[`earlier`][`v2`][`published`][number];
type V3Entry = Publishing[`earlier`][`v3`][`published`][number];
type EarlierEntry = Pick<V3Entry, `key` | `type` | `op` | `headline` | `at` | `erased` | `current`>;
type V1Entry = Publishing[`earlier`][`v1`][`published`][number];

const titleOf = (row: PublishedEntry): string => {
    if (row.type === `DeleteAction`) {
        return t(`published.deleteAction`);
    }
    if (row.husk) {
        return row.deleted ? t(`published.huskWithdrawn`) : t(`published.huskReplaced`);
    }
    return row.headline ?? row.type;
};
const titleOfEarlier = (row: EarlierEntry): string => {
    if (row.op === `del`) {
        return t(`published.tombstone`);
    }
    return row.erased ? t(`published.withdrawn`) : (row.headline ?? row.type);
};

const describe = (index: number): string => {
    const row = publishing.published[index];
    if (row === undefined) {
        return ``;
    }
    const when = timeAgo(Date.parse(row.at), { now: now.value });
    if (row.type === `DeleteAction`) {
        // Newest first: the version a withdrawal names is the next older row at the same record key, when it is listed.
        const taken = row.key === null ? undefined : publishing.published.slice(index + 1).find((other) => other.key === row.key);
        return taken === undefined
            ? t(`published.removedNote`, { key: row.deletes ?? row.key ?? row.id, when })
            : t(`published.withdrawNote`, { seq: taken.n, when });
    }
    const replaced = row.current || row.husk ? `` : ` · ${t(`published.replaced`)}`;
    return `#${row.n} · ${row.type} · ${when}${replaced}`;
};

// A withdrawal in either earlier log reads as the v1 log's does: the put it took back (the next older put at its key,
// in a list newest first) by number, when that one is listed, else its key.
const describeEarlierIn = <T extends EarlierEntry>(rows: readonly T[], index: number, numberOf: (row: T) => number): string => {
    const row = rows[index];
    if (row === undefined) {
        return ``;
    }
    const when = timeAgo(Date.parse(row.at), { now: now.value });
    if (row.op === `del`) {
        const taken = rows.slice(index + 1).find((other) => other.key === row.key && other.op === `put`);
        return taken === undefined ? t(`published.removedNote`, { key: row.key, when }) : t(`published.withdrawNote`, { seq: numberOf(taken), when });
    }
    const replaced = row.current || row.erased ? `` : ` · ${t(`published.replaced`)}`;
    return `#${numberOf(row)} · ${row.type} · ${when}${replaced}`;
};
const describeV3 = (index: number): string => describeEarlierIn<V3Entry>(publishing.earlier.v3.published, index, (row) => row.n);
const describeV2 = (index: number): string => describeEarlierIn<V2Entry>(publishing.earlier.v2.published, index, (row) => row.seq);

const describeV1 = (row: V1Entry): string => {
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

        <RowGroup :label="t(`published.shelters.label`)">
            <template #info>
                <InfoHint :label="t(`published.shelters.label`)">
                    <span class="block text-xs text-muted">{{ t(`published.shelters.note`) }}</span>
                </InfoHint>
            </template>
            <Row v-for="shelter in publishing.shelters" :key="shelter.url" :title="hostOf(shelter.url)" :description="describeShelter(shelter)" :tone="shelter.error === null ? undefined : `danger`">
                <template #meta>
                    <StatusBadge v-if="shelter.error === null && shelter.known > 0" :variant="shelter.held >= shelter.known ? `success` : `warning`" :label="shelter.held >= shelter.known ? t(`published.shelters.upToDate`) : t(`published.shelters.behind`)" size="sm" />
                </template>
                <template v-if="shelter.error !== null" #below>
                    <p class="break-all text-2xs text-danger">{{ shelter.error }}</p>
                </template>
            </Row>
            <RowNote v-if="publishing.shelters.length === 0">{{ t(`published.shelters.none`) }}</RowNote>
            <RowNote v-if="canWrite && publishing.author" variant="block"><div class="flex flex-wrap items-start gap-2">
                <textarea v-model="shelterText" :class="ui.input({ size: `sm` }, `min-h-10 min-w-64 flex-1 font-mono`)" :placeholder="t(`published.shelters.placeholder`)" spellcheck="false" />
                <Button :label="t(`published.shelters.set`)" size="small" tier="quiet" :disabled="busy || !sheltersChanged" @click="emit(`shelters`, shelterWords)" />
            </div></RowNote>
        </RowGroup>

        <RowGroup :label="t(`published.title`, { count: publishing.size }, publishing.size)">
            <template #info>
                <a v-if="publishing.catalogUrl" :href="publishing.catalogUrl" target="_blank" rel="noopener" class="text-2xs text-muted underline">{{ t(`published.publicLink`) }}</a>
            </template>
            <RowNote v-if="publishing.problem" icon="exclamation-triangle" tone="warning">{{ publishing.problem }}</RowNote>
            <Row v-for="(row, index) in publishing.published" :key="row.id" :title="titleOf(row)" :description="describe(index)">
                <template #meta>
                    <StatusBadge v-if="row.cosigned" variant="success" :label="t(`published.cosigned`)" size="sm" />
                </template>
                <template v-if="canWrite && row.current && !row.husk && row.type !== `DeleteAction` && AUTHORED.has(row.type)" #control>
                    <Button :label="t(`published.withdraw`)" size="small" tier="quiet" :disabled="busy" @click="emit(`retract`, row.id)" />
                </template>
            </Row>
            <RowNote v-if="publishing.published.length === 0">{{ t(`published.empty`) }}</RowNote>
            <RowNote v-if="publishing.author"><span class="break-all">{{ t(`published.author`, { author: publishing.author }) }}</span></RowNote>
        </RowGroup>

        <RowGroup v-if="publishing.earlier.v3.size > 0" :label="t(`published.earlier.v3.label`, { count: publishing.earlier.v3.size }, publishing.earlier.v3.size)">
            <template #info>
                <InfoHint :label="t(`published.earlier.v3.title`)">
                    <span class="block text-sm font-medium text-content">{{ t(`published.earlier.v3.title`) }}</span>
                    <span class="mt-1 block text-xs text-muted">{{ t(`published.earlier.v3.note`) }}</span>
                </InfoHint>
            </template>
            <Row v-for="(row, index) in publishing.earlier.v3.published" :key="row.id" :title="titleOfEarlier(row)" :description="describeV3(index)">
                <template #meta>
                    <StatusBadge v-if="row.cosigned" variant="success" :label="t(`published.cosigned`)" size="sm" />
                </template>
            </Row>
            <RowNote v-if="publishing.earlier.v3.author"><span class="break-all">{{ t(`published.earlier.v3.author`, { author: publishing.earlier.v3.author }) }}</span></RowNote>
        </RowGroup>

        <RowGroup v-if="publishing.earlier.v2.size > 0" :label="t(`published.earlier.v2.label`, { count: publishing.earlier.v2.size }, publishing.earlier.v2.size)">
            <template #info>
                <InfoHint :label="t(`published.earlier.v2.title`)">
                    <span class="block text-sm font-medium text-content">{{ t(`published.earlier.v2.title`) }}</span>
                    <span class="mt-1 block text-xs text-muted">{{ t(`published.earlier.v2.note`) }}</span>
                </InfoHint>
            </template>
            <Row v-for="(row, index) in publishing.earlier.v2.published" :key="row.seq" :title="titleOfEarlier(row)" :description="describeV2(index)">
                <template #meta>
                    <StatusBadge v-if="row.cosigned" variant="success" :label="t(`published.cosigned`)" size="sm" />
                </template>
            </Row>
        </RowGroup>

        <RowGroup v-if="publishing.earlier.v1.size > 0" :label="t(`published.earlier.v1.label`, { count: publishing.earlier.v1.size }, publishing.earlier.v1.size)">
            <template #info>
                <span class="flex items-center gap-2">
                    <InfoHint :label="t(`published.earlier.v1.title`)">
                        <span class="block text-sm font-medium text-content">{{ t(`published.earlier.v1.title`) }}</span>
                        <span class="mt-1 block text-xs text-muted">{{ t(`published.earlier.v1.note`) }}</span>
                    </InfoHint>
                    <a v-if="publishing.earlier.v1.catalogUrl" :href="publishing.earlier.v1.catalogUrl" target="_blank" rel="noopener" class="text-2xs text-muted underline">{{ t(`published.publicLink`) }}</a>
                </span>
            </template>
            <Row v-for="row in publishing.earlier.v1.published" :key="row.seq" :title="row.withdrawn ? t(`published.withdrawn`) : (row.headline ?? t(`published.tombstone`))" :description="describeV1(row)">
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
