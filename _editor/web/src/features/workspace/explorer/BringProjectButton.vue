<!-- Bring a project into a sandbox, or open a folder through the desktop app when looking at this computer's files. -->
<script setup lang="ts">
import { Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { askLocalApp, inBrowserTab, localFace } from "../../../app/environments/local";
import { useBringProject } from "./useBringProject";
import { useTier } from "../../../client/sandbox/useTier";

// The dialog is mounted by the page around it: Files' header and home share one.
const { look = `sidebar` } = defineProps<{ look?: `sidebar` | `home` }>();
const t = useT();
const { show } = useBringProject();
const local = computed(() => localFace() !== undefined);
// Bringing a project in writes files: a member who may change none (below the writer tier, which is what editing
// somewhere makes) is not offered it. A folder window opens one instead, and a tab of the browser's asks the app nothing.
const { canWrite } = useTier();
const offered = computed(() => (local.value ? !inBrowserTab() : canWrite.value));
const label = computed(() => t(local.value ? `local.emptyFolder.openFolder` : `workspace.bringProject.title`));
const icon = computed(() => local.value ? `folder-open` : `arrow-down-left`);
const bring = (): void => {
    // A folder window has no import dialog or sandbox. Open the chosen project in its own window, so this one's
    // unsaved edits stay here; the app's native picker owns the cancellation and opening (local.rs `pick`).
    if (local.value) {
        askLocalApp(`open-folder`);
    } else {
        show();
    }
};
</script>

<template>
    <button
        v-if="offered && look === `home`"
        type="button"
        class="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-2xs font-medium text-muted transition-colors hover:text-content"
        @click.stop="bring"
    >
        <Icon :name="icon" class="text-[0.7rem]" aria-hidden="true" />{{ label }}
    </button>
    <button
        v-else-if="offered"
        type="button"
        :class="ui.iconButton({ size: `xs` }, `shrink-0 hover:bg-transparent`)"
        v-tooltip.bottom="local ? label : t(`workspace.bringProject.tip`)"
        :aria-label="label"
        @click="bring"
    >
        <Icon :name="icon" class="text-xs" />
    </button>
</template>
