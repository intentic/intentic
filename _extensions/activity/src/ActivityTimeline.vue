<script setup lang="ts">
import type { Loaded } from "@intentic/extension-api";
import { ui, Await, Icon, Notice, noticeOf, ScrollFrame, SectionHeader, SkeletonRows, timeWindowWords, type TimeWindow } from "@intentic/extension-ui";
import { computed } from "vue";
import { byDay, type Episode, type Source } from "./episodes";
import EpisodeRow from "./EpisodeRow.vue";
import { t } from "./i18n.js";

/* The selected source's story, newest first. */

const { episodes, source, window, narrowed, truncated, loaded } = defineProps<{
    episodes: readonly Episode[];
    // The rail's selection resolved to its live facts; absent when every source is shown.
    source: Source | undefined;
    window: TimeWindow;
    // A source or words are asked for, so an empty feed is the filter's doing before it is the window's.
    narrowed: boolean;
    truncated: boolean;
    // The feed's read: the episodes above are drawn from it once it has answered.
    loaded: Loaded<unknown>;
}>();

const days = computed(() => byDay(episodes, Date.now()));
</script>

<template>
    <!-- NOT `grow`: this panel is sized by its own max-height in a page-scrolling hub section, not by the free space of a bounded pane it no longer sits in. -->
    <!-- The filter bar immediately above already names the source and time window. -->
    <!-- `pb-2` is the feed's bottom air: an unscrolled frame ends on its default slot, so its padding sits under the feed. -->
    <ScrollFrame :scroll="false" :aria-label="t(`activityTimeline.activityFeed`)" class="pb-2">
        <!-- A connection that should be up and isn't says so here, where the person who selected it is looking. -->
        <template v-if="source?.lastError || source?.gateway === `idle`" #strips>
            <Notice v-if="source?.lastError" :of="noticeOf(source.lastError)" class="mx-4 mt-3" />
            <p v-else class="mx-4 mt-3 text-2xs text-muted">{{ t(`activityTimeline.idleNoEnabledListener`, { label: source.label }) }}</p>
        </template>

        <!-- The ROWS own the horizontal padding now (it is their density tier's, not this frame's). -->
        <!-- THE FEED'S OWN SHAPE WHILE IT IS FETCHED, rather than a blank box that fills in one jump: the feed as it last
             looked here, or until it has been seen once, a day divider and a run of rows at the row's real spacing. -->
        <Await :of="loaded" imprint="activity.feed" :label="t(`activityTimeline.loadingActivity`)">
            <template #default>
                <template v-if="days.length > 0">
                    <!-- Day labels are sticky signposts, not dividers, and they stick to the PAGE now that the card has no scroller of its own. -->
                    <div v-for="(day, dayIndex) in days" :key="day.label" :class="dayIndex > 0 ? `mt-2` : ``">
                        <!-- The kit's header, pinned over the card it lies on; no count beside it, since the rows under it are the tally. -->
                        <SectionHeader :label="day.label" density="dense" class="sticky top-0 z-1 bg-card px-4 py-2" />
                        <div class="flex flex-col divide-y divide-line-subtle/50">
                            <!-- A row out of sight is not styled or laid out until it is scrolled to: a month is hundreds of them. -->
                            <EpisodeRow
                                v-for="episode in day.episodes"
                                :key="episode.key"
                                :episode="episode"
                                style="contain-intrinsic-size: auto 2.5rem; content-visibility: auto"
                            />
                        </div>
                    </div>
                </template>
                <p v-else :class="ui.emptyState('px-4 py-10')">
                    {{ t(narrowed ? `activityTimeline.nothingMatches` : `activityTimeline.nothingEntriesAppearMessage`, { window: timeWindowWords(window) }) }}
                </p>
            </template>
            <template #fallback>
                <div role="status" aria-busy="true" :aria-label="t(`activityTimeline.loadingActivity`)">
                    <!-- The day's label alone: the real header carries no count. -->
                    <div class="sticky top-0 z-1 flex items-center bg-card px-4 py-2">
                        <span class="skeleton block h-2 w-12" />
                    </div>
                    <!-- The outline is the ROW's own, at the tier the feed actually draws, rather than a second hand-built guess at this row's shape.
                         `meta` is the facts and time that ride every row's right edge. -->
                    <div class="flex flex-col divide-y divide-line-subtle/50">
                        <SkeletonRows :rows="6" density="compact" description meta />
                    </div>
                </div>
            </template>
        </Await>

        <!-- A capped feed must identify itself as incomplete. -->
        <p v-if="truncated" class="flex items-center justify-center gap-1.5 px-4 py-3 text-2xs text-muted">
            <Icon name="info-circle" />
            {{ t(`activityTimeline.showingMostRecentEntries`) }}
        </p>
    </ScrollFrame>
</template>
