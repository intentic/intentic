<!-- SLEEP, DRAWN: what happens once nobody is here, and the two things that wake it; or, while automations keep it up,
     which ones do, and what would let it sleep. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_GOOD, FIGURE } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";

const { on, holders } = defineProps<{
    on: boolean;
    /** The automations that hold it awake although it is on. */
    holders: readonly string[];
}>();

const t = useT();
const kept = computed(() => holders.length > 0);
const title = computed(() => t(kept.value ? `sandbox.overviewHint.sleep.kept` : on ? `sandbox.overviewHint.sleep.on` : `sandbox.overviewHint.sleep.off`));
const NAMED = 4;
</script>

<template>
    <HintCard :title="title">
        <figure v-if="kept" :class="FIGURE">
            <div class="flex flex-wrap items-center gap-1.5">
                <span v-for="holder in holders.slice(0, NAMED)" :key="holder" :class="BOX" class="max-w-full"
                    ><Icon name="automations" class="shrink-0 text-subtle" /><span class="min-w-0 truncate">{{ holder }}</span></span
                >
                <span v-if="holders.length > NAMED" class="text-muted">+{{ holders.length - NAMED }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX_GOOD"><Icon name="sun" />{{ t(`sandbox.overviewHint.sleep.runs`) }}</span>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
                <span :class="BOX"><Icon name="ban" class="text-subtle" />{{ t(`sandbox.overviewHint.sleep.disabled`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX"><Icon name="moon" class="text-accent" />{{ t(`sandbox.overviewHint.sleep.sleeps`) }}</span>
            </div>
        </figure>
        <figure v-else :class="FIGURE">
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
