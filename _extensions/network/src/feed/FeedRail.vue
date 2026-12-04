<!-- What the feed shows, as an index: everything, a kind, only what is signed, one source, or one topic the curator
     labelled. Each row says how many items it holds; a source that cannot be read wears a red point. A source wears the
     face its own cards do: a Nostr key its key's face, a publication its logo, or a face drawn for it when it has none.
     On a phone, a picker. -->
<script setup lang="ts">
import { Avatar, type IconName, type NavGroup, NavRail, Picker, type PickerOptions, Row, useDevice, useRailMemory } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../i18n.js";
import type { FeedCounts, FeedScope, Source } from "../wire";
import { pictureOf } from "./envelope";
import { faceOfHash, identityHash } from "@intentic/sandbox-contract/ids/key-face";

const { counts, sources } = defineProps<{ counts: FeedCounts; sources: readonly Source[] }>();
const selected = defineModel<string>({ required: true });

interface ScopeRow {
    readonly key: FeedScope | ``;
    readonly label: string;
    readonly count: number;
    readonly icon?: IconName;
    readonly source?: Source;
    readonly failing?: boolean;
}

const pinned = computed<ScopeRow[]>(() => [
    { key: ``, label: t(`rail.all`), icon: `globe`, count: counts.all },
    { key: `posts`, label: t(`rail.posts`), icon: `comments`, count: counts.posts },
    { key: `articles`, label: t(`rail.articles`), icon: `file`, count: counts.articles },
    { key: `signed`, label: t(`rail.signed`), icon: `shield`, count: counts.signed },
]);
const sourceRows = computed<ScopeRow[]>(() =>
    sources.map((source) => ({ key: `source:${source.id}`, label: source.label, count: counts.sources[source.id] ?? 0, source, failing: source.enabled && source.lastError !== null })),
);
const topicRows = computed<ScopeRow[]>(() => counts.topics.map((topic) => ({ key: `topic:${topic.label}`, label: `#${topic.label}`, count: topic.count })));
const groups = computed<NavGroup<ScopeRow>[]>(() => [
    { key: `sources`, label: t(`rail.sources`), items: sourceRows.value },
    ...(topicRows.value.length === 0 ? [] : [{ key: `topics`, label: t(`rail.topics`), items: topicRows.value }]),
]);

// A Nostr source followed by its hex key wears that key's face; one followed by npub keeps its picture, since the key's
// face is drawn from its bytes and the npub is not decoded here.
const HEX_KEY = /^[0-9a-f]{64}$/u;
const faceOf = (source: Source): string => {
    if (source.kind === `nostr` && HEX_KEY.test(source.address)) {
        return faceOfHash(identityHash(source.address));
    }
    return pictureOf(source.icon ?? undefined) ?? faceOfHash(identityHash(source.id));
};

// The last scope read, put back when the feed opens on its bare address; never one that no longer exists.
const picked = useRailMemory(`network.scope`, selected, () => [...pinned.value, ...sourceRows.value, ...topicRows.value].map((row) => row.key));

const { mobile } = useDevice();
const options = computed<PickerOptions<string>>(() => [
    { options: pinned.value.map((row) => ({ value: row.key, label: row.label, description: String(row.count), icon: row.icon })) },
    { label: t(`rail.sources`), options: sourceRows.value.map((row) => ({ value: row.key, label: row.label, description: String(row.count) })) },
    ...(topicRows.value.length === 0 ? [] : [{ label: t(`rail.topics`), options: topicRows.value.map((row) => ({ value: row.key, label: row.label, description: String(row.count) })) }]),
]);
</script>

<template>
    <Picker v-if="mobile" v-model="picked" :options="options" :aria-label="t(`rail.label`)" :header="t(`rail.show`)" class="w-full text-xs" />

    <NavRail v-else :aria-label="t(`rail.label`)" :groups="groups">
        <template #pinned>
            <div class="flex flex-col gap-0.5">
                <Row
                    v-for="row in pinned"
                    :key="row.key"
                    as="button"
                    density="dense"
                    :icon="row.icon"
                    :title="row.label"
                    :selected="picked === row.key"
                    class="rounded-md"
                    @click="picked = row.key"
                >
                    <template #meta><span class="tabular-nums">{{ row.count }}</span></template>
                </Row>
            </div>
        </template>

        <template #row="{ item: row }">
            <Row
                :key="row.key"
                as="button"
                density="dense"
                :title="row.label"
                :selected="picked === row.key"
                class="rounded-md"
                :class="row.source !== undefined && !row.source.enabled ? `opacity-60` : ``"
                @click="picked = row.key"
            >
                <template v-if="row.source !== undefined" #lead="{ mark }">
                    <Avatar :size="mark" :name="row.source.label" :src="faceOf(row.source)" />
                </template>
                <template #meta>
                    <span v-if="row.failing" v-tooltip.bottom="row.source?.lastError ?? t(`rail.failing`)" class="size-1.5 rounded-full bg-danger" :aria-label="t(`rail.failing`)" role="img"></span>
                    <span v-else-if="row.source !== undefined && !row.source.enabled" class="text-subtle">{{ t(`rail.off`) }}</span>
                    <span v-else class="tabular-nums">{{ row.count }}</span>
                </template>
            </Row>
        </template>
    </NavRail>
</template>
