<!-- WHAT IS TOLD OF A SANDBOX THAT CANNOT BE REACHED, DRAWN: one that is lost, and one that was switched off on purpose. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";

const t = useT();
</script>

<template>
    <HintCard :title="t(`settings.hint.silence.title`)">
        <figure :class="FIGURE">
            <div class="grid grid-cols-[auto_auto_1fr] items-center justify-items-start gap-x-1.5 gap-y-2">
                <span :class="BOX"><Icon name="exclamation-circle" class="text-warning" />{{ t(`settings.hint.silence.lost`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX"><Icon name="bell" class="text-accent" />{{ t(`settings.hint.silence.told`) }}</span>
                <span :class="BOX"><Icon name="moon" class="text-subtle" />{{ t(`settings.hint.silence.meant`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX_FADED">{{ t(`settings.hint.silence.nothing`) }}</span>
            </div>
        </figure>
    </HintCard>
</template>
