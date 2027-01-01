<!-- One ask or answered one, opened: its source's own card (`AskSource.card`), which reads it whole and answers it. The title
     over it is the host's. Its code is fetched the first time one is opened, as a view's is (core-views/ExtensionView.vue). -->
<script setup lang="ts">
import { Await, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useChunkLoaded } from "../../components/chunk/viewChunk";
import ExtensionErrorBoundary from "../../workbench/views/ExtensionErrorBoundary.vue";
import type { RegisteredAskSource } from "./askSources";
import { cardChunk } from "./cardChunks";

const { entry, id } = defineProps<{ entry: RegisteredAskSource; id: string }>();

const t = useT();
const { loaded } = useChunkLoaded(() => cardChunk(entry));
</script>

<template>
    <Await :of="loaded" :label="t(`views.extensionView.loading`)">
        <template #default="{ data }">
            <ExtensionErrorBoundary :extension-id="entry.owner"><component :is="data" :id="id" /></ExtensionErrorBoundary>
        </template>
        <template #fallback>
            <div class="flex flex-col gap-2 py-1" aria-hidden="true">
                <span class="skeleton block h-3 w-full" />
                <span class="skeleton block h-3 w-2/3" />
            </div>
        </template>
        <template #failed="{ error, retry }">
            <Notice tone="danger" size="sm" :retry>{{ t(`views.extensionErrorBoundary.extensionCrashedRenderingView`, { extensionId: entry.owner }) }} {{ error }}</Notice>
        </template>
    </Await>
</template>
