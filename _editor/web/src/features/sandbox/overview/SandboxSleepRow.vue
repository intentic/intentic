<!-- WHETHER THE COMPUTER THIS SANDBOX RUNS ON MAY PUT IT TO SLEEP (settings `sleepWhenUnused`, read by the daemon's quiet
     watch: off, it never tells its host's keeper it is unneeded). A row of the Overview's facts, beside its share of the
     machine, since both are about the machine it stands on. Drawn only for a sandbox on somebody's own machine, as a
     hosted one's idle stop is its plan's, and only once the settings have answered. Changing it is a settings write, maintainer and up at the daemon, so a member below reads it. -->
<script setup lang="ts">
import { Notice, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useId } from "vue";
import { useTier } from "../../../client/sandbox/useTier";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import SleepHint from "./hints/SleepHint.vue";
import OverviewSettingRow from "./row/OverviewSettingRow.vue";
import OverviewValue from "./row/OverviewValue.vue";

const t = useT();

const sandbox = useSandbox();
const { canShip } = useTier();
const { settings, patch, refusal, save } = useSandboxSettings();

const hosted = computed(() => (sandbox.active.value?.hosted ?? null) !== null);
const on = computed(() => settings.value?.sleepWhenUnused);
const shown = computed(() => !hosted.value && on.value !== undefined);
const id = useId();
</script>

<template>
    <OverviewSettingRow
        v-if="shown"
        data-setting="overview-sleep"
        :icon="on ? `moon` : `sun`"
        :label="t(`sandbox.sandboxOverview.sleepRow`)"
        :label-for="canShip ? id : undefined"
    >
        <template #hint><SleepHint :on="on === true" /></template>
        <OverviewValue :text="on ? t(`sandbox.sandboxOverview.sleepOn`) : t(`sandbox.sandboxOverview.sleepOff`)" />
        <!-- Below maintainer the words above are the whole row: the setting is read, with no switch to press. -->
        <template v-if="canShip" #action>
            <ToggleSwitch
                :input-id="id"
                :model-value="on"
                :disabled="save.isPending.value"
                class="ui-switch-sm shrink-0"
                @update:model-value="(value: boolean) => patch({ sleepWhenUnused: value })"
            />
        </template>
        <template v-if="refusal" #below><Notice :of="refusal" /></template>
    </OverviewSettingRow>
</template>
