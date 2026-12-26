<!-- One app on a sandbox's desktop, or that whole desktop, with nothing of the sandbox around it (`/s/<sandbox>/floating/app`,
     workbench/browsers/appTab.ts): a tab of Intentic Browser's own strip, which its reader may have taken out into a window.
     An installed app is opened by the tab itself, so it is there from the press on; one whose window came up on the screen of
     the computer the sandbox runs on has nothing to show here, and the tab goes. It was opened to be used, so the first press
     into the picture takes the desktop over. -->
<script setup lang="ts">
import { Button, EmptyState } from "@intentic/ui";
import { errorMessage } from "@intentic/base/errors";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, watchEffect } from "vue";
import { useRoute } from "vue-router";
import { closeOwnWindow } from "../../app/environments/desktop";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { readAppWindow } from "../../workbench/browsers/appTab";
import { onScreen } from "../../workbench/window/onScreen";
import { useDesktopQuery } from "./desktopQuery";
import DesktopTab from "./DesktopTab.vue";
import { deskWindowOf, windowLabel } from "./runnerDesktops";

const t = useT();
// Read once: another app is another tab.
const asked = readAppWindow(useRoute().query);
const opened = ref(asked.app === undefined ? { window: asked.window } : undefined);
const failed = ref<string>();

const open = async (key: string): Promise<void> => {
    failed.value = undefined;
    try {
        const { window, opens } = await sandboxRpc.nativeApps.open({ key, ...(asked.where === undefined ? {} : { where: asked.where }) });
        if (opens !== `browsers`) {
            closeOwnWindow();
            return;
        }
        opened.value = { window };
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const start = (): void => void (asked.app === undefined ? undefined : open(asked.app));
onMounted(start);

const desk = useDesktopQuery();
const name = computed(() => {
    const id = opened.value?.window;
    const shown = id === undefined ? `` : windowLabel(deskWindowOf(desk.state.value, id, asked.runner), ``);
    return shown || (asked.name ?? t(`shared.desktop`));
});
// What the strip and the taskbar call it.
watchEffect(() => {
    document.title = name.value;
});
const tools = ref<HTMLElement>();
</script>

<template>
    <div class="flex h-screen w-screen flex-col overflow-hidden">
        <header class="view-header flex min-h-10 shrink-0 items-center gap-2 px-3 py-1">
            <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ name }}</span>
            <div ref="tools" class="flex shrink-0 items-center gap-1"></div>
        </header>
        <DesktopTab
            v-if="opened"
            class="min-h-0 flex-1"
            :window="opened.window"
            :runner="asked.runner"
            :active="onScreen"
            :tools-to="tools"
            at-hand
            @close="closeOwnWindow"
        />
        <EmptyState v-else-if="failed !== undefined" class="flex-1" icon="exclamation-triangle" tone="danger" :title="t(`run.apps.couldntOpen`, { name })" :line="failed">
            <Button :label="t(`ui.action.retry`)" size="small" tier="boring" @click="start" />
        </EmptyState>
        <EmptyState v-else class="flex-1" icon="spinner" spin :title="t(`run.apps.opening`, { name })" />
    </div>
</template>
