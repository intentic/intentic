<!-- Folders proposed for files that belong in none, each made with its files in it by one press, or put away. -->
<script setup lang="ts">
import type { NewFolder } from "@intentic/sandbox-contract/schemas/filing";
import { Button, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

const folders = defineModel<readonly NewFolder[] | undefined>({ required: true });
const emit = defineEmits<{ make: [folder: NewFolder] }>();

const t = useT();
const nameOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);

const drop = (folder: NewFolder): void => {
    const left = (folders.value ?? []).filter((one) => one !== folder);
    folders.value = left.length === 0 ? undefined : left;
};
</script>

<template>
    <ul class="mb-1 flex flex-col border-b border-line-subtle pb-1" data-new-folders>
        <li v-if="folders?.length === 0" class="flex items-center gap-2 px-1.5 text-xs text-muted">
            <span class="min-w-0 flex-1">{{ t(`downloads.filing.newNone`) }}</span>
            <button type="button" :class="ui.iconButton({ size: `sm`, round: true })" :aria-label="t(`ui.action.close`)" @click="folders = undefined">
                <Icon name="times" class="text-2xs" />
            </button>
        </li>
        <li v-for="folder in folders" :key="folder.folder" class="flex items-center gap-2 px-1.5 py-1">
            <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-xs text-content">{{ folder.folder }}</span>
                <span class="truncate text-2xs text-muted" :title="folder.files.map(nameOf).join(`\n`)">{{
                    `${t(`downloads.filing.files`, { count: folder.files.length }, folder.files.length)} · ${folder.line}`
                }}</span>
            </span>
            <Button tier="boring" size="small" :label="t(`downloads.filing.make`)" @click="emit(`make`, folder)" />
            <button type="button" :class="ui.iconButton({ size: `sm`, round: true })" :aria-label="`${t(`ui.action.dismiss`)}: ${folder.folder}`" @click="drop(folder)">
                <Icon name="times" class="text-2xs" />
            </button>
        </li>
    </ul>
</template>
