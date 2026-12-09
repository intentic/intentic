<!-- A form field's explanation, kept behind an (i) beside its label: a form shows what to answer, the why is there on hover.
     A sentence comes as `text`; a drawn card (a field's own explainer) comes in the default slot, on the wide card. -->
<script setup lang="ts">
import { InfoHint } from "@intentic/ui";

const { label, text = `` } = defineProps<{ label: string; text?: string }>();
</script>

<template>
    <!-- `.prevent`: inside a <label>, a tap on the (i) would otherwise flip the switch or focus the box it labels. -->
    <span class="ml-1.5 inline-flex align-middle normal-case tracking-normal" @click.prevent>
        <InfoHint :label="label" :wide="$slots[`default`] !== undefined">
            <slot>
                <span class="block text-xs text-content">{{ text }}</span>
            </slot>
        </InfoHint>
    </span>
</template>
