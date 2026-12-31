<!-- WHAT A SECOND COMPUTER DOES, DRAWN: the first one is lost, its owner presses, and the newest backup runs on the second. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, BOX_GOOD, FIGURE } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";

const t = useT();
</script>

<template>
    <HintCard :title="t(`sandbox.second.hint.title`)">
        <figure :class="FIGURE">
            <div class="flex flex-wrap items-center gap-1.5">
                <span :class="BOX_FADED"><Icon name="desktop" />{{ t(`sandbox.second.hint.lost`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX"><Icon name="check" class="text-accent" />{{ t(`sandbox.second.hint.press`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX_GOOD"><Icon name="desktop" />{{ t(`sandbox.second.hint.runs`) }}</span>
            </div>
        </figure>
    </HintCard>
</template>
