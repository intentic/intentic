<!-- SLEEP, DRAWN: what happens once nobody is here, and the two things that wake it. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_GOOD, FIGURE } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";

defineProps<{ on: boolean }>();

const t = useT();
</script>

<template>
    <HintCard :title="on ? t(`sandbox.overviewHint.sleep.on`) : t(`sandbox.overviewHint.sleep.off`)">
        <figure :class="FIGURE">
            <div class="flex flex-wrap items-center gap-1.5">
                <span :class="BOX"><Icon name="eye-slash" class="text-subtle" />{{ t(`sandbox.overviewHint.sleep.nobody`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span v-if="on" :class="BOX"><Icon name="moon" class="text-accent" />{{ t(`sandbox.overviewHint.sleep.sleeps`) }}</span>
                <span v-else :class="BOX_GOOD"><Icon name="sun" />{{ t(`sandbox.overviewHint.sleep.runs`) }}</span>
            </div>
            <div v-if="on" class="flex flex-wrap items-center gap-1.5">
                <span :class="BOX"><Icon name="clock" class="text-subtle" />{{ t(`sandbox.overviewHint.sleep.schedule`) }}</span>
                <span :class="BOX"><Icon name="eye" class="text-subtle" />{{ t(`sandbox.overviewHint.sleep.opened`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX_GOOD"><Icon name="sun" />{{ t(`sandbox.overviewHint.sleep.wakes`) }}</span>
            </div>
        </figure>
    </HintCard>
</template>
