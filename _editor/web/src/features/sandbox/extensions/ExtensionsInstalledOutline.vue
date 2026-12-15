<!-- Installed's list before it is read: one section of tiles under a heading bar, drawn by the list's own wait and by the wait for its code (SandboxExtensions.vue), so the two cannot differ. -->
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
    <div role="status" aria-busy="true">
        <span class="sr-only">{{ t(`sandbox.extensionsInstalled.readingSandboxsExtensions`) }}</span>
        <!-- The list is grouped by what each extension is for, so the heading is a bar: no group is known yet. -->
        <Section>
            <template #label><span class="skeleton block h-2.5 w-32" aria-hidden="true" /></template>
            <CatalogSkeleton :control="access.can(`extensions.setEnabled`)" />
        </Section>
    </div>
</template>
