<script setup lang="ts">
import { ResponsiveOverlay, ToggleSwitch, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import SheetRow from "@intentic/ui/src/components/overlays/SheetRow.vue";
import { useCopied } from "@intentic/ui/src/lib/clipboard.js";
import { computed, nextTick, ref, useId, useTemplateRef } from "vue";
import { CONTENTS_FROM } from "./save/article";
import { type Format, FORMATS } from "./save/useSaving";

/* WHAT A READER CAN DO WITH A CONVERSATION, in the page's bar: find a message in it, copy it whole, take it away as a file.
   The steps are in a copy or a file when they are on the page, so their switch here is the page's own. */

const { bar, asked, here, hasSteps, hasFiles, markdown, save } = defineProps<{
    // Where in the narrow bar they go; absent when the desktop margin holds them alone.
    bar?: HTMLElement | undefined;
    // What was asked, in order; a place is counted from 1.
    asked: readonly string[];
    // The one being read now.
    here: () => number;
    hasSteps: boolean;
    hasFiles: () => boolean;
    markdown: () => string;
    save: (format: Format) => Promise<void>;
}>();
const emit = defineEmits<{ go: [place: number] }>();
const steps = defineModel<boolean>("steps", { required: true });

const t = useT();
const { mobile } = useDevice();
const { copied, copy } = useCopied();
const copyAll = (event: MouseEvent): void => void copy(markdown(), event.currentTarget as HTMLElement);

const contents = ref(false);
const contentsButton = useTemplateRef<HTMLElement>(`contentsButton`);
const contentsList = useTemplateRef<HTMLElement>(`contentsList`);
const reading = ref(0);
const openContents = async (): Promise<void> => {
    reading.value = here();
    contents.value = true;
    // A long list opens on where the reader is.
    await nextTick();
    contentsList.value?.querySelector(`[aria-current]`)?.scrollIntoView({ block: `center` });
};
const go = (place: number): void => {
    contents.value = false;
    emit(`go`, place);
};

const taking = ref(false);
const takeButton = useTemplateRef<HTMLElement>(`takeButton`);
const takeAnchor = ref<HTMLElement>();
const making = ref(false);
const failed = ref(false);
const archived = ref(false);
const openTaking = (anchor?: HTMLElement): void => {
    takeAnchor.value = anchor ?? takeButton.value ?? undefined;
    failed.value = false;
    archived.value = hasFiles();
    taking.value = true;
};
const take = async (format: Format): Promise<void> => {
    taking.value = false;
    making.value = true;
    try {
        // The menu is off the screen before a print stops the page.
        await nextTick();
        await save(format);
    } catch {
        // said where the next choice is made.
        failed.value = true;
        taking.value = true;
    } finally {
        making.value = false;
    }
};
const rows = computed(() => FORMATS.map((format) => ({ format, label: t(`viewer.save.${format}`), note: format === `markdown` && archived.value ? t(`viewer.save.markdownArchive`) : t(`viewer.save.${format}Note`) })));
const takeLabel = computed(() => (mobile.value ? t(`viewer.save.copyOrDownload`) : t(`viewer.bar.download`)));
const stepsId = useId();

defineExpose({ copyAll, copied, making, taking, openTaking });
</script>

<template>
    <Teleport v-if="bar" :to="bar">
        <button
            v-if="asked.length >= CONTENTS_FROM"
            ref="contentsButton"
            v-tooltip.bottom="t(`viewer.save.contents`)"
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="t(`viewer.save.contents`)"
            aria-haspopup="menu"
            :aria-expanded="contents"
            @click="openContents"
        >
            <Icon name="align-left" />
        </button>
        <!-- A phone has no room for it in the bar, and finds it first in the sheet. -->
        <button
            v-if="!mobile"
            v-tooltip.bottom="copied ? t(`ui.action.copied`) : { title: t(`viewer.save.copy`), note: t(`viewer.save.copyNote`) }"
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="copied ? t(`ui.action.copied`) : t(`viewer.save.copy`)"
            @click="copyAll"
        >
            <Icon :name="copied ? `check` : `copy`" :class="copied && `text-success`" />
        </button>
        <button
            ref="takeButton"
            v-tooltip.bottom="takeLabel"
            type="button"
            :class="ui.iconButton({ size: `lg` })"
            :aria-label="takeLabel"
            :aria-busy="making"
            :disabled="making"
            aria-haspopup="menu"
            :aria-expanded="taking"
            @click="openTaking()"
        >
            <Icon :name="making ? `spinner` : `download`" :spin="making" />
        </button>
    </Teleport>

    <ResponsiveOverlay
        v-model="contents"
        :anchor="contentsButton ?? undefined"
        :header="t(`viewer.save.contents`)"
        side="bottom"
        cross="end"
        panel-class="max-h-[min(70vh,36rem)] w-[26rem] max-w-[calc(100vw-1rem)] overflow-y-auto p-1"
    >
        <div ref="contentsList" role="menu" :aria-label="t(`viewer.save.contents`)" class="flex flex-col">
            <button
                v-for="(line, index) in asked"
                :key="index"
                type="button"
                role="menuitem"
                class="ui-row-select flex w-full items-baseline gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs max-md:min-h-11 max-md:text-sm"
                :class="index + 1 === reading ? `ui-row-select-on` : `text-content`"
                :aria-current="index + 1 === reading ? `true` : undefined"
                @click="go(index + 1)"
            >
                <span class="w-5 shrink-0 text-right text-2xs text-subtle tabular-nums">{{ index + 1 }}</span>
                <span class="line-clamp-2 min-w-0 flex-1 break-words">{{ line }}</span>
            </button>
        </div>
    </ResponsiveOverlay>

    <ResponsiveOverlay v-model="taking" :anchor="takeAnchor" :header="takeLabel" side="bottom" cross="end" panel-class="w-80 p-1">
        <p v-if="failed" role="alert" class="px-3 py-2 text-xs text-danger">{{ t(`viewer.save.failed`) }}</p>
        <div role="menu" :aria-label="takeLabel" class="flex flex-col">
            <SheetRow v-if="mobile" :label="copied ? t(`ui.action.copied`) : t(`viewer.save.copy`)" :note="t(`viewer.save.copyNote`)" @click="copyAll" />
            <SheetRow v-for="row in rows" :key="row.format" :label="row.label" :note="row.note" @click="take(row.format)" />
        </div>
        <label v-if="hasSteps" :for="stepsId" class="mt-1 flex min-h-12 cursor-pointer items-center gap-3 border-t border-line px-3 py-2 text-sm text-content">
            <span class="min-w-0 flex-1">{{ t(`viewer.save.withSteps`) }}</span>
            <ToggleSwitch v-model="steps" :input-id="stepsId" />
        </label>
    </ResponsiveOverlay>
</template>
