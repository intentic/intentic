<!-- The audit records before they are read, as they land: under their day's heading, each ending in who did it and when.
     Drawn by the list's own wait (SandboxAudit.vue) and by the outline of the wait for its code (AuditOutline.vue). -->
<script setup lang="ts">
import { SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <div class="overflow-hidden rounded-xl bg-card shadow-sm" role="status" aria-busy="true">
        <span class="sr-only">{{ t(`sandbox.sandboxAudit.reading`) }}</span>
        <div class="border-b border-line-subtle px-4 py-2" aria-hidden="true">
            <span class="flex h-4 items-center"><span class="skeleton block h-2.5 w-14" /></span>
        </div>
        <div class="flex flex-col divide-y divide-line-subtle/50"><SkeletonRows :rows="8" density="compact" control /></div>
    </div>
</template>
