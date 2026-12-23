<!-- Browse's listing before the registry answers: tiles under what each is for, whose headings are bars, since which of them the registry fills is not known yet. Drawn by the listing's own wait and by the wait for its code (SandboxExtensions.vue), so the two cannot differ. -->
<script setup lang="ts">
import { Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import CatalogSkeleton from "../../../components/catalog/CatalogSkeleton.vue";

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" class="flex flex-col gap-6">
        <span class="sr-only">{{ t(`sandbox.extensionsBrowse.readingRegistry`) }}</span>
        <Section v-for="width in [`w-24`, `w-20`]" :key="width">
            <template #label><span class="skeleton block h-2.5" :class="width" aria-hidden="true" /></template>
            <CatalogSkeleton roomy :tiles="4" />
        </Section>
    </div>
</template>
