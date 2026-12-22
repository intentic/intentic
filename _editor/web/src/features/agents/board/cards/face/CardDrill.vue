<!-- The card's way on, in its closing row (AgentCard's `rowDrill`): the card's one step where it carries the attention tone
     (`step`, AgentCard's `pressSays`), a link anywhere else. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";

defineProps<{ label: string | undefined; step: boolean }>();
const emit = defineEmits<{ review: [] }>();
</script>

<template>
    <!-- The tag's lit dot, so the step reads as the same "yours to do" the rail and a corner say. -->
    <Button v-if="step" size="small" tier="accent" tone="warning" class="shrink-0" @click.stop="emit(`review`)">
        <Icon name="circle-fill" class="ui-tag-mark ui-tag-lamp" />{{ label }}
    </Button>
    <button
        v-else
        type="button"
        class="inline-flex shrink-0 items-baseline gap-1 rounded font-medium text-link hover:underline"
        @click.stop="emit(`review`)"
    >
        {{ label }}<Icon name="arrow-right" class="text-2xs" />
    </button>
</template>
