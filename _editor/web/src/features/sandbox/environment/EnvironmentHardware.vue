<!-- WHAT A COMPUTER MUST HAVE TO RUN THIS SANDBOX'S ENVIRONMENT: a GPU, a least amount of memory, a processor type (the
     contract's schemas/hardware-needs.ts; `environment hardware` says the same from a shell). A runner without it is given
     no work, and a sandbox made from this one's definition is refused there. A need the computer this sandbox is on does not
     meet is marked on its own row. -->
<script setup lang="ts">
import type { HardwareNeed, HardwareNeeds, Processor } from "@intentic/sandbox-contract/schemas/hardware-needs";
import { Notice, Picker, type PickerOption, Row, RowGroup, RowNote, StatusBadge, ToggleSwitch } from "@intentic/ui";
import { formatFixed } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { accessWords } from "../../../client/sandbox/access/accessWords";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useTier } from "../../../client/sandbox/useTier";
import { ENVIRONMENT_KEY, useEnvironment } from "../../../models/sandbox/environment/useEnvironment";
import { useOperation } from "../../../workbench/operations/operations";

const t = useT();
const { canShip } = useTier();
const maintainersOnly = computed(() => accessWords({ kind: `tier`, floor: `maintainer` }).short);
const { state } = useEnvironment();
const queryClient = useQueryClient();

// A daemon older than the needs answers without them, and has nowhere to keep any.
const hardware = computed(() => state.value?.hardware);
const needs = computed<HardwareNeeds>(() => hardware.value?.needs ?? {});
const lacks = (need: HardwareNeed): boolean => hardware.value?.lacks.includes(need) === true;

const saving = useOperation<void>(`environment/hardware`);
const { busy, failure } = saving;
// The whole list goes each time: what is said replaces what was, so a need taken off is one left out.
const save = (next: HardwareNeeds): void => {
    void saving.run({
        what: t(`sandbox.environmentHardware.saving`),
        failed: t(`sandbox.environmentHardware.couldNotSave`),
        quiet: true,
        task: async () => {
            queryClient.setQueryData(ENVIRONMENT_KEY, await sandboxRpc.environment.setHardware(next));
        },
    });
};

const ANY = `any`;
const MB_PER_GB = 1024;
const SIZES = [8, 16, 32, 64, 128].map((gb) => gb * MB_PER_GB);
const memory = computed(() => (needs.value.memoryMb === undefined ? ANY : String(needs.value.memoryMb)));
const inGb = (mb: number): string => formatFixed(mb / MB_PER_GB, mb % MB_PER_GB === 0 ? 0 : 1);
// A size said from a shell is one of the choices while it is the answer.
const memoryOptions = computed<PickerOption[]>(() => [
    { value: ANY, label: t(`sandbox.environmentHardware.any`) },
    ...[...new Set([...SIZES, ...(needs.value.memoryMb === undefined ? [] : [needs.value.memoryMb])])]
        .toSorted((left, right) => left - right)
        .map((mb) => ({ value: String(mb), label: t(`sandbox.environmentHardware.atLeast`, { gb: inGb(mb) }) })),
]);
const processorOptions = computed<PickerOption<Processor | typeof ANY>[]>(() => [
    { value: ANY, label: t(`sandbox.environmentHardware.any`) },
    { value: `x64`, label: t(`sandbox.environmentHardware.x64`) },
    { value: `arm64`, label: t(`sandbox.environmentHardware.arm64`) },
]);

const setGpu = (on: boolean): void => {
    const { gpu: _gpu, ...rest } = needs.value;
    save(on ? { ...rest, gpu: true } : rest);
};
const setMemory = (picked: string | undefined): void => {
    const { memoryMb: _memoryMb, ...rest } = needs.value;
    if (picked !== undefined && picked !== memory.value) {
        save(picked === ANY ? rest : { ...rest, memoryMb: Number(picked) });
    }
};
const setProcessor = (picked: Processor | typeof ANY | undefined): void => {
    const { processor, ...rest } = needs.value;
    if (picked !== undefined && picked !== (processor ?? ANY)) {
        save(picked === ANY ? rest : { ...rest, processor: picked });
    }
};
const FIELD = `ui-field-sm w-44 max-w-full justify-between md:text-xs`;
</script>

<template>
    <RowGroup v-if="hardware !== undefined" data-setting="environment-hardware" :label="t(`sandbox.environmentHardware.group`)">
        <RowNote v-if="!canShip" icon="lock">{{ maintainersOnly }}</RowNote>
        <template v-else>
            <Row icon="bolt" :title="t(`sandbox.environmentHardware.gpu`)">
                <template v-if="lacks(`gpu`)" #meta><StatusBadge size="xs" variant="warning" :label="t(`sandbox.environmentHardware.notHere`)" /></template>
                <template #control>
                    <ToggleSwitch
                        :model-value="needs.gpu === true"
                        :disabled="busy"
                        :aria-label="t(`sandbox.environmentHardware.gpu`)"
                        @update:model-value="setGpu"
                    />
                </template>
            </Row>
            <Row icon="memory" :title="t(`sandbox.environmentHardware.memory`)">
                <template v-if="lacks(`memoryMb`)" #meta><StatusBadge size="xs" variant="warning" :label="t(`sandbox.environmentHardware.notHere`)" /></template>
                <template #control>
                    <Picker
                        :model-value="memory"
                        :options="memoryOptions"
                        :disabled="busy"
                        :aria-label="t(`sandbox.environmentHardware.memory`)"
                        :class="FIELD"
                        @update:model-value="setMemory"
                    />
                </template>
            </Row>
            <Row icon="cpu" :title="t(`sandbox.environmentHardware.processor`)">
                <template v-if="lacks(`processor`)" #meta><StatusBadge size="xs" variant="warning" :label="t(`sandbox.environmentHardware.notHere`)" /></template>
                <template #control>
                    <Picker
                        :model-value="needs.processor ?? ANY"
                        :options="processorOptions"
                        :disabled="busy"
                        :aria-label="t(`sandbox.environmentHardware.processor`)"
                        :class="FIELD"
                        @update:model-value="setProcessor"
                    />
                </template>
            </Row>
            <RowNote v-if="failure !== undefined" variant="block"><Notice :of="failure" /></RowNote>
        </template>
    </RowGroup>
</template>
