<!-- The audit log before its code has come (SandboxHub.vue): the trail's line (its state, a recheck and the download)
     as blocks of its parts' size and the filter's field as it lands, over the records as their own wait draws them. -->
<script setup lang="ts">
import { SearchBar } from "@intentic/ui";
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
        <div class="flex flex-wrap items-center gap-2" aria-hidden="true">
            <SearchBar
                model-value=""
                variant="field"
                :placeholder="t(`sandbox.sandboxAudit.filterPlaceholder`)"
                class="min-w-[min(100%,14rem)] flex-1"
                disabled
            />
            <span class="skeleton block h-8 w-64 rounded-md max-md:h-10" />
        </div>
        <section><AuditRecordsOutline /></section>
    </div>
</template>
