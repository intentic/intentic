<script setup lang="ts">
import { Button, ImageView, Row, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { showPictures, smallPictures, wholePicture } from "./pictures";
import { openSaved, savePages, saving, table, throwPage, throwPages, unsaved } from "./scanners";

// WHAT WAS SCANNED and waits to be a file: every page in order, one pressed to look at it closely, a bad one taken out, and
// all of them saved together as one PDF or each as a picture.

const t = useT();
const pages = computed(() => table.value.pages);
watch(() => pages.value.map((page) => page.id), showPictures, { immediate: true });

/* THE ONE LOOKED AT, there in full for as long as it is. */
const looked = ref<number | undefined>(undefined);
const whole = ref<string | undefined>(undefined);
const closer = useTemplateRef<HTMLElement>(`closer`);
const letGo = (): void => {
    if (whole.value !== undefined) {
        URL.revokeObjectURL(whole.value);
    }
    whole.value = undefined;
};
const look = async (id: number): Promise<void> => {
    letGo();
    looked.value = looked.value === id ? undefined : id;
    if (looked.value === undefined) {
        return;
    }
    // It stands over the pages, out of sight of one further down.
    await nextTick();
    closer.value?.scrollIntoView({ block: `nearest` });
    const picture = await wholePicture(id).catch(() => undefined);
    if (looked.value === id && whole.value === undefined) {
        whole.value = picture;
    } else if (picture !== undefined) {
        URL.revokeObjectURL(picture);
    }
};
watch(pages, (now) => {
    if (looked.value !== undefined && !now.some((page) => page.id === looked.value)) {
        looked.value = undefined;
        letGo();
    }
});
onBeforeUnmount(letGo);

const savedAs = computed(() => {
    const [first] = table.value.saved;
    const count = table.value.saved.length;
    return first === undefined ? undefined : t(`desktop.os.scanners.savedAs`, { name: first, count }, count);
});
</script>

<template>
    <RowGroup :label="t(`desktop.os.scanners.pages`)">
        <template #actions>
            <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` })" :disabled="table.scanning" @click="throwPages">
                {{ t(unsaved > 0 ? `desktop.os.scanners.throw` : `desktop.os.scanners.clear`) }}
            </button>
        </template>
        <RowNote variant="block">
            <div v-if="looked !== undefined" ref="closer" class="mb-3 scroll-my-3 h-120 max-h-[60vh] overflow-hidden rounded-md bg-canvas">
                <ImageView v-if="whole" :src="whole" opaque />
            </div>
            <ol class="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-3" :aria-busy="table.scanning">
                <li v-for="(page, at) in pages" :key="page.id" class="group relative flex flex-col items-center gap-1" :data-page="page.id">
                    <button
                        type="button"
                        class="flex h-36 w-full items-center justify-center rounded-md p-1 hover:bg-overlay focus-visible:bg-overlay focus-visible:outline-none"
                        :class="looked === page.id && `bg-overlay`"
                        :aria-pressed="looked === page.id"
                        :aria-label="t(`desktop.os.scanners.look`, { page: at + 1 })"
                        @click="look(page.id)"
                    >
                        <img
                            v-if="smallPictures.has(page.id)"
                            :src="smallPictures.get(page.id)"
                            alt=""
                            draggable="false"
                            class="max-h-full max-w-full rounded-xs shadow-sm"
                        />
                        <!-- Its own shape until its picture is there. -->
                        <span
                            v-else
                            class="flex max-h-full max-w-full items-center justify-center rounded-xs bg-white text-black/40"
                            :class="page.height >= page.width ? `h-full` : `w-full`"
                            :style="{ aspectRatio: `${page.width} / ${page.height}` }"
                        />
                    </button>
                    <span class="text-2xs text-subtle tabular-nums">{{ at + 1 }}</span>
                    <button
                        type="button"
                        :class="
                            ui.iconButton(
                                { size: `sm` },
                                `absolute end-0 top-0 bg-card opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100`,
                            )
                        "
                        :aria-label="t(`desktop.os.scanners.throwOf`, { page: at + 1 })"
                        v-tooltip.top="t(`desktop.os.printers.remove`)"
                        @click="throwPage(page.id)"
                    >
                        <Icon name="times" />
                    </button>
                </li>
                <li v-if="table.scanning" class="flex h-36 items-center justify-center rounded-md border border-dashed border-line text-subtle">
                    <Icon name="spinner" spin aria-hidden="true" />
                </li>
            </ol>
        </RowNote>
        <Row v-if="savedAs" icon="check" tone="success" :title="savedAs">
            <template #control>
                <Button size="small" tier="boring" :label="t(`desktop.os.scanners.openIt`)" @click="openSaved" />
            </template>
        </Row>
        <RowNote v-else variant="block">
            <div class="flex flex-wrap items-center justify-end gap-2">
                <span class="me-auto text-2xs text-subtle">{{ t(`desktop.os.scanners.unsaved`, { count: pages.length }, pages.length) }}</span>
                <Button
                    size="small"
                    tier="boring"
                    :label="t(`desktop.os.scanners.savePictures`)"
                    :loading="saving === `pictures`"
                    :disabled="table.scanning || saving !== undefined"
                    @click="savePages(`pictures`)"
                />
                <Button
                    size="small"
                    tier="accent"
                    :label="t(`desktop.os.scanners.savePdf`)"
                    :loading="saving === `pdf`"
                    :disabled="table.scanning || saving !== undefined"
                    @click="savePages(`pdf`)"
                />
            </div>
        </RowNote>
    </RowGroup>
</template>
