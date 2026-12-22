<!-- The press that quits a running app, in its dock's peek and on its page's place row. It asks the app to close, as its
     window's own close button would; one that is still there after that (it asks about unsaved work, or hangs) turns the
     press into Force quit, for as long as this stays on screen. -->
<script setup lang="ts">
import type { InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, onBeforeUnmount } from "vue";
import { APP_PRESSES } from "./useNativeApps";

const t = useT();
const { app } = defineProps<{ app: InstalledApp }>();
const presses = inject(APP_PRESSES)!;

const stillOpen = computed(() => presses.stillOpen(app));
const label = computed(() => (stillOpen.value ? t(`run.apps.forceQuit`) : t(`run.apps.quit`)));
// What it answered was about that moment: the next time this shows, it asks the app again before forcing it.
onBeforeUnmount(() => presses.quitSeen(app));
</script>

<template>
    <Button
        tier="quiet"
        :tone="stillOpen ? `danger` : undefined"
        size="small"
        :label="label"
        :loading="presses.quitting(app)"
        v-tooltip.bottom="stillOpen ? { title: label, note: t(`run.apps.forceQuitNote`) } : undefined"
        @click="presses.quit(app, stillOpen)"
    />
</template>
