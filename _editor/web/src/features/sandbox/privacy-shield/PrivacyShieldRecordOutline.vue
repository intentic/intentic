<!-- What the shield did, before it is read: its group under the fixed title, requests with their line under them. Drawn
     by the record's own wait (PrivacyShieldRecord.vue) and by the wait for its code (SandboxActivity.vue). -->
<script setup lang="ts">
import { RowGroup, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)">
        <RowGroup :label="t(`sandbox.agentPrivacyShield.activity`)"><SkeletonRows :rows="3" description /></RowGroup>
    </div>
</template>
