<!-- What a waiting card asks for, as its one press (AgentCard's `ask`, and an ask that is no chat's, AskCard): the same
     button on every card, whatever its corner or its other presses say. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";

defineProps<{ verb: string }>();
const emit = defineEmits<{ open: [] }>();
</script>

<template>
    <Button size="small" tier="accent" tone="warning" class="shrink-0" data-card-ask @click.stop="emit(`open`)">{{ verb }}</Button>
</template>
