<script setup lang="ts">
import { Button, MarkdownDocument, Notice, timeAgo, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, watch } from "vue";
import { here, page } from "../../../../lib/routes/links";
import { deleteNote } from "../../../../models/notes/noteDelete";
import { noteParts, withKeep } from "../../../../models/notes/noteHeader";
import { noteNameOf, useNotes } from "../../../../models/notes/useNotes";
import { operationKey, useOperation } from "../../../../workbench/operations/operations";
import { useMemoryDocument } from "../memory/useMemoryDocument";
import ResultsFact from "../ResultsFact.vue";

// One note agents look up, as a page: a tab of the side panel beside whatever is open (SideNote.vue), a sheet over Settings
// on a phone. Its words are written where they are read. Beside them, what the note cannot say about itself: which
// conversations opened it and how those turned out, and when it leaves if none does again.

const NOTE_DELETE = operationKey<void>()((note: string) => `agent-settings/notes/${note}/delete`);

const t = useT();

const { path, host = `side` } = defineProps<{
    /** A workspace path. Fixed for the page's life: a tab is keyed by it. */
    path: string;
    /** What holds the page: a side tab scrolls on its own and titles it; a sheet has its own title bar and scroller. */
    host?: `side` | `sheet`;
}>();

const emit = defineEmits<{
    /** Something was typed that is not saved yet: a host that replaces what it shows on the next open should keep this. */
    edited: [];
    /** The note was deleted from here: nothing is left to show. */
    gone: [];
}>();

const { draft, onDisk, saving, error, edited, load, commit } = useMemoryDocument(path);
const { byPath, loaded } = useNotes();

const note = computed(() => byPath.value.get(path));
const title = computed(() => note.value?.title ?? noteNameOf(path));
// Gone while the tab stood open: removed by the clean-up, by an agent, undone from the chat or deleted elsewhere. Words
// typed and not saved stay, and saving them brings the note back.
const missing = computed(() => loaded.value.state === `ready` && note.value === undefined && onDisk.value === `` && !edited.value);

// The document is the words alone; the header rides along with every save.
const body = computed({
    get: () => noteParts(draft.value).body,
    set: (text: string) => {
        draft.value = `${noteParts(draft.value).header}${text}`;
    },
});
const stored = computed(() => (onDisk.value === undefined ? undefined : noteParts(onDisk.value).body));
const save = (text: string): Promise<void> => commit(`${noteParts(draft.value).header}${text}`);

// Written into what is on disk, and into what is typed over it, so keeping a note saves nobody's half sentence.
const keep = (on: boolean): void => {
    if (onDisk.value === undefined) {
        return;
    }
    const kept = withKeep(onDisk.value, on);
    if (edited.value) {
        draft.value = withKeep(draft.value, on);
    }
    void commit(kept);
};

const deleting = useOperation(NOTE_DELETE(path));
const { busy, failure: refused } = deleting;
const remove = (): void =>
    void deleting.run({
        what: t(`sandbox.agentNotes.deleting`, { title: title.value }),
        failed: t(`sandbox.agentNotes.couldntDelete`),
        task: () => deleteNote(path),
    });
// Closed once the deletion has ended, not at the press: a page gone under its own press reads as walked away from, and the
// ledger would say the deletion a second time, beside the receipt that takes it back.
const deleted = computed(() => deleting.operation.value?.state === `done`);
watch(deleted, (done) => {
    if (done) {
        emit(`gone`);
    }
});

// The conversations worth naming; the count above them says how many there are.
const NAMED = 3;
const opens = computed(() => (note.value?.opens ?? []).slice(0, NAMED));

const LABEL = `text-xs text-subtle pt-0.5`;

onMounted(() => void load());
// Written or removed under the page (an agent, the Workspace's editor): read again. Its own delete closes it instead.
watch(
    () => note.value?.bytes,
    (now, before) => {
        if (before !== undefined && now !== before && !saving.value && !busy.value) {
            void load();
        }
    },
);
watch(edited, (now) => {
    if (now) {
        emit(`edited`);
    }
});
</script>

<template>
    <!-- Its own scroller only as a side tab: in a sheet the sheet's body scrolls. -->
    <div class="@container" :class="host === `side` ? `h-full overflow-y-auto` : ``">
        <div class="mx-auto flex max-w-5xl flex-col gap-5" :class="host === `side` ? `px-5 py-4` : ``">
            <h1 v-if="host === `side`" class="text-lg font-semibold text-content">{{ title }}</h1>

            <Notice v-if="error !== undefined" :of="error" />
            <Notice v-if="refused !== undefined" :of="refused" />

            <p v-if="missing" :class="ui.emptyState()">{{ t(`sandbox.agentNotes.gone`) }}</p>
            <!-- Properties first on a narrow pane, beside the document once there is room (the app's detail layout). -->
            <div v-else class="flex flex-col gap-6 @3xl:flex-row">
                <dl v-if="note !== undefined" class="grid shrink-0 grid-cols-[6rem_1fr] content-start gap-x-3 gap-y-3 text-sm @3xl:order-last @3xl:w-72">
                    <dt :class="LABEL">{{ t(`sandbox.agentNotes.openedBy`) }}</dt>
                    <dd class="min-w-0">
                        <span class="block" :class="note.conversations === 0 ? `text-muted` : `text-content`">{{
                            note.conversations === 0 ? t(`sandbox.agentNotes.nobodyYet`) : t(`sandbox.agentNotes.conversations`, { count: note.conversations }, note.conversations)
                        }}</span>
                        <ul v-if="opens.length > 0" class="mt-1 flex flex-col gap-0.5">
                            <li v-for="open in opens" :key="open.conversation" class="flex min-w-0 items-baseline gap-2 text-xs">
                                <RouterLink :to="here(page.agent(open.conversation))" :class="ui.textButton()" class="min-w-0"><span class="truncate">{{ open.title ?? open.conversation }}</span></RouterLink>
                                <span class="shrink-0 text-subtle">{{ timeAgo(Date.parse(open.at), { days: true }) }}</span>
                            </li>
                        </ul>
                    </dd>
                    <template v-if="note.results !== undefined">
                        <dt :class="LABEL">{{ t(`sandbox.results.results`) }}</dt>
                        <dd class="min-w-0"><ResultsFact :results="note.results" /></dd>
                    </template>
                    <!-- Only where notes leave at all: in a folder the owner pointed at, none ever does. -->
                    <template v-if="note.folder.managed">
                        <dt :class="LABEL">{{ t(`sandbox.agentNotes.removed`) }}</dt>
                        <dd class="min-w-0">
                            <span v-if="note.leaves === undefined" class="block text-content">{{ t(`sandbox.agentNotes.never`) }}</span>
                            <template v-else>
                                <span class="block" :class="note.leaves <= 14 ? `text-warning` : `text-content`">{{ t(`sandbox.agentNotes.inWorkDays`, { count: note.leaves }, note.leaves) }}</span>
                                <span class="block text-xs text-muted">{{ t(`sandbox.agentNotes.unlessOpened`) }}</span>
                            </template>
                        </dd>
                        <dt :class="LABEL">{{ t(`sandbox.agentNotes.keep`) }}</dt>
                        <dd class="flex min-h-[1lh] items-center">
                            <ToggleSwitch class="ui-switch-sm" :model-value="note.keep" :disabled="onDisk === undefined || saving" :aria-label="t(`sandbox.agentNotes.keep`)" @update:model-value="keep" />
                        </dd>
                    </template>
                    <template v-if="note.type !== undefined">
                        <dt :class="LABEL">{{ t(`sandbox.agentNotes.kind`) }}</dt>
                        <dd class="text-content">{{ note.type }}</dd>
                    </template>
                    <dt :class="LABEL">{{ t(`sandbox.agentNotes.file`) }}</dt>
                    <dd class="min-w-0 font-mono text-xs break-words text-muted">{{ path }}</dd>
                    <dt />
                    <dd>
                        <!-- One press: it goes to the trash, and the receipt takes it back. -->
                        <Button size="small" tier="quiet" tone="danger" class="-ml-3" :label="t(`ui.action.delete`)" :loading="busy" @click="remove" />
                    </dd>
                </dl>

                <div class="min-w-0 flex-1">
                    <MarkdownDocument
                        v-model="body"
                        :editable="onDisk !== undefined"
                        :stored="stored"
                        :saving="saving"
                        save="explicit"
                        :label="title"
                        :placeholder="onDisk === undefined ? t(`ui.status.reading`) : undefined"
                        @save="save"
                    />
                </div>
            </div>
        </div>
    </div>
</template>
