<script setup lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type Automation, automationJob } from "@intentic/sandbox-contract/schemas/automations";
import { roleJob } from "@intentic/sandbox-contract/schemas/roles";
import { Notice, ResponsiveOverlay, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, provide, ref, shallowRef } from "vue";
import { RouterLink } from "vue-router";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";
import { here, page } from "../../../lib/routes/links";
import { coreRoles } from "../../../models/jobs/modelRoles";
import SandboxOutdatedNotice from "../../../parts/sandbox/SandboxOutdatedNotice.vue";
import { JOB_PLACEMENT_KEY, useJobPanel, useJobPlacement } from "../agent-settings/jobs/jobPlacement";
import { JOB_STATE } from "../agent-settings/models/jobState";
import ModelJobPanel from "../agent-settings/models/ModelJobPanel.vue";
import { leadPin, type SetupsView } from "../agent-settings/models/modelSetups";
import { setupName } from "../agent-settings/models/roleWords";
import type { DropTarget } from "../agent-settings/models/useJobDrag";
import RoleModelRow, { type RoleJobRow } from "./runs/RoleModelRow.vue";

// (2026-12-23) What a role runs on: the setups its jobs are on, placed here or on the Jobs page. A role is one job there,
// its chats'; each automation wearing it is another, which its own setup answers whatever the role says. Both are listed,
// since a role worn only by automations would otherwise be given a model nothing runs on, as the list of models each
// card kept until then was. (2026-12-25) They are two groups, not one list: the role's own first, then what else the tab
// asks of the role (the slot), and its automations last, so their arriving after the rest moves nothing on the page.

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
const { settings, refusal, roles, worn, sources } = place;

const chats = computed<ModelRole>(() => worn.value?.find((entry) => entry.role === roleId)?.id ?? roleJob(roleId));

const { query } = useSandboxQuery(rpcQuery(`automations.list`));
const wears = (automation: Pick<Automation, "actsAs" | "senders">): boolean =>
    automation.actsAs === roleId || (automation.senders?.rules ?? []).some((rule) => rule.actsAs === roleId);
// Only one that starts new agents is a job; one that writes into a conversation runs on that conversation's model.
const automations = computed(() =>
    (query.data.value?.automations ?? []).filter(wears).flatMap((automation) => roles.value?.find((job) => job.id === automationJob(automation.id)) ?? []),
);

// Each row names its setup's first model, and an unedited setup is worked out from the connected catalogs.
place.followCatalogs();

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

// A card's own list wins over a setup, as it does where the role is worn (schemas/roles.ts roleCardLadder).
const ownList = computed(() => own.length > 0);

const placeOf = (role: ModelRole): Pick<RoleJobRow, "on" | "rung" | "pin" | "note"> => {
    const isChats = role === chats.value;
    const setup = isChats && ownList.value ? undefined : setupOf(role);
    if (setup !== undefined) {
        return { on: setupName(setup), rung: view.value.setups.indexOf(setup), pin: leadPin(setup.pins, sources.value), note: setup.reading ? t(`chat.modelPicker.loadingModels`) : t(`sandbox.agentModels.noModelsYet`) };
    }
    if (!isChats) {
        return { on: t(`sandbox.agentModels.notAssigned`), rung: undefined, pin: undefined, note: t(`sandbox.agentModels.chatModel`) };
    }
    return ownList.value
        ? { on: t(`sandbox.roleRunsOn.ownModels`), rung: undefined, pin: leadPin(own, sources.value), note: `` }
        : { on: t(`sandbox.agentModels.roles.chatModel`), rung: undefined, pin: undefined, note: t(`sandbox.agentModels.roles.chatModelNote`) };
};
const chatsRow = computed<RoleJobRow>(() => ({ job: chats.value, icon: `comments`, name: t(`sandbox.roleRunsOn.chats`), ...placeOf(chats.value) }));
const automationRows = computed(() => automations.value.map((job): RoleJobRow => ({ job: job.id, icon: `automations`, name: job.label, ...placeOf(job.id) })));

// A role an owner gives most of their automations would be a screen of rows, so past a few the rest wait behind a press.
const SHOWN = 5;
const all = ref(false);
const shownRows = computed(() => (all.value || automationRows.value.length <= SHOWN + 1 ? automationRows.value : automationRows.value.slice(0, SHOWN)));
const folded = computed(() => automationRows.value.length - shownRows.value.length);

// The panel over a list the card holds: none of the choices is what it runs on now, the chat's own model included, so
// each of them can be pressed.
const panelView = computed<SetupsView>(() => {
    if (!ownList.value || open.value?.role !== chats.value) {
        return view.value;
    }
    const others = (jobs: readonly ModelRole[]): ModelRole[] => jobs.filter((job) => job !== chats.value);
    return { ...view.value, setups: view.value.setups.map((setup) => ({ ...setup, roles: others(setup.roles) })), following: others(view.value.following) };
});
const openName = computed(() => [chatsRow.value, ...automationRows.value].find((row) => row.job === open.value?.role)?.name);

// Where a refusal is said: under the row whose press it answers, the chats' until one was made here.
const lastMoved = shallowRef<ModelRole>();
const refusedAt = computed(() => (refusal.value === undefined ? undefined : (automationRows.value.find((row) => row.job === lastMoved.value)?.job ?? chats.value)));

const choose = (target: DropTarget): void => {
    const held = ownList.value && open.value?.role === chats.value ? own : undefined;
    lastMoved.value = move(target, held);
    if (held !== undefined) {
        emit(`placed`);
    }
};

const ladder = computed(() => here(page.sandboxSettings(`agent`, { query: { section: `jobs`, job: outdated.value ? undefined : chats.value } })));
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup :label="t(`shared.model`)">
            <template #actions>
                <RouterLink :to="ladder" :class="ui.textButton({ tone: `quiet` })"
                    ><Icon name="arrow-up-right" class="text-2xs" aria-hidden="true" />{{ t(`sandbox.agentModels.setups`) }}</RouterLink
                >
            </template>
            <RoleModelRow
                :row="chatsRow"
                :rungs="view.setups.length"
                :loaded="loaded"
                :held="outdated"
                :open="open !== undefined && open.role === chats"
                @press="(anchor: HTMLElement) => toggle(chats, anchor)"
            >
                <template v-if="refusal !== undefined && refusedAt === chats" #below><Notice :of="refusal" size="sm" /></template>
            </RoleModelRow>
            <RowNote v-if="outdated" variant="block"><SandboxOutdatedNotice :missing="t(`sandbox.roleRunsOn.outdated`)" /></RowNote>
        </RowGroup>

        <slot />

        <RowGroup v-if="automationRows.length > 0" :label="t(`sandbox.roleRunsOn.automations`)">
            <RoleModelRow
                v-for="row in shownRows"
                :key="row.job"
                :row="row"
                :rungs="view.setups.length"
                :loaded="loaded"
                :open="open?.role === row.job"
                @press="(anchor: HTMLElement) => toggle(row.job, anchor)"
            >
                <template v-if="refusal !== undefined && refusedAt === row.job" #below><Notice :of="refusal" size="sm" /></template>
            </RoleModelRow>
            <RowNote v-if="folded > 0" variant="action" icon="chevron-down" @click="all = true">{{ t(`sandbox.roleRunsOn.moreAutomations`, { count: folded }) }}</RowNote>
        </RowGroup>

        <ResponsiveOverlay
            :model-value="open !== undefined"
            :anchor="open?.anchor"
            :header="openName"
            panel-class="w-72"
            side="bottom"
            cross="end"
            @update:model-value="setOpen"
        >
            <ModelJobPanel v-if="open !== undefined" bare :role="open.role" :view="panelView" :judge-off="false" :guidance-set="false" @move="choose" />
        </ResponsiveOverlay>
    </div>
</template>
