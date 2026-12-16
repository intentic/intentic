<!-- Where data goes before the report is read: the places in use, each with its kind's icon, what goes there, and the
     facts under it. Drawn by the step's own wait (PlacesStep.vue) and by the wait for its code (SandboxDataProtection.vue),
     so the two cannot differ. -->
<script setup lang="ts">
import { RowGroup, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <RowGroup :label="t(`sandbox.dataProtection.inUse`)" role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)">
        <SkeletonRows :rows="4" description />
    </RowGroup>
</template>
