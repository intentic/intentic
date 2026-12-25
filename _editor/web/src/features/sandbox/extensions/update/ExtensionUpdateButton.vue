<script setup lang="ts">
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { Button } from "@intentic/ui";
import { computed, ref } from "vue";
import { useUpdateOffer } from "./updateOffer";

// The one press an update takes, on the line that names the release (ExtensionUpdateOffer), itself named for what it means
// once the release is read: "Update", "Approve & update" when it asks for more, "Update anyway" when this app can't run it.

const { extension } = defineProps<{ extension: ExtensionSummary }>();

const { offer, staging, applying, busy, label, update } = useUpdateOffer(() => extension);

// Held while the apply runs, and while a press waits on the page's read of the release; a read nobody pressed for is
// not the button's business.
const pressed = ref(false);
const press = async (): Promise<void> => {
    pressed.value = true;
    try {
        await update();
    } finally {
        pressed.value = false;
    }
};
const loading = computed(() => applying.busy.value || (pressed.value && staging.busy.value));
</script>

<template>
    <Button
        v-if="offer"
        tier="accent"
        size="small"
        :label="label"
        :loading="loading"
        :disabled="busy && !loading"
        @click="press"
    >
        <!-- Its place is the spinner's while the press runs, so the button keeps its width. -->
        <template #icon><Icon name="arrow-circle-up" /></template>
    </Button>
</template>
