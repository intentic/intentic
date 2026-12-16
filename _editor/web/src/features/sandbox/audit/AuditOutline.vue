<!-- The audit log before its code has come (SandboxActivity.vue): the trail's line (its state, a recheck and the download)
     and the filter bar as blocks of their size, over the records as their own wait draws them. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import AuditRecordsOutline from "./AuditRecordsOutline.vue";

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`sandbox.sandboxAudit.reading`)" class="flex flex-col gap-4">
        <span class="flex flex-wrap items-center gap-2" aria-hidden="true">
            <span class="skeleton block h-6 w-24 rounded-full" />
            <span class="skeleton block size-6 rounded-md" />
            <span class="skeleton block h-7 w-28 rounded-md" />
        </span>
        <span class="flex flex-wrap items-center gap-2" aria-hidden="true">
            <span class="skeleton block h-8 min-w-[min(100%,14rem)] flex-1 rounded-md" />
            <span class="skeleton block h-8 w-64 rounded-md max-md:h-10" />
        </span>
        <section><AuditRecordsOutline /></section>
    </div>
</template>
