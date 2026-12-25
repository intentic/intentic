<script setup lang="ts">
import type { ModelRoleContribution } from "@intentic/extension-manifest";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { AGENT_RUN_JOBS } from "../../../../models/jobs/agentRunJobs";
import { accessLinesOf } from "./accessDiff";
import AccessLines from "./AccessLines.vue";

// What a yes would change about an extension's reach: what it newly asks for under a heading in the warning ink, then
// what it gives up, struck through. What stays the same is not said. Starting agent runs carries its jobs under it, each
// on the setup it will spend, to be moved before the yes. Read by the update on offer and by a workspace extension
// waiting for its approval.

const t = useT();

const {
    added,
    removed = [],
    extension,
    jobs,
    editable = true,
} = defineProps<{
    added: readonly string[];
    removed?: readonly string[];
    /** The extension's `publisher.name`, which its jobs are filed under. */
    extension: string;
    /** Its `contributes.modelRoles`, drawn under the agent-runs line. */
    jobs?: readonly ModelRoleContribution[] | undefined;
    editable?: boolean;
}>();

const addedLines = computed(() => accessLinesOf(added));
const removedLines = computed(() => accessLinesOf(removed));
// The list the jobs are drawn in, filled by the sandbox hub; a screen with none draws the power line alone.
const agentRunJobs = inject(AGENT_RUN_JOBS, undefined);
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <section v-if="addedLines.length > 0" class="flex flex-col gap-1.5">
            <h3 class="font-medium text-warning">{{ t(`sandbox.accessDiff.newAccess`) }}</h3>
            <AccessLines :lines="addedLines">
                <template v-if="agentRunJobs !== undefined" #jobs>
                    <component :is="agentRunJobs" :extension="extension" :jobs="jobs" :editable="editable" />
                </template>
            </AccessLines>
        </section>
        <p v-else class="text-success">{{ t(`sandbox.accessDiff.noNewAccess`) }}</p>

        <section v-if="removedLines.length > 0" class="flex flex-col gap-1.5 text-subtle">
            <h3>{{ t(`sandbox.accessDiff.removedAccess`) }}</h3>
            <AccessLines :lines="removedLines" gone />
        </section>
    </div>
</template>
