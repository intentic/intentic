<script setup lang="ts">
import type { AgentAccess } from "@intentic/sandbox-contract/schemas/members";
import { RowGroup, Section, SegmentedControl, SurfaceGround, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId } from "vue";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import AssistantRoleField from "../person/AssistantRoleField.vue";
import { type AccessAnswers, type AccessFacet, facetsOf, withAgents } from "./accessAnswers";
import AccessRows from "./AccessRows.vue";

// AN ACCESS, ANSWERED: how its people work, then what it reaches, a row per kind of thing (AccessRows.vue). The one
// editor of a person's own answers and of a shared access, whose holders are people and bots; what holds a role is its
// rows alone, on its Access tab (features/sandbox/roles/access/RoleReach.vue).

const {
    answers,
    spends = true,
    person,
    readonly = false,
    disabled = false,
} = defineProps<{
    answers: AccessAnswers;
    /** Whether what conversations spend is asked here: not where nothing runs, or a role of theirs answers it. */
    spends?: boolean;
    /** Whose answers these are; absent on an access several may hold. */
    person?: string | undefined;
    readonly?: boolean;
    disabled?: boolean;
}>();
const emit = defineEmits<{ change: [change: AccessAnswers] }>();
const t = useT();
const advanced = usePageAdvanced();

const agents = computed<AgentAccess>(() => answers.agents ?? `run`);
// What each choice means rides on the choice itself, as a hover card, rather than as a line under the control.
const AGENTS = computed(() => [
    {
        value: `off` as const,
        label: t(`sandbox.sandboxAccess.agentsOff`),
        title: { title: t(`sandbox.sandboxAccess.tipOffTitle`), note: t(`sandbox.sandboxAccess.tipOffNote`) },
    },
    {
        value: `chat` as const,
        label: t(`sandbox.sandboxAccess.agentsChat`),
        title: { title: t(`sandbox.sandboxAccess.tipChatTitle`), note: t(`sandbox.sandboxAccess.tipChatNote`) },
    },
    {
        value: `home` as const,
        label: t(`sandbox.sandboxAccess.agentsHome`),
        title: { title: t(`sandbox.sandboxAccess.tipHomeTitle`), note: t(`sandbox.sandboxAccess.tipHomeNote`) },
    },
    {
        value: `run` as const,
        label: t(`sandbox.sandboxAccess.agentsRun`),
        title: { title: t(`sandbox.sandboxAccess.tipRunTitle`), note: t(`sandbox.sandboxAccess.tipRunNote`) },
    },
]);
const open = ref<AccessFacet>();
const pickAgents = (next: AgentAccess): void => {
    const change = withAgents(answers, next);
    // A chat is nothing without folders, so the one answer it waits for opens with it.
    if (change.areas?.length === 0) {
        open.value = `folders`;
    }
    emit(`change`, change);
};
const facets = computed(() => facetsOf(answers, spends));
const landsId = useId();
</script>

<template>
    <div class="flex min-w-0 flex-col gap-5">
        <Section :label="t(`sandbox.sandboxAccess.agentsSection`)">
            <div class="flex flex-col gap-2">
                <SegmentedControl
                    wrap
                    :model-value="agents"
                    :options="AGENTS"
                    :class="{ 'pointer-events-none opacity-60': readonly || disabled }"
                    @update:model-value="pickAgents"
                />
                <div v-if="agents === `home` && (advanced || answers.lands === true)" class="flex items-center gap-3 py-1.5">
                    <label :for="landsId" class="min-w-0 flex-1 cursor-pointer text-sm text-content">{{ t(`sandbox.sandboxAccess.homeLands`) }}</label>
                    <ToggleSwitch
                        :input-id="landsId"
                        :model-value="answers.lands === true"
                        :disabled="readonly || disabled"
                        class="ui-switch-sm shrink-0"
                        @update:model-value="(lands: boolean) => emit(`change`, { lands: lands || undefined })"
                    />
                </div>
            </div>
        </Section>

        <AssistantRoleField
            v-if="agents === `home`"
            :assistants="answers.assistants"
            :person="person"
            :disabled="readonly || disabled"
            @change="(assistants) => emit(`change`, { assistants })"
        />

        <SurfaceGround>
            <RowGroup :label="t(`sandbox.sandboxAccess.reaches`)" data-access-rows>
                <AccessRows
                    v-model:open="open"
                    :answers="answers"
                    :facets="facets"
                    :readonly="readonly"
                    :disabled="disabled"
                    :person="person !== undefined"
                    @change="(change) => emit(`change`, change)"
                />
            </RowGroup>
        </SurfaceGround>
    </div>
</template>
