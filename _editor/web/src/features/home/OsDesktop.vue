<!-- INTENTIC OS'S DESKTOP (osDesktop.ts): the wallpaper alone (skins/wallpapers.css `.os-desktop`), under the system bar,
     which holds every way on: the desktop itself, This computer, every sandbox and the + that makes one, the sign-in at its
     right end (shell/os/OsBar.vue). The shell draws no rail and no chat beside it (shell/ShellDesktop.vue). Home before
     there is any sandbox, and the bar's first press or Super+D after (2026-12-03, the owner: "it's not an app, it's an
     OS"; 2026-12-04, a way back to it from This computer and from a sandbox). A setup left unfinished is the one thing
     said here, its Finish button alone, since no sandbox in the bar is its door; it stands clear of the dock, which
     floats over this wallpaper at the screen's foot (shell/os/OsDock.vue).
     The same wallpaper is a sandbox's Space with nothing opened in it yet (`place="space"`), beside the sandbox's rail,
     which holds every way on from there (2026-12-04, the owner: going into a sandbox "should not immediately show us
     any view"). It says nothing of other sandboxes' setups: those are the desktop's. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { finishOnHome } from "../../models/sandbox/finishOnHome";
import { switchableSandboxes, unfinishedSandboxes } from "../../models/sandbox/live/roster";
import { newSandbox } from "./newSandbox/newSandbox";

const { place } = defineProps<{ place: `desktop` | `space` }>();
const t = useT();
const sandbox = useSandbox();
const unfinished = computed(() =>
    place === `space` ? undefined : unfinishedSandboxes(sandbox.sandboxes.value).find((box) => box.id !== newSandbox.value?.here.add.created.value?.id),
);
const finish = computed(() => (unfinished.value === undefined ? undefined : finishOnHome(unfinished.value.id)));
// Home's first run, as a browser's is marked (HomeNoSandbox.vue), while there is no sandbox to open.
const first = computed(() => switchableSandboxes(sandbox.sandboxes.value).length === 0);
</script>

<template>
    <div
        class="os-desktop flex min-h-0 min-w-0 flex-1 items-end justify-center p-8 pb-24"
        :data-os-desktop="place === `desktop` ? `` : undefined"
        :data-os-space="place === `space` ? `` : undefined"
        :data-home-no-sandbox="first ? `` : undefined"
    >
        <Button v-if="unfinished && finish" tier="accent" :as="RouterLink" :to="finish" :label="t(`home.firstRun.finish`, { name: unfinished.name })" data-home-finish />
    </div>
</template>
