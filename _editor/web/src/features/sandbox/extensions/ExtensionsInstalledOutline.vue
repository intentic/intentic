<!-- Installed's list before it is read: what was added, as tiles, over the folded line of what comes built in; drawn by the list's own wait and by the wait for its code (SandboxExtensions.vue), so the two cannot differ. -->
<script setup lang="ts">
import { Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import CatalogSkeleton from "../../../components/catalog/CatalogSkeleton.vue";

const t = useT();
// The tiles keep a switch only for a reader who may flip it, as the section decides (SandboxExtensions.vue `manage`).
const access = useAccess();
</script>

<template>
    <div role="status" aria-busy="true" class="flex flex-col gap-6">
        <span class="sr-only">{{ t(`sandbox.extensionsInstalled.readingSandboxsExtensions`) }}</span>
        <Section :label="t(`sandbox.extensionsInstalled.addedByYou`)">
            <CatalogSkeleton roomy :control="access.can(`extensions.setEnabled`)" />
        </Section>
        <Section>
            <template #label><span class="skeleton block h-2.5 w-20" aria-hidden="true" /></template>
        </Section>
    </div>
</template>
