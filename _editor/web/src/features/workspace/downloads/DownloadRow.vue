<!-- One file that arrived: its name opens it, and what else can be done with it stands beside it, or behind a ⋯ on a phone. -->
<script setup lang="ts">
import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { type ActionItem, ActionSheet, explorerColorClass, Icon, iconForEntry, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { downloadLine } from "../../../models/downloads/useDownloads";

const { file, removes } = defineProps<{
    file: DownloadedFile;
    /** The reader may stop it, clear it or delete it. */
    removes: boolean;
}>();
const emit = defineEmits<{ open: []; send: []; save: []; stop: []; remove: [] }>();

const t = useT();
const { mobile } = useDevice();
const isHere = computed(() => file.state === `here`);
const line = computed(() => downloadLine(file));
const percent = computed(() => (file.size === undefined || file.size === 0 ? undefined : Math.min(100, ((file.received ?? 0) / file.size) * 100)));

const actions = computed((): ActionItem[] => {
    if (!isHere.value) {
        return [];
    }
    return [
        { id: `send`, label: t(`sendTo.title`), icon: `send`, run: () => emit(`send`) },
        { id: `save`, label: t(`browsers.tools.saveToComputer`), icon: `download`, run: () => emit(`save`) },
        // A message's file is the message's; it goes with it.
        ...(removes && file.message === undefined
            ? [{ id: `remove`, label: t(`ui.action.delete`), icon: `trash` as const, danger: true, run: () => emit(`remove`) }]
            : []),
    ];
});
const sheet = ref(false);
const more = useTemplateRef<HTMLElement>(`more`);
</script>

<template>
    <li class="group/row flex items-center gap-0.5 rounded-md px-1.5 py-1 hover:bg-content/5" data-download :data-state="file.state">
        <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2.5 text-left enabled:cursor-pointer"
            :disabled="!isHere"
            @click="emit(`open`)"
        >
            <Icon
                :name="iconForEntry(file.name, `file`)"
                class="shrink-0 text-xs"
                :class="isHere ? explorerColorClass(file.name, `file`, false) : `text-subtle`"
            />
            <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-xs" :class="file.state === `failed` ? `text-muted` : `text-content`" :title="file.name">{{
                    file.name
                }}</span>
                <span class="truncate text-2xs" :class="file.state === `failed` ? `text-danger` : `text-muted`" :title="line">{{ line }}</span>
                <span
                    v-if="file.state === `arriving`"
                    class="mt-1 h-0.5 overflow-hidden rounded-full bg-content/10"
                    role="progressbar"
                    :aria-valuenow="percent === undefined ? undefined : Math.round(percent)"
                >
                    <span class="block h-full bg-link transition-[width]" :style="{ width: `${percent ?? 0}%` }" />
                </span>
            </span>
        </button>
        <button
            v-if="!isHere && removes"
            type="button"
            :class="ui.iconButton({ size: mobile ? `lg` : `sm`, round: true })"
            :aria-label="`${file.state === `arriving` ? t(`ui.action.stop`) : t(`ui.action.clear`)}: ${file.name}`"
            v-tooltip.bottom="file.state === `arriving` ? t(`ui.action.stop`) : t(`ui.action.clear`)"
            @click="emit(`stop`)"
        >
            <Icon name="times" class="text-2xs" />
        </button>
        <template v-else-if="mobile && actions.length > 0">
            <button
                ref="more"
                type="button"
                :class="ui.iconButton({ size: `lg`, on: sheet })"
                :aria-label="t(`chat.chatTurnDeliverables.moreFor`, { name: file.name })"
                aria-haspopup="menu"
                @click="sheet = true"
            >
                <Icon name="ellipsis" class="text-sm" />
            </button>
            <ActionSheet v-model="sheet" :actions="actions" :header="file.name" :from="more ?? undefined" />
        </template>
        <template v-else>
            <button
                v-for="action in actions"
                :key="action.id"
                type="button"
                :class="
                    ui.iconButton(
                        { size: `sm`, round: true },
                        `opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100`,
                    )
                "
                :aria-label="`${action.label}: ${file.name}`"
                v-tooltip.bottom="action.label"
                :data-act="action.id"
                @click="action.run($event.currentTarget as HTMLElement)"
            >
                <Icon :name="action.icon" class="text-2xs" />
            </button>
        </template>
    </li>
</template>
