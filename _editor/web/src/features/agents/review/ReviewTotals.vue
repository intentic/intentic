<script setup lang="ts">
import { isGeneratedPath } from "@intentic/sandbox-contract/text/path-refs";
import { computed } from "vue";
import { sumCode, sumShown } from "../../../models/workspace/changes/changeWeight";
import ReviewStat from "../../../parts/workspace/ReviewStat.vue";
import type { AgentReviewFile } from "./useAgentChanges";

// A whole review's totals: its size as git counts it (ReviewStat's `whole`), generated files left out, the number the
// board card shows for the same work, the code-only reading and those files in its hover; then how many files are marked
// reviewed. A check and "N/total" reads as reviewed-of-total on its own, no hover-only shortcut hint needed.

const { files, viewed } = defineProps<{
    // The whole body of work, not the rows a filter leaves; each row still shows its own count.
    files: readonly AgentReviewFile[];
    viewed: number;
}>();

const written = computed(() => files.filter((file) => !isGeneratedPath(file.change.path)).map((file) => file.change));
const git = computed(() => sumShown(written.value));
</script>

<template>
    <span class="inline-flex shrink-0 items-center gap-1.5">
        <ReviewStat :code="sumCode(written)" :additions="git.additions" :deletions="git.deletions" :generated="files.length - written.length" whole />
        <span class="inline-flex items-center gap-0.5 whitespace-nowrap text-2xs text-subtle"> <Icon name="check" class="text-2xs" />{{ viewed }}/{{ files.length }} </span>
    </span>
</template>
