<!-- One entry of a list of models in a line of text: the model by its catalog name and its tier on the composer's own
     ladder (EffortMeter), lit the same way, so a setup named "Medium" is not read as an effort. A model that takes a tier
     and is given none says so beside an unlit ladder; one whose provider is not connected says that. `mark` leads with the
     provider's mark, where the row it stands on does not already. -->
<script setup lang="ts">
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { effortLabelOf, effortRungFill, effortRungOf, effortsFor } from "../../models/providers/effortScale";
import { describePin } from "../../models/providers/modelPins";
import { honoredPinKnobs } from "../../models/providers/pickerRunSettings";
import { modelLabelFor } from "../../models/providers/providerCatalog";
import { shortModelLabel } from "../../models/providers/shortModelLabel";
import ProviderLogo from "./ProviderLogo.vue";

const t = useT();

const { pin, mark = false } = defineProps<{ pin: ModelPin; mark?: boolean }>();

const model = computed(() => shortModelLabel(modelLabelFor(pin.provider, pin.model)));
// Only what the run honours: a stored tier the provider does not take is not drawn (pickerRunSettings.ts).
const run = computed(() => honoredPinKnobs(pin));
const ladder = computed(() => effortRungOf(run.value.effort, pin.provider, pin.model, run.value.thinking, pin.harness));
const rungs = computed(() => ladder.value?.rungs ?? effortsFor(pin.provider, pin.model, run.value.thinking, pin.harness).length);
const tier = computed(() => effortLabelOf(run.value.effort, pin.provider, pin.model, run.value.thinking, pin.harness));
const described = computed(() => describePin(pin, pin.model));
const missing = computed(() => {
    if (described.value.ready) {
        return undefined;
    }
    return described.value.accountGone === true ? t(`sandbox.modelPinList.accountGone`) : t(`sandbox.modelPinList.notConnected`);
});
</script>

<template>
    <span class="flex min-w-0 items-center gap-1.5" data-model-run>
        <ProviderLogo v-if="mark" :provider="pin.provider" class="shrink-0" />
        <span class="min-w-0 truncate" v-tooltip.top.overflow="model">{{ model }}</span>
        <span v-if="rungs > 0" class="flex shrink-0 items-end gap-px" aria-hidden="true">
            <span
                v-for="index in rungs"
                :key="index"
                class="h-2.5 w-0.75 rounded-xs"
                :class="ladder !== undefined && index - 1 <= ladder.rung ? `` : `bg-content/15`"
                :style="ladder !== undefined && index - 1 <= ladder.rung ? { backgroundColor: effortRungFill(index - 1, rungs) } : undefined"
            ></span>
        </span>
        <!-- The ladder says a tier by itself; its word is for a screen reader, and for a model with no ladder to draw. -->
        <span v-if="tier !== undefined" class="shrink-0" :class="rungs > 0 && `sr-only`">{{ tier }}</span>
        <span v-else-if="rungs > 0" class="shrink-0 text-subtle">{{ t(`chat.pickerRunSettings.defaultEffort`) }}</span>
        <span v-if="missing !== undefined" class="shrink-0 text-warning">{{ missing }}</span>
    </span>
</template>
