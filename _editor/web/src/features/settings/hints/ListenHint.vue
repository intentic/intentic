<!-- LISTENING FOR A NAME, DRAWN: the name and the request said in one breath, and the role that hears it. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX_GOOD, FIGURE } from "../../../components/explainerAtoms";
import HintCard from "../../../components/hint/HintCard.vue";

defineProps<{ word: string; role?: string }>();

const t = useT();
</script>

<template>
    <HintCard :title="t(`settings.hint.listen.title`)">
        <figure :class="FIGURE">
            <div class="flex flex-wrap items-center gap-1.5">
                <span class="rounded-xl rounded-bl-xs border border-line bg-card px-2.5 py-1.5 text-xs text-content">{{ t(`settings.hint.listen.sample`, { word }) }}</span>
                <Icon name="arrow-right" :class="ARROW" aria-hidden="true" />
                <span :class="BOX_GOOD"><Icon name="comments" />{{ role ?? t(`settings.hint.listen.goes`) }}</span>
            </div>
        </figure>
    </HintCard>
</template>
