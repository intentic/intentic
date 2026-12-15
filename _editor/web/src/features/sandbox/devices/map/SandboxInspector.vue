<!-- THE INSPECTOR ON A SANDBOX, or on the several picked for a batch. One open sandbox is its panel (SandboxPanel.vue);
     while sandboxes are being picked, the bar that acts on all of them over a short list of the picked, each with the
     box that drops it from the batch. The list's own answer (a batch's) is said here once, not under any one row. -->
<script setup lang="ts">
import { cardStatus, type DeviceSandboxGroup, Icon, isUntitled, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import Checkbox from "primevue/checkbox";
import type { MachineRow, DeviceRow } from "../../../../models/sandbox/devices/deviceRows";
import type { useMoveTo } from "../../placement/useMoveTo";
import SandboxBatchBar from "../batch/SandboxBatchBar.vue";
import type { SandboxSelection } from "../batch/sandboxSelection";
import DeviceOpFailure from "../runners/DeviceOpFailure.vue";
import type { DeviceOps } from "../runners/deviceOps";
import type { MapPart } from "./machineMap";
import { DOT, PANEL, STATUS_DOT, WORD } from "./panel";
import SandboxPanel from "./SandboxPanel.vue";

const t = useT();

const { machine, groups, manager, ops, selection, picking, readAt, canShip, moveTo, logoOf } = defineProps<{
    machine: MachineRow;
    /** The one sandbox open, or the ones picked. */
    groups: readonly DeviceSandboxGroup[];
    /** The door container verbs go through. */
    manager: DeviceRow | undefined;
    ops: DeviceOps;
    selection: SandboxSelection;
    /** Sandboxes are being picked for a batch: the bar, and the picked as a list. */
    picking: boolean;
    readAt: number;
    canShip: boolean;
    moveTo: ReturnType<typeof useMoveTo>;
    /** Each sandbox's picture, as the page already reads it for the plates. */
    logoOf: (group: DeviceSandboxGroup) => string | null | undefined;
}>();

const emit = defineEmits<{ stopPicking: []; refetch: []; open: [part: MapPart] }>();
</script>

<template>
    <div class="flex min-w-0 flex-col gap-2">
        <SandboxBatchBar v-if="picking && selection.selectable.value" :selection="selection" :ops="ops" @cancel="emit(`stopPicking`)" />
        <p v-if="picking && groups.length === 0" class="px-1 text-xs text-muted">{{ t(`sandbox.machineMap.pickOnMap`) }}</p>

        <!-- A run's one answer belongs to the list, not to a row: the rows it was about may be the ones that just left. -->
        <div v-if="ops.failure.value?.key === ops.listKey" class="mb-2">
            <DeviceOpFailure :of="ops.failure.value.notice" :machine="machine.label" />
        </div>
        <p v-else-if="ops.outcome.value?.key === ops.listKey" class="mb-2 flex items-center gap-1.5 text-xs text-muted" role="status">
            <Icon name="check-circle" class="shrink-0 text-success" aria-hidden="true" />{{ ops.outcome.value.message }}
        </p>

        <!-- THE PICKED, one line each: what a batch is about to act on, and the box that drops one from it. A box is dead
             rather than absent on a row that can't go in a batch: the reason is the one thing somebody who ticked it wants. -->
        <div v-if="picking && groups.length > 0" :class="[PANEL, `divide-y divide-line-subtle`]">
            <section v-for="group in groups" :key="group.sandboxId" :aria-label="group.title" class="flex min-w-0 flex-col gap-1.5 px-4 py-2.5">
                <div class="flex min-w-0 items-center gap-2.5">
                    <Checkbox
                        :model-value="selection.picked.value.has(group.sandboxId)"
                        :binary="true"
                        size="small"
                        :disabled="selection.unpickable(group) !== undefined || ops.working.value"
                        :aria-label="group.title"
                        :class="selection.unpickable(group) !== undefined ? `opacity-40` : undefined"
                        v-tooltip.top="selection.unpickable(group)"
                        @update:model-value="(on: boolean) => selection.pick(group, on)"
                    />
                    <SandboxLogo :image="logoOf(group)" :name="isUntitled(group) ? undefined : group.title" :size="18" />
                    <span class="min-w-0 flex-1 truncate text-xs text-content">{{ isUntitled(group) ? t(`ui.deviceDetail.unnamed`) : group.title }}</span>
                    <span
                        class="text-2xs"
                        :class="[
                            WORD[cardStatus(group, ops.workingIds.value.includes(group.sandboxId)).variant],
                            ops.workingIds.value.includes(group.sandboxId) ? `inline-flex items-center gap-1.5` : [STATUS_DOT, DOT[cardStatus(group, false).variant]],
                        ]"
                    >
                        <Icon v-if="ops.workingIds.value.includes(group.sandboxId)" name="spinner" spin class="text-2xs text-info" aria-hidden="true" />{{
                            cardStatus(group, ops.workingIds.value.includes(group.sandboxId)).label
                        }}
                    </span>
                </div>
                <DeviceOpFailure
                    v-if="ops.failure.value?.key === ops.rowKey(group)"
                    :of="ops.failure.value.notice"
                    :command="ops.failure.value.command"
                    :machine="machine.label"
                />
            </section>
        </div>

        <SandboxPanel
            v-else-if="!picking && groups[0]"
            :key="groups[0].sandboxId"
            :machine="machine"
            :group="groups[0]"
            :manager="manager"
            :ops="ops"
            :read-at="readAt"
            :can-ship="canShip"
            :move-to="moveTo"
            :logo="logoOf(groups[0])"
            @open="(part) => emit(`open`, part)"
            @refetch="emit(`refetch`)"
        />
    </div>
</template>
