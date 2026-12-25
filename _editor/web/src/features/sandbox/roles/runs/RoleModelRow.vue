<!-- One of a role's jobs and the model it runs on: the provider's mark, whose job it is, the model with its effort rungs,
     and at the end its place on the model ladder, which is the press that moves it. A job on no rung leads with what it is
     instead, since no provider can be named for it. -->
<script lang="ts">
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { IconName } from "@intentic/ui";

export interface RoleJobRow {
    readonly job: ModelRole;
    readonly icon: IconName;
    readonly name: string;
    /** The rung it is on, or what stands in place of one. */
    readonly on: string;
    /** That rung's place on the ladder, from the lowest; undefined on none. */
    readonly rung: number | undefined;
    /** The model it runs on first; undefined where a rung holds none, or none is chosen here. */
    readonly pin: ModelPin | undefined;
    /** What is said in place of a model. */
    readonly note: string;
}
</script>

<script setup lang="ts">
import { Row } from "@intentic/ui";
import ValuePress from "../../../../components/pick/ValuePress.vue";
import ModelRun from "../../../../parts/providers/ModelRun.vue";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";
import LadderRung from "../../agent-settings/jobs/LadderRung.vue";

const { row, rungs, loaded, open, held = false } = defineProps<{
    row: RoleJobRow;
    /** How many rungs the ladder has. */
    rungs: number;
    /** Whether the placements have been read: until then a bar stands where the model will, and nothing is pressed. */
    loaded: boolean;
    open: boolean;
    /** Read, not pressed: the daemon is too old to take a rung for it. */
    held?: boolean;
}>();
const emit = defineEmits<{ press: [HTMLElement] }>();
defineSlots<{ below?: () => unknown }>();
</script>

<template>
    <Row :title="row.name" :data-role-job="row.job">
        <template #lead="{ iconClass }">
            <ProviderLogo v-if="loaded && row.pin !== undefined" :provider="row.pin.provider" class="shrink-0 text-muted" :class="iconClass" />
            <Icon v-else :name="row.icon" class="shrink-0 text-muted" :class="iconClass" aria-hidden="true" />
        </template>
        <template #description>
            <span v-if="!loaded" class="skeleton my-0.5 block h-2.5 w-36" aria-hidden="true"></span>
            <ModelRun v-else-if="row.pin !== undefined" :pin="row.pin" />
            <span v-else class="block truncate">{{ row.note }}</span>
        </template>
        <template #control>
            <span v-if="!loaded" class="skeleton h-3 w-20" aria-hidden="true"></span>
            <ValuePress
                v-else
                :open="open"
                :disabled="held"
                :aria-label="`${row.name}: ${row.on}`"
                @press="(anchor: HTMLElement) => emit(`press`, anchor)"
            >
                <!-- A phone's row has room for the name beside its model, not for the glyph too: the panel it opens draws it. -->
                <LadderRung v-if="row.rung !== undefined" :rungs="rungs" :at="row.rung" class="shrink-0 text-base text-muted max-md:hidden" />
                {{ row.on }}
            </ValuePress>
        </template>
        <template v-if="$slots[`below`]" #below><slot name="below" /></template>
    </Row>
</template>
