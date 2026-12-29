<!-- One file that arrived: its name opens it, the folder it is in or could go to is pressed under it, and what else can be
     done with it stands beside it, or behind a ⋯ on a phone. -->
<script setup lang="ts">
import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { type ActionItem, ActionSheet, explorerColorClass, Icon, iconForEntry, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef } from "vue";
import { downloadLine } from "../../../models/downloads/useDownloads";

const { file, removes, moves } = defineProps<{
    file: DownloadedFile;
    /** The reader may stop it, clear it or delete it. */
    removes: boolean;
    /** The reader may put it in another folder. */
    moves: boolean;
    /** What the last move of it taught, said under it, with the way to take that back. */
    taught?: string | undefined;
}>();
const emit = defineEmits<{ open: []; send: []; save: []; stop: []; remove: []; move: [folder: string]; place: [from: HTMLElement]; forget: [] }>();

const t = useT();
const { mobile } = useDevice();
const isHere = computed(() => file.state === `here`);
// One on the PC is this list's to file and nothing else: the sandbox opens and sends what is in its workspace.
const isOpened = computed(() => isHere.value && file.onPc !== true);
const line = computed(() => downloadLine(file));
const percent = computed(() => (file.size === undefined || file.size === 0 ? undefined : Math.min(100, ((file.received ?? 0) / file.size) * 100)));

const actions = computed((): ActionItem[] => {
    if (!isHere.value) {
        return [];
    }
    return [
        ...(moves && (file.path !== undefined || file.onPc === true) && file.folder === undefined
            ? [{ id: `place`, label: t(`downloads.filing.moveTo`), icon: `folder` as const, run: place }]
            : []),
        ...(isOpened.value
            ? [
                  { id: `send`, label: t(`sendTo.title`), icon: `send` as const, run: () => emit(`send`) },
                  { id: `save`, label: t(`browsers.tools.saveToComputer`), icon: `download` as const, run: () => emit(`save`) },
              ]
            : []),
        // A message's file is the message's; it goes with it.
        ...(isOpened.value && removes && file.message === undefined
            ? [{ id: `remove`, label: t(`ui.action.delete`), icon: `trash` as const, danger: true, run: () => emit(`remove`) }]
            : []),
    ];
});
const sheet = ref(false);
const more = useTemplateRef<HTMLElement>(`more`);
// On a phone the press that asked is in a sheet that has closed, so the menu hangs off what opened that.
const place = (pressed?: HTMLElement): void => {
    const from = more.value ?? pressed;
    if (from !== undefined) {
        emit(`place`, from);
    }
};
</script>

<template>
    <li class="group/row relative flex items-center gap-0.5 rounded-md px-1.5 py-1 hover:bg-content/5" data-download :data-state="file.state">
        <div class="flex min-w-0 flex-1 items-center gap-2.5">
            <Icon
                :name="iconForEntry(file.name, `file`)"
                class="shrink-0 text-xs"
                :class="isHere ? explorerColorClass(file.name, `file`, false) : `text-subtle`"
            />
            <span class="flex min-w-0 flex-1 flex-col">
                <!-- Its press covers the row, and the presses on the line below stand over it. -->
                <button
                    type="button"
                    class="truncate text-left text-xs before:absolute before:inset-0 enabled:cursor-pointer"
                    :class="file.state === `failed` ? `text-muted` : `text-content`"
                    :title="file.name"
                    :disabled="!isOpened"
                    @click="emit(`open`)"
                >
                    {{ file.name }}
                </button>
                <span class="flex min-w-0 items-center gap-1 text-2xs">
                    <button
                        v-if="file.folder !== undefined"
                        type="button"
                        class="relative min-w-0 max-w-[60%] cursor-pointer truncate text-content hover:underline disabled:cursor-default disabled:no-underline"
                        :title="file.folder"
                        :disabled="!moves"
                        data-folder
                        @click="emit(`place`, $event.currentTarget as HTMLElement)"
                    >
                        {{ file.folder === `` ? t(`downloads.filing.top`) : file.folder }}
                    </button>
                    <button
                        v-else-if="moves && file.suggested !== undefined"
                        type="button"
                        class="relative min-w-0 max-w-[60%] cursor-pointer truncate text-link hover:underline"
                        :title="t(`downloads.filing.moveInto`, { folder: file.suggested })"
                        data-suggested
                        @click="emit(`move`, file.suggested)"
                    >
                        {{ t(`downloads.filing.moveInto`, { folder: file.suggested }) }}
                    </button>
                    <span class="min-w-0 flex-1 truncate" :class="file.state === `failed` ? `text-danger` : `text-muted`" :title="line">{{
                        file.folder !== undefined || (moves && file.suggested !== undefined) ? `· ${line}` : line
                    }}</span>
                </span>
                <span v-if="taught" class="flex items-baseline gap-2 text-2xs text-muted" role="status" data-taught>
                    <span class="min-w-0">{{ taught }}</span>
                    <button type="button" class="relative shrink-0 cursor-pointer text-link hover:underline" @click="emit(`forget`)">
                        {{ t(`downloads.filing.forget`) }}
                    </button>
                </span>
                <span
                    v-if="file.state === `arriving`"
                    class="mt-1 h-0.5 overflow-hidden rounded-full bg-content/10"
                    role="progressbar"
                    :aria-valuenow="percent === undefined ? undefined : Math.round(percent)"
                >
                    <span class="block h-full bg-link transition-[width]" :style="{ width: `${percent ?? 0}%` }" />
                </span>
            </span>
        </div>
        <button
            v-if="!isHere && removes"
            type="button"
            :class="ui.iconButton({ size: mobile ? `lg` : `sm`, round: true }, `relative`)"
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
                :class="ui.iconButton({ size: `lg`, on: sheet }, `relative`)"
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
                        `relative opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100`,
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
