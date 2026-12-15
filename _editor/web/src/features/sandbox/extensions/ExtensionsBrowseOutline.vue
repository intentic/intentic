<!-- Browse's listing before the registry answers: the two shelves a registry is drawn in (listingSections), under their real headings, as tiles. Drawn by the listing's own wait and by the wait for its code (SandboxExtensions.vue), so the two cannot differ; the code's wait draws the Source line above it too, which the listing's own wait has for real. -->
<script setup lang="ts">
import { Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import CatalogSkeleton from "../../../components/catalog/CatalogSkeleton.vue";

const { source = true } = defineProps<{
    /** Whether the Source line above the listing is drawn as well: only while Browse's own code is on its way. */
    source?: boolean;
}>();

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" class="flex flex-col gap-6">
        <span class="sr-only">{{ t(`sandbox.extensionsBrowse.readingRegistry`) }}</span>
        <div v-if="source" class="flex items-center gap-x-2 text-2xs" aria-hidden="true">
            <span class="text-subtle">{{ t(`sandbox.words.source`) }}</span>
            <span class="flex h-[1lh] items-center"><span class="skeleton block h-2.5 w-24" /></span>
        </div>
        <Section :label="t(`sandbox.words.verified`)">
            <CatalogSkeleton :tiles="3" />
        </Section>
        <Section :label="t(`sandbox.discoverListing.everythingPublished`)">
            <CatalogSkeleton :tiles="3" />
        </Section>
    </div>
</template>
