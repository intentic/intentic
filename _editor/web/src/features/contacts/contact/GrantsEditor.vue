<script setup lang="ts">
import { isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { LINK_TURNS_PER_HOUR_DEFAULT } from "@intentic/sandbox-contract/schemas/links";
import { S2S_GRANT_KINDS, type S2sChatsGrant, type S2sGrantKind, type S2sGrants, type S2sGrantsUpdate, type S2sTaskGrant } from "@intentic/sandbox-contract/schemas/s2s";
import { Picker, type PickerOption, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import { followsServed } from "../../../models/contacts/chats/follows";
import { chatsGrantLabel, grantLabel } from "../../../models/contacts/grantWords";
import GrantFace from "../../../parts/contacts/GrantFace.vue";
import FolderPicker from "../../../parts/sandbox/FolderPicker.vue";
import ServicePicker from "../../sandbox/access/profiles/ServicePicker.vue";

// WHAT A CONTACT MAY DO HERE, one switch per grant, each its face (GrantFace: glyph, label, what it costs, the line saying
// what it lets the contact do, all on the page) and its control. Messages say under them which chats here they may reach. A task grant opens its own terms under it: whether each task waits for
// a person here, how many turns an hour, the role they wear, and whom they act as (the owner, or a service where the
// sandbox has one), and, for one of the reader's own sandboxes, whether what it asks counts as their own words. Every change goes out at once as the one field it
// changed (`change`); the caller writes it, or keeps it as a draft for an Accept. Operating is for a contact that is a
// sandbox as itself, never a person's route, as the daemon holds it. Files open a folder picker and a switch for changing
// them: the grant is the folders named, so turning it on gives nothing until the first one is picked.

const props = defineProps<{
    grants: S2sGrants;
    /** A person-scoped contact, which may never operate this sandbox. */
    personal?: boolean;
    /** Paired by a person signed in to both: the only one offered to direct this sandbox. */
    paired?: boolean;
    disabled?: boolean;
}>();
const emit = defineEmits<{ change: [change: S2sGrantsUpdate] }>();

const t = useT();
const { roles } = useRoles();

const TURNS = { min: 1, max: 120 } as const;
const NO_ROLE = ``;
const roleOptions = computed<readonly PickerOption<string>[]>(() => [
    { value: NO_ROLE, label: t(`sandbox.contacts.grants.noRole`) },
    ...roles.value.map((role) => ({ value: role.id, label: role.label ?? role.id })),
]);

// Files turned on with no folder named yet: open here, nothing given until a pick.
const choosingFiles = ref(false);

const given = (kind: S2sGrantKind): boolean => {
    switch (kind) {
        case `task`:
        case `files`:
            return props.grants[kind] !== undefined;
        default:
            return props.grants[kind];
    }
};
const on = (kind: S2sGrantKind): boolean => given(kind) || (kind === `files` && choosingFiles.value);
const held = (kind: S2sGrantKind): boolean => props.disabled === true || (kind === `operate` && props.personal === true);

// Each switch sends its own field; turning tasks on starts them asking a person first, at the hourly default.
const flip = (kind: S2sGrantKind, value: boolean): void => {
    if (kind === `task`) {
        emit(`change`, { task: value ? { approve: true, turnsPerHour: LINK_TURNS_PER_HOUR_DEFAULT } : null });
        return;
    }
    if (kind === `files`) {
        flipFiles(value);
        return;
    }
    const change: S2sGrantsUpdate = {};
    change[kind] = value;
    emit(`change`, change);
};

// A person's contact reaches that person's own chats, whichever they are: only whether it does is a choice there.
const chatOptions = computed((): readonly PickerOption<S2sChatsGrant>[] =>
    (props.personal === true ? ([`replies`, `off`] as const) : ([`replies`, `named`, `off`] as const)).map((value) => ({
        value,
        ...chatsGrantLabel(value, props.personal === true),
    })),
);
const chats = computed((): S2sChatsGrant => {
    const held = props.grants.chats ?? `replies`;
    return props.personal === true && held === `named` ? `replies` : held;
});

const task = computed(() => props.grants.task);
const changeTask = (patch: Partial<S2sTaskGrant>): void => {
    const current = task.value;
    if (current === undefined) {
        return;
    }
    const next: S2sTaskGrant = { ...current, ...patch };
    if (patch.actsAs === NO_ROLE) {
        delete next.actsAs;
    }
    // The owner again (the service picker's empty choice): the task grant goes whole, so a service no longer named is off.
    if (`runAs` in patch && patch.runAs === undefined) {
        delete next.runAs;
    }
    emit(`change`, { task: next });
};

// The folders shared, as picked here, each pick sent at once: a pick held back to batch with the next would be lost
// to an Accept pressed in between. Emptied, the grant goes and the picker stays open for the next pick. "May change
// them" set before the first pick rides along with it.
const files = computed(() => props.grants.files);
const folders = ref<string[]>([...(files.value?.folders ?? [])]);
const draftWrite = ref(false);
const filesWrite = computed(() => files.value?.write ?? draftWrite.value);

watch(files, (now) => {
    if (now !== undefined) {
        choosingFiles.value = false;
    }
    folders.value = [...(now?.folders ?? [])];
});

const sameFolders = (left: readonly string[], right: readonly string[]): boolean =>
    left.length === right.length && left.every((folder) => right.includes(folder));
const pickFolders = (picked: string[]): void => {
    folders.value = picked;
    const current = files.value;
    if (picked.length === 0) {
        if (current !== undefined) {
            draftWrite.value = current.write;
            choosingFiles.value = true;
            emit(`change`, { files: null });
        }
        return;
    }
    if (current === undefined || !sameFolders(picked, current.folders)) {
        emit(`change`, { files: { folders: [...picked], write: filesWrite.value } });
    }
};

const flipFiles = (value: boolean): void => {
    choosingFiles.value = value && files.value === undefined;
    if (!value && files.value !== undefined) {
        emit(`change`, { files: null });
    }
    if (!value) {
        folders.value = [];
        draftWrite.value = false;
    }
};
const writeFiles = (write: boolean): void => {
    const current = files.value;
    if (current === undefined) {
        draftWrite.value = write;
        return;
    }
    emit(`change`, { files: { folders: current.folders, write } });
};

// The number goes once it is left or Enter is pressed, never mid-typing, and only within its bounds.
const writeTurns = (event: Event): void => {
    const typed = event.target instanceof HTMLInputElement ? event.target.valueAsNumber : Number.NaN;
    if (Number.isInteger(typed) && typed >= TURNS.min && typed <= TURNS.max && typed !== task.value?.turnsPerHour) {
        changeTask({ turnsPerHour: typed });
    }
};
</script>

<template>
    <div class="flex flex-col divide-y divide-line-subtle" data-grants>
        <div v-for="kind in S2S_GRANT_KINDS" :key="kind" class="flex flex-col gap-2 py-2 first:pt-0 last:pb-0">
            <div class="flex items-center gap-3">
                <GrantFace :kind="kind" :on="given(kind)" :held="held(kind)" class="flex-1" />
                <!-- A thumb's room round the switch alone, never the whole row: a stray tap must not give a contact more. -->
                <label class="touch-target flex shrink-0">
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="on(kind)"
                        :disabled="held(kind)"
                        :aria-label="grantLabel(kind).label"
                        :data-grant="kind"
                        @update:model-value="flip(kind, $event)"
                    />
                </label>
            </div>
            <!-- Which chats its messages reach, under the messages grant while it is on. -->
            <div v-if="kind === `message` && grants.message && followsServed()" class="flex items-center gap-1 pl-9.5 text-xs text-muted" data-grant-chats>
                <span class="shrink-0">{{ t(`sandbox.contacts.grants.chats`) }}</span>
                <Picker
                    :model-value="chats"
                    :options="chatOptions"
                    :disabled="disabled"
                    variant="ghost"
                    :aria-label="t(`sandbox.contacts.grants.chats`)"
                    class="min-w-0"
                    @update:model-value="$event !== undefined && emit(`change`, { chats: $event })"
                />
            </div>
            <!-- Why operating is held, said where it is held rather than behind a hover. -->
            <p v-if="kind === `operate` && personal" class="pl-9.5 text-xs text-muted" data-grant-held>{{ t(`sandbox.contacts.grants.operateSandboxOnly`) }}</p>
            <!-- The folders shared and whether they may be changed, under the files grant while it is on. -->
            <div v-if="kind === `files` && on(`files`)" class="flex flex-col gap-2 pl-9.5" data-grant-files>
                <FolderPicker
                    :model-value="folders"
                    multiple
                    :excludes="isSandboxPath"
                    :disabled="disabled"
                    :label="t(`shared.folders`)"
                    :placeholder="t(`sandbox.contacts.grants.filesNone`)"
                    @update:model-value="pickFolders"
                />
                <label class="touch-target flex items-center gap-2 text-xs text-content">
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="filesWrite"
                        :disabled="disabled"
                        data-grant-files-write
                        @update:model-value="writeFiles"
                    />
                    {{ t(`sandbox.contacts.grants.filesWrite`) }}
                </label>
                <p v-if="personal" class="text-xs text-muted">{{ t(`sandbox.contacts.grants.filesPersonal`) }}</p>
            </div>
            <!-- The task grant's own terms, under it while it is on, indented to its words. -->
            <div v-if="kind === `task` && task" class="flex flex-wrap items-center gap-x-4 gap-y-2 pl-9.5">
                <label class="touch-target flex items-center gap-2 text-xs text-content">
                    <ToggleSwitch class="ui-switch-sm" :model-value="task.approve" :disabled="disabled" @update:model-value="changeTask({ approve: $event })" />
                    {{ t(`sandbox.contacts.grants.approve`) }}
                </label>
                <label v-if="paired || task.control === true" class="touch-target flex items-center gap-2 text-xs text-content">
                    <ToggleSwitch
                        class="ui-switch-sm"
                        :model-value="task.control === true"
                        :disabled="disabled"
                        data-grant-control
                        @update:model-value="changeTask({ control: $event })"
                    />
                    {{ t(`sandbox.contacts.grants.control`) }}
                </label>
                <label class="flex items-center gap-2 text-xs text-content">
                    <input
                        :value="task.turnsPerHour"
                        type="number"
                        :min="TURNS.min"
                        :max="TURNS.max"
                        :disabled="disabled"
                        :class="ui.input({ size: `sm` }, `w-16`)"
                        @change="writeTurns"
                        @keydown.enter.prevent="writeTurns"
                    />
                    {{ t(`sandbox.contacts.grants.turnsPerHour`) }}
                </label>
                <Picker
                    :model-value="task.actsAs ?? NO_ROLE"
                    :options="roleOptions"
                    :disabled="disabled"
                    variant="input"
                    :aria-label="t(`sandbox.contacts.grants.actsAs`)"
                    :header="t(`sandbox.contacts.grants.actsAs`)"
                    class="ui-field-sm w-44"
                    @update:model-value="changeTask({ actsAs: $event })"
                />
                <ServicePicker :model-value="task.runAs" :disabled="disabled" class="ui-field-sm w-44" @update:model-value="changeTask({ runAs: $event })" />
            </div>
        </div>
    </div>
</template>
