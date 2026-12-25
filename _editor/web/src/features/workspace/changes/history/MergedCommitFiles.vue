<!-- One merge's files in an opened timeline row, biggest change first; one opens as its diff against the state before the merge. -->
<script setup lang="ts">
import type { MergedCommit } from "@intentic/sandbox-contract/schemas/git/merged-work";
import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { isGeneratedPath } from "@intentic/sandbox-contract/text/path-refs";
import type { DiffPayload } from "@intentic/extension-api";
import { Await, ChangeStatusMark, DiffStat, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { diffRawUrls } from "../../../../models/workspace/changes/diffRaw";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useWorkspaceTabs } from "../../../../models/workspace/tabs/useWorkspaceTabs";

const t = useT();
const { commit, shown = 8 } = defineProps<{
    commit: MergedCommit;
    /** How many files stand before "Show all". */
    shown?: number;
}>();
const emit = defineEmits<{ "open-diff": [payload: DiffPayload, mode: OpenMode] }>();
const { fillDiff } = useWorkspaceTabs();

const { query, loaded } = useSandboxQuery(rpcQuery(`git.commitDiff`, () => ({ repo: commit.repo, sha: commit.sha })));

// The files that say what happened, before the ones a tool wrote along the way.
const sizeOf = (change: GitChange): number => (isGeneratedPath(change.path) ? -1 : (change.additions ?? 0) + (change.deletions ?? 0));
const files = computed(() => (query.data.value?.files ?? []).toSorted((one, other) => sizeOf(other) - sizeOf(one)));
const all = ref(false);
const listed = computed(() => (all.value ? files.value : files.value.slice(0, shown)));

const labelOf = (change: GitChange): string => (commit.repo === `root` ? change.path : `${commit.repo}/${change.path}`);

const openDiff = (change: GitChange, mode: OpenMode): void => {
    const tab = {
        key: commit.sha,
        scope: commit.repo,
        label: labelOf(change),
        status: change.status,
        path: change.path,
        ...(change.additions === undefined ? {} : { additions: change.additions }),
        ...(change.deletions === undefined ? {} : { deletions: change.deletions }),
        ...diffRawUrls({ source: `commit`, repo: commit.repo, sha: commit.sha }, change.path, change.status),
    };
    emit(`open-diff`, { ...tab, pending: true }, mode);
    void sandboxRpc.git.commitFileDiff({ repo: commit.repo, sha: commit.sha, path: change.path }).then((body) => fillDiff({ ...tab, ...body }));
};
</script>

<template>
    <Await :of="loaded">
        <template #fallback><SkeletonRows :rows="Math.min(shown, Math.max(1, commit.files))" /></template>
        <ul class="flex flex-col">
            <li v-for="change in listed" :key="change.path">
                <button
                    type="button"
                    class="-ml-1 flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-overlay max-md:min-h-11"
                    @click="openDiff(change, `preview`)"
                    @dblclick="openDiff(change, `keep`)"
                >
                    <ChangeStatusMark :status="change.status" />
                    <!-- Bidi isolation keeps paths ordered; the tooltip shows their full value. -->
                    <span
                        class="min-w-0 flex-1 truncate text-left text-2xs text-muted max-md:text-xs"
                        dir="rtl"
                        v-tooltip.right.overflow="labelOf(change)"
                        ><bdi>{{ change.path }}</bdi></span
                    >
                    <DiffStat :additions="change.additions" :deletions="change.deletions" />
                </button>
            </li>
        </ul>
        <button v-if="files.length > listed.length" type="button" class="touch-target py-0.5 text-2xs text-link hover:underline" @click="all = true">
            {{ t(`workspace.historyPanel.allFiles`, { count: files.length }, files.length) }}
        </button>
    </Await>
</template>
