<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { SetupSettings } from "@intentic/sandbox-contract/models/model-setups";
import { Notice, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, provide, shallowRef } from "vue";
import type { ModelRoleContribution } from "@intentic/extension-manifest";
import { declaredJobs, jobsKnownWith } from "../../../../models/jobs/agentRunJobs";
import { coreRoles } from "../../../../models/jobs/modelRoles";
import { JOB_STATE } from "../models/jobState";
import ModelJobPanel from "../models/ModelJobPanel.vue";
import { setupsView, type SetupsWrite, withJobOn, withJobOnNewSetup } from "../models/modelSetups";
import { roleLabel, setupName } from "../models/roleWords";
import type { DropTarget } from "../models/useJobDrag";
import { JOB_PLACEMENT_KEY, useJobPlacement } from "./jobPlacement";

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

const { settings, patch, refusal, roles, sources, readCatalogs } = inject(JOB_PLACEMENT_KEY, useJobPlacement, true);

const jobs = computed(() => declaredJobs(declared, extension, roles.value));
const known = computed(() => jobsKnownWith(roles.value ?? coreRoles(), jobs.value));
const stored = computed<SetupSettings>(() => ({ modelSetups: settings.value?.modelSetups ?? [], roleSetups: settings.value?.roleSetups }));
const view = computed(() => setupsView(stored.value, sources.value, jobs.value));
const loaded = computed(() => settings.value !== undefined && roles.value !== undefined);

/** The setup a job runs on, by its name; a job on none opens on the default models. */
const placeOf = (role: ModelRole): string => {
    const setup = view.value.setups.find((candidate) => candidate.roles.includes(role));
    return setup === undefined ? t(`sandbox.agentRunJobs.defaultModels`) : setupName(setup);
};

// The panel reads each job's words and suggestion through the Jobs page's seam; nothing here carries a note.
provide(JOB_STATE, {
    note: () => undefined,
    spec: (role: ModelRole) => jobs.value.find((job) => job.id === role),
});

const open = shallowRef<{ readonly role: ModelRole; readonly anchor: HTMLElement } | undefined>(undefined);
const toggle = (role: ModelRole, anchor: HTMLElement): void => {
    // The setups' first models are worked out from the connected catalogs, read once something asks.
    readCatalogs();
    open.value = open.value?.anchor === anchor ? undefined : { role, anchor };
};
const setOpen = (value: boolean): void => {
    if (!value) {
        open.value = undefined;
    }
};

const write = (fields: SetupsWrite): void => patch(fields);
// The same two writes the Jobs page makes for a press in this panel: onto a setup (or none), or onto a new one that
// starts as a copy of what the job runs on now.
const move = (target: DropTarget): void => {
    const role = open.value?.role;
    open.value = undefined;
    if (role === undefined) {
        return;
    }
    if (target.kind === `new`) {
        const pins = view.value.setups.find((setup) => setup.roles.includes(role))?.pins ?? [];
        write(withJobOnNewSetup(stored.value, known.value, role, (n) => t(`sandbox.agentModels.setupN`, { n }), pins));
        return;
    }
    write(withJobOn(stored.value, known.value, role, target.kind === `unassigned` ? undefined : target.id));
};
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
