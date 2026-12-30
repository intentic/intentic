<script setup lang="ts">
import { Button } from "@intentic/ui";
import { onUnmounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useT } from "@intentic/ui/i18n";
import { usePoll } from "@intentic/ui/async";
import { platformRetry } from "../../client/auth/platformRetry";
import EntryHeadline from "../auth/entry/EntryHeadline.vue";
import EntryScreen from "../auth/entry/EntryScreen.vue";
import DirectSandboxes from "../sandbox/recovery/DirectSandboxes.vue";
import { normalizeDaemonUrl } from "../../lib/daemonUrl";
import { toTop } from "../../lib/routes/links";
import { onScreen } from "../../workbench/window/onScreen";
import { openThisComputersSandboxes, thisComputerOffered } from "../../app/environments/thisComputer";

const t = useT();

// In the desktop app on a computer that runs sandboxes: those open without Intentic, in the app's own copy of the
// editor (app/environments/thisComputer.ts). Read once: the app says it before the page loads.
const thisComputer = thisComputerOffered();

const route = useRoute();
const router = useRouter();

// Leaves the screen only on an answer; a retry that still can't reach the platform changes nothing on it.
const retry = async (): Promise<void> => {
    const target = await platformRetry(route.query[`returnTo`]);
    if (target !== undefined) {
        await router.replace(target);
    }
};

// The sandbox an /open link named, carried here in `returnTo` when the platform could not be asked about it; offered
// first among the ones this device remembers.
const returnTo = [route.query[`returnTo`]].flat()[0];
const openPrefix = `${toTop(`open`)}?`;
const opened = returnTo === null || returnTo === undefined || !returnTo.startsWith(openPrefix) ? null : new URLSearchParams(returnTo.slice(openPrefix.length)).get(`url`);
const focusUrl = opened === null ? undefined : normalizeDaemonUrl(opened);

// Asks again on its own while the screen is up, so a reader who leaves the tab open lands in the app the moment the
// platform answers, without pressing anything. Only while the window is on screen (onScreen, which also counts a window
// hidden in the tray): a backgrounded outage screen is free.
const RETRY_MS = 5000;
const quietly = (): void => void retry().catch(() => undefined);
// One ask at a time: a slow platform answering late is not asked again on top of itself. Leaving the screen unmounts
// it, which ends the wait.
// allow(product-polling): retry while the platform is down (plus the browser's `online`); paused out of sight
usePoll({ everyMs: RETRY_MS, immediate: false, visible: onScreen, check: retry }).start();
globalThis.addEventListener(`online`, quietly);
onUnmounted(() => {
    globalThis.removeEventListener(`online`, quietly);
});
</script>

<template>
    <EntryScreen>
        <EntryHeadline :beats="[t(`setup.platformUnavailable.intenticIsntReachable`)]">{{ t(`setup.platformUnavailable.signInNotChanged`) }}</EntryHeadline>
        <div class="mt-7 flex flex-wrap justify-center gap-2">
            <Button :label="t(`ui.action.tryAgain`)" tier="accent" @click="retry" />
            <Button v-if="thisComputer" :label="t(`setup.platformUnavailable.useThisComputer`)" tier="boring" @click="openThisComputersSandboxes" />
        </div>
        <p v-if="thisComputer" class="mt-2 text-xs text-subtle">{{ t(`setup.platformUnavailable.thisComputerNote`) }}</p>
        <!-- What still works: the sandboxes themselves, opened without intentic. -->
        <DirectSandboxes class="mt-8" :focus-url="focusUrl" />
    </EntryScreen>
</template>
