<!-- Loading outline for a <SplitView>-shaped route (asyncView) while its chunk loads; title, description and the index's groups are passed in at registration. -->
<script setup lang="ts">
import { Page, PageHeader, SearchBar, SplitView, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import RailOutline from "./RailOutline.vue";
import SectionsOutline from "./SectionsOutline.vue";

const t = useT();
const { mobile } = useDevice();

const {
    search = false,
    wide = false,
    plain = false,
    pinned = 0,
    labels = [],
} = defineProps<{
    /** The page's real heading: a static string the route table already knows, never a guess. */
    title: string;
    description?: string;
    /** The index's groups, by how many rows each holds (RailOutline.vue `groups`), and the rows above them all. */
    rail: readonly number[];
    pinned?: number;
    /** Whether the index opens with the hubs' search. */
    search?: boolean;
    /** The groups' own headings, where their words are fixed. */
    labels?: readonly string[];
    /** Whether the page takes the wide column (<SplitView>'s `wide`), as a grid of cards does. */
    wide?: boolean;
    /** Whether a phone draws the page without its index: a title over rows, the index being a screen of its own there. */
    plain?: boolean;
}>();
</script>

<template>
    <Page v-if="plain && mobile" :width="wide ? `wide` : `content`">
        <PageHeader :title="title" />
        <SectionsOutline :label="t(`common.splitViewOutline.loading`)" />
    </Page>
    <SplitView v-else :title="title" :description="description" :width="wide ? `wide` : `content`" scroll="page">
        <!-- A hub's narrow pane, as <HubLayout> draws it: one row of the section switcher and the search beside it. The hubs
             are the outlines with a search; an index without one (Connections') folds to one menu, which the #rail below
             draws for itself. -->
        <template v-if="search" #compact>
            <div class="flex items-center gap-2" aria-hidden="true">
                <span class="skeleton block h-8 w-32 shrink-0 rounded-lg max-md:h-10" />
                <SearchBar model-value="" variant="field" shortcut="/" :placeholder="t(`shell.hubSearch.placeholder`)" class="flex-1" disabled />
            </div>
        </template>
        <template #rail><RailOutline :groups="rail" :pinned="pinned" :search="search" :labels="labels" /></template>
        <template #detail>
            <SectionsOutline :label="t(`common.splitViewOutline.loading`)" />
        </template>
    </SplitView>
</template>
