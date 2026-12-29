<!-- One app on a sandbox's desktop, or that whole desktop, with nothing of the sandbox around it (`/s/<sandbox>/floating/app`,
     workbench/browsers/appTab.ts): a tab of Intentic Browser's own strip, which its reader may have taken out into a window.
     An installed app is opened by the tab itself, so it is there from the press on. For a reader at the sandbox's own computer
     that computer draws it, in a window of its own (atItsComputer.ts), and the tab goes; its picture here is for anyone else,
     and for an app that will not start there. On Intentic OS that window has a tab too, which is this one: it stays as it is
     until the window stands in it, and never closes for another to open (2026-12-27). An app of a sandbox that sleeps is
     opened once that is up, which this page wakes as it dials it (2026-12-29). It was opened to be used, so the first press into the picture takes the desktop
     over. All of it stands on the wallpaper, as a window does on any desktop.
     What the app is also opened with (its commands: a private window, a new message) is on the browser's bar, and opens in a tab
     of its own, which is this page again at an address that says the command (2026-12-28). -->
<script setup lang="ts">
import { Button, EmptyState } from "@intentic/ui";
import { errorMessage } from "@intentic/base/errors";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import { awaitAppWindow, closeOwnWindow, desktopVersion } from "../../app/environments/desktop";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { unanswered } from "../../client/sandbox/unheard";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { sandboxWaking } from "../../client/sandbox/wake/sandboxWaking";
import { throughWake } from "../../client/sandbox/wake/throughWake";
import { barHasControls, useBarOver } from "../../workbench/bar/barControls";
import { openAppOnStrip, readAppWindow } from "../../workbench/browsers/appTab";
import { onScreen } from "../../workbench/window/onScreen";
import { findAtItsComputer } from "../run/apps/atItsComputer";
import { useNativeApps } from "../run/apps/useNativeApps";
import { useDesktopQuery } from "./desktopQuery";
import DesktopTab from "./DesktopTab.vue";
import { deskWindowOf, windowLabel } from "./runnerDesktops";

const t = useT();
// Read once: another app is another tab.
const route = useRoute();
const router = useRouter();
const asked = readAppWindow(route.query);
const opened = ref(asked.app === undefined ? { window: asked.window } : undefined);
// The window the picture is of now, which its app may have put in the place of the one it opened with.
const now = ref(asked.window);
const { active, activeSandboxId, activeWakeRefused, connection } = useSandbox();
const failed = ref<string>();
const isGone = ref(false);
onBeforeUnmount(() => (isGone.value = true));

const isRefused = computed(() => activeWakeRefused.value !== undefined);
const isWaking = computed(() => sandboxWaking(active.value, connection.value, Date.now(), isRefused.value));
const sandboxNamed = computed(() => ({ name: active.value?.name ?? t(`shared.thisSandbox`) }));

// A program can run and show nothing, which is said of it after longer than any took so far: GIMP's first start is 12 s.
const NO_WINDOW_AFTER_MS = 30_000;
const isAwaited = ref(false);
watch(isAwaited, (is, _was, onCleanup) => {
    if (is) {
        const late = setTimeout(() => (failed.value = t(`run.apps.noWindow`)), NO_WINDOW_AFTER_MS);
        onCleanup(() => clearTimeout(late));
    }
});

const open = async (key: string): Promise<void> => {
    failed.value = undefined;
    isAwaited.value = false;
    try {
        const { window, opens } = await throughWake(
            async () => {
                // On the sandbox's desktop where the reader asked for that, or is at another computer; else wherever it runs best.
                // Looked at again each time: at its computer or not, nobody can tell of one that sleeps.
                const where = asked.where ?? ((await findAtItsComputer(activeSandboxId.value)) ? undefined : `desktop`);
                awaitAppWindow(where === undefined);
                // allow(view-lifetime): this page is the app's own tab; one closed before the look was taken wants no app opened, and a second open only brings the app forward.
                return await sandboxRpc.nativeApps.open({
                    key,
                    ...(where === undefined ? {} : { where }),
                    ...(asked.command === undefined ? {} : { command: asked.command }),
                });
            },
            () => isGone.value || isRefused.value,
        );
        if (opens !== `browsers`) {
            closeOwnWindow();
            isAwaited.value = desktopVersion() !== undefined;
            return;
        }
        awaitAppWindow(false);
        [opened.value, now.value] = [{ window }, window];
    } catch (error) {
        awaitAppWindow(false);
        failed.value = unanswered(error, activeSandboxId.value) ? t(`sandbox.diagnosis.stuckTitle`, sandboxNamed.value) : errorMessage(error);
    }
};
const start = (): void => void (asked.app === undefined ? undefined : open(asked.app));
onMounted(() => {
    if (asked.command !== undefined) {
        // Carried out once: this page loaded again, or back with the browser, has the app itself.
        const { command: _done, ...query } = route.query;
        void router.replace({ query });
    }
    start();
});

const { state: apps } = useNativeApps(computed(() => asked.app !== undefined && barHasControls()));
useBarOver(
    computed(() => {
        const its = apps.value?.installed.find(({ key }) => key === asked.app);
        return (its?.commands ?? []).map(({ id, label }) => ({ id, label, press: () => void openAppOnStrip({ ...asked, command: id }) }));
    }),
);

const desk = useDesktopQuery();
const name = computed(() => {
    const id = now.value;
    const shown = id === undefined ? `` : windowLabel(deskWindowOf(desk.state.value, id, asked.runner), ``);
    return shown || (asked.name ?? t(`shared.desktop`));
});
// What the strip and the taskbar call it.
watchEffect(() => {
    document.title = name.value;
});
const tools = ref<HTMLElement>();

// What it is opened as: its window's own title is not there yet, and its first one is not always its own (an updater's).
const opening = computed(() => t(`run.apps.opening`, { name: asked.name ?? name.value }));
// A wake takes long enough to ask what it is waiting for.
const waitsFor = computed(() => (isWaking.value ? t(`sandbox.diagnosis.asleepTitle`, sandboxNamed.value) : undefined));
// Words straight on the wallpaper (skins/wallpapers.css).
const INK = `[text-shadow:var(--wallpaper-ink-shadow,none)]`;
</script>

<template>
    <div class="os-desktop flex h-screen w-screen flex-col overflow-hidden">
        <header v-if="opened" class="view-header flex min-h-10 shrink-0 items-center gap-2 px-3 py-1">
            <span class="min-w-0 flex-1 truncate text-xs text-muted">{{ name }}</span>
            <div ref="tools" class="flex shrink-0 items-center gap-1"></div>
        </header>
        <DesktopTab
            v-if="opened"
            :window="opened.window"
            :runner="asked.runner"
            :active="onScreen"
            :tools-to="tools"
            at-hand
            @window="(id) => (now = id)"
            @close="closeOwnWindow"
        >
            <template v-if="asked.app !== undefined" #arriving>
                <EmptyState :class="INK" size="page" icon="spinner" spin :title="opening" />
            </template>
        </DesktopTab>
        <div v-else-if="failed !== undefined" class="flex flex-1 items-center justify-center p-4">
            <EmptyState
                class="rounded-xl border border-line bg-card py-6 shadow-lg"
                size="page"
                icon="exclamation-triangle"
                tone="danger"
                :title="t(`run.apps.couldntOpen`, { name })"
                :line="failed"
            >
                <template #actions>
                    <Button :label="t(`ui.action.retry`)" size="small" tier="boring" @click="start" />
                </template>
            </EmptyState>
        </div>
        <!-- As far down as under the bar that comes with the picture, so the words stay where they are. -->
        <EmptyState v-else class="flex-1 pt-10" :class="INK" size="page" icon="spinner" spin :title="opening" :line="waitsFor" />
    </div>
</template>
