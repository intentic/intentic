<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type Automation, automationJob } from "@intentic/sandbox-contract/schemas/automations";
import { roleJob } from "@intentic/sandbox-contract/schemas/roles";
import { type IconName, Notice, ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, provide } from "vue";
import { RouterLink } from "vue-router";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { here, page } from "../../../lib/routes/links";
import { coreRoles } from "../../../models/jobs/modelRoles";
import SandboxOutdatedNotice from "../../../parts/sandbox/SandboxOutdatedNotice.vue";
import { JOB_PLACEMENT_KEY, useJobPanel, useJobPlacement } from "../agent-settings/jobs/jobPlacement";
import { JOB_STATE } from "../agent-settings/models/jobState";
import ModelJobPanel from "../agent-settings/models/ModelJobPanel.vue";
import { setupLine, setupName } from "../agent-settings/models/roleWords";
import type { DropTarget } from "../agent-settings/models/useJobDrag";

// (2026-12-23) What a role runs on: the setups its jobs are on, placed here or on the Jobs page. A role is one job there,
// its chats'; each automation wearing it is another, which its own setup answers whatever the role says. Both are listed,
// since a role worn only by automations would otherwise be given a model nothing runs on, as the list of models each
// card kept until then was.

const t = useT();

const { roleId, own } = defineProps<{
    roleId: string;
    /** A list the card still holds: every setup was taken as the lists were moved, or the daemon is older than the move. */
    own: readonly ModelPin[];
}>();
const emit = defineEmits<{
    /** The role was put on a setup, or back on the chat's model: the list the card held is spent. */
    placed: [];
}>();

const place = inject(JOB_PLACEMENT_KEY, useJobPlacement, true);
const { settings, refusal, roles, worn } = place;

const chats = computed<ModelRole>(() => worn.value?.find((entry) => entry.role === roleId)?.id ?? roleJob(roleId));

const { query } = useSandboxQuery(rpcQuery(`automations.list`));
const wears = (automation: Pick<Automation, "actsAs" | "senders">): boolean =>
    automation.actsAs === roleId || (automation.senders?.rules ?? []).some((rule) => rule.actsAs === roleId);
// Only one that starts new agents is a job; one that writes into a conversation runs on that conversation's model.
const automations = computed(() =>
    (query.data.value?.automations ?? []).filter(wears).flatMap((automation) => roles.value?.find((job) => job.id === automationJob(automation.id)) ?? []),
);

// Each row names its setup's first model, and an unedited setup is worked out from the connected catalogs.
place.readCatalogs();

const known = computed(() => roles.value ?? coreRoles());
const { setupOf, view, open, toggle, setOpen, move } = useJobPanel(place, { jobs: automations, known, worn: computed(() => worn.value ?? []) });
const loaded = computed(() => settings.value !== undefined && roles.value !== undefined);
// compat(daemon<1.469.0): the jobs list's `worn`; read without it, the daemon takes a role's models from its card.
const outdated = computed(() => loaded.value && worn.value === undefined);

provide(JOB_STATE, {
    note: () => undefined,
    spec: (role: ModelRole) => automations.value.find((job) => job.id === role),
    worn: (role: ModelRole) => worn.value?.find((entry) => entry.id === role),
});

interface Row {
    readonly job: ModelRole;
    readonly icon: IconName;
    readonly name: string;
    readonly on: string;
    readonly models: string | undefined;
}

const onNone = (role: ModelRole): Pick<Row, "on" | "models"> =>
    role === chats.value
        ? own.length > 0
            ? { on: t(`sandbox.roleRunsOn.ownModels`), models: setupLine(own) }
            : { on: t(`sandbox.agentModels.roles.chatModel`), models: undefined }
        : { on: t(`sandbox.agentModels.notAssigned`), models: undefined };
const placeOf = (role: ModelRole): Pick<Row, "on" | "models"> => {
    // A card's own list wins over a setup, as it does where the role is worn (schemas/roles.ts roleCardLadder).
    const setup = role === chats.value && own.length > 0 ? undefined : setupOf(role);
    return setup === undefined ? onNone(role) : { on: setupName(setup), models: setupLine(setup.pins) };
};
const rows = computed<readonly Row[]>(() => [
    { job: chats.value, icon: `comments`, name: t(`sandbox.roleRunsOn.chats`), ...placeOf(chats.value) },
    ...automations.value.map((job): Row => ({ job: job.id, icon: `automations`, name: job.label, ...placeOf(job.id) })),
]);

const choose = (target: DropTarget): void => {
    if (move(target) === chats.value && own.length > 0) {
        emit(`placed`);
    }
};

const ladder = computed(() => here(page.sandboxSettings(`agent`, { query: { section: `jobs`, job: outdated.value ? undefined : chats.value } })));
</script>

<template>
    <div class="ui-field">
        <div class="flex items-center justify-between gap-3">
            <span class="ui-field-label">{{ t(`shared.models`) }}</span>
            <RouterLink :to="ladder" :class="ui.textButton({ tone: `quiet` })">{{ t(`sandbox.agentModels.setups`) }}<Icon name="arrow-up-right" class="text-2xs" /></RouterLink>
        </div>
        <ul class="flex flex-col">
            <li v-for="row in rows" :key="row.job" class="flex min-h-9 items-center justify-between gap-4">
                <!-- On a narrow pane the models give way first, then a long name: which row it is and its setup are what the line is for. -->
                <span class="flex max-w-3/5 shrink-0 items-center gap-2 text-sm text-content">
                    <Icon :name="row.icon" class="shrink-0 text-xs text-subtle" aria-hidden="true" />
                    <span class="truncate">{{ row.name }}</span>
                </span>
                <button
                    type="button"
                    class="ui-row-select -mr-2 flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left disabled:cursor-default"
                    :class="{ 'ui-row-select-on': open?.role === row.job }"
                    :aria-label="`${row.name}: ${row.on}`"
                    aria-haspopup="dialog"
                    :aria-expanded="open?.role === row.job"
                    :disabled="!loaded || (outdated && row.job === chats)"
                    @click="toggle(row.job, $event.currentTarget as HTMLElement)"
                >
                    <span class="flex min-w-0 items-baseline gap-2">
                        <span class="max-w-full shrink-0 truncate text-sm text-content" data-select-title>{{ row.on }}</span>
                        <span v-if="row.models !== undefined" class="truncate text-xs text-subtle">{{ row.models }}</span>
                    </span>
                    <Icon v-if="!(outdated && row.job === chats)" name="chevron-down" class="shrink-0 text-2xs text-subtle" aria-hidden="true" data-select-glyph />
                </button>
            </li>
        </ul>
        <SandboxOutdatedNotice v-if="outdated" :missing="t(`sandbox.roleRunsOn.outdated`)" />
        <Notice v-if="refusal !== undefined" :of="refusal" size="sm" />

        <ResponsiveOverlay :model-value="open !== undefined" :anchor="open?.anchor" panel-class="w-80" side="bottom" @update:model-value="setOpen">
            <ModelJobPanel v-if="open !== undefined" :role="open.role" :view="view" :judge-off="false" :guidance-set="false" @move="choose" />
        </ResponsiveOverlay>
    </div>
</template>
