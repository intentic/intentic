<script setup lang="ts">
import {
    FilterBar,
    Notice,
    noticeOf,
    Row,
    Section,
    SegmentedControl,
    sinceOf,
    StatusBadge,
    type TimeWindow,
    timeWindows,
} from "@intentic/extension-ui";
import { computed, provide } from "vue";
import ActivityTimeline from "./ActivityTimeline.vue";
import { matches, toEpisodes, toSources } from "./episodes";
import { host } from "./host";
import { t } from "./i18n";
import SourceFilter from "./SourceFilter.vue";
import { useActivity } from "./useActivity";
import { SOURCE_NAMES, useSourceNames } from "./useSourceNames";

// Activity surface: what reached the agent, what it did, and how that went. A hub section, not its own page: the hub
// draws page chrome, this owns the instrument and feed. Filters (source, window, text) live in the URL; read-only,
// since the log is daemon-written.

const api = host();

// Derived from the route query, not mirrored into refs, so Back/Forward keep working.
const query = computed(() => api.route.query());
const window = computed<TimeWindow>({
    get: () => {
        const value = query.value[`window`];
        return value === `1h` || value === `7d` || value === `all` ? value : `24h`;
    },
    set: (value) => api.route.setQuery({ window: value === `24h` ? undefined : value }),
});
const source = computed<string | undefined>({
    get: () => query.value[`source`],
    set: (value) => api.route.setQuery({ source: value }),
});
const search = computed<string>({
    get: () => query.value[`q`] ?? ``,
    set: (value) => api.route.setQuery({ q: value === `` ? undefined : value }),
});

const { events, status, error, loaded, truncated } = useActivity(window);
const names = useSourceNames();
provide(SOURCE_NAMES, names);

// Sources are tallied on the windowed set, so the rail's counts always match what the timeline shows.
const windowed = computed(() => {
    const since = sinceOf(window.value, Date.now());
    return toEpisodes(events.value).filter((episode) => episode.at >= since);
});
const sources = computed(() => toSources(windowed.value, status.value?.connections ?? [], names.value));
const selected = computed(() => sources.value.find((entry) => entry.key === source.value));
const visible = computed(() =>
    windowed.value.filter((episode) => (source.value === undefined || episode.sourceKey === source.value) && matches(episode, search.value)),
);
const failed = computed(() => windowed.value.filter((episode) => episode.failed).length);

const voiceMinutes = computed(() => (status.value?.voice === undefined ? 0 : Math.round((Date.now() - status.value.voice.startedAt) / 60_000)));
const voiceSpeakers = computed(() => {
    const participants = status.value?.voice?.participants ?? [];
    return participants.length > 0 ? participants.join(`, `) : t(`activityView.noSpeakersYet`);
});
</script>

<template>
    <!-- No page header or own frame here: the hub draws both around this section. -->
    <div class="flex flex-col gap-3">
        <Notice v-if="error" :of="noticeOf(error)" />

        <!-- The feed heading stays above the scrolling activity rows. -->
        <!-- The card is the flush row's own box: a flush row sets no padding of its own, so the card's is the only inset. -->
        <Row
            v-if="status?.voice"
            icon="microphone"
            tone="info"
            density="compact"
            :flush="true"
            :title="`#${status.voice.channelName}`"
            class="rounded-lg bg-card shadow-sm px-3 py-2"
        >
            <template #description>{{ t(`activityView.voiceMinutes`, { minutes: voiceMinutes, speakers: voiceSpeakers }) }}</template>
            <template #control><StatusBadge variant="info" :label="t(`activityView.transcribing`)" size="xs" /></template>
        </Row>

        <!-- All three filters narrow the feed, so all three live in the instrument, ordered who, when, what. -->
        <FilterBar v-model="search" :placeholder="t(`filter`)" :busy="loaded.state === `waiting`">
            <template #controls>
                <SourceFilter v-model="source" :sources="sources" :total="windowed.length" :failed="failed" />
                <span class="h-4 w-px bg-line" aria-hidden="true"></span>
                <SegmentedControl v-model="window" size="xs" :options="timeWindows()" />
            </template>
        </FilterBar>

        <!-- Activity scrolls with the page so the sticky section index stays reachable. -->
        <Section :label="t(`title`)" :heading="2">
            <ActivityTimeline :episodes="visible" :source="selected" :window="window" :narrowed="source !== undefined || search.trim() !== ``" :truncated="truncated" :loaded="loaded" />
        </Section>
    </div>
</template>
