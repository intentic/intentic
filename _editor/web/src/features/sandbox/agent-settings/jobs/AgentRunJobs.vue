<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { Notice, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, provide } from "vue";
import type { ModelRoleContribution } from "@intentic/extension-manifest";
import { declaredJobs, jobsKnownWith } from "../../../../models/jobs/agentRunJobs";
import { coreRoles } from "../../../../models/jobs/modelRoles";
import { JOB_STATE } from "../models/jobState";
import ModelJobPanel from "../models/ModelJobPanel.vue";
import { roleLabel, setupName } from "../models/roleWords";
import { JOB_PLACEMENT_KEY, useJobPanel, useJobPlacement } from "./jobPlacement";

// Under "starts agent runs on your models and subscriptions", wherever an extension's powers are put to the owner: which
// setup each job it declares will spend, and the Jobs page's own panel (ModelJobPanel) on a press of that setup to put
// it on another. A choice is written to `roleSetups` under the job's id exactly as that page writes it, so a job of an
// extension still waiting for its yes, or of a version not updated to yet, is already placed when its first run starts:
// the daemon reads the choice by id, whoever declares it then. An extension that declares no job opens its runs on the
// sandbox's default models, and says so. The screens that show powers sit below this page's feature, so they reach this
// through the slot the sandbox hub fills (models/jobs/agentRunJobs.ts AGENT_RUN_JOBS), never by importing it.

const t = useT();

const {
    extension,
    jobs: declared = [],
    editable = true,
} = defineProps<{
    /** The extension's `publisher.name`, which the served list names a job's owner by. */
    extension: string;
    /** Its `contributes.modelRoles`, from the manifest the owner is asked about. */
    jobs?: readonly ModelRoleContribution[] | undefined;
    /** Whether this reader may move a job; below that the setups are read, not pressed. */
    editable?: boolean;
}>();

const place = inject(JOB_PLACEMENT_KEY, useJobPlacement, true);
const { settings, refusal, roles } = place;

const jobs = computed(() => declaredJobs(declared, extension, roles.value));
const known = computed(() => jobsKnownWith(roles.value ?? coreRoles(), jobs.value));
const { view, setupOf, open, toggle, setOpen, move } = useJobPanel(place, { jobs, known });
const loaded = computed(() => settings.value !== undefined && roles.value !== undefined);

/** The setup a job runs on, by its name; a job on none opens on the default models. */
const placeOf = (role: ModelRole): string => {
    const setup = setupOf(role);
    return setup === undefined ? t(`sandbox.agentRunJobs.defaultModels`) : setupName(setup);
};

// The panel reads each job's words and suggestion through the Jobs page's seam; nothing here carries a note.
provide(JOB_STATE, {
    note: () => undefined,
    spec: (role: ModelRole) => jobs.value.find((job) => job.id === role),
    worn: () => undefined,
});
</script>

<template>
    <div class="flex flex-col gap-0.5">
        <ul v-if="jobs.length > 0" class="flex flex-col gap-0.5">
            <li v-for="job in jobs" :key="job.id" class="text-muted">
                <i18n-t keypath="sandbox.agentRunJobs.jobOn" scope="global">
                    <template #job
                        ><span class="text-content">{{ roleLabel(job) }}</span></template
                    >
                    <template #setup>
                        <button
                            v-if="editable"
                            type="button"
                            class="ui-row-select -mx-1 inline-flex items-center gap-1 rounded px-1 text-content disabled:cursor-default"
                            :class="{ 'ui-row-select-on': open?.role === job.id }"
                            aria-haspopup="dialog"
                            :aria-expanded="open?.role === job.id"
                            :disabled="!loaded"
                            @click="toggle(job.id, $event.currentTarget as HTMLElement)"
                        >
                            {{ placeOf(job.id) }}
                            <Icon name="chevron-down" class="text-4xs text-subtle" aria-hidden="true" data-select-glyph />
                        </button>
                        <span v-else class="text-content">{{ placeOf(job.id) }}</span>
                    </template>
                </i18n-t>
            </li>
        </ul>
        <p v-else class="text-subtle">{{ t(`sandbox.agentRunJobs.noJobs`) }}</p>
        <Notice v-if="refusal !== undefined" :of="refusal" size="sm" />

        <ResponsiveOverlay :model-value="open !== undefined" :anchor="open?.anchor" panel-class="w-80" side="bottom" @update:model-value="setOpen">
            <ModelJobPanel v-if="open !== undefined" :role="open.role" :view="view" :judge-off="false" :guidance-set="false" @move="move" />
        </ResponsiveOverlay>
    </div>
</template>
