<script setup lang="ts">
import type { EditScope } from "@intentic/sandbox-contract/schemas/members";
import { SegmentedControl, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import AccessFolders from "./AccessFolders.vue";

// WHERE A PERSON MAY CHANGE FILES BY HAND, inside what they may see: nowhere, everything they see, or the folders
// picked. Someone who sees only some folders picks among those and what is in them, so the picker cannot make an answer
// the daemon would refuse. Their agents' changes are a separate matter: those land when somebody who manages the sandbox
// lands them.

const t = useT();

const {
    edit,
    see,
    disabled = false,
} = defineProps<{ /** Undefined is nowhere. */ edit: EditScope | undefined; see: readonly string[] | undefined; disabled?: boolean }>();
const emit = defineEmits<{ change: [edit: EditScope | undefined] }>();

type Scope = `none` | `all` | `some`;
const scope = computed<Scope>(() => (edit === undefined ? `none` : edit === `all` ? `all` : `some`));
const held = computed<readonly string[]>(() => (edit === undefined || edit === `all` ? [] : edit));
// What each scope means rides on it as a hover card, rather than as a line under the control.
const tip = (title: string): Tip => ({ title, note: t(`sandbox.sandboxAccess.tipEditNote`) });
const SCOPES = computed(() => [
    { value: `none` as const, label: t(`sandbox.sandboxAccess.editNothing`), title: tip(t(`sandbox.sandboxAccess.tipEditNoneTitle`)) },
    ...(see === undefined
        ? [{ value: `all` as const, label: t(`sandbox.sandboxAccess.editEverything`), title: tip(t(`sandbox.sandboxAccess.tipEditAllTitle`)) }]
        : []),
    ...(see === undefined || see.length > 0
        ? [{ value: `some` as const, label: t(`sandbox.sandboxAccess.onlySomeFolders`), title: tip(t(`sandbox.sandboxAccess.tipPickedFolders`)) }]
        : []),
]);
const pickScope = (next: Scope): void => emit(`change`, next === `some` ? [...held.value] : next === `all` ? `all` : undefined);
</script>

<template>
    <div class="flex flex-col gap-2.5">
        <SegmentedControl wrap :model-value="scope" :options="SCOPES" :class="{ 'pointer-events-none opacity-60': disabled }" @update:model-value="pickScope" />
        <AccessFolders
            v-if="scope === `some`"
            :picked="held"
            :within="see"
            :disabled="disabled"
            :label="t(`sandbox.sandboxAccess.editSection`)"
            @change="(folders) => emit(`change`, folders)"
        />
    </div>
</template>
