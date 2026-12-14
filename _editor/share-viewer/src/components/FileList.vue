<script setup lang="ts">
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import Row from "@intentic/ui/src/components/rows/Row.vue";
import type { IconName } from "@intentic/ui/src/icons/iconSets.js";
import type { ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { computed } from "vue";
import { fileName, type RendererKind, rendererFor } from "../renderers";

// A shared folder's files, in path order: each by its name, with the folder it sits in beneath it.
const { files, selected } = defineProps<{ files: readonly ShareManifestFile[]; selected: string }>();
defineEmits<{ pick: [path: string] }>();
const t = useT();

const ICON = {
    pdf: `file-pdf`,
    image: `image`,
    video: `play`,
    audio: `waveform`,
    markdown: `file-edit`,
    html: `globe`,
    text: `code`,
    download: `file`,
} as const satisfies Record<RendererKind, IconName>;

const sorted = computed(() => [...files].sort((a, b) => a.path.localeCompare(b.path)));
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf(`/`)));
</script>

<template>
    <div class="flex flex-col">
        <p class="px-4 pt-4 pb-2 text-2xs text-subtle">{{ t(`viewer.folder.count`, { count: files.length }, files.length) }}</p>
        <Row
            v-for="file in sorted"
            :key="file.path"
            as="button"
            density="compact"
            :icon="ICON[rendererFor(file)]"
            :title="fileName(file.path)"
            :description="folderOf(file.path) || undefined"
            :selected="file.path === selected"
            @click="$emit(`pick`, file.path)"
        >
            <template #meta>
                <span class="text-2xs text-subtle tabular-nums">{{ formatBytes(file.size) }}</span>
            </template>
        </Row>
    </div>
</template>
