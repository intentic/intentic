<!-- The shield's group before its policy is read: its own row says the same whatever is set, so it is drawn; only its
     mode and the line under it about what that mode does wait. More rows follow only once it runs, which a new sandbox's
     does not. Drawn by the group's own wait (AgentPrivacyShield.vue) and by the page's outline (PrivacyShieldOutline.vue). -->
<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const t = useT();
</script>

<template>
    <RowGroup :label="t(`sandbox.agentPrivacyShield.title`)">
        <Row icon="eye-slash" :title="t(`sandbox.agentPrivacyShield.shieldPersonalData`)" :description="t(`sandbox.agentPrivacyShield.whatItKeeps`)">
            <template #control><span class="skeleton block h-7 w-36 rounded-md" aria-hidden="true" /></template>
            <template #below><span class="flex h-4 items-center" aria-hidden="true"><span class="skeleton block h-2.5 w-96 max-w-full" /></span></template>
        </Row>
    </RowGroup>
</template>
