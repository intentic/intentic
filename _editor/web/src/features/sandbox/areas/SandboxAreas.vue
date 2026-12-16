<script setup lang="ts">
import { type Area, AreaConflictSchema, type AreasList } from "@intentic/sandbox-contract/schemas/areas";
import { isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import {
    Await,
    Button,
    ConfirmDialog,
    DisclosureRow,
    InlineRename,
    Notice,
    type NoticeModel,
    RowGroup,
    RowNote,
    SkeletonRows,
    StatusBadge,
    ui,
} from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import FolderPicker from "../devices/FolderPicker.vue";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { selfMember } from "../../../client/sandbox/useMembers";
import { useRoleReach } from "../access/useRoleReach";
import AreasExplainer from "./AreasExplainer.vue";
import { useAreas } from "../../../models/sandbox/access/useAreas";
import { autosave, autosaveOf, type ClashNote, flushAutosave, forgetAutosave } from "../../../workbench/autosave/autosave";
import { autosaveNotice } from "../../../workbench/autosave/autosaveNotice";
import { rebasedDraft, sameDraft } from "../../../workbench/autosave/rebase";
import { type Held, writeOnRevision } from "../../../workbench/autosave/revisionWrite";

// The named parts of the workspace, and the folders behind each: Access ▸ Areas, beside the profiles that name them. This
// is where "who sees what" is decided: a person or a profile is handed an area by name, and this part is the only thing
// that says what that name means.
// It is also where "who talks to whom" is decided, since an assistant belongs to the area its starting folder is in
// and anyone holding that area may speak through it — so each row names the assistants it hands over.
// Written by whoever runs people and access, like the roster itself, since editing an area moves everyone holding it at
// once. Below Full access, never an area they are fenced to themselves, which would widen their own fence (the daemon
// refuses it, areas.routes.ts).
// Shaped like the roles list: the row IS the disclosure, an open one writes as it changes, and what an area is for
// is said in the empty state, where somebody is deciding whether to make one.

const t = useT();
const { holds, tier } = useAccess();
const self = selfMember();
const runsPeople = computed(() => holds(`people`));
// The areas the reader is fenced to, which only the owner or Full access move.
const fencedTo = computed<readonly string[]>(() => (tier.value === `owner` || tier.value === `maintainer` ? [] : (self.value?.areas ?? [])));
const editable = (area: Area): boolean => runsPeople.value && !fencedTo.value.includes(area.id);
const someFenced = computed(() => runsPeople.value && areas.value.some((area) => fencedTo.value.includes(area.id)));

const { areas, loaded, save, remove } = useAreas();

// The two things no row can say for itself: the list wouldn't read, or a delete came back refused.
const pageError = ref<NoticeModel>();
const unread = (detail: string): NoticeModel => ({ tone: `danger`, title: t(`sandbox.sandboxAreas.couldntReadAreas`), detail });
const pageNotice = computed<NoticeModel | undefined>(() => {
    const read = loaded.value;
    return pageError.value ?? (read.state === `ready` && read.refreshError !== undefined ? unread(read.refreshError) : undefined);
});

interface AreaDraft {
    /** The id it was saved under. A grant points at the id, so a rename moves the name and never this. */
    readonly original: string;
    label: string;
    folders: string[];
    brief: string;
}

// One open row at a time, edited in place and written as it changes: there is no Save button anywhere else in these
// settings, and one here would be the only thing a reader had to remember.
const draft = ref<AreaDraft>();
const saveError = ref<NoticeModel>();

const draftOf = (area: Area): AreaDraft => ({
    original: area.id,
    label: area.label ?? area.id,
    folders: [...area.folders],
    brief: area.brief ?? ``,
});

// Marks a draft change as not-an-edit (opening a row, following the stored area, or writing back a committed rename),
// so the autosave watcher doesn't fire a write nobody asked for.
let settling = false;
const quietly = (mutate: () => void): void => {
    settling = true;
    mutate();
    void nextTick(() => {
        settling = false;
    });
};

// An area as the list holds it, at the revision it is stored at.
type ListedArea = AreasList[`areas`][number];

// The stored area the open draft stands on and its revision: taken with it, moved whenever the list brings the area back
// changed, and by each write that lands. A field the draft still holds as this had it is one the reader has not touched
// (workbench/autosave/rebase.ts); a write names the revision, so one made from a copy since replaced is moved onto the
// area as stored instead of taking it back (revisionWrite.ts). One holder per opening, which the writes it queued keep.
let held: Held<AreaDraft> | undefined;
const openOn = (area: ListedArea): void => {
    held = { standing: { base: draftOf(area), revision: area.revision } };
    quietly(() => {
        draft.value = draftOf(area);
    });
};

const isOpen = (area: Area): boolean => draft.value?.original === area.id;
const toggleOpen = (area: ListedArea): void => {
    saveError.value = undefined;
    // Whatever was typed in the last moment is written, not dropped with the drawer.
    flush();
    if (isOpen(area)) {
        draft.value = undefined;
        return;
    }
    openOn(area);
};

// Every write sends the area whole, from the draft, so a draft left as it was taken would write back, at the reader's
// next change, the folders or the line another manager or a second window changed meanwhile. When the stored area moves,
// the fields the reader has not touched move with it, in place and quietly: following the store is no edit, and a write
// already waiting reads the draft as it is when it goes. Fields they changed keep their value.
const stored = computed(() => areas.value.find((area) => area.id === draft.value?.original));
watch(stored, (area) => {
    const open = draft.value;
    if (area === undefined || open === undefined || held === undefined || held.standing.base.original !== area.id) {
        return;
    }
    const { base } = held.standing;
    const now = draftOf(area);
    held.standing = { base: now, revision: area.revision };
    if (sameDraft(now, base)) {
        return;
    }
    const moved = rebasedDraft(now, base, open);
    quietly(() => {
        Object.assign(open, moved);
    });
});

// Stores only what says something the id doesn't: a label that repeats it, or a blank line, is stored as absent.
const areaFrom = (state: AreaDraft): Area => ({
    id: state.original,
    ...(state.label.trim() !== `` && state.label.trim() !== state.original ? { label: state.label.trim() } : {}),
    ...(state.brief.trim() !== `` ? { brief: state.brief.trim() } : {}),
    folders: [...state.folders],
});

// Long enough to coalesce one decision (two folders picked, a line typed), short enough that the spinner has cleared
// before attention moves on. The wait is the app's, under the area's own key (workbench/autosave/autosave.ts), so the write
// and what it comes to outlive this page: a refusal heard after the tab was left is said when the area is open again.
const WRITE_DELAY_MS = 400;
const areaKey = (id: string): string => `areas/${id}`;

// Read off the draft when it goes, naming the revision of the area it stands on. Refused as made from a copy since
// replaced, it is moved onto the area as stored and written once more; the draft on screen, which may have moved on
// meanwhile, follows it the same way. What it changed that was also changed elsewhere goes to `clashed`.
const persist = async (on: Held<AreaDraft>, state: AreaDraft, clashed: ClashNote): Promise<void> => {
    // As the area will be stored, and taken now: the draft goes on changing while this write is on its way.
    const sent = draftOf(areaFrom(state));
    const landed = await writeOnRevision(sent, on.standing, {
        conflict: AreaConflictSchema,
        draftOf,
        send: async (area, revision) => {
            const answer = await save.mutateAsync(revision === undefined ? areaFrom(area) : { ...areaFrom(area), revision });
            return { base: draftOf(areaFrom(area)), revision: answer.revision };
        },
    });
    on.standing = landed.standing;
    const open = draft.value;
    if (landed.moved !== undefined && open !== undefined && held === on) {
        const { stored: now, from } = landed.moved;
        quietly(() => {
            Object.assign(open, rebasedDraft(now, from, open));
        });
    }
    clashed(landed.clashed);
};

watch(
    draft,
    (state) => {
        const on = held;
        if (settling || state === undefined || on === undefined) {
            return;
        }
        // An area holding no folder is a grant with no reader, which the daemon refuses: the drawer holds the write and
        // says what it is still waiting for instead of sending one to be turned down.
        autosave(
            areaKey(state.original),
            state,
            async (edited, clashed) => (edited.folders.length > 0 ? persist(on, edited, clashed) : undefined),
            WRITE_DELAY_MS,
        );
    },
    { deep: true },
);
// A write still waiting out its delay goes now: closing the row, opening another, or leaving the tab (Access mounts only
// the part that is open) sends what was typed in the last moment at once, rather than a moment after it.
function flush(): void {
    if (draft.value !== undefined) {
        void flushAutosave(areaKey(draft.value.original));
    }
}
onBeforeUnmount(flush);
// What each part of an area is called on screen, for a change made elsewhere to one the reader changed too.
const AREA_FIELDS = new Map([
    [`label`, () => t(`sandbox.sandboxAreas.areaName`)],
    [`folders`, () => t(`shared.folders`)],
    [`brief`, () => t(`sandbox.sandboxAreas.whatItIs`)],
]);
const areaField = (field: string): string => AREA_FIELDS.get(field)?.() ?? field;

// The open area's refused write, kept under its key until its next change, which is the retry; or the fields its last
// write changed that were changed elsewhere too.
const draftError = computed((): NoticeModel | undefined =>
    draft.value === undefined ? undefined : autosaveNotice(autosaveOf(areaKey(draft.value.original)), t(`sandbox.sandboxAreas.couldNotSave`), areaField),
);

// Writes the whole area (an upsert), reading from the open draft when there is one so a rename can't clobber a folder
// picked a moment ago, the way its changes go. The edit state is the row's own, inside <InlineRename>; this is only
// where the name goes.
const renameOf =
    (area: ListedArea) =>
    async (name: string): Promise<void> => {
        const open = draft.value?.original === area.id ? draft.value : undefined;
        const on = held;
        if (open === undefined || on === undefined) {
            await save.mutateAsync({ ...area, label: name });
            return;
        }
        await persist(on, { ...open, label: name }, () => undefined);
        quietly(() => {
            open.label = name;
        });
    };

// Making one. Unlike a role, an area cannot be written on its name alone — one holding no folder is the grant the
// daemon refuses — so the folders are named here, before the row exists.
const newName = ref<string>();
const newFolders = ref<string[]>([]);
const adding = computed(() => newName.value !== undefined);
const submitting = ref(false);

const startAdd = (): void => {
    saveError.value = undefined;
    flush();
    draft.value = undefined;
    newFolders.value = [];
    newName.value = ``;
};
const cancelAdd = (): void => {
    newName.value = undefined;
    newFolders.value = [];
    saveError.value = undefined;
};

// Folded from the name once, at creation, and never again: this is what every grant points at.
const slug = (name: string): string =>
    name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, `-`)
        .replace(/^-+|-+$/g, ``)
        .slice(0, 60);
const newId = computed(() => slug(newName.value ?? ``));
// A new area can't land on an id already taken; saving would silently edit the other one.
const taken = computed(() => areas.value.some((area) => area.id === newId.value));
const newValid = computed(() => newId.value !== `` && !taken.value && newFolders.value.length > 0);
// One line under the form, saying the one thing still missing; silent until a name has been typed, since a block that
// opens already complaining reads as a failure rather than a form.
const newHint = computed(() => {
    if (newName.value === undefined || newName.value === ``) {
        return undefined;
    }
    if (newId.value === ``) {
        return t(`sandbox.sandboxAreas.useLettersOrDigits`);
    }
    if (taken.value) {
        return t(`sandbox.sandboxAreas.nameTaken`, { id: newId.value });
    }
    return newFolders.value.length === 0 ? t(`sandbox.sandboxAreas.needsFolder`) : undefined;
});

const submit = async (): Promise<void> => {
    // `taken` only sees areas already fetched, so without this the id being written right now still reads as free.
    if (!newValid.value || submitting.value) {
        return;
    }
    const id = newId.value;
    const label = (newName.value ?? ``).trim();
    const area: Area = { id, ...(label !== id ? { label } : {}), folders: [...newFolders.value] };
    saveError.value = undefined;
    submitting.value = true;
    try {
        const { revision } = await save.mutateAsync(area);
        newName.value = undefined;
        newFolders.value = [];
        // Named it, now say what it is: the new row opens on itself, since making one and describing it are one errand.
        openOn({ ...area, revision });
    } catch (err) {
        saveError.value = noticeFrom(err, t(`sandbox.sandboxAreas.couldNotSave`));
    } finally {
        submitting.value = false;
    }
};

const removing = ref<Area>();
const confirmRemove = async (): Promise<void> => {
    const area = removing.value;
    if (area === undefined) {
        return;
    }
    pageError.value = undefined;
    // An edit still waiting would write the area back after it is gone.
    forgetAutosave(areaKey(area.id));
    try {
        await remove.mutateAsync(area.id);
        if (draft.value?.original === area.id) {
            draft.value = undefined;
        }
    } catch (err) {
        // The daemon refuses an area somebody still holds and names them; that sentence is the whole answer.
        pageError.value = noticeFrom(err, t(`sandbox.sandboxAreas.couldNotDelete`));
    } finally {
        removing.value = undefined;
    }
};

// The paths while a glance can still read them, a count past that: the row says which area this is, not the manifest.
const NAMED_FOLDERS = 3;
const folderLine = (area: Area): string =>
    area.folders.length > NAMED_FOLDERS
        ? t(`sandbox.sandboxAreas.folderCount`, { count: area.folders.length }, area.folders.length)
        : area.folders.join(`, `);

// The assistants this area hands over: those whose starting folder it covers. Derived, never configured — the same
// answer the daemon gives a member asking which cards they may wear (roles/role-reach.ts).
const { namesOf } = useRoleReach();
const assistantsIn = (area: Area): string[] => namesOf([area.id]);
</script>

<template>
    <div data-setting="access-areas">
        <Notice v-if="pageNotice" :of="pageNotice" class="mb-4" />

        <!-- The empty state must not show before we know whether areas exist; the list's shape stands in while loading,
             drawn as the list (or its empty state) last looked in this sandbox. -->
        <Await :of="loaded" imprint="sandbox.areas" :label="t(`sandbox.sandboxAreas.readingAreas`)">
            <template #fallback>
                <RowGroup :label="t(`sandbox.sandboxAreas.areas`)">
                    <template #info><AreasExplainer /></template>
                    <div role="status" aria-busy="true">
                        <span class="sr-only">{{ t(`sandbox.sandboxAreas.readingAreas`) }}</span>
                        <SkeletonRows :rows="2" description control />
                    </div>
                </RowGroup>
            </template>
            <template #failed="{ error }"><Notice :of="unread(error)" /></template>

            <!-- No area is a finished answer, not a half-set-up sandbox: it means everyone sees everything. -->
            <div v-if="areas.length === 0 && !adding" :class="ui.emptyState('flex flex-col items-center gap-3 py-8')">
                <Icon name="folder-open" class="text-xl text-subtle" />
                <div class="flex flex-col gap-1">
                    <span class="text-sm font-medium text-content">{{ t(`sandbox.sandboxAreas.everyoneSeesWhole`) }}</span>
                    <span class="max-w-md text-xs text-muted">{{ t(`sandbox.sandboxAreas.whatAnAreaIs`) }}</span>
                </div>
                <Button tier="accent" v-if="runsPeople" :label="t(`sandbox.sandboxAreas.newArea`)" size="small" @click="startAdd">
                    <template #icon><Icon name="plus" /></template>
                </Button>
                <span v-else class="text-xs text-subtle">{{ t(`sandbox.sandboxAreas.whoDecidesFolders`) }}</span>
            </div>

            <RowGroup v-else :label="t(`sandbox.sandboxAreas.areas`)">
                <!-- What the name on this page means, drawn: the empty state says it in words, this list's header shows it. -->
                <template #info><AreasExplainer /></template>
                <template #actions>
                    <Button v-if="runsPeople && !adding" :label="t(`sandbox.sandboxAreas.newArea`)" size="small" tier="boring" @click="startAdd">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                </template>

                <!-- The row is the disclosure: no Edit button, and no second copy of the area under the one it edits. -->
                <DisclosureRow
                    v-for="area in areas"
                    :key="area.id"
                    hit="pair"
                    body="drawer"
                    icon="folder"
                    :toggle-label="t(`sandbox.sandboxAreas.toggleArea`, { name: area.label ?? area.id })"
                    :disabled="!editable(area)"
                    :open="isOpen(area)"
                    @update:open="toggleOpen(area)"
                >
                    <!-- The row's name renames itself, in the same box and type; the row never opens on that press. -->
                    <template #title>
                        <div class="flex min-w-0 flex-col">
                            <InlineRename
                                :value="area.label ?? area.id"
                                :write="renameOf(area)"
                                :editable="editable(area)"
                                :label="t(`sandbox.sandboxAreas.areaName`)"
                                :action="t(`sandbox.sandboxAreas.renameArea`)"
                                :failure="t(`sandbox.sandboxAreas.couldntRename`)"
                                class="font-medium"
                            />
                            <!-- Not while open: it would sit above the field being typed into, showing the saved line. -->
                            <span v-if="area.brief !== undefined && !isOpen(area)" class="truncate px-1 text-2xs text-muted">{{ area.brief }}</span>
                        </div>
                    </template>

                    <!-- What the name means: the folders it stands for, and who holding it hands over. -->
                    <template #meta>
                        <!-- Never while open, where the picker below holds the draft of it. -->
                        <StatusBadge v-if="!isOpen(area)" variant="neutral" size="xs" class="min-w-0 max-w-full">
                            <span class="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{{ folderLine(area) }}</span>
                        </StatusBadge>
                        <!-- Derived from the folders and editable nowhere, so it stands while the row is open. No badge
                             at all means holding this area grants no assistant: fine for a viewer or a writer, and the
                             whole of what a guest would get. -->

                        <StatusBadge v-for="name in assistantsIn(area)" :key="name" variant="info" size="xs" class="min-w-0 max-w-full">
                            <span class="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{{ name }}</span>
                        </StatusBadge>
                    </template>

                    <template v-if="editable(area)" #control>
                        <!-- Only while the write is in flight: a lingering tick is one more thing to read on every row. -->
                        <Icon v-if="isOpen(area) && save.isPending.value" name="spinner" spin class="text-2xs text-subtle" />
                        <button
                            type="button"
                            :class="ui.iconButton({ tone: `danger` })"
                            :aria-label="t(`sandbox.sandboxAreas.deleteArea`)"
                            @click.stop="removing = area"
                        >
                            <Icon name="trash" class="text-xs" />
                        </button>
                    </template>

                    <template #below>
                        <div v-if="draft !== undefined" class="flex max-w-2xl flex-col gap-4">
                            <div class="ui-field">
                                <span class="ui-field-label">{{ t(`shared.folders`) }}</span>
                                <FolderPicker
                                    v-model="draft.folders"
                                    multiple
                                    :excludes="isSandboxPath"
                                    :label="t(`shared.folders`)"
                                    :placeholder="t(`sandbox.sandboxAreas.pickFolders`)"
                                />
                                <span v-if="draft.folders.length === 0" class="ui-field-error">{{ t(`sandbox.sandboxAreas.needsFolder`) }}</span>
                            </div>

                            <!-- The line whoever grants this area reads on the Access tab, written where the area is. -->
                            <div class="ui-field">
                                <label class="ui-field-label" :for="`area-brief-${area.id}`">{{ t(`sandbox.sandboxAreas.whatItIs`) }}</label>
                                <input
                                    :id="`area-brief-${area.id}`"
                                    v-model="draft.brief"
                                    :class="ui.input()"
                                    maxlength="200"
                                    :placeholder="t(`sandbox.sandboxAreas.briefPlaceholder`)"
                                />
                            </div>

                            <Notice v-if="draftError" :of="draftError" />
                        </div>
                    </template>
                </DisclosureRow>

                <!-- Creation asks for both halves at once, since neither is optional. -->
                <RowNote v-if="adding" variant="block">
                    <div class="flex flex-col gap-2">
                        <div class="flex flex-wrap items-center gap-2">
                            <input
                                v-model="newName"
                                :class="ui.input('min-w-0 max-w-xs flex-1 font-medium')"
                                :placeholder="t(`sandbox.sandboxAreas.nameIt`)"
                                :aria-label="t(`sandbox.sandboxAreas.areaName`)"
                                autofocus
                                @keyup.enter="submit"
                            />
                            <Button tier="accent" :label="t(`ui.action.create`)" size="small" :loading="submitting" :disabled="!newValid" @click="submit" />
                            <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="cancelAdd">
                                {{ t(`ui.action.cancel`) }}
                            </button>
                        </div>
                        <FolderPicker
                            v-model="newFolders"
                            multiple
                            :excludes="isSandboxPath"
                            :label="t(`shared.folders`)"
                            :placeholder="t(`sandbox.sandboxAreas.pickFolders`)"
                        />
                        <span v-if="newHint !== undefined" class="text-xs text-warning">{{ newHint }}</span>
                        <span v-else class="text-xs text-subtle">{{ t(`sandbox.sandboxAreas.seesTheseFolders`) }}</span>
                        <Notice v-if="saveError" :of="saveError" />
                    </div>
                </RowNote>

                <RowNote v-if="!runsPeople">{{ t(`sandbox.sandboxAreas.whoDecidesFolders`) }}</RowNote>
                <RowNote v-else-if="someFenced">{{ t(`sandbox.sandboxAreas.fencedAreasHeld`) }}</RowNote>
            </RowGroup>
        </Await>

        <!-- Deleting an area takes the grant away, never the folders, and the daemon refuses while somebody holds it. -->
        <ConfirmDialog
            :open="removing !== undefined"
            :header="t(`sandbox.sandboxAreas.deleteHeader`, { label: removing?.label ?? removing?.id })"
            :description="t(`sandbox.sandboxAreas.deleteBody`)"
            :confirm-label="t(`sandbox.sandboxAreas.deleteArea`)"
            confirm-icon="trash"
            :loading="remove.isPending.value"
            @cancel="removing = undefined"
            @confirm="confirmRemove"
        />
    </div>
</template>
