<!-- How much of the harness a role's turns get, whatever model serves them: the pick as pills, its few words under the name,
     and what it gives as chips that light and dim in place, so a press shows what it takes away. Auto names no profile, so
     it draws none: which one it comes to is the model's, and the (i) says how. -->
<script setup lang="ts">
import type { HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { Row, RowGroup, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import GrantChips from "../../../../components/GrantChips.vue";
import { choiceName, choiceOf, HARNESS_CHOICES, type HarnessChoice, profileChips, profileOf } from "../../../../models/harness/harnessProfile";
import RoleHarnessExplainer from "./RoleHarnessExplainer.vue";

const t = useT();

const profile = defineModel<HarnessProfile | undefined>({ required: true });

const choice = computed({
    get: () => choiceOf(profile.value),
    set: (next: HarnessChoice) => {
        profile.value = profileOf(next);
    },
});
const options = computed(() => HARNESS_CHOICES.map((value) => ({ value, label: choiceName(value) })));
const chips = computed(() => (profile.value === undefined ? undefined : profileChips(profile.value)));
</script>

<template>
    <RowGroup :label="t(`sandbox.roleRunsOn.harness.group`)" data-harness-choice>
        <template #info><RoleHarnessExplainer /></template>
        <Row icon="toolbox" :title="t(`sandbox.harnessProfile.runsAs`)" :description="t(`sandbox.roleRunsOn.harness.${choice}`)" indent>
            <template #control>
                <SegmentedControl wrap v-model="choice" :options="options" :aria-label="t(`sandbox.harnessProfile.runsAs`)" />
            </template>
            <template v-if="chips !== undefined" #below><GrantChips :chips="chips" /></template>
        </Row>
    </RowGroup>
</template>
