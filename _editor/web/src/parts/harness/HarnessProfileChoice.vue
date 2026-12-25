<!-- "Runs as": which harness profile a model runs on (Auto, Full, Standard, Lean), with one line under it saying what the
     pick drops and why, or what Auto runs it on here (models/harness/harnessProfile.ts). Auto is `undefined`, which stores
     nothing. Drawn on the endpoint and local model cards; what goes under the line (an endpoint's per-model list) is the
     slot's. A role's own answer is a row on its Runs on tab (features/sandbox/roles/runs/RoleHarness.vue). -->
<script setup lang="ts">
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { choiceLine, choiceOf, choiceOptions, type HarnessChoice, type HarnessPlace, profileOf } from "../../models/harness/harnessProfile";

const t = useT();

const { place } = defineProps<{
    /** Where the choice is made, which decides what Auto means there. */
    place: HarnessPlace;
}>();

const profile = defineModel<HarnessProfile | undefined>({ required: true });

const choice = computed(() => choiceOf(profile.value));
const options = computed(() => choiceOptions(place).map(({ value, label }) => ({ value, label })));
const line = computed(() => choiceLine(choice.value, place));
const pick = (next: HarnessChoice): void => {
    profile.value = profileOf(next);
};
</script>

<template>
    <div class="flex flex-col gap-1" data-harness-choice>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span class="ui-field-label">{{ t(`sandbox.harnessProfile.runsAs`) }}</span>
            <SegmentedControl class="shrink-0" :model-value="choice" :options="options" :aria-label="t(`sandbox.harnessProfile.runsAs`)" @update:model-value="pick" />
        </div>
        <p class="text-xs text-subtle" data-harness-line>{{ line }}</p>
        <slot />
    </div>
</template>
