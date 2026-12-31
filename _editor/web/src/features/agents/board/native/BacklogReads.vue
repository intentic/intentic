<!-- What one list's card is told of that the lists' own summary leaves out: the few items it takes next, and what it asks. Draws
     nothing; one of these stands for each list, since each is a read of its own (NativeBoardFeed.vue). -->
<script setup lang="ts">
import type { BacklogItem } from "@intentic/sandbox-contract/schemas/backlogs";
import { onBeforeUnmount, watch } from "vue";
import { DRAFTS_AT_REST } from "../../../../models/fleet/batches/upcoming";
import { useBacklogAsks, useBacklogNext } from "../../../../models/fleet/batches/useBacklogs";

const { id, takes, asking } = defineProps<{ id: string; takes: boolean; asking: boolean }>();
const emit = defineEmits<{ read: [id: string, items: { readonly next: readonly BacklogItem[]; readonly asks: readonly BacklogItem[] } | undefined] }>();

const { next } = useBacklogNext(
    () => id,
    () => (takes ? DRAFTS_AT_REST : 0),
);
const { asks } = useBacklogAsks(
    () => id,
    () => asking,
);
watch([next, asks], () => emit(`read`, id, { next: next.value.slice(0, DRAFTS_AT_REST), asks: asks.value }), { immediate: true });
onBeforeUnmount(() => emit(`read`, id, undefined));
</script>

<template><slot /></template>
