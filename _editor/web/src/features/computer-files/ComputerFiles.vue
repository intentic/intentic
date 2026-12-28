<!-- THE FILES OF ONE CONNECTED COMPUTER (2026-12-28): where people keep things, the folder open and the way down to it, and a
     search by name over every folder the computer allows. A press opens a folder or looks at a file; a file is sent on or
     saved. The computer's page draws it as a part of itself (features/sandbox/devices/files/DeviceFiles.vue), and a picker
     draws it with `picking`, where a press ticks a file instead (PickComputerFile.vue). -->
<script setup lang="ts">
import type { ComputerEntry, ComputerPlace } from "@intentic/sandbox-contract/schemas/computer-files";
import {
    type ActionItem,
    Await,
    Button,
    EmptyState,
    type IconName,
    Notice,
    RowGroup,
    RowNote,
    SearchBar,
    SegmentedControl,
    SkeletonRows,
    ui,
    useSettled,
} from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import { RouterLink } from "vue-router";
import {
    type PickedComputerFile,
    FIND_FLOOR,
    FIND_PAUSE_MS,
    isOpenable,
    useComputerFind,
    useComputerFolder,
} from "../../models/computer-files/computerFiles";
import { useComputerSaves } from "../../models/computer-files/computerFileSaves";
import { type FileComputer, openSide } from "../../models/computer-files/fileComputers";
import { type FilesPlace, sideRoute } from "../../models/sandbox/devices/deviceLinks";
import { askSendTo } from "../../models/send-to/sendToAsk";
import ComputerFilePreview from "./ComputerFilePreview.vue";
import ComputerFileRow from "./ComputerFileRow.vue";

const t = useT();

const { computer, picking = false } = defineProps<{ computer: FileComputer; picking?: boolean }>();
/** Which connection, folder and file are open: the host's to hold, in the address or in itself. */
const at = defineModel<FilesPlace>("at", { required: true });
const picked = defineModel<readonly PickedComputerFile[]>("picked", { default: () => [] });

const side = computed(() => openSide(computer.sides, at.value.connection));
const connection = computed(() => side.value?.connection);
const ready = computed(() => (side.value?.state === `ready` ? connection.value : undefined));
const sideOptions = computed(() => computer.sides.map((each) => ({ value: each.connection, label: each.title })));
const chosenSide = computed({
    get: () => connection.value ?? ``,
    set: (next) => {
        at.value = { connection: next };
    },
});

// THE FOLDER OPEN.
const { query: reading, loaded } = useComputerFolder(
    () => ready.value,
    () => at.value.folder,
);
const listing = computed(() => reading.data.value);
// The folder before, still drawn while the one pressed is read.
const passing = computed(() => reading.isPlaceholderData.value);
const PLACE_ICONS: Readonly<Record<ComputerPlace[`kind`], IconName>> = {
    home: `home`,
    desktop: `desktop`,
    documents: `file`,
    downloads: `download`,
    pictures: `image`,
    music: `volume-up`,
    videos: `video`,
    folder: `folder`,
};
const placeName = ({ kind, name }: ComputerPlace): string => (kind === `folder` ? name : t(`sandbox.computerFiles.place.${kind}`));
// The nearest place above the open folder, so the column says where one is.
const placeNow = computed(() => {
    const trail = new Set(listing.value?.trail.map((step) => step.path));
    return listing.value?.places.findLast((place) => trail.has(place.path))?.path;
});
// Where the places are a strip, the one stood in is brought into it.
const places = useTemplateRef<HTMLElement>(`places`);
watch(
    [placeNow, places],
    () => {
        const strip = places.value;
        const now = strip?.querySelector<HTMLElement>(`[aria-current]`);
        if (strip && now) {
            strip.scrollLeft = now.offsetLeft - (strip.clientWidth - now.offsetWidth) / 2;
        }
    },
    { flush: `post` },
);

const go = (folder: string): void => {
    query.value = ``;
    at.value = { connection: connection.value, folder };
};

// A NAME LOOKED FOR, over the whole computer.
const query = ref(``);
const words = useSettled(query, FIND_PAUSE_MS, { trim: true });
const finding = computed(() => query.value.trim().length >= FIND_FLOOR);
const {
    hits,
    stopped,
    searching,
    error: findFailure,
    retry,
} = useComputerFind(
    () => (ready.value === undefined || !finding.value ? [] : [ready.value]),
    () => words.value,
);
const waiting = computed(() => finding.value && (searching.value || words.value !== query.value.trim()));

// Rows drawn before "Show more": a folder of thousands is searched, not scrolled.
const SCREENFUL = 200;
const drawn = ref(SCREENFUL);
const hiddenShown = ref(false);
watch([() => listing.value?.path, words], () => {
    drawn.value = SCREENFUL;
});
watch(
    () => connection.value,
    () => {
        query.value = ``;
        hiddenShown.value = false;
    },
);

interface Line {
    readonly entry: ComputerEntry;
    readonly folder: string | undefined;
    readonly folderPath: string | undefined;
}
const listed = computed<Line[]>(() => (listing.value?.entries ?? []).map((entry) => ({ entry, folder: undefined, folderPath: undefined })));
const hidden = computed(() => listed.value.filter(({ entry }) => entry.hidden === true).length);
const lines = computed<Line[]>(() =>
    finding.value
        ? hits.value.map(({ hit: { folder, folderPath, ...entry } }) => ({ entry, folder, folderPath }))
        : listed.value.filter(({ entry }) => hiddenShown.value || entry.hidden !== true),
);
const shown = computed(() => lines.value.slice(0, drawn.value));
const more = computed(() => lines.value.length - shown.value.length);

// WHAT IS DONE WITH ONE, or with several ticked.
const fileOf = (entry: ComputerEntry): PickedComputerFile => ({
    computer: connection.value ?? ``,
    path: entry.path,
    name: entry.name,
    size: entry.size ?? 0,
});
const selecting = ref(picking);
const ticked = computed(() => new Set(picked.value.filter((file) => file.computer === connection.value).map((file) => file.path)));
const tick = (file: PickedComputerFile): void => {
    picked.value = picked.value.some((each) => each.computer === file.computer && each.path === file.path)
        ? picked.value.filter((each) => each.computer !== file.computer || each.path !== file.path)
        : [...picked.value, file];
};
const stopSelecting = (): void => {
    picked.value = [];
    selecting.value = false;
};
const { save, failure } = useComputerSaves(() => connection.value ?? ``);
const send = (files: readonly { readonly path: string; readonly name: string; readonly size?: number | undefined }[], anchor: HTMLElement): void => {
    const from = connection.value;
    if (from !== undefined) {
        askSendTo(
            files.map(({ path, name, size }) => ({ source: { kind: `computer`, computer: from, path }, name, size })),
            { anchor, here: true },
        );
    }
};
const actionsOf = ({ entry, folderPath }: Line): ActionItem[] => [
    { id: `send`, label: t(`sandbox.computerFiles.send`), icon: `send`, run: (from) => send([entry], from) },
    ...(isOpenable(entry)
        ? [
              {
                  id: `save`,
                  label: t(`sandbox.computerFiles.save`),
                  icon: `download` as const,
                  hint: { title: t(`ui.action.download`), note: t(`sandbox.computerFiles.save`) },
                  run: () => void save([fileOf(entry)]),
              },
          ]
        : []),
    ...(folderPath === undefined
        ? []
        : [{ id: `folder`, label: t(`sandbox.computerFiles.showInFolder`), icon: `folder-open` as const, run: () => go(folderPath) }]),
];

const open = ({ entry, folderPath }: Line): void => {
    if (entry.kind === `folder`) {
        go(entry.path);
        return;
    }
    // One found by its name opens in its own folder, which is what stands there once the search is cleared.
    at.value = { connection: connection.value, folder: folderPath ?? at.value.folder, file: entry.path };
};
// The files the preview steps through, in the order they are listed.
const openable = computed(() => lines.value.filter(({ entry }) => isOpenable(entry)).map(({ entry }) => fileOf(entry)));
const looked = ref<string>();
const previewed = computed({
    get: () => (openable.value.some((file) => file.path === at.value.file) ? at.value.file : undefined),
    set: (file) => {
        at.value = { ...at.value, file };
    },
});
watch(previewed, (file) => {
    looked.value = file ?? looked.value;
});
</script>

<template>
    <div class="@container flex min-w-0 flex-col gap-3" data-computer-files>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
            <!-- The picker's choice of computer, where there are several. -->
            <slot name="lead" />
            <SegmentedControl v-if="computer.sides.length > 1" v-model="chosenSide" :options="sideOptions" class="max-w-full" />
            <div v-if="ready !== undefined" class="flex min-w-60 flex-1 items-center gap-2">
                <SearchBar
                    v-model="query"
                    variant="field"
                    clearable
                    :busy="waiting"
                    :placeholder="t(`sandbox.computerFiles.search`)"
                    :aria-label="t(`sandbox.computerFiles.search`)"
                    class="min-w-0 flex-1"
                />
                <Button v-if="!selecting" size="small" tier="quiet" :label="t(`sandbox.computerFiles.select`)" @click="selecting = true">
                    <template #icon><Icon name="check-square" /></template>
                </Button>
            </div>
        </div>

        <EmptyState
            v-if="side && ready === undefined"
            :icon="side.state === `old` ? `refresh` : `moon`"
            :title="
                t(side.state === `old` ? `sandbox.computerFiles.old` : `sandbox.computerFiles.away`, {
                    computer: computer.sides.length > 1 ? side.title : computer.label,
                })
            "
            class="py-14"
        >
            <template v-if="side.state === `old` && !picking" #actions>
                <RouterLink :to="sideRoute(computer.key, side.key)" :class="ui.textButton({ size: `sm` })">{{
                    t(`sandbox.computerFiles.update`)
                }}</RouterLink>
            </template>
        </EmptyState>

        <div v-else-if="ready !== undefined" class="flex min-w-0 flex-col gap-3 @lg:flex-row @lg:gap-4">
            <nav
                v-if="listing && listing.places.length > 1"
                ref="places"
                class="relative flex shrink-0 gap-1 overflow-x-auto [scrollbar-width:none] @lg:w-36 @lg:flex-col @lg:overflow-visible"
                :aria-label="t(`sandbox.computerFiles.places`)"
            >
                <button
                    v-for="place in listing.places"
                    :key="place.path"
                    type="button"
                    class="ui-row-select flex shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs"
                    :class="{ 'ui-row-select-on': !finding && place.path === placeNow }"
                    :aria-current="!finding && place.path === placeNow ? `true` : undefined"
                    @click="go(place.path)"
                >
                    <Icon :name="PLACE_ICONS[place.kind]" class="shrink-0 text-muted" aria-hidden="true" data-select-glyph />
                    <span class="truncate text-content" data-select-title>{{ placeName(place) }}</span>
                </button>
            </nav>

            <div class="flex min-w-0 flex-1 flex-col gap-2">
                <div v-if="selecting && !picking" class="flex min-h-7 flex-wrap items-center gap-2">
                    <span class="flex-1 text-xs text-muted tabular-nums">{{
                        t(`sandbox.computerFiles.selected`, { count: picked.length }, picked.length)
                    }}</span>
                    <Button
                        size="small"
                        tier="accent"
                        :label="t(`sandbox.computerFiles.send`)"
                        :disabled="picked.length === 0"
                        @click="(event: MouseEvent) => send(picked, event.currentTarget as HTMLElement)"
                    />
                    <Button
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.computerFiles.save`)"
                        :disabled="picked.length === 0"
                        @click="save(picked)"
                    />
                    <Button size="small" tier="quiet" :label="t(`ui.action.cancel`)" @click="stopSelecting" />
                </div>
                <nav
                    v-else-if="!finding && listing"
                    class="flex min-h-7 min-w-0 flex-wrap items-center gap-x-1 px-1 text-xs"
                    :aria-label="t(`sandbox.computerFiles.trail`)"
                    data-trail
                >
                    <template v-for="(step, index) in listing.trail" :key="step.path">
                        <Icon v-if="index > 0" name="chevron-right" class="text-3xs text-subtle" aria-hidden="true" />
                        <span v-if="index === listing.trail.length - 1" class="min-w-0 truncate font-medium text-content" aria-current="location">{{
                            step.name
                        }}</span>
                        <button
                            v-else
                            type="button"
                            :class="ui.textButton({ size: `xs`, tone: `quiet`, flush: true }, `min-w-0 max-w-40 truncate`)"
                            @click="go(step.path)"
                        >
                            {{ step.name }}
                        </button>
                    </template>
                </nav>

                <Notice v-if="failure" :of="failure" />

                <template v-if="finding">
                    <Notice v-if="findFailure" tone="danger" :action="{ label: t(`ui.action.retry`), run: retry }">{{ findFailure }}</Notice>
                    <RowGroup v-else data-found>
                        <SkeletonRows v-if="lines.length === 0 && waiting" :rows="4" description meta />
                        <RowNote v-else-if="lines.length === 0" variant="empty">{{ t(`sandbox.computerFiles.noMatch`) }}</RowNote>
                        <ComputerFileRow
                            v-for="line in shown"
                            :key="line.entry.path"
                            :entry="line.entry"
                            :folder="line.folder"
                            :selecting="selecting"
                            :ticked="ticked.has(line.entry.path)"
                            :current="looked === line.entry.path"
                            :actions="actionsOf(line)"
                            @open="open(line)"
                            @tick="tick(fileOf(line.entry))"
                        />
                        <RowNote v-if="stopped && !waiting">{{
                            t(stopped === `time` ? `sandbox.computerFiles.stoppedTime` : `sandbox.computerFiles.stoppedMany`)
                        }}</RowNote>
                    </RowGroup>
                </template>
                <Await v-else :of="loaded" swift>
                    <template #fallback>
                        <RowGroup><SkeletonRows :rows="8" meta /></RowGroup>
                    </template>
                    <RowGroup :class="passing ? `opacity-60 transition-opacity` : ``" data-listing>
                        <RowNote v-if="lines.length === 0 && hidden === 0" variant="empty">{{ t(`sandbox.computerFiles.empty`) }}</RowNote>
                        <ComputerFileRow
                            v-for="line in shown"
                            :key="line.entry.path"
                            :entry="line.entry"
                            :selecting="selecting"
                            :ticked="ticked.has(line.entry.path)"
                            :current="looked === line.entry.path"
                            :actions="actionsOf(line)"
                            @open="open(line)"
                            @tick="tick(fileOf(line.entry))"
                        />
                        <RowNote
                            v-if="more > 0"
                            variant="action"
                            icon="chevron-down"
                            :label="t(`sandbox.computerFiles.more`, { count: Math.min(more, SCREENFUL) })"
                            @click="drawn += SCREENFUL"
                        />
                        <RowNote v-else-if="listing && listing.total > listing.entries.length">{{
                            t(`sandbox.computerFiles.cut`, { shown: listing.entries.length, total: listing.total })
                        }}</RowNote>
                        <RowNote
                            v-if="hidden > 0"
                            variant="action"
                            :icon="hiddenShown ? `eye-slash` : `eye`"
                            :label="
                                hiddenShown ? t(`sandbox.computerFiles.hideHidden`) : t(`sandbox.computerFiles.showHidden`, { count: hidden }, hidden)
                            "
                            @click="hiddenShown = !hiddenShown"
                        />
                    </RowGroup>
                </Await>
            </div>
        </div>

        <ComputerFilePreview
            v-model:at="previewed"
            :files="openable"
            :picking="picking"
            :ticked="ticked"
            @tick="tick"
            @send="(file, anchor) => send([file], anchor)"
            @save="(file) => save([file])"
        />
    </div>
</template>
