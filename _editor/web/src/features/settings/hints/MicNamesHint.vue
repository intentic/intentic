<!-- WHY THE LIST NAMES NO MICROPHONE YET, DRAWN: either way this site is first allowed one, and what the list then says. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_GOOD, FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";

const t = useT();
</script>

<template>
    <HintCard :title="t(`settings.hint.micNames.title`)">
        <figure :class="FIGURE">
            <div class="flex flex-wrap items-center gap-2">
                <span class="flex flex-col items-start gap-1">
                    <span :class="BOX"><Icon name="waveform" class="text-subtle" />{{ t(`settings.hint.micNames.listen`) }}</span>
                    <span :class="BOX"><Icon name="send" class="text-subtle" />{{ t(`settings.hint.micNames.dictate`) }}</span>
                </span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX_GOOD"><Icon name="microphone" />{{ t(`settings.hint.micNames.names`) }}</span>
            </div>
        </figure>
    </HintCard>
</template>
