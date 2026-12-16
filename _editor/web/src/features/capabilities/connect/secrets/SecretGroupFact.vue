<!-- Which group the Secrets page lists a secret under, and why: read as its answer, moved in a panel hanging off it. -->
<script setup lang="ts">
import { type NoticeModel, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { SECRET_GROUP_MAX, type SecretGroup } from "@intentic/sandbox-contract/schemas/secrets";
import { computed, ref } from "vue";
import type { SecretRow } from "../../../sandbox/secrets/secretRows";
import { useCredentialGates, useSecretGroup } from "../../../../models/capabilities/useSecrets";
import SecretChoice from "./SecretChoice.vue";
import SecretFact from "./SecretFact.vue";
import SecretPopover from "./SecretPopover.vue";
import { EDITABLE_VALUE, FIXED_VALUE, VALUE_NOTE, VALUE_TEXT } from "./secretLook";

// (2026-12-16) The sandbox files every secret by what it is for (policy/secrets/secret-groups.ts); this says where it went and
// on what evidence, and lets whoever runs secrets put it somewhere else: a group already on the page, a new name, or
// back where the sandbox would file it. Display only: nothing about where it may go or who releases it changes.

const t = useT();

const { row, group, label, options } = defineProps<{
    row: SecretRow;
    /** The group the page lists it under (the daemon's, or the page's own fallback where an older daemon sent none). */
    group: SecretGroup;
    /** The group's name as its section heads it. */
    label: string;
    /** Every group with a name of its own on the page, as its section names it. */
    options: readonly { readonly label: string; readonly name: string }[];
}>();

const { runsSecrets } = useCredentialGates();
const { setGroup } = useSecretGroup();

const picked = computed(() => group.by === `owner` || group.by === `agent`);

// On what evidence it sits here, in a reader's words.
const reason = computed<string>(() => {
    switch (group.by) {
        case `owner`:
            return t(`capabilities.secretGroup.byOwner`);
        case `agent`:
            return t(`capabilities.secretGroup.byAgent`);
        case `stack`:
            return t(`capabilities.secretGroup.byStack`);
        case `computers`:
            return t(`capabilities.secretGroup.byComputers`);
        case `accounts`:
            return t(`capabilities.secretGroup.byAccounts`);
        case `service`:
            return t(`capabilities.secretGroup.byService`);
        case `name`:
            return t(`capabilities.secretGroup.byName`);
        default:
            return t(`capabilities.secretGroup.byNothing`);
    }
});

// What the panel has picked: back to the sandbox's own filing, a new name being typed, or a group's name.
const AUTOMATIC = `\u0000automatic`;
const NEW = `\u0000new`;
const choice = ref<string>(AUTOMATIC);
const typed = ref(``);
const anchor = ref<HTMLElement>();
const open = ref(false);
const saving = ref(false);
const error = ref<NoticeModel | undefined>(undefined);

const begin = (): void => {
    // A pick and the section it merged into may differ in case: the option is checked by the section's spelling.
    const name = (group.name ?? ``).toLowerCase();
    choice.value = picked.value ? (options.find((option) => option.name.toLowerCase() === name)?.name ?? group.name ?? AUTOMATIC) : AUTOMATIC;
    typed.value = ``;
    error.value = undefined;
    open.value = true;
};

const target = computed<string | undefined>(() => {
    if (choice.value === AUTOMATIC) {
        return undefined;
    }
    return choice.value === NEW ? typed.value.trim() : choice.value;
});
const canSave = computed(() => choice.value !== NEW || (typed.value.trim() !== `` && typed.value.trim().length <= SECRET_GROUP_MAX));

const save = async (): Promise<void> => {
    const next = target.value;
    const now = picked.value ? group.name : undefined;
    if (next?.toLowerCase() === now?.toLowerCase()) {
        open.value = false;
        return;
    }
    saving.value = true;
    error.value = undefined;
    try {
        await setGroup.mutateAsync({ key: row.entry.key, group: next });
        open.value = false;
    } catch (err) {
        error.value = noticeFrom(err, t(`capabilities.secretGroup.couldNotMove`));
    } finally {
        saving.value = false;
    }
};
</script>

<template>
    <SecretFact :label="t(`capabilities.secretGroup.label`)">
        <button v-if="runsSecrets" ref="anchor" type="button" :class="EDITABLE_VALUE" :aria-label="t(`capabilities.secretGroup.move`, { now: label })" @click="begin">
            <span :class="VALUE_TEXT">{{ label }}</span>
            <span :class="VALUE_NOTE">{{ reason }}</span>
        </button>
        <span v-else :class="FIXED_VALUE">
            <span :class="VALUE_TEXT">{{ label }}</span>
            <span :class="VALUE_NOTE">{{ reason }}</span>
        </span>

        <SecretPopover v-model="open" :anchor="anchor" :header="t(`capabilities.secretGroup.label`)" :saving="saving" :error="error" :can-save="canSave" @save="save">
            <div class="flex max-h-72 flex-col gap-1 overflow-y-auto" role="radiogroup" :aria-label="t(`capabilities.secretGroup.label`)">
                <SecretChoice
                    :checked="choice === AUTOMATIC"
                    :title="t(`capabilities.secretGroup.automatic`)"
                    :note="t(`capabilities.secretGroup.automaticNote`)"
                    @pick="choice = AUTOMATIC"
                />
                <SecretChoice
                    v-for="option of options"
                    :key="option.name"
                    :checked="choice === option.name"
                    :title="option.label"
                    :note="option.label === option.name ? `` : option.name"
                    @pick="choice = option.name"
                />
                <SecretChoice :checked="choice === NEW" :title="t(`capabilities.secretGroup.newGroup`)" :note="t(`capabilities.secretGroup.newGroupNote`)" @pick="choice = NEW" />
            </div>
            <input
                v-if="choice === NEW"
                v-model="typed"
                type="text"
                autocomplete="off"
                :maxlength="SECRET_GROUP_MAX"
                :placeholder="t(`capabilities.secretGroup.placeholder`)"
                :aria-label="t(`capabilities.secretGroup.newGroup`)"
                :class="ui.input({ size: `sm` }, `ml-9 min-w-0`)"
            />
        </SecretPopover>
    </SecretFact>
</template>
