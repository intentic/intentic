<!-- THE HOST GPU, FOR A SANDBOX WHOSE GPU SWITCH IS ON (settings `gpu`, read by the daemon's hosts/gpu/gpu-state.ts and
     by bin/gpu-run). On a Windows PC that GPU is the owner's display GPU, shared through WSL, so agents get it on request
     (`gpu-run <command>`) unless this switch gives it to every command they run. After the computer reported a GPU reset
     the daemon pauses GPU work (`gpu.pausedFor`, its own state served with the settings), and this row is where the owner reads why and resumes it. A row of the
     Overview's facts beside the sleep switch, since both are about the machine it stands on. Drawn only where the Docker
     capability asks for the GPU, or something about the GPU is already set; changing it is a settings write, and one that sends `gpu` without the pause resumes. -->
<script setup lang="ts">
import { Notice, StatusBadge, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useId } from "vue";
import { useTier } from "../../../client/sandbox/useTier";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import GpuHint from "./hints/GpuHint.vue";
import OverviewSettingRow from "./row/OverviewSettingRow.vue";
import OverviewValue from "./row/OverviewValue.vue";

const t = useT();

const { canShip } = useTier();
const { settings, patch, refusal, save } = useSandboxSettings();
const { capabilities } = useCapabilities();

const gpu = computed(() => settings.value?.gpu);
// The Docker capability echoes its GPU ask as a boolean (docker.handler.ts `echo`).
const asked = computed(() => capabilities.value.some((capability) => capability.kind === `docker` && capability.config[`gpu`] === true));
const shown = computed(() => gpu.value !== undefined && (asked.value || gpu.value.pausedFor !== undefined || gpu.value.shells === `all`));
const all = computed(() => gpu.value?.shells === `all`);
const id = useId();

const resume = (): void => {
    if (gpu.value === undefined) {
        return;
    }
    const { pausedFor: _cleared, ...rest } = gpu.value;
    patch({ gpu: rest });
};
const setAll = (value: boolean): void => {
    if (gpu.value !== undefined) {
        patch({ gpu: { ...gpu.value, shells: value ? `all` : `on-request` } });
    }
};
</script>

<template>
    <OverviewSettingRow
        v-if="shown && gpu"
        data-setting="overview-gpu"
        icon="bolt"
        :label="t(`sandbox.sandboxOverview.gpu`)"
        :label-for="canShip ? id : undefined"
    >
        <template #hint><GpuHint :all="all" /></template>
        <OverviewValue :text="all ? t(`sandbox.sandboxOverview.gpuAll`) : t(`sandbox.sandboxOverview.gpuOnRequest`)">
            <template v-if="gpu.pausedFor !== undefined" #aside>
                <StatusBadge size="xs" loud variant="warning" :label="t(`sandbox.sandboxOverview.gpuPausedTag`)" />
            </template>
        </OverviewValue>
        <template v-if="canShip" #action>
            <ToggleSwitch :input-id="id" :model-value="all" :disabled="save.isPending.value" class="ui-switch-sm shrink-0" @update:model-value="setAll" />
        </template>
        <!-- Why it is paused is the reader's to act on, so it stands on the page and never only on a card. -->
        <template v-if="refusal || gpu.pausedFor !== undefined" #below>
            <div v-if="gpu.pausedFor !== undefined" data-gpu="paused" class="flex min-w-0 flex-col items-start gap-1">
                <span class="min-w-0 break-words text-muted">{{ gpu.pausedFor }}</span>
                <button v-if="canShip" type="button" :class="ui.textButton({ inline: true }, `shrink-0 font-medium`)" :disabled="save.isPending.value" @click="resume">
                    {{ t(`sandbox.sandboxOverview.gpuResume`) }}
                </button>
            </div>
            <Notice v-if="refusal" :of="refusal" />
        </template>
    </OverviewSettingRow>
</template>
