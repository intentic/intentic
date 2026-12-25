<!-- What an opened timeline row holds: the files its work changed, by module, and the chat it came from. A row of several
     updates reads as one, or as the one of them its line was set to. -->
<script setup lang="ts">
import type { DiffPayload } from "@intentic/extension-api";
import { Await, SkeletonRows, ui } from "@intentic/ui";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import type { MergedFile } from "../../../../models/changes/merged/mergedFiles";
import type { MergedRow, Update } from "../../../../models/changes/merged/mergedTimeline";
import { mergedTab, mergedTabId, readMergedTab, useMergedFiles } from "../../../../models/changes/merged/useMergedFiles";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useWorkspaceTabs } from "../../../../models/workspace/tabs/useWorkspaceTabs";
import HistoryFiles from "./HistoryFiles.vue";

const { activeId, fillDiff } = useWorkspaceTabs();

const { row, update } = defineProps<{
    row: MergedRow;
    /** The one update to show of the row's several; all of them without it. */
    update?: Update | undefined;
}>();
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();

const files = useMergedFiles(() => update?.commits ?? row.commits);
const openDiff = (file: MergedFile, mode: OpenMode): void => {
    emit(`open-diff`, { ...mergedTab(file), pending: true }, mode);
    void readMergedTab(file).then(fillDiff);
};
const currentOf = (listed: readonly MergedFile[]): string | undefined => listed.find((file) => mergedTabId(file) === activeId.value)?.key;

// A session without a name is somebody's private one, or gone: there is no chat to open.
const chats = computed(() => row.sessions.filter((session) => session.title !== undefined));
</script>

<template>
    <div class="flex min-w-0 flex-col pb-2">
        <div class="pr-1 pl-8.5">
            <Await :of="files">
                <template #fallback><SkeletonRows :rows="3" /></template>
                <template #default="{ data }">
                    <HistoryFiles :key="update?.key" :files="data" :current="currentOf(data)" @open="openDiff" />
                </template>
            </Await>
        </div>

        <div v-if="chats.length > 0 || row.by" class="flex flex-col items-start pt-1 pr-3 pl-10">
            <RouterLink v-for="session in chats" :key="session.id" :to="here(page.agent(session.id))" :class="ui.textButton({ size: `xs` }, `max-w-full min-w-0`)">
                <Icon name="comments" class="shrink-0" /><span class="truncate" v-tooltip.right.overflow="session.title">{{ session.title }}</span>
            </RouterLink>
            <span v-if="row.by" class="max-w-full truncate text-2xs text-muted">{{ row.by }}</span>
        </div>
    </div>
</template>
