<!-- THIS PC, on a new tab of Intentic OS: the apps in the sandbox it came with, and beside them what a desktop always has, its
     files, what was downloaded, the person's contacts, the folders they go to, the way to more apps, its passwords and its settings. So there
     is something to do from the first minute, while that sandbox is still being made and for a person who has none here. Under
     them how far the making is, or why it stopped, and until there is an app, the way to have those of the sandbox the person
     uses. -->
<script setup lang="ts">
import { Button, Meter, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { LocalBrowserListed } from "../../../app/environments/localHost";
import { openSystemSettings } from "../../../app/environments/osScreen";
import { plateRowsWidth } from "../../../components/rail/plateRows";
import { appPath, contactsPath, copyPath, filesPath, getAppsPath, sandboxPath } from "../sandboxPaths";
import AppOnTab from "./AppOnTab.vue";
import PlaceOnTab from "./PlaceOnTab.vue";
import { type AppBand, isRunning } from "./tabApps";
import { folderName, foldersOnTab } from "./tabFolders";

const { box, band, like, others, downloads } = defineProps<{
    /** The sandbox it came with; none for a person it is not of. */
    box: LocalBrowserListed | undefined;
    /** The apps in it; none until there is one. */
    band: AppBand | undefined;
    /** The sandbox it is most likely wanted like; none where that is a guess. */
    like: LocalBrowserListed | undefined;
    /** Whether the person has another at all. */
    others: boolean;
    /** The address of this PC's Downloads. */
    downloads: string | undefined;
}>();
const emit = defineEmits<{ go: [path: string]; open: [url: string, newTab: boolean]; passwords: [] }>();

const t = useT();
const there = computed(() => (box?.making === undefined ? box : undefined));
const folders = computed(() => foldersOnTab(there.value));
const width = computed(() => {
    const places = [there.value, there.value, there.value, downloads, true, true].filter(Boolean);
    return plateRowsWidth((there.value === undefined ? 0 : (band?.apps.length ?? 0)) + folders.value.length + places.length);
});
</script>

<template>
    <section class="flex max-w-full flex-col items-center gap-2" :aria-label="t(`local.browser.newTab.onThisPc`)" data-this-pc>
        <span class="text-xs text-muted" aria-hidden="true">{{ t(`local.browser.newTab.onThisPc`) }}</span>
        <div class="flex max-w-full flex-wrap justify-center gap-y-1" :style="{ width }">
            <template v-if="there && band">
                <AppOnTab
                    v-for="each in band.apps"
                    :key="each.app.key"
                    :of="each"
                    :running="isRunning(there, each.app)"
                    @open="emit(`go`, appPath(there.id, each.app))"
                    @elsewhere="(other) => emit(`go`, appPath(other.box.id, other.app))"
                />
            </template>
            <PlaceOnTab v-if="there" icon="folder-open" :name="t(`shared.files`)" @open="emit(`go`, filesPath(there))" />
            <PlaceOnTab
                v-if="downloads"
                icon="download"
                :name="t(`browsers.tools.downloads`)"
                @open="(newTab) => emit(`open`, downloads ?? ``, newTab)"
            />
            <template v-if="there">
                <PlaceOnTab icon="users" :name="t(`sandbox.contacts.view.title`)" @open="emit(`go`, contactsPath(there))" />
                <PlaceOnTab
                    v-for="folder in folders"
                    :key="folder.path"
                    icon="folder"
                    :name="folderName(folder)"
                    :whole="folder.path"
                    @open="emit(`go`, filesPath(there, folder.path))"
                />
            </template>
            <PlaceOnTab v-if="there" icon="box-plus" :name="t(`run.apps.getApps`)" @open="emit(`go`, getAppsPath(there.id))" />
            <PlaceOnTab icon="key" :name="t(`local.browser.passwords`)" @open="emit(`passwords`)" />
            <PlaceOnTab icon="cog" :name="t(`shared.settings`)" @open="openSystemSettings()" />
        </div>
        <Button
            v-if="there && !band && others"
            size="small"
            tier="boring"
            class="mt-1"
            :label="like ? t(`local.browser.newTab.copyFrom`, { name: like.name }) : t(`sandbox.copy.title`)"
            @click="emit(`go`, copyPath(there.id, { from: like?.id }))"
        >
            <template v-if="like" #icon><SandboxLogo :image="like.image ?? null" :name="like.name" :size="16" /></template>
        </Button>
        <div v-if="box?.making && box.making.failed === undefined" class="mt-1 flex max-w-full flex-col items-center gap-2 text-center">
            <p class="text-xs text-content">{{ t(`local.browser.newTab.making`) }}</p>
            <Meter size="md" class="w-56 max-w-full" :value="box.making.share" :label="t(`local.browser.newTab.making`)" />
        </div>
        <div v-else-if="box?.making" class="mt-1 flex max-w-full flex-col items-center gap-2 text-center">
            <p class="text-sm font-medium text-content">{{ t(`local.browser.newTab.makingFailed`) }}</p>
            <p class="max-w-md text-xs text-muted">{{ box.making.failed }}</p>
            <Button size="small" tier="boring" :label="t(`ui.action.tryAgain`)" @click="emit(`go`, sandboxPath(box.id))" />
        </div>
    </section>
</template>
