<!-- An index column before its rows are known, laid out as <NavRail> lays its own, so the real one lands on these bars: a route's outline while its code is on its way (SplitViewOutline.vue), and an index whose rows are read (Connections'). -->
<script setup lang="ts">
import { ROW_TIERS, SearchBar, SectionHeader, SkeletonRows, useCompact } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();

const {
    groups,
    pinned = 0,
    search = false,
    labels = [],
} = defineProps<{
    /**
     * How many rows each of the index's groups holds, in order, as the real index draws them (a hub's from its own nav
     * table). One run of rows drew a hub's four labelled groups as one, and every row below the first group landed lower.
     */
    groups: readonly number[];
    /** Rows above every group, under no heading: what <NavRail> keeps in its `pinned` slot. */
    pinned?: number;
    /** Whether the index opens with the hubs' search (HubSearchField.vue): drawn as itself and not yet answering, so it is only switched on. */
    search?: boolean;
    /** The groups' own headings, where their words are fixed; a bar where one is not given. */
    labels?: readonly string[];
}>();

// The groups' headings, uneven the way real section names are.
const LABEL_WIDTHS = [`w-16`, `w-24`, `w-14`, `w-20`];

// Asked of the split above, as the real index asks: folded, an index without a filter is one menu, not a run of rows.
const compact = useCompact();
</script>

<template>
    <span v-if="compact && !search" class="skeleton block h-8 w-full rounded-lg max-md:h-10" aria-hidden="true" />
    <div v-else class="ui-nav-index flex flex-col" aria-hidden="true">
        <div v-if="search" class="pb-3 pr-2">
            <SearchBar model-value="" variant="field" shortcut="/" :placeholder="t(`shell.hubSearch.placeholder`)" disabled />
        </div>
        <div v-if="pinned > 0" class="pb-3 pr-2"><SkeletonRows :rows="pinned" density="dense" lead /></div>
        <!-- The pinned field and the rows' column each keep the scroll's `pr-2` gutter, a group's label stands on the label's
             own inset and gap, and a hairline parts each group from the one above it. -->
        <div class="pr-2">
            <section
                v-for="(rows, index) in groups"
                :key="index"
                class="mt-3 border-t border-line-subtle pt-3 first:mt-0 first:border-t-0 first:pt-0"
            >
                <SectionHeader
                    v-if="labels[index] !== undefined"
                    :label="labels[index]"
                    density="dense"
                    :class="[ROW_TIERS.dense.headingGap, ROW_TIERS.dense.headingInset]"
                />
                <span v-else class="mb-1 flex h-4 items-center px-2"
                    ><span class="skeleton block h-2.5" :class="LABEL_WIDTHS[index % LABEL_WIDTHS.length]"
                /></span>
                <div class="flex flex-col gap-0.5"><SkeletonRows :rows="rows" density="dense" lead /></div>
            </section>
        </div>
    </div>
</template>
