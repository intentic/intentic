<script setup lang="ts">
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { ResponsiveOverlay } from "@intentic/ui";
import type { JobKind } from "../../../../models/conversations/accounts/modelPickerState";
import ModelPinPickerBody from "./ModelPinPickerBody.vue";
import { useT } from "@intentic/ui/i18n";

// Frame the settings-page model picker opens in: anchored on desktop, a sheet on phone, split into frame/body like the
// shell picker's (HostModelPicker) since only the frame differs per surface. Mounted once and driven by `open`; the
// body remounts each open, giving it a fresh search box and refreshed catalogs.

const t = useT();

const emit = defineEmits<{ "update:open": [boolean]; pick: [ModelPin]; configure: [ModelPin] }>();
const { open, anchor, header, pin, current, knobs, accounts, taken, helperJobs, kinds } = defineProps<{
    open: boolean;
    // The trigger the panel hangs off: the row being edited, or the list's own Add button.
    anchor?: HTMLElement | undefined;
    // Overrides the row's wording; needed since this panel looks identical whether editing one job or a selection.
    header?: string | undefined;
    // The entry being re-pointed, or undefined while adding one.
    pin?: ModelPin | undefined;
    // While adding: the job's own first model, which the list ticks as current.
    current?: ModelPin | undefined;
    // Whether this list's entries carry their own run settings.
    knobs?: boolean;
    // Whether this list's entries may name the account that pays (a setup's).
    accounts?: boolean;
    // `${provider}:${model}` of every entry already in the list.
    taken?: readonly string[];
    // Whether the list feeds one-shot helper jobs only, where a helper-only model may be picked.
    helperJobs?: boolean;
    // What the list's jobs take beside text, where a model that does only that may be picked.
    kinds?: readonly JobKind[];
}>();
</script>

<template>
    <!-- Same 26rem panel as the shell's picker. -->
    <ResponsiveOverlay
        :model-value="open"
        :anchor="anchor"
        :header="header ?? (pin === undefined ? t(`sandbox.modelPinPicker.addModel`) : t(`shared.model`))"
        panel-class="w-[26rem]"
        side="bottom"
        @update:model-value="emit(`update:open`, $event)"
    >
        <ModelPinPickerBody
            :pin="pin"
            :current="current"
            :knobs="knobs"
            :accounts="accounts"
            :taken="taken"
            :helper-jobs="helperJobs"
            :kinds="kinds"
            @pick="emit(`pick`, $event)"
            @configure="emit(`configure`, $event)"
            @close="emit(`update:open`, false)"
        />
    </ResponsiveOverlay>
</template>
