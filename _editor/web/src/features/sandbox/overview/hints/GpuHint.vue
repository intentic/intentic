<!-- WHICH COMMANDS GET THE GPU, DRAWN: one an agent runs through gpu-run, and one it does not, under the answer in force. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, BOX_GOOD, FIGURE } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";

const { all } = defineProps<{ all: boolean }>();

const t = useT();
// Commands, which no language translates.
const COMMANDS = [
    { text: `gpu-run python train.py`, asked: true },
    { text: `python train.py`, asked: false },
];
</script>

<template>
    <HintCard :title="t(`sandbox.sandboxOverview.gpuTipNote`)">
        <figure :class="FIGURE">
            <div class="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-1.5 gap-y-2">
                <template v-for="command in COMMANDS" :key="command.text">
                    <code class="justify-self-start font-mono" :class="BOX">{{ command.text }}</code>
                    <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                    <span class="flex">
                        <span v-if="all || command.asked" :class="BOX_GOOD"><Icon name="check" />{{ t(`sandbox.overviewHint.gpu.with`) }}</span>
                        <span v-else :class="BOX_FADED"><Icon name="times" />{{ t(`sandbox.overviewHint.gpu.without`) }}</span>
                    </span>
                </template>
            </div>
        </figure>
    </HintCard>
</template>
