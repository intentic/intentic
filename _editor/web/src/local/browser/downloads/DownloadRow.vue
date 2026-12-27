<!-- One download in the list: its name opens the file, and what else can be done with it stands beside it. The sandboxes it can
     be sent to open under it; one is connected from there only by a reader with none. -->
<script setup lang="ts">
import { Icon, iconForEntry, SandboxLogo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { LocalBrowserDownload } from "../../../app/environments/localHost";
import { lineOf, percentOf, type SendPlace, sentLine } from "./localDownloads";

const { download, places } = defineProps<{
    download: LocalBrowserDownload;
    // Where it can be sent; none at all where nothing goes to a sandbox.
    places: readonly SendPlace[] | undefined;
}>();
const emit = defineEmits<{ act: [does: `stop` | `open` | `folder` | `forget`]; send: [at: string]; connect: [] }>();

const t = useT();
const isHere = computed(() => download.state === `done` && !download.gone);
const line = computed(() => sentLine(download));
const percent = computed(() => percentOf(download));

const picking = ref(false);
const send = (at: string): void => {
    picking.value = false;
    emit(`send`, at);
};
const QUIET = `opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100`;
const CHOICE = `flex w-full cursor-pointer items-center gap-2 rounded-md py-1 pr-1.5 pl-8 text-left text-xs text-content transition-colors hover:bg-content/5`;
</script>

<template>
    <li class="flex flex-col" data-download>
        <div class="group/row flex items-center gap-0.5 rounded-md px-1.5 py-1 hover:bg-content/5">
            <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-2.5 text-left enabled:cursor-pointer"
                :disabled="!isHere"
                @click="emit(`act`, `open`)"
            >
                <Icon :name="iconForEntry(download.name, `file`)" class="shrink-0 text-xs" :class="isHere ? `text-muted` : `text-subtle`" />
                <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-xs" :class="isHere || download.state === `going` ? `text-content` : `text-muted`" :title="download.name">{{
                        download.name
                    }}</span>
                    <span class="truncate text-2xs" :class="download.state === `failed` ? `text-danger` : `text-muted`">{{ lineOf(download) }}</span>
                    <span v-if="line" class="truncate text-2xs" :class="download.sent?.state === `failed` ? `text-danger` : `text-muted`" :title="line">{{
                        line
                    }}</span>
                    <span
                        v-if="download.state === `going`"
                        class="mt-1 h-0.5 overflow-hidden rounded-full bg-content/10"
                        role="progressbar"
                        :aria-valuenow="percent === undefined ? undefined : Math.round(percent)"
                    >
                        <span class="block h-full bg-link transition-[width]" :style="{ width: `${percent ?? 0}%` }" />
                    </span>
                </span>
            </button>
            <button
                v-if="download.state === `going`"
                type="button"
                :class="ui.iconButton({ size: `sm`, round: true })"
                :aria-label="`${t(`ui.action.stop`)}: ${download.name}`"
                v-tooltip.bottom="t(`ui.action.stop`)"
                @click="emit(`act`, `stop`)"
            >
                <Icon name="times" class="text-2xs" />
            </button>
            <template v-else>
                <button
                    type="button"
                    :class="ui.iconButton({ size: `sm`, round: true }, QUIET)"
                    :aria-label="`${t(`browsers.tools.remove`)}: ${download.name}`"
                    v-tooltip.bottom="t(`browsers.tools.remove`)"
                    @click="emit(`act`, `forget`)"
                >
                    <Icon name="times" class="text-2xs" />
                </button>
                <template v-if="isHere">
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true }, QUIET)"
                        :aria-label="`${t(`local.browser.downloads.folder`)}: ${download.name}`"
                        v-tooltip.bottom="t(`local.browser.downloads.folder`)"
                        @click="emit(`act`, `folder`)"
                    >
                        <Icon name="folder-open" class="text-2xs" />
                    </button>
                    <button
                        v-if="places !== undefined && download.sent?.state !== `going`"
                        type="button"
                        :class="ui.iconButton({ size: `sm`, round: true, on: picking })"
                        :aria-expanded="picking"
                        :aria-label="`${t(`local.browser.downloads.send`)}: ${download.name}`"
                        v-tooltip.bottom="picking ? undefined : t(`local.browser.downloads.send`)"
                        @click="picking = !picking"
                    >
                        <Icon name="box" class="text-2xs" />
                    </button>
                </template>
            </template>
        </div>
        <div v-if="picking && isHere" class="flex flex-col" role="group" :aria-label="t(`local.browser.downloads.send`)">
            <button v-for="place in places" :key="place.at" type="button" :class="CHOICE" @click="send(place.at)">
                <SandboxLogo :image="place.image ?? null" :name="place.name" :size="16" class="shrink-0" />
                <span class="min-w-0 truncate">{{ place.name }}</span>
            </button>
            <button v-if="places?.length === 0" type="button" :class="CHOICE" @click="emit(`connect`)">
                <Icon name="plus" class="shrink-0 text-2xs text-muted" />
                <span class="min-w-0 truncate">{{ t(`local.browser.sandboxes.connect`) }}</span>
            </button>
        </div>
    </li>
</template>
