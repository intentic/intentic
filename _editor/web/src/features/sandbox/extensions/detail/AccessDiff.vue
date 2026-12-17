<script setup lang="ts">
import type { ModelRoleContribution } from "@intentic/extension-manifest";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { AGENT_RUN_JOBS } from "../../../../models/jobs/agentRunJobs";
import { accessLinesOf, readsOnly } from "./accessDiff";

// What a yes would change about an extension's reach, drawn rather than said: what it newly asks for, in the warning
// ink, each route as its parent path with the last segments beside it (accessDiff.ts); then what it gives up, struck
// through. What stays the same is a count. Starting agent runs carries its jobs under it, each on the setup it will spend,
// to be moved before the yes. Read by the update on offer and by a workspace extension waiting for its approval.

const t = useT();

const {
    added,
    removed = [],
    unchanged = 0,
    extension,
    jobs,
    editable = true,
} = defineProps<{
    added: readonly string[];
    removed?: readonly string[];
    /** How many powers stay as they were. */
    unchanged?: number;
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
            <h3 class="flex items-center gap-1.5 font-medium text-warning">
                <Icon name="plus-circle" class="shrink-0" aria-hidden="true" />
                {{ t(`sandbox.accessDiff.newAccess`) }}
                <span v-if="unchanged > 0" class="ml-auto font-normal text-subtle">{{ t(`sandbox.accessDiff.unchanged`, { count: unchanged }) }}</span>
            </h3>
            <ul class="flex flex-col gap-1.5 pl-0.5">
                <li v-for="line in addedLines" :key="line.key" class="flex min-w-0 flex-col gap-1.5">
                    <div class="flex min-w-0 items-start gap-2">
                        <Icon
                            :name="line.kind === `routes` ? line.glyph : line.kind === `agent-runs` ? `robot` : `shield`"
                            class="shrink-0 text-muted"
                            aria-hidden="true"
                        />
                        <div v-if="line.kind === `routes`" class="flex min-w-0 flex-wrap items-center gap-1 font-mono">
                            <span v-if="!readsOnly(line.method) && line.method !== ``" class="text-2xs font-medium text-warning">{{ line.method }}</span>
                            <span class="break-all text-muted">{{ line.parent }}</span>
                            <span v-for="leaf in line.leaves" :key="leaf" class="rounded bg-content/5 px-1.5 text-content">{{ leaf }}</span>
                        </div>
                        <span v-else class="min-w-0 text-content first-letter:uppercase">{{ line.sentence }}</span>
                    </div>
                    <component
                        :is="agentRunJobs"
                        v-if="line.kind === `agent-runs` && agentRunJobs !== undefined"
                        class="pl-6"
                        :extension="extension"
                        :jobs="jobs"
                        :editable="editable"
                    />
                </li>
            </ul>
        </section>
        <p v-else class="flex items-center gap-1.5 text-success">
            <Icon name="check-circle" class="shrink-0" aria-hidden="true" />
            {{ t(`sandbox.accessDiff.noNewAccess`) }}
            <span v-if="unchanged > 0" class="ml-auto text-subtle">{{ t(`sandbox.accessDiff.unchanged`, { count: unchanged }) }}</span>
        </p>

        <section v-if="removedLines.length > 0" class="flex flex-col gap-1.5 text-subtle">
            <h3 class="flex items-center gap-1.5">
                <Icon name="eraser" class="shrink-0" aria-hidden="true" />
                {{ t(`sandbox.accessDiff.removedAccess`) }}
            </h3>
            <ul class="flex flex-col gap-1.5 pl-0.5">
                <li v-for="line in removedLines" :key="line.key" class="flex min-w-0 items-start gap-2 line-through">
                    <Icon
                        :name="line.kind === `routes` ? line.glyph : line.kind === `agent-runs` ? `robot` : `shield`"
                        class="shrink-0"
                        aria-hidden="true"
                    />
                    <span v-if="line.kind === `routes`" class="flex min-w-0 flex-wrap items-center gap-1 font-mono">
                        <span v-if="!readsOnly(line.method) && line.method !== ``" class="text-2xs">{{ line.method }}</span>
                        <span class="break-all">{{ line.parent }}</span>
                        <span v-for="leaf in line.leaves" :key="leaf" class="rounded bg-content/5 px-1.5">{{ leaf }}</span>
                    </span>
                    <span v-else class="min-w-0 first-letter:uppercase">{{ line.sentence }}</span>
                </li>
            </ul>
        </section>
    </div>
</template>
