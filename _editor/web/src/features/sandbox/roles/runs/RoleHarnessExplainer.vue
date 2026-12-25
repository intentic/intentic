<!-- The (i) of a role's harness: what Auto comes to for each kind of model, as lanes from the model to the profile it gets
     (the contract's rule, models/harness/harness-profile.ts), and that a pick here is the last word. -->
<script setup lang="ts">
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, FIGURE, LANE } from "../../../../components/explainerAtoms";
import { choiceName } from "../../../../models/harness/harnessProfile";

const t = useT();

const LANES = computed(
    () =>
        [
            { profile: `strong`, icon: `sparkles`, model: t(`sandbox.roleRunsOn.harness.explainer.frontier`) },
            { profile: `standard`, icon: `cloud`, model: t(`sandbox.roleRunsOn.harness.explainer.hosted`) },
            { profile: `lean`, icon: `cpu`, model: t(`sandbox.roleRunsOn.harness.explainer.local`) },
        ] as const,
);
// How full each profile's bar is drawn: a picture of more and less, not a measurement.
const FILL = { strong: `w-full`, standard: `w-3/5`, lean: `w-1/5` } as const;
</script>

<template>
    <InfoHint :label="t(`sandbox.roleRunsOn.harness.explainer.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.roleRunsOn.harness.explainer.title`) }}</p>
            <figure :class="FIGURE">
                <span :class="LANE">{{ choiceName(`auto`) }}</span>
                <div class="grid grid-cols-[auto_auto_auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
                    <template v-for="lane in LANES" :key="lane.profile">
                        <span :class="BOX"><Icon :name="lane.icon" class="text-subtle" />{{ lane.model }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span class="text-2xs text-content">{{ choiceName(lane.profile) }}</span>
                        <span class="h-1.5 rounded-full bg-content/10"><span class="block h-full rounded-full bg-accent" :class="FILL[lane.profile]" /></span>
                    </template>
                </div>
            </figure>
            <p class="m-0 flex items-center gap-2 text-muted"><Icon name="id-card" class="shrink-0 text-subtle" />{{ t(`sandbox.roleRunsOn.harness.explainer.wins`) }}</p>
        </div>
    </InfoHint>
</template>
