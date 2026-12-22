<script setup lang="ts">
import type { IntenticOsDriveEntry } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Button, formatBytes, formatTimestamp, freshness, Notice, ui, useUniformRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, watch } from "vue";
import { childOf, copyable, crumbsOf, driveBrowser, entryIconOf, hiddenCount, lastPartOf, parentOf, type DrivePath } from "./driveFiles";

// WHAT IS ON A DRIVE, under its row on the Drives card (driveFiles.ts reads it through `ic os drives files`): where the
// reader is on the drive, a step back up or to any folder on the way, the folder's entries with each file's size and
// when each changed, and a copy of one folder or file into a sandbox, which the card's own Copy form then asks where to.
// Opened read-only, so nothing here changes what is on the drive; it is not a file manager.

const { device, driveName, busy = false } = defineProps<{
    device: string;
    /** What the card calls the drive: the first step of the way. */
    driveName: string;
    /** A copy or an eject is under way: nothing else starts meanwhile. */
    busy?: boolean;
}>();

const emit = defineEmits<{
    /** Copy this folder or file on the drive (from its top) into a sandbox. */
    copy: [from: DrivePath];
}>();

const t = useT();
const { listing, loading, trouble, showHidden, entries, go } = driveBrowser(device);

const path = computed(() => listing.value?.path ?? ``);
const crumbs = computed(() => crumbsOf(path.value, driveName));
const parent = computed(() => (listing.value === undefined ? undefined : parentOf(path.value)));
const hidden = computed(() => hiddenCount(listing.value?.entries ?? []));
const countLine = computed(() => {
    const shown = t(`desktop.os.drives.files.count`, { count: entries.value.length }, entries.value.length);
    return !showHidden.value && hidden.value > 0 ? `${shown} · ${t(`desktop.os.drives.files.hiddenCount`, { count: hidden.value }, hidden.value)}` : shown;
});

const sizeOf = (entry: IntenticOsDriveEntry): string => (entry.size === null ? `` : formatBytes(entry.size));
const open = (entry: IntenticOsDriveEntry): void => {
    if (entry.kind === `folder`) {
        void go(childOf(path.value, entry.name));
    }
};
const up = (): void => {
    if (parent.value !== undefined) {
        void go(parent.value);
    }
};

// Only the rows in sight are drawn: a camera's folder can hold thousands (ic lists up to 5,000).
const list = ref<HTMLElement | undefined>(undefined);
const rows = ref<HTMLElement | undefined>(undefined);
const ROW_PX = 28;
const { first, last, holder, onScroll, toTop } = useUniformRows(list, rows, () => entries.value.length, ROW_PX);
watch(path, toTop, { flush: `post` });

onMounted(() => void go(``));
</script>

<template>
    <div class="flex flex-col gap-2 rounded-lg border border-line-subtle p-2" :aria-busy="loading" data-os-drive-files>
        <!-- Where this is on the drive: up a folder, each step of the way, and whether hidden files show. -->
        <div class="flex items-center gap-1.5">
            <button
                type="button"
                :class="ui.iconButton({ size: `md` })"
                :disabled="parent === undefined || loading"
                :aria-label="t(`desktop.os.drives.files.up`)"
                v-tooltip.bottom="t(`desktop.os.drives.files.up`)"
                @click="up"
            >
                <Icon name="arrow-up" />
            </button>
            <nav class="min-w-0 flex-1" :aria-label="t(`desktop.os.drives.files.where`, { name: driveName })">
                <ol class="flex min-w-0 flex-wrap items-center gap-0.5 text-xs">
                    <li v-for="(crumb, index) in crumbs" :key="crumb.path" class="flex min-w-0 items-center gap-0.5">
                        <Icon v-if="index > 0" name="chevron-right" class="shrink-0 text-2xs text-subtle" />
                        <span v-if="index === crumbs.length - 1" class="truncate px-1 font-medium text-content" aria-current="location">{{ crumb.name }}</span>
                        <button v-else type="button" :class="ui.textButton({ tone: `quiet` }, `truncate px-1`)" :disabled="loading" @click="go(crumb.path)">
                            {{ crumb.name }}
                        </button>
                    </li>
                </ol>
            </nav>
            <button
                v-if="hidden > 0"
                type="button"
                :class="ui.iconButton({ size: `md`, on: showHidden })"
                :aria-pressed="showHidden"
                :aria-label="t(`desktop.os.drives.files.hidden`)"
                v-tooltip.bottom="t(`desktop.os.drives.files.hidden`)"
                @click="showHidden = !showHidden"
            >
                <Icon :name="showHidden ? `eye` : `eye-slash`" />
            </button>
        </div>

        <Notice v-if="trouble" tone="danger" class="text-xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="trouble = undefined">
            <span class="block font-medium">{{ t(`desktop.os.drives.files.couldNotRead`, { name: lastPartOf(path, driveName) }) }}</span>
            <span class="mt-0.5 block font-mono text-2xs break-words">{{ trouble }}</span>
        </Notice>

        <p v-if="listing === undefined && loading" class="flex items-center gap-2 px-1 py-3 text-xs text-subtle">
            <Icon name="spinner" spin class="shrink-0" />{{ t(`desktop.os.drives.files.opening`, { name: driveName }) }}
        </p>

        <!-- The folder's entries, folders first: a folder opens, and each folder or file can be copied on its own. -->
        <div
            v-if="listing !== undefined"
            ref="list"
            class="-mx-1 max-h-80 overflow-y-auto transition-opacity"
            :class="{ 'opacity-60': loading }"
            @scroll.passive="onScroll"
        >
            <ul v-if="entries.length > 0" ref="rows" :style="holder">
                <li
                    v-for="entry in entries.slice(first, last)"
                    :key="entry.name"
                    class="flex items-center gap-2 rounded-md px-2 py-0.5 text-xs hover:bg-content/5"
                    :class="{ 'text-subtle': entry.hidden }"
                    :title="entry.kind === `link` ? t(`desktop.os.drives.files.link`) : undefined"
                >
                    <button
                        v-if="entry.kind === `folder`"
                        type="button"
                        class="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
                        :disabled="loading"
                        @click="open(entry)"
                    >
                        <Icon :name="entryIconOf(entry)" class="shrink-0 text-sm text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ entry.name }}</span>
                    </button>
                    <span v-else class="flex min-w-0 flex-1 items-center gap-2 py-0.5">
                        <Icon :name="entryIconOf(entry)" class="shrink-0 text-sm text-subtle" />
                        <span class="min-w-0 flex-1 truncate">{{ entry.name }}</span>
                    </span>
                    <span class="w-16 shrink-0 text-right text-2xs text-subtle tabular-nums">{{ sizeOf(entry) }}</span>
                    <span
                        class="hidden w-20 shrink-0 text-right text-2xs text-subtle sm:inline"
                        :title="entry.modified === null ? undefined : formatTimestamp(entry.modified)"
                        >{{ entry.modified === null ? `` : freshness(entry.modified) }}</span
                    >
                    <button
                        v-if="copyable(entry)"
                        type="button"
                        :class="ui.iconButton({ size: `sm` }, `shrink-0`)"
                        :disabled="busy"
                        :aria-label="t(`desktop.os.drives.files.copyThis`, { name: entry.name })"
                        v-tooltip.left="t(`desktop.os.drives.files.copyInto`)"
                        @click="emit(`copy`, childOf(path, entry.name))"
                    >
                        <Icon name="download" />
                    </button>
                    <!-- As tall as the button it stands for, so every row is one height. -->
                    <span v-else class="size-6 shrink-0" />
                </li>
            </ul>
            <p v-else class="px-2 py-4 text-center text-xs text-subtle">{{ t(`desktop.os.drives.files.empty`) }}</p>
        </div>

        <!-- How much is here, that nothing here changes the drive, and this folder copied whole. -->
        <div v-if="listing !== undefined" class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span class="min-w-0 flex-1 text-2xs text-subtle">
                {{ countLine }}<template v-if="listing.truncated"> · {{ t(`desktop.os.drives.files.truncated`, { count: listing.entries.length }) }}</template>
                · {{ t(`desktop.os.drives.files.readOnly`) }}
            </span>
            <Button v-if="path !== ``" size="small" tier="boring" :label="t(`desktop.os.drives.files.copyFolder`)" :disabled="busy" @click="emit(`copy`, path)">
                <template #icon><Icon name="download" /></template>
            </Button>
        </div>
    </div>
</template>
