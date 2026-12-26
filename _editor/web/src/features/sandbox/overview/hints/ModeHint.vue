<!-- HOW IT RUNS, DRAWN: the three steps finished work goes through, each with the face of whoever takes it, read off the
     rules in force. A hands-on sandbox whose owner switched one of them on shows Intentic on that step. -->
<script setup lang="ts">
import { handsOffChanges, type ManagedRule } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { AppBrand, Avatar, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAccount } from "../../../../client/auth/useAccount";
import { ARROW, AREA_GOOD, FIGURE, LANE } from "../../../../components/explainerAtoms";
import { useSandboxMode } from "../../../../models/sandbox/mode/useSandboxMode";
import HintCard from "../../../../components/hint/HintCard.vue";

const t = useT();
const { user } = useAccount();
const { mode, settings } = useSandboxMode();

const FACE = 18;
const title = computed(() => (mode.value === `hands-off` ? t(`sandbox.mode.handsOff.line`) : t(`sandbox.mode.handsOn.line`)));
const steps = computed(() => {
    const yours = mode.value === `hands-off` ? [] : handsOffChanges(settings.value?.rules ?? []);
    const words: readonly (readonly [ManagedRule, string])[] = [
        [`land`, t(`sandbox.overviewHint.mode.land`)],
        [`version`, t(`sandbox.overviewHint.mode.version`)],
        [`push`, t(`sandbox.overviewHint.mode.push`)],
    ];
    return words.map(([which, label]) => ({ which, label, you: yours.includes(which) }));
});
</script>

<template>
    <HintCard :title="title">
        <figure :class="FIGURE">
            <span :class="LANE">{{ t(`sandbox.overviewHint.mode.lane`) }}</span>
            <div class="flex items-stretch gap-1.5">
                <template v-for="(step, index) in steps" :key="step.which">
                    <Icon v-if="index > 0" name="arrow-right" class="self-center" :class="ARROW" aria-hidden="true" />
                    <div
                        class="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md px-1 py-2 text-center text-2xs leading-tight"
                        :class="step.you ? `border border-line bg-card text-content` : AREA_GOOD"
                        :data-step="step.which"
                        :data-by="step.you ? `you` : `itself`"
                    >
                        <Avatar v-if="step.you" :size="FACE" :src="user?.image" :name="user?.name" aria-hidden="true" />
                        <AppBrand v-else shape="mark" class="text-base" aria-hidden="true" />
                        <span class="font-medium">{{ step.label }}</span>
                        <span class="text-muted">{{ step.you ? t(`sandbox.overviewHint.mode.byYou`) : t(`sandbox.overviewHint.mode.byItself`) }}</span>
                    </div>
                </template>
            </div>
        </figure>
    </HintCard>
</template>
