<script setup lang="ts">
import { type Tip, timeAgo, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { byUse, leavesSoon, type ListedNote } from "../../../../models/notes/useNotes";

// The notes agents look up, most used first: each a line with a bar and a count of the conversations that opened it, so
// what earns its place and what does not are told apart without reading a word. One that leaves soon says in how many days
// instead, while its page still offers to keep it.

const t = useT();

const { notes } = defineProps<{ notes: readonly ListedNote[] }>();
const emit = defineEmits<{ open: [path: string] }>();

// Enough to see what is used; the rest are the tail, behind one press.
const SHOWN = 8;
const all = ref(false);

const sorted = computed(() => notes.toSorted(byUse));
const drawn = computed(() => (all.value ? sorted.value : sorted.value.slice(0, SHOWN)));
const most = computed(() => Math.max(1, ...notes.map((note) => note.conversations)));

const openedBy = (note: ListedNote): string =>
    note.conversations === 0 ? t(`sandbox.agentNotes.nobodyYet`) : t(`sandbox.agentNotes.conversations`, { count: note.conversations }, note.conversations);
const leavesIn = (note: ListedNote): string => t(`sandbox.agentNotes.inWorkDays`, { count: note.leaves }, note.leaves ?? 0);

// A line read out: the bare count and the bar say nothing without the column over them.
const nameOf = (note: ListedNote): string =>
    [
        note.title,
        `${t(`sandbox.agentNotes.openedBy`)}: ${openedBy(note)}`,
        ...(leavesSoon(note) ? [t(`sandbox.agentNotes.removedInWorkDays`, { count: note.leaves }, note.leaves ?? 0)] : note.keep ? [t(`sandbox.agentNotes.kept`)] : []),
    ].join(`, `);

const tipOf = (note: ListedNote): Tip => {
    const last = note.opens[0];
    return {
        title: note.title,
        rows: [
            { label: t(`sandbox.agentNotes.openedBy`), value: openedBy(note) },
            ...(last === undefined ? [] : [{ label: t(`sandbox.agentNotes.last`), value: timeAgo(Date.parse(last.at), { days: true }) }]),
            ...(note.leaves === undefined ? [] : [{ label: t(`sandbox.agentNotes.removed`), value: leavesIn(note) }]),
        ],
    };
};
</script>

<template>
    <!-- Out by a line's own padding, so its words start where the chips above do. -->
    <div class="-mx-2 flex min-w-0 flex-1 flex-col">
        <!-- Heads the counts, on the same grid as the lines, so the bare number says what it counts. -->
        <span class="self-end pr-2 text-2xs text-subtle" aria-hidden="true">{{ t(`sandbox.agentNotes.conversationsHead`) }}</span>
        <ul class="flex flex-col">
            <li v-for="note in drawn" :key="note.path">
                <button
                    type="button"
                    data-note
                    class="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-1 text-left text-sm transition-colors hover:bg-content/5"
                    :aria-label="nameOf(note)"
                    v-tooltip.top="tipOf(note)"
                    @click="emit(`open`, note.path)"
                >
                    <!-- Under the title where the line is narrow: which note leaves is the half that must stay readable. -->
                    <span class="flex min-w-0 flex-1 flex-col @md:flex-row @md:items-center @md:gap-3">
                        <span class="truncate-hover @md:min-w-0 @md:flex-1" :class="note.conversations === 0 ? `text-muted` : `text-content`">{{ note.title }}</span>
                        <span v-if="leavesSoon(note)" class="flex shrink-0 items-center gap-1 text-xs text-warning tabular-nums">
                            <Icon name="clock" aria-hidden="true" />
                            {{ t(`sandbox.agentNotes.removedInWorkDays`, { count: note.leaves }, note.leaves ?? 0) }}
                        </span>
                    </span>
                    <Icon v-if="note.keep" name="lock" class="shrink-0 text-xs text-subtle" aria-hidden="true" />
                    <span class="hidden h-1 w-16 shrink-0 overflow-hidden rounded-full bg-content/5 @md:block" aria-hidden="true">
                        <span class="block h-full rounded-full bg-accent" :style="{ width: `${(note.conversations / most) * 100}%` }" />
                    </span>
                    <span class="w-6 shrink-0 text-right text-xs tabular-nums" :class="note.conversations === 0 ? `text-subtle` : `text-content`">{{ note.conversations }}</span>
                </button>
            </li>
        </ul>
        <button v-if="notes.length > SHOWN" type="button" :class="ui.textButton()" class="mt-1 self-start px-2 text-xs" :aria-expanded="all" @click="all = !all">
            {{ all ? t(`sandbox.agentNotes.fewer`) : t(`sandbox.agentNotes.all`, { count: notes.length }) }}
        </button>
    </div>
</template>
