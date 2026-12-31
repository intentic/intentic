<script setup lang="ts">
import { type BuiltInRoleId, isBuiltInRole, matchableRoles, type Role, RoleConflictSchema, type RolesList } from "@intentic/sandbox-contract/schemas/roles";
import {
    Await,
    Button,
    ToggleSwitch,
    ui,
    ConfirmDialog,
    InlineRename,
    Notice,
    type NoticeModel,
    RoleFace,
    Row,
    RowGroup,
    RowNote,
    Section,
    useKeptForm,
} from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import RoleSelector from "./RoleSelector.vue";
import RoleForm, { type RoleDraft } from "./RoleForm.vue";
import RolesExplainer from "./RolesExplainer.vue";
import RolesOutline from "./RolesOutline.vue";
import { keepsName } from "./speaks/roleName";
import BuiltInRolePanel from "./BuiltInRolePanel.vue";
import { bringPanelUp } from "../../../lib/geometry/panelUp";
import { builtInRoleView, builtInRoleViews } from "../../../models/sandbox/roles/builtInRoles";
import { useBrowserAccounts } from "../../extensions/useBrowserAccounts";
import { omittedNotesOf, roleSlug } from "../../../models/sandbox/roles/roleRules";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import { autosave, autosaveOf, type ClashNote, flushAutosave, forgetAutosave } from "../../../workbench/autosave/autosave";
import { autosaveNotice } from "../../../workbench/autosave/autosaveNotice";
import { rebasedDraft, sameDraft } from "../../../workbench/autosave/rebase";
import { type Held, writeOnRevision } from "../../../workbench/autosave/revisionWrite";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";
import { useT } from "@intentic/ui/i18n";
import { turn, usePlateGlide } from "@intentic/ui/motion";
import HintLanes from "../../../components/hint/HintLanes.vue";

// The roles this sandbox wears when it acts outside: which accounts it speaks through, where it opens, what it is told.
// What a conversation wearing one may reach is access, changed on its Access tab. Not per-site: one role spans every platform under that name. Lives here, not on /capabilities, since it's a
// property of the box; under "Reach", not "Configuration", since it's who acts, not what pays.

const t = useT();

const props = defineProps<{
    // A role to land on open, named by the link that brought the reader here.
    open?: string;
}>();

const { roles, connected, isConnected, loaded, save, remove } = useRoles();
// The list query reports a bare message; this page names what the user came here to read.
const unread = (detail: string): NoticeModel => ({ tone: `danger`, title: t(`sandbox.sandboxRoles.couldntReadRoles`), detail });
const listNotice = computed(() => (loaded.value.state === `ready` && loaded.value.refreshError !== undefined ? unread(loaded.value.refreshError) : undefined));
// Logged-in browser profiles, each carrying its site's brand; one capability per account, so a twice-connected site
// appears twice.
const { accounts } = useBrowserAccounts();

// Whether a role can act at all right now: one signed-in account among several is enough, so this only marks a role
// that can reach nothing.
const ready = (role: Role): boolean => role.capabilities.some((id) => isConnected(id));

// The two roles every sandbox has, first in the grid as tiles like any other, but locked: no remove, and opening one
// shows what it reaches and when it is worn instead of an editor (schemas/roles.ts says why they are not cards).
const builtIns = builtInRoleViews();
const builtInCard = (id: BuiltInRoleId): Role => ({ id, label: builtInRoleView(id).label, capabilities: [] });
const openBuiltIn = ref<BuiltInRoleId | undefined>(undefined);
const openBuiltInView = computed(() => (openBuiltIn.value === undefined ? undefined : builtInRoleView(openBuiltIn.value)));

// One selected role, edited below the grid. Changes save as they are made; selecting a tile is never an edit.
const draft = ref<RoleDraft | undefined>(undefined);
const saveError = ref<NoticeModel | undefined>(undefined);
// Simple is what most roles are given; Advanced adds the rest of the open card's tabs. With no card open it adds nothing.
const detail = usePageDetail(`roles`, () => t(`shared.roles`), [], { shown: () => draft.value !== undefined });
const { level } = detail;
const removeError = ref<NoticeModel | undefined>(undefined);
const detailsId = useId();
const selected = computed(() => roles.value.find((role) => role.id === draft.value?.original));

const draftOf = (role: Role): RoleDraft => ({
    original: role.id,
    label: role.label ?? role.id,
    capabilities: [...role.capabilities],
    // One folder or none, carried as a list, matching what the picker models either way.
    startIn: role.workspace?.startIn === undefined ? [] : [role.workspace.startIn],
    systemPromptMode: role.systemPromptMode,
    brief: role.brief ?? ``,
    // Absent context means every repository; a list, even empty, is the role deciding.
    carries: role.context === undefined ? undefined : [...role.context.repos],
    models: [...(role.models ?? [])],
    omitNotes: omittedNotesOf(role),
    harnessProfile: role.harnessProfile,
    wakeWord: role.wakeWord ?? ``,
    voices: { ...role.voices },
});

// Marks a draft change as not-an-edit (opening a role, following the stored role, or writing back a committed rename),
// so the autosave watcher doesn't fire a write nobody asked for.
let settling = false;
const quietly = (mutate: () => void): void => {
    settling = true;
    mutate();
    void nextTick(() => {
        settling = false;
    });
};

const { words: newName, open: naming, clear: endAdd } = useKeptForm(`roles.new`, () => ``);

// A role as the list holds it, at the revision it is stored at.
type ListedRole = RolesList[`roles`][number];

// The stored role the open draft stands on and its revision: taken with it, moved whenever the list brings the role back
// changed, and by each write that lands. A field the draft still holds as this had it is one the reader has not touched
// (workbench/autosave/rebase.ts); a write names the revision, so one made from a copy since replaced is moved onto the
// role as stored instead of taking it back (revisionWrite.ts). One holder per opening, which the writes it queued keep:
// a write still on its way when another role opens lands on its own.
let held: Held<RoleDraft> | undefined;
const openOn = (role: ListedRole): void => {
    held = { standing: { base: draftOf(role), revision: role.revision } };
    quietly(() => {
        draft.value = draftOf(role);
    });
};

const isOpen = (role: Role): boolean => draft.value?.original === role.id;
const toggleOpen = (role: ListedRole): void => {
    saveError.value = undefined;
    naming.value = false;
    openBuiltIn.value = undefined;
    if (isOpen(role)) {
        draft.value = undefined;
        return;
    }
    openOn(role);
};

// Every write sends the role whole, from the draft, so a draft left as it was taken would write back, at the reader's
// next change, whatever a second window, an agent or a hand edit changed meanwhile. When the stored role moves, the
// fields the reader has not touched move with it, in place and quietly: following the store is no edit, and a write
// already waiting reads the draft as it is when it goes. Fields they changed keep their value.
watch(selected, (role) => {
    const open = draft.value;
    if (role === undefined || open === undefined || held === undefined || held.standing.base.original !== role.id) {
        return;
    }
    const { base } = held.standing;
    const stored = draftOf(role);
    held.standing = { base: stored, revision: role.revision };
    if (sameDraft(stored, base)) {
        return;
    }
    const moved = rebasedDraft(stored, base, open);
    quietly(() => {
        Object.assign(open, moved);
    });
});

// Opening a built-in closes any card, whose queued edit still goes under its own key (the draft watcher below).
// A tile pressed, not one an address opened: what it opened is brought up from under the fold.
const detailsEl = useTemplateRef<HTMLElement>(`detailsEl`);
const bringUp = (): void => {
    if (openBuiltIn.value !== undefined || draft.value !== undefined) {
        void nextTick(() => bringPanelUp(detailsEl.value));
    }
};
// The rest of the page turns into what the picked one holds, under tiles that stay (motion/turn.ts).
const tilesEl = useTemplateRef<HTMLElement>(`tilesEl`);
usePlateGlide(tilesEl);
const pick = (toggle: () => void): void =>
    void turn(() => {
        toggle();
        bringUp();
    });
const toggleBuiltIn = (id: BuiltInRoleId): void => {
    saveError.value = undefined;
    naming.value = false;
    draft.value = undefined;
    openBuiltIn.value = openBuiltIn.value === id ? undefined : id;
};

// Opening, closing or renaming one rewrites the address. Replaced, not pushed: picking a tile is not a visit. This watch
// is registered before the arrival one so a role the first render selects is written back too.
const route = useRoute();
const router = useRouter();
watch(
    () => draft.value?.original ?? openBuiltIn.value,
    (id) => {
        if (id !== props.open) {
            void router.replace({ query: { ...route.query, open: id } });
        }
    },
);

// The open role lives in the address (`?open=<id>`, SandboxHub's `open`), so a reload or a shared link lands on it.
// A named role opens once the list holds it, once per naming: a refetch must not reopen one the reader just closed.
// A bare visit opens the first role once the list lands, so the page arrives with its editor in view; one the reader
// closes stays closed, so this arrival is settled once whether it named one, picked the first, or found none.
let landedOn: string | undefined;
let arrived = false;
watch(
    [() => props.open, roles, () => loaded.value.state === `ready`],
    ([asked, , listed], previous) => {
        if (asked !== previous?.[0]) {
            landedOn = undefined;
        }
        if (asked !== undefined) {
            arrived = true;
            if (isBuiltInRole(asked)) {
                if (landedOn !== asked) {
                    landedOn = asked;
                    if (openBuiltIn.value !== asked) {
                        toggleBuiltIn(asked);
                    }
                }
                return;
            }
            const role = roles.value.find((candidate) => candidate.id === asked);
            if (role === undefined || landedOn === asked) {
                return;
            }
            landedOn = asked;
            if (!isOpen(role)) {
                toggleOpen(role);
            }
            return;
        }
        if (arrived || !listed) {
            return;
        }
        arrived = true;
        const first = roles.value[0];
        if (first !== undefined && draft.value === undefined && openBuiltIn.value === undefined && !naming.value) {
            toggleOpen(first);
        }
    },
    { immediate: true },
);

// A name, and nothing else: the role is written with the schema's own defaults (stored as absent, so the file says
// nothing about questions nobody was asked), then opens for the rest. The name lives in its own ref rather than a
// half-built draft, since a draft with no `original` would need every field to be optional-until-saved.
const startAdd = (): void => {
    saveError.value = undefined;
    draft.value = undefined;
    openBuiltIn.value = undefined;
    naming.value = true;
};
const cancelAdd = (): void => {
    endAdd();
    saveError.value = undefined;
};

const newId = computed(() => roleSlug(newName.value));
// A new role can't land on a name already taken; saving would silently edit the other one. A built-in's id is
// always taken: the daemon refuses a card wearing one.
const reserved = computed(() => isBuiltInRole(newId.value));
const taken = computed(() => reserved.value || roles.value.some((role) => role.id === newId.value));
const newValid = computed(() => newId.value !== `` && !taken.value);
const nameHint = computed(() => {
    if (newName.value === `` || newValid.value) {
        return undefined;
    }
    if (reserved.value) {
        return t(`sandbox.builtInRoles.reserved`, { name: newName.value });
    }
    return taken.value ? t(`sandbox.sandboxRoles.roleNameTaken`, { name: newId.value }) : t(`sandbox.sandboxRoles.useLettersOrDigits`);
});

// Stores only what was decided: no `workspace` for a role that opens at the root. Same rule the label follows, shared
// with roleRules.ts since the quick panel writes roles too.
const cardFrom = (state: RoleDraft): Role => {
    const id = state.original;
    return {
        id,
        // Only worth storing when it says something the id does not.
        ...(state.label.trim() !== `` && state.label.trim() !== id ? { label: state.label.trim() } : {}),
        capabilities: [...state.capabilities],
        ...(state.startIn[0] !== undefined ? { workspace: { startIn: state.startIn[0] } } : {}),
        // Same rule: a role following the sandbox stores nothing, not a restated default.
        ...(state.systemPromptMode !== undefined ? { systemPromptMode: state.systemPromptMode } : {}),
        ...runsOn(state),
        ...(state.wakeWord === `` ? {} : { wakeWord: state.wakeWord }),
        ...(Object.keys(state.voices).length > 0 ? { voices: { ...state.voices } } : {}),
    };
};

// The fifth question's half of the role, same rule: an unset brief, full-carry, empty ladder, a role that drops no
// preamble note, or one that runs as its model does (Auto) each store nothing.
const runsOn = (state: RoleDraft): Pick<Role, "brief" | "context" | "models" | "briefing" | "harnessProfile"> => {
    const card: Pick<Role, "brief" | "context" | "models" | "briefing" | "harnessProfile"> = {
        ...(state.brief.trim() !== `` ? { brief: state.brief.trim() } : {}),
        ...(state.carries !== undefined ? { context: { repos: [...state.carries] } } : {}),
        ...(state.models.length > 0 ? { models: [...state.models] } : {}),
        ...(state.omitNotes.length > 0 ? { briefing: { omit: [...state.omitNotes] } } : {}),
    };
    if (state.harnessProfile !== undefined) {
        card.harnessProfile = state.harnessProfile;
    }
    return card;
};

// Writes the role with just its name and an empty account list; every other field is a default the schema already
// means. Then opens the new role, since "made a role" and "now set it up" are one errand.
const submitting = ref(false);
const submit = async (): Promise<void> => {
    // `taken` only sees roles already fetched, so without this the id being written right now still reads as free.
    if (!newValid.value || submitting.value) {
        return;
    }
    const id = newId.value;
    const label = newName.value.trim();
    saveError.value = undefined;
    submitting.value = true;
    try {
        const { revision } = await save.mutateAsync({ id, capabilities: [], ...(label !== id ? { label } : {}) });
        endAdd();
        // Quietly, like any other open, so the autosave watcher doesn't treat the role it just showed as an edit.
        openOn({ id, capabilities: [], ...(label !== id ? { label } : {}), revision });
    } catch (err) {
        saveError.value = noticeFrom(err, t(`sandbox.sandboxRoles.couldntSaveRole`));
    } finally {
        submitting.value = false;
    }
};

// Debounced, since several flips or a folder pick are one intent, not one write each; long enough to coalesce a
// decision, short enough that the spinner has cleared by the time attention moves on. The wait is the app's, under the
// role's own key (workbench/autosave/autosave.ts), not this page's: opening another role or leaving the page sends what
// waits rather than taking it back, which used to lose a switch flipped a moment before leaving while it still looked
// flipped. The card is read off the draft when it goes, so a rename committed meanwhile goes with it.
const ROLE_WRITE_DELAY_MS = 400;
const roleKey = (id: string): string => `roles/${id}`;

// Writes the role from `edited` as it stands when it goes, naming the revision of the role it stands on. Refused as made
// from a copy since replaced, it is moved onto the role as stored and written once more; the draft on screen, which may
// have moved on meanwhile, follows it the same way. What it changed that was also changed elsewhere goes to `clashed`.
const writeRole = async (on: Held<RoleDraft>, edited: RoleDraft, clashed: ClashNote): Promise<void> => {
    // As the role will be stored, and taken now: the draft goes on changing while this write is on its way.
    const sent = draftOf(cardFrom(edited));
    const landed = await writeOnRevision(sent, on.standing, {
        conflict: RoleConflictSchema,
        draftOf,
        send: async (card, revision) => {
            const answer = await save.mutateAsync(revision === undefined ? cardFrom(card) : { ...cardFrom(card), revision });
            return { base: draftOf(cardFrom(card)), revision: answer.revision };
        },
    });
    on.standing = landed.standing;
    const open = draft.value;
    if (landed.moved !== undefined && open !== undefined && held === on) {
        const { stored, from } = landed.moved;
        quietly(() => {
            Object.assign(open, rebasedDraft(stored, from, open));
        });
    }
    clashed(landed.clashed);
};
watch(
    draft,
    (state, previous) => {
        // Another role opened, or none: the last one's waiting edit goes now, so opening it again reads it back.
        if (previous !== undefined && state !== previous) {
            void flushAutosave(roleKey(previous.original));
        }
        const on = held;
        if (settling || state === undefined || on === undefined) {
            return;
        }
        autosave(roleKey(state.original), state, (edited, clashed) => writeRole(on, edited, clashed), ROLE_WRITE_DELAY_MS);
    },
    { deep: true },
);
onBeforeUnmount(() => {
    if (draft.value !== undefined) {
        void flushAutosave(roleKey(draft.value.original));
    }
});
// What each part of the role is called on screen, for a change made elsewhere to one the reader changed too.
const ROLE_FIELDS = new Map([
    [`label`, () => t(`sandbox.sandboxRoles.roleName`)],
    [`capabilities`, () => t(`sandbox.roleForm.speaksThrough`)],
    [`startIn`, () => t(`sandbox.roleForm.startsIn`)],
    [`brief`, () => t(`sandbox.roleForm.what`)],
    [`carries`, () => t(`sandbox.roleForm.carries`)],
    [`models`, () => t(`shared.models`)],
    [`harnessProfile`, () => t(`sandbox.harnessProfile.runsAs`)],
    [`systemPromptMode`, () => t(`sandbox.roleKitFields.rolesSystemPrompt`)],
    [`omitNotes`, () => t(`sandbox.roleBriefingFields.sentEveryMessage`)],
    [`wakeWord`, () => t(`sandbox.roleByVoice.answersTo`)],
    [`voices`, () => t(`sandbox.agentVoice.voice`)],
]);
const roleField = (field: string): string => ROLE_FIELDS.get(field)?.() ?? field;

// A refused write is kept under its role, so it is said whenever that role is open, this page opened again included;
// the next edit to it is the retry. So is one that replaced a change made elsewhere to a field the reader changed too.
const autosaveError = computed((): NoticeModel | undefined =>
    draft.value === undefined ? undefined : autosaveNotice(autosaveOf(roleKey(draft.value.original)), t(`sandbox.sandboxRoles.couldntSaveRole`), roleField),
);

// Renaming includes the open draft so it keeps a switch flipped a moment ago, and goes the way its changes do. A role
// called by its own name is called by the new one, where that can be listened for.
const renameOf =
    (role: ListedRole) =>
    async (name: string): Promise<void> => {
        const open = draft.value?.original === role.id ? draft.value : undefined;
        const on = held;
        if (open === undefined || on === undefined) {
            await save.mutateAsync({ ...role, label: name });
            return;
        }
        const renamed = { label: name, wakeWord: open.wakeWord === open.label && keepsName(name, role.id, roles.value) ? name : open.wakeWord };
        await writeRole(on, { ...open, ...renamed }, () => undefined);
        quietly(() => {
            Object.assign(open, renamed);
        });
    };

// Whether a new chat is matched to a role from its first message (settings.roleRouting). Read in the same one
// call that chooses what the chat runs on (daemon's chat-router.ts); this switch decides only whether that call is
// asked the role half. Lives here, not with the model lists, since a decision about it needs the roles it would
// choose between.
const { settings, patch } = useSandboxSettings();
const roleRouting = computed(() => settings.value?.roleRouting ?? true);
// A role that is only called by name is none a chat could be matched to.
const matchable = computed(() => matchableRoles(roles.value).length > 0);
const setRoleRouting = (on: boolean): void => {
    patch({ roleRouting: on });
};

// Removal.
const removing = ref<Role | undefined>(undefined);
const confirmRemove = async (): Promise<void> => {
    if (removing.value === undefined) {
        return;
    }
    const id = removing.value.id;
    // An edit still waiting would write the role back after it is gone.
    forgetAutosave(roleKey(id));
    // A role an automation still wears is refused by the daemon, which names the automations: said here, not lost.
    try {
        await remove.mutateAsync(id);
    } catch (error) {
        removeError.value = noticeFrom(error, t(`sandbox.sandboxRoles.couldntRemoveRole`));
        return;
    }
    if (draft.value?.original === id) {
        draft.value = undefined;
    }
    removing.value = undefined;
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <DetailSwitch v-if="!detail.hosted && detail.offered.value" v-model="level" page class="self-end" :label="t(`shared.roles`)" />
        <RowGroup v-if="settings !== undefined && matchable" data-setting="roles-new-chats" :label="t(`sandbox.sandboxRoles.newChats`)">
            <Row icon="users" :title="t(`sandbox.sandboxRoles.matchNewChatsTo`)">
                <template #hint>
                    <HintLanes
                        :title="t(`sandbox.sandboxRoles.matchHint.title`)"
                        :lanes="[
                            {
                                name: t(`sandbox.agentProceed.on`),
                                steps: [
                                    { icon: `comments`, text: t(`sandbox.sandboxRoles.matchHint.first`) },
                                    { icon: `users`, text: t(`sandbox.sandboxRoles.matchHint.fits`) },
                                ],
                            },
                            {
                                name: t(`sandbox.agentProceed.off`),
                                steps: [
                                    { icon: `comments`, text: t(`sandbox.sandboxRoles.matchHint.none`) },
                                    { icon: `users`, text: t(`sandbox.builtInRoles.fullAccess`) },
                                ],
                            },
                        ]"
                    />
                </template>
                <template #control>
                    <ToggleSwitch
                        :model-value="roleRouting"
                        :aria-label="t(`sandbox.sandboxRoles.matchNewChatsTo`)"
                        @update:model-value="setRoleRouting"
                    />
                </template>
            </Row>
        </RowGroup>

        <Notice v-if="listNotice" :of="listNotice" />
        <!-- The real list must not show before we know whether roles exist; the list's shape stands in while loading, drawn
             as the list last looked in this sandbox. -->
        <Await :of="loaded" imprint="sandbox.roles" :label="t(`sandbox.sandboxRoles.readingSandboxsRoles`)">
            <template #fallback><RolesOutline /></template>
            <template #failed="{ error, retry }"><Notice :of="unread(error)" :retry /></template>

            <!-- Never empty: the two built-ins lead the grid, so a sandbox with no cards of its own still shows who its
                 chats and runs act as. Roles may exist without connected accounts. -->
            <Section :label="t(`sandbox.sandboxRoles.roles`)">
                <!-- What a role is, drawn: the tiles show which ones exist, nothing else says what one is. -->
                <template #info><RolesExplainer /></template>
                <template #actions>
                    <!-- Never disabled for having no accounts: a role with none still bounds where an agent works. With
                         no card of its own yet, adding one is the step this list is asking for. -->
                    <Button
                        v-if="!naming"
                        :label="t(`sandbox.sandboxRoles.addRole`)"
                        size="small"
                        :tier="roles.length === 0 ? `accent` : `boring`"
                        @click="startAdd"
                    >
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                </template>

                <div ref="tilesEl" role="group" data-turn-live :aria-label="t(`sandbox.sandboxRoles.roles`)" class="isolate flex flex-wrap gap-1 max-md:grid max-md:grid-cols-3">
                    <RoleSelector
                        v-for="builtIn in builtIns"
                        :key="builtIn.id"
                        :role="builtInCard(builtIn.id)"
                        :built-in="builtIn"
                        :selected="openBuiltIn === builtIn.id"
                        :controls="detailsId"
                        :signed-in="true"
                        :saving="false"
                        @select="pick(() => toggleBuiltIn(builtIn.id))"
                    />
                    <!-- Built-ins first, then the sandbox's own, with a hairline between the two kinds. -->
                    <span v-if="roles.length > 0" class="mx-1 my-3 border-l border-line max-md:hidden" aria-hidden="true" />
                    <RoleSelector
                        v-for="role in roles"
                        :key="role.id"
                        :role="role"
                        :selected="isOpen(role)"
                        :controls="detailsId"
                        :signed-in="ready(role)"
                        :saving="isOpen(role) && save.isPending.value"
                        @select="pick(() => toggleOpen(role))"
                        @remove="removing = role"
                    />
                </div>

                <!-- What having no card of its own means, said where the cards would be. -->
                <p v-if="roles.length === 0 && !naming" class="m-0 mt-3 text-xs text-muted">
                    <span class="font-medium text-content">{{ t(`sandbox.sandboxRoles.noRolesYet`) }}.</span>
                    {{ t(`sandbox.sandboxRoles.untilOneAutomationSchedule`) }}
                </p>

                <div :id="detailsId" ref="detailsEl" class="mt-4">
                    <BuiltInRolePanel v-if="openBuiltInView" :key="openBuiltInView.id" :role="openBuiltInView" />
                    <div v-else-if="selected && draft" :key="selected.id" class="flex flex-col gap-3">
                        <!-- The role's name, renamed in place beside its pencil: the app's one rename, as the sandbox's. -->
                        <h3 class="-ml-1 flex min-w-0 text-base font-semibold">
                            <InlineRename
                                :value="selected.label ?? selected.id"
                                :write="renameOf(selected)"
                                :label="t(`sandbox.sandboxRoles.roleName`)"
                                :action="t(`sandbox.sandboxRoles.renameRole`)"
                                :failure="t(`sandbox.roleSelector.couldntRename`)"
                            />
                        </h3>
                        <RoleForm
                            :show-repositories="route.query[`repositories`] === `true`"
                            :draft="draft"
                            :accounts="accounts"
                            :connected="connected"
                            :error="autosaveError"
                        />
                    </div>
                </div>

                <!-- Creation asks only for the role name; other fields have defaults. -->
                <RowNote v-if="naming" v-slot="{ mark }" variant="block" lead="face">
                    <div class="flex flex-col gap-2">
                        <div class="flex flex-wrap items-center gap-2">
                            <!-- `lead="face"` for the same reason the rows above carry it: the preview must be the face it commits to. -->
                            <RoleFace :role="{ id: newId || `role`, label: newName || undefined }" :size="mark" />
                            <!-- Capped width, since a name is a few words, not a paragraph, and floored at the few words it asks for, the
                                 buttons going under it first; Enter commits, like a single-field form. -->
                            <input
                                v-model="newName"
                                :class="ui.input('min-w-[min(100%,12rem)] max-w-xs flex-1 font-medium')"
                                :placeholder="t(`sandbox.sandboxRoles.nameWorkStudioReddit`)"
                                :aria-label="t(`sandbox.sandboxRoles.nameRole`)"
                                autofocus
                                @keyup.enter="submit"
                            />
                            <Button
                                tier="accent"
                                :label="t(`ui.action.create`)"
                                size="small"
                                :loading="save.isPending.value"
                                :disabled="!newValid"
                                @click="submit"
                            />
                            <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="cancelAdd">
                                {{ t(`ui.action.cancel`) }}
                            </button>
                        </div>
                        <span v-if="nameHint !== undefined" class="text-xs text-warning">{{ nameHint }}</span>
                        <span v-else class="text-xs text-subtle">
                            {{ t(`sandbox.sandboxRoles.startsFullToolboxWhole`) }}
                        </span>
                        <Notice v-if="saveError !== undefined" :of="saveError" />
                    </div>
                </RowNote>
            </Section>
        </Await>

        <!-- Removing a role, never an account, worth saying since only one of those is undoable by clicking again. -->
        <ConfirmDialog
            :open="removing !== undefined"
            :header="t(`sandbox.sandboxRoles.remove`, { id: removing?.label ?? removing?.id })"
            :description="t(`sandbox.sandboxRoles.accountsSpeaksThroughStay`)"
            :confirm-label="t(`sandbox.sandboxRoles.removeRole2`)"
            confirm-icon="trash"
            :loading="remove.isPending.value"
            @cancel="
                removing = undefined;
                removeError = undefined;
            "
            @confirm="confirmRemove"
        >
            <Notice v-if="removeError !== undefined" :of="removeError" />
        </ConfirmDialog>
    </div>
</template>
