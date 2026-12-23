<!-- What a tile's list says once its last connection was taken away: that it went, and the way back. A new form opening by
     itself there read as if the removal had not worked. -->
<script setup lang="ts">
import { Button, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();

defineProps<{
    /** The connection that went. */
    name: string;
    /** What it was a connection to. */
    tile: string;
}>();
const emit = defineEmits<{ connect: [] }>();
</script>

<template>
    <RowNote variant="empty">
        <span class="flex flex-col items-center gap-3">
            <span role="status">{{ t(`capabilities.connectionActions.removed`, { name }) }}</span>
            <Button :label="t(`capabilities.words.connect`, { id: tile })" size="small" tier="boring" @click="emit(`connect`)" />
        </span>
    </RowNote>
</template>
