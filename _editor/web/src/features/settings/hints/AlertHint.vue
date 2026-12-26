<!-- AN ALERT, DRAWN: what sets it apart from a question, which is why it alone rings while the reader is here. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";

const t = useT();
</script>

<template>
    <HintCard :title="t(`settings.hint.alert.title`)">
        <figure :class="FIGURE">
            <div class="grid grid-cols-[auto_auto_1fr] items-center justify-items-start gap-x-1.5 gap-y-2">
                <span :class="BOX"><Icon name="bell" class="text-accent" />{{ t(`settings.hint.alert.alert`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX"><Icon name="clock" class="text-accent" />{{ t(`settings.hint.alert.runsOut`) }}</span>
                <span :class="BOX"><Icon name="question-circle" class="text-subtle" />{{ t(`settings.hint.alert.question`) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX"><Icon name="inbox" class="text-subtle" />{{ t(`settings.hint.alert.waits`) }}</span>
            </div>
        </figure>
    </HintCard>
</template>
