<!-- The files a pull request changes, each a press on its diff: over the board in the app's own viewer, or on the forge where
     it would not say between which commits the change runs. -->
<script setup lang="ts">
import { ChangeStatusMark, DiffStat, useDevice } from "@intentic/extension-ui";
import { computed } from "vue";
import { changeOf, filesPageOf, folderOf, nameOf, shownChangesOf } from "./changedFiles";
import { host } from "./host";
import { t } from "./i18n.js";
import { readFile } from "./useInbox";
import type { DiffStat as Diff, Item } from "./wire";

const { item, diff } = defineProps<{ item: Item; diff: Diff }>();

// The changed files a reader can take in at a glance; the rest are counted, and all of them are listed beside a diff.
const FILES_SHOWN = 10;
const files = computed(() => diff.changed.slice(0, FILES_SHOWN).map(changeOf));
// The next one the reader has not seen named, and how many there are: more than one read of the forge lists, for a wide change.
const next = computed(() => diff.changed[FILES_SHOWN]);
const more = computed(() => diff.files - files.value.length);

const forge = computed(() => (item.host === `gitlab` ? `GitLab` : `GitHub`));
const open = (path: string): void => {
    const shown = shownChangesOf(item, diff, path, { sourceLabel: t(`row.open`, { host: forge.value }), read: (file) => readFile(item, file) });
    if (shown === undefined) {
        window.open(filesPageOf(item), `_blank`, `noopener`);
    } else {
        host().workspace.showChanges(shown);
    }
};

const { mobile } = useDevice();
// A thumb tall on a phone.
const row = computed(() => [`ui-row-select -mx-2 flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left`, mobile.value ? `min-h-11` : ``]);
</script>

<template>
    <section class="flex flex-col gap-1">
        <h4 class="flex items-baseline justify-between gap-2 text-sm font-medium text-content">
            {{ t(`evidence.changes`, { count: diff.files }, diff.files) }}
            <DiffStat :additions="diff.additions" :deletions="diff.deletions" />
        </h4>
        <ul class="flex flex-col">
            <li v-for="file in files" :key="file.path" class="flex flex-col">
                <button type="button" :class="row" @click="open(file.path)">
                    <ChangeStatusMark :status="file.status" />
                    <span class="min-w-0 flex-1 truncate text-xs" v-tooltip.top.overflow="file.path">
                        <span class="font-medium text-content">{{ nameOf(file.path) }}</span>
                        <span class="ml-1.5 text-subtle">{{ folderOf(file.path) }}</span>
                    </span>
                    <DiffStat :additions="file.additions" :deletions="file.deletions" />
                </button>
            </li>
            <li v-if="next && more > 0" class="flex flex-col">
                <button type="button" :class="[row, `text-xs text-muted`]" @click="open(next.path)">{{ t(`evidence.moreFiles`, { count: more }) }}</button>
            </li>
        </ul>
    </section>
</template>
