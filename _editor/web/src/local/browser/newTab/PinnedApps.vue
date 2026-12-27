<!-- THE APPS OF ONE SANDBOX ON A NEW TAB, this PC's own or one the person pinned: its programs, the ones that run first.
     Pressed, one is a tab, or its window where the sandbox runs on this computer. -->
<script setup lang="ts">
import { SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { LocalBrowserListed } from "../../../app/environments/localHost";
import { appPath, copyPath } from "../sandboxPaths";
import AppOnTab from "./AppOnTab.vue";
import { type AppBand, isRunning } from "./tabApps";

const { band, copiesTo = undefined } = defineProps<{
    band: AppBand;
    /** This PC's own sandbox, for another's apps to be brought to; none while it is still being made. */
    copiesTo?: LocalBrowserListed | undefined;
}>();
const emit = defineEmits<{ go: [path: string] }>();

const t = useT();
</script>

<template>
    <section class="flex max-w-full flex-col items-center gap-2" :aria-label="band.box.own ? t(`local.browser.newTab.onThisPc`) : band.box.name">
        <span class="flex max-w-full items-center gap-1.5 text-xs text-muted" aria-hidden="true">
            <SandboxLogo :image="band.box.image ?? null" :name="band.box.name" :size="16" class="shrink-0" />
            <span class="truncate">{{ band.box.own ? t(`local.browser.newTab.onThisPc`) : band.box.name }}</span>
        </span>
        <div class="flex max-w-[52.5rem] flex-wrap justify-center">
            <AppOnTab
                v-for="each in band.apps"
                :key="each.app.key"
                :of="each"
                :running="isRunning(band.box, each.app)"
                :copies="copiesTo !== undefined"
                @open="emit(`go`, appPath(band.box.id, each.app))"
                @copy="copiesTo && emit(`go`, copyPath(copiesTo.id, { from: band.box.id, pick: [`app:${each.app.name}`] }))"
                @elsewhere="(other) => emit(`go`, appPath(other.box.id, other.app))"
            />
        </div>
    </section>
</template>
