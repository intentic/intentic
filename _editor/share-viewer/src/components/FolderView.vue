<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { ui } from "@intentic/ui/recipes";
import type { ShareManifest, ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { computed, ref, watch } from "vue";
import type { ShareSession } from "../session";
import FileList from "./FileList.vue";
import FileView from "./FileView.vue";

// A shared folder: its files beside the one open, starting at the entry the sandbox chose (its index.html, which
// opens as a site, or its first file). On a phone the list is a drawer the bar's Files button opens.

const { session, manifest } = defineProps<{ session: ShareSession; manifest: ShareManifest }>();
const drawer = defineModel<boolean>("drawer", { default: false });
const emit = defineEmits<{ current: [file: ShareManifestFile]; download: [] }>();
const t = useT();

const selectedPath = ref(manifest.entry);
const selected = computed(() => manifest.files.find((file) => file.path === selectedPath.value) ?? manifest.files[0]);
watch(selected, (file) => file !== undefined && emit(`current`, file), { immediate: true });

const pick = (path: string): void => {
    selectedPath.value = path;
    drawer.value = false;
};
</script>

<template>
    <div class="absolute inset-0 flex">
        <nav class="ui-pane-edge hidden w-72 shrink-0 bg-card md:block">
            <div class="h-full overflow-y-auto">
                <FileList :files="manifest.files" :selected="selectedPath" @pick="pick" />
            </div>
        </nav>
        <!-- The phone's drawer, over the page: tap outside or Close to go back to the file. -->
        <div v-if="drawer" class="fixed inset-0 z-40 flex md:hidden" role="dialog" aria-modal="true" :aria-label="t(`viewer.bar.files`)">
            <nav class="flex h-full w-[85vw] max-w-xs flex-col overflow-y-auto bg-card pt-[env(safe-area-inset-top)] shadow-xl">
                <div class="flex justify-end px-2 pt-2">
                    <button type="button" :class="ui.iconButton({ size: `lg` })" :aria-label="t(`viewer.folder.close`)" @click="drawer = false">
                        <Icon name="times" />
                    </button>
                </div>
                <FileList :files="manifest.files" :selected="selectedPath" @pick="pick" />
            </nav>
            <button type="button" class="flex-1 cursor-default bg-(--ui-scrim)" :aria-label="t(`viewer.folder.close`)" @click="drawer = false" />
        </div>
        <div class="relative min-w-0 flex-1 overflow-auto">
            <FileView v-if="selected" :key="selected.path" :session="session" :file="selected" :set="manifest.files" @download="emit(`download`)" @navigate="pick" />
        </div>
    </div>
</template>
