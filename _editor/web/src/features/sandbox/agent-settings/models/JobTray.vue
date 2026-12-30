<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import JobChip from "./JobChip.vue";
import { dropTray } from "./useJobDrag";

// Jobs on no setup, as chips straight under their heading: those waiting to be placed, and the roles that follow the
// chat. Outlined only while a job that belongs here is in flight, as a setup's own jobs are, and pulled out by its own
// padding so the chips line up with the heading at rest.

const { roles, label, disabled, activeJob, target, dropping, over, empty } = defineProps<{
    roles: readonly ModelRole[];
    label: string;
    disabled: boolean;
    activeJob: ModelRole | undefined;
    /** Whether letting go here takes the job in flight off its setup; the other tray's jobs do not land in this one. */
    target: boolean;
    dropping: boolean;
    over: boolean;
    /** What the zone says while it holds nothing. */
    empty: string;
}>();
const emit = defineEmits<{ grab: [PointerEvent, ModelRole, HTMLElement]; job: [ModelRole, HTMLElement] }>();
</script>

<template>
    <div
        :data-setup-drop="target ? `unassigned` : undefined"
        class="-mx-2 flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg p-2"
        :class="dropTray(over, dropping)"
    >
        <ul v-if="roles.length > 0" class="contents" :aria-label="label">
            <li v-for="role in roles" :id="`model-job-${role}`" :key="role">
                <JobChip
                    :role="role"
                    :disabled="disabled"
                    :active="activeJob === role"
                    @grab="(event: PointerEvent, chip: HTMLElement) => emit(`grab`, event, role, chip)"
                    @open="(chip: HTMLElement) => emit(`job`, role, chip)"
                />
            </li>
        </ul>
        <span v-else class="text-2xs text-subtle">{{ empty }}</span>
    </div>
</template>
