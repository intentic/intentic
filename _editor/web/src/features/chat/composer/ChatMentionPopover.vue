<script setup lang="ts">
import { useListNavigation } from "@intentic/ui";
import ComposerPopover from "./ComposerPopover.vue";
import { computed, onUnmounted } from "vue";
import { useFuzzyFiles } from "../../../models/workspace/search/useFuzzyFiles";
import { basename, parentDir } from "@intentic/ui/path";
import { subscribe as watchOtherBoxes } from "../../../models/sandbox/live/fleetAcross";
import { kindMeta, type QuickPick, type QuickPickSources, quickRowGroups } from "./composerQuickPick";
import { parseMentionToken } from "./useMentions";
import { useT } from "@intentic/ui/i18n";

// The `@` picker: the turn settings (composerQuickPick) and the workspace files, one list, one highlight.
// An empty token shows each setting's current value; a word searches both, the settings it plainly names above the
// files and the ones that only hide its letters below them; a `kind:` prefix drills into one setting and puts the
// files away. The parent owns the keyboard via move/pickActive and decides what a pick does.

const t = useT();

const props = defineProps<{
    query: string;
    sources: QuickPickSources;
    // Files are this workspace's tree; a conversation in another box is offered none.
    filesOffered: boolean;
}>();
const emit = defineEmits<{ pick: [pick: QuickPick] }>();

// Other boxes are read only while this list is open, the placement menu's own rule: the store polls every sandbox
// the account owns, so mounting only while watched is exactly what it's for.
onUnmounted(watchOtherBoxes());

const token = computed(() => parseMentionToken(props.query));
const settingRows = computed(() => quickRowGroups(props.sources, token.value));
const settingsOffered = computed(() => Object.values(props.sources).some((source) => source !== undefined));

// Files ride only an undrilled token; a drill is one setting's list and nothing else.
const filesActive = computed(() => token.value.kind === undefined && props.filesOffered);
const fileQuery = computed(() => (filesActive.value ? token.value.query : ``));
const { paths, floor, searching, pending } = useFuzzyFiles(fileQuery, filesActive);

const MAX_FILES = 8;
const fileRows = computed<readonly QuickPick[]>(() =>
    filesActive.value ? paths.value.slice(0, MAX_FILES).map((path) => ({ kind: `file`, key: `file:${path}`, path })) : [],
);
const rows = computed<readonly QuickPick[]>(() => [...settingRows.value.lead, ...fileRows.value, ...settingRows.value.trail]);

const { activeIndex, activeRow, move, setRowEl } = useListNavigation(rows, (row) => row.key);

const pickActive = (): boolean => {
    const row = activeRow.value;
    if (row === undefined) {
        return false;
    }
    emit(`pick`, row);
    return true;
};

const header = computed(() => {
    const kind = token.value.kind;
    if (kind !== undefined) {
        return kindMeta()[kind];
    }
    if (!settingsOffered.value) {
        return { label: t(`chat.chatMentionPopover.mentionFile`), icon: `paperclip` as const };
    }
    return props.filesOffered
        ? { label: t(`chat.chatMentionPopover.mentionFileChangeSetting`), icon: `paperclip` as const }
        : { label: t(`chat.chatMentionPopover.changeSetting`), icon: `sliders-h` as const };
});

// The one line under the rows: the file floor while files could still come, else the miss.
const belowFloor = computed(() => filesActive.value && token.value.query.trim().length < floor.value);
const nothing = computed(() => rows.value.length === 0 && !belowFloor.value && !searching.value && !pending.value);

defineExpose({ move, pickActive });
</script>

<template>
    <ComposerPopover :icon="header.icon" :title="header.label" :busy="searching || pending">
        <!-- Capped and scrolled so a drilled model list stays a sheet over the composer, not a wall. A phone's rows are a thumb's
             44px rather than the pointer's 28, the height of the "+ more" sheet's rows beside it. -->
        <div class="max-h-80 overflow-y-auto">
            <button
                v-for="(row, index) in rows"
                :key="row.key"
                :ref="(el) => setRowEl(row.key, el)"
                type="button"
                class="ui-row-select flex w-full items-center gap-2 px-3 py-1.5 text-left max-md:min-h-11"
                :class="{ 'ui-row-cursor': index === activeIndex, 'ui-row-select-on': row.kind !== 'file' && row.kind !== 'drill' && row.current }"
                @mousedown.prevent="emit('pick', row)"
            >
                <template v-if="row.kind === 'file'">
                    <Icon name="file" class="shrink-0 text-2xs text-subtle" />
                    <span class="truncate text-xs text-content">{{ basename(row.path) }}</span>
                    <span v-if="parentDir(row.path)" class="truncate text-2xs text-subtle">{{ parentDir(row.path) }}</span>
                </template>
                <!-- A summary row reads "Acts as · Intentic ›": the verb, the value, the way in. -->
                <template v-else-if="row.kind === 'drill'">
                    <Icon :name="kindMeta()[row.into].icon" class="shrink-0 text-2xs text-subtle" />
                    <span class="shrink-0 text-xs text-content">{{ row.label }}</span>
                    <span class="truncate text-xs text-subtle">{{ row.detail }}</span>
                    <Icon name="chevron-right" class="ml-auto shrink-0 text-2xs text-subtle" />
                </template>
                <template v-else>
                    <!-- The badge says which setting a row changes, since a search mixes them. -->
                    <span class="w-14 shrink-0 text-2xs text-subtle">{{ kindMeta()[row.kind].badge }}</span>
                    <span data-select-title class="truncate text-xs text-content">{{ row.label }}</span>
                    <span v-if="row.detail" class="truncate text-2xs text-subtle">{{ row.detail }}</span>
                    <Icon v-if="row.current" name="check" class="ml-auto shrink-0 text-2xs text-accent" aria-hidden="true" />
                </template>
            </button>
        </div>
        <p v-if="belowFloor" class="px-3 py-2 text-xs text-subtle">{{ t(`chat.chatMentionPopover.keepTypingToSearch`) }}</p>
        <p v-else-if="nothing" class="px-3 py-2 text-xs text-subtle">{{ t(`chat.chatMentionPopover.nothingMatches`, { query: token.query }) }}</p>
    </ComposerPopover>
</template>
