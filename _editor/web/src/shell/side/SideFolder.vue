<script setup lang="ts">
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import { Await, formatCount } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { basename } from "@intentic/ui/path";
import { computed, watch } from "vue";
import HomeChip from "../../features/workspace/home/HomeChip.vue";
import HomeOutline from "../../features/workspace/home/HomeOutline.vue";
import { homeGroups, homeOrder } from "../../features/workspace/home/homeOrder";
import HomeTile from "../../features/workspace/home/HomeTile.vue";
import { FILE_SIDE_VIEW, fileSideInput, folderSideInput } from "../../workbench/side/sideFileInput";
import { keepTab, sideTabId } from "../../workbench/side/sideTabs";
import { lookBeside } from "../../workbench/side/sideViews";
import { useFolderListing } from "./folderListing";

// A folder a reference named, listed beside the section with the home's own chips and tiles. A file picked here is
// looked at in a tab of its own, so the folder stays on the strip to pick the next one from.

const { path, agent } = defineProps<{ path: string; agent?: string }>();
const emit = defineEmits<{ gone: [] }>();

const t = useT();

// Every tile drawn is a card on the page; past this the Workspace, which draws only those in view, is the place.
const DRAWN = 400;

const loaded = useFolderListing(path, agent);
const listing = computed(() => (loaded.value.state === `ready` ? loaded.value.data : undefined));
watch(
    () => listing.value?.there,
    (there) => {
        if (there === false) {
            emit(`gone`);
        }
    },
    { immediate: true },
);

const ordered = computed(() => homeOrder(homeGroups(listing.value?.entries ?? [])));
const drawn = computed(() => ordered.value.slice(0, DRAWN));
const folders = computed(() => drawn.value.filter((entry) => entry.type === `dir`));
const files = computed(() => drawn.value.filter((entry) => entry.type === `file`));
const more = computed(() => ordered.value.length - drawn.value.length + (listing.value?.hidden ?? 0));

const pick = (entry: WorkspaceTreeEntry): void => {
    keepTab(sideTabId(FILE_SIDE_VIEW, folderSideInput(path, agent)));
    // A locked folder opens its explanation, as a file does (the tree's own rule).
    const folder = entry.type === `dir` && !isLockedWorkspacePath(entry.path);
    lookBeside(FILE_SIDE_VIEW, folder ? folderSideInput(entry.path, agent) : fileSideInput(entry.path, agent));
};
</script>

<template>
    <div class="overflow-y-auto px-3 py-3" role="listbox" :aria-label="t(`workspace.homeView.contents`, { here: basename(path) })">
        <Await :of="loaded" imprint="shell.side.folder">
            <p v-if="drawn.length === 0" class="py-12 text-center text-xs text-subtle">{{ t(`workspace.homeView.nothingHere`) }}</p>
            <div v-if="folders.length > 0" role="group" class="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-1.5 pb-1.5">
                <HomeChip
                    v-for="entry in folders"
                    :key="entry.path"
                    :entry="entry"
                    :locked="isLockedWorkspacePath(entry.path)"
                    :dimmed="entry.ignored === true"
                    :tabindex="0"
                    @select="pick(entry)"
                    @keydown.enter="pick(entry)"
                />
            </div>
            <div v-if="files.length > 0" role="group" class="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-0.5">
                <HomeTile
                    v-for="entry in files"
                    :key="entry.path"
                    :entry="entry"
                    :locked="isLockedWorkspacePath(entry.path)"
                    :dimmed="entry.ignored === true"
                    :tabindex="0"
                    @select="pick(entry)"
                    @keydown.enter="pick(entry)"
                />
            </div>
            <p v-if="more > 0" class="px-2 pt-4 text-2xs text-subtle">{{ t(`workspace.homeView.moreEntries`, { count: formatCount(more) }, more) }}</p>
            <template #fallback><HomeOutline /></template>
        </Await>
    </div>
</template>
