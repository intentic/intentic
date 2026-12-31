<!-- One download in the list: its name opens the file, and what else can be done with it stands beside it. The sandboxes it can
     be sent to open under it; one is connected from there only by a reader with none. -->
<script setup lang="ts">
import { Button, Icon, iconForEntry, Meter, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { LocalBrowserDownload } from "../../../app/environments/localHost";
import { folderOf, lineOf, percentOf, type SendPlace, sentLine } from "./localDownloads";

const { download, places } = defineProps<{
    download: LocalBrowserDownload;
    // Where it can be sent; none at all where nothing goes to a sandbox.
    places: readonly SendPlace[] | undefined;
}>();
const emit = defineEmits<{ act: [does: `stop` | `open` | `folder` | `forget`]; send: [at: string]; connect: []; file: [folder: string] }>();

const t = useT();
const isHere = computed(() => download.state === `done` && !download.gone);
const shownName = computed(() => download.filed?.split(`/`).at(-1) ?? download.name);
const folder = computed(() => folderOf(download));
const line = computed(() => sentLine(download));
const percent = computed(() => percentOf(download));

const picking = ref(false);
const send = (at: string): void => {
    picking.value = false;
    emit(`send`, at);
};
const QUIET = `relative opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100`;
</script>

<template>
    <li class="flex flex-col" data-download>
        <div class="group/row relative flex items-center gap-0.5 rounded-md px-1.5 py-1 hover:bg-overlay">
            <div class="flex min-w-0 flex-1 items-center gap-2.5">
                <Icon :name="iconForEntry(shownName, `file`)" class="shrink-0 text-xs" :class="isHere ? `text-muted` : `text-subtle`" />
                <span class="flex min-w-0 flex-1 flex-col">
                    <!-- Its press covers the row, and the presses beside it and under it stand over that. -->
                    <button
                        type="button"
                        class="truncate text-left text-xs before:absolute before:inset-0 enabled:cursor-pointer"
                        :class="isHere || download.state === `going` ? `text-content` : `text-muted`"
                        :title="shownName"
                        :disabled="!isHere"
                        @click="emit(`act`, `open`)"
                    >
                        {{ shownName }}
                    </button>
                    <span class="flex min-w-0 items-center gap-1 text-2xs" :class="download.state === `failed` ? `text-danger` : `text-muted`">
                        <span v-if="folder !== undefined" class="max-w-[60%] truncate text-content" :title="download.filed" data-folder>{{
                            folder === `` ? t(`downloads.filing.top`) : folder
                        }}</span>
                        <button
                            v-else-if="download.suggested !== undefined"
                            type="button"
                            :class="ui.textButton({ inline: true }, `max-w-[60%] truncate`)"
                            :title="t(`downloads.filing.moveInto`, { folder: download.suggested })"
                            data-suggested
                            @click="emit(`file`, download.suggested)"
                        >
                            {{ t(`downloads.filing.moveInto`, { folder: download.suggested }) }}
                        </button>
                        <span class="min-w-0 flex-1 truncate">{{
                            folder === undefined && download.suggested === undefined ? lineOf(download) : `· ${lineOf(download)}`
                        }}</span>
                    </span>
                    <span v-if="line" class="truncate text-2xs" :class="download.sent?.state === `failed` ? `text-danger` : `text-muted`" :title="line">{{
                        line
                    }}</span>
                    <Meter v-if="download.state === `going`" role="progressbar" class="mt-1" :label="download.name" :value="percent === undefined ? undefined : percent / 100" />
                </span>
            </div>
            <button
                v-if="download.state === `going`"
                type="button"
                :class="ui.iconButton({ size: `sm`, round: true }, `relative`)"
                :aria-label="`${t(`ui.action.stop`)}: ${shownName}`"
                v-tooltip.bottom="t(`ui.action.stop`)"
                @click="emit(`act`, `stop`)"
            >
                <Icon name="times" class="text-2xs" />
            </button>
            <template v-else>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `sm`, round: true }, QUIET)"
                    :aria-label="`${t(`browsers.tools.remove`)}: ${shownName}`"
                    v-tooltip.bottom="t(`browsers.tools.remove`)"
                    @click="emit(`act`, `forget`)"
                >
                    <Icon name="times" class="text-2xs" />
                </button>
                <button
                    v-if="folder !== undefined"
                    type="button"
                    :class="ui.iconButton({ size: `sm`, round: true }, QUIET)"
                    :aria-label="`${t(`local.browser.downloads.putBack`)}: ${shownName}`"
                    v-tooltip.bottom="t(`local.browser.downloads.putBack`)"
                    @click="emit(`file`, `downloads`)"
                >
                    <Icon name="undo" class="text-2xs" />
                </button>
                <template v-else-if="isHere">
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true }, QUIET)"
                        :aria-label="`${t(`local.browser.downloads.folder`)}: ${shownName}`"
                        v-tooltip.bottom="t(`local.browser.downloads.folder`)"
                        @click="emit(`act`, `folder`)"
                    >
                        <Icon name="folder-open" class="text-2xs" />
                    </button>
                    <button
                        v-if="places !== undefined && download.sent?.state !== `going`"
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true, on: picking }, `relative`)"
                        :aria-expanded="picking"
                        :aria-label="`${t(`local.browser.downloads.send`)}: ${shownName}`"
                        v-tooltip.bottom="picking ? undefined : t(`local.browser.downloads.send`)"
                        @click="picking = !picking"
                    >
                        <Icon name="box" class="text-2xs" />
                    </button>
                </template>
                <!-- Last, or it stands beside the room the others keep for the pointer. -->
                <Button
                    v-if="download.installs"
                    tier="quiet"
                    size="small"
                    class="relative"
                    :label="t(`run.apps.install`)"
                    :aria-label="`${t(`run.apps.install`)}: ${download.name}`"
                    data-install-file
                    @click="emit(`act`, `open`)"
                />
            </template>
        </div>
        <div v-if="picking && isHere" class="flex flex-col" role="group" :aria-label="t(`local.browser.downloads.send`)">
            <button v-for="place in places" :key="place.at" type="button" :class="ui.menuRow({}, `pl-8`)" @click="send(place.at)">
                <SandboxLogo :image="place.image ?? null" :name="place.name" :size="16" class="shrink-0" />
                <span class="min-w-0 truncate">{{ place.name }}</span>
            </button>
            <button v-if="places?.length === 0" type="button" :class="ui.menuRow({}, `pl-8`)" @click="emit(`connect`)">
                <Icon name="plus" class="shrink-0 text-2xs text-muted" />
                <span class="min-w-0 truncate">{{ t(`local.browser.sandboxes.connect`) }}</span>
            </button>
        </div>
    </li>
</template>
