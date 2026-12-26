<!-- The pairing a contact card offers for one of the reader's own sandboxes: which one, and what this sandbox may do there.
     The press says what to pair and the card carries it out (NeedContactPairBody.vue), so it outlives this form. The slot is
     the card's other answer, beside the press. -->
<script setup lang="ts">
import { Notice, type NoticeModel, Picker, type PickerOption, ToggleSwitch, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { LINK_TURNS_PER_HOUR_DEFAULT, LINK_TURNS_PER_HOUR_MAX } from "@intentic/sandbox-contract/schemas/links";
import type { S2sGrantsInput } from "@intentic/sandbox-contract/schemas/s2s";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import ChatDecisionButton from "../../../components/ChatDecisionButton.vue";
import { ASKER_GRANTS, type PairContactAsk } from "../../../components/contactPairing";
import { type FarRole, farSandboxNote, pairableSandboxes, preferredSandbox, rolesAt } from "../../../components/ownSandboxes";

const t = useT();

const props = defineProps<{
    /** The sandbox to start on: an agent's ask names it by its name or its address. */
    prefer?: string;
    /** A pairing is out: the press is held until it ends. */
    busy?: boolean;
}>();

const emit = defineEmits<{
    pair: [ask: PairContactAsk];
}>();

const { sandboxes, activeSandboxId } = useSandbox();

const others = computed(() => pairableSandboxes(sandboxes.value, activeSandboxId.value));
// Each by its name, with the machine it runs on and whether it answers now (farSandboxNote).
const farOptions = computed<readonly PickerOption<string>[]>(() =>
    others.value.map((sandbox) => ({ value: sandbox.id, label: sandbox.name, description: farSandboxNote(sandbox) })),
);

const farId = ref<string | undefined>();
// The named sandbox chosen up front, once the list holds it; the reader may still pick another.
watch(
    others,
    (candidates) => {
        if (farId.value === undefined) {
            farId.value = preferredSandbox(candidates, props.prefer)?.id;
        }
    },
    { immediate: true },
);
const roles = ref<readonly FarRole[]>([]);
const loadingRoles = ref(false);
// Why the far sandbox's roles could not be read; the pairing goes on without one.
const rolesNotice = ref<NoticeModel | null>(null);
const NO_ROLE = ``;
const actsAs = ref<string | undefined>(NO_ROLE);
const approve = ref(true);
const turnsPerHour = ref(LINK_TURNS_PER_HOUR_DEFAULT);
// Whether what this sandbox asks for there is taken as the owner's own words.
const control = ref(false);
// Whether this sandbox may read the far one's records (its conversations, logs and diagnostics).
const records = ref(false);
// Whether this sandbox may operate the far one: run commands and read and write files there, as its owner's terminal would.
const operate = ref(false);

const roleOptions = computed<readonly PickerOption<string>[]>(() => [
    { value: NO_ROLE, label: t(`needs.contactPairing.noRole`), hint: t(`needs.contactPairing.noRoleHint`) },
    ...roles.value.map((role) => ({ value: role.id, label: role.label ?? role.id })),
]);

// The far sandbox's roles, read as the reader there; a sandbox that will not say leaves the choice at none.
watch(
    farId,
    async (id) => {
        roles.value = [];
        actsAs.value = NO_ROLE;
        if (id === undefined) {
            return;
        }
        loadingRoles.value = true;
        rolesNotice.value = null;
        try {
            const read = await rolesAt(id);
            if (farId.value === id) {
                roles.value = read;
            }
        } catch (error) {
            if (farId.value === id) {
                rolesNotice.value = noticeFrom(error, t(`needs.contactPairing.couldntReadRoles`));
            }
        } finally {
            if (farId.value === id) {
                loadingRoles.value = false;
            }
        }
    },
    { immediate: true },
);

// What the far sandbox lets this one do there: its tasks, under the terms picked here, and what else was switched on.
const grantsThere = (): S2sGrantsInput => {
    const task: NonNullable<S2sGrantsInput[`task`]> = { approve: approve.value, turnsPerHour: turnsPerHour.value };
    if (actsAs.value !== undefined && actsAs.value !== NO_ROLE) {
        task.actsAs = actsAs.value;
    }
    if (control.value) {
        task.control = true;
    }
    return { message: true, wake: true, records: records.value, operate: operate.value, task };
};

const pair = (): void => {
    const far = others.value.find((sandbox) => sandbox.id === farId.value);
    if (far !== undefined && !props.busy) {
        emit(`pair`, { far: { id: far.id, name: far.name }, scope: `sandbox`, here: ASKER_GRANTS, there: grantsThere() });
    }
};
</script>

<template>
    <template v-if="others.length === 0">
        <p class="text-xs text-muted">{{ t(`needs.contactPairing.noOthers`) }}</p>
        <div class="flex flex-wrap items-center gap-2"><slot /></div>
    </template>
    <form v-else class="flex flex-col gap-3" @submit.prevent="pair">
        <div class="flex flex-wrap items-center gap-2">
            <Picker
                v-model="farId"
                :options="farOptions"
                variant="input"
                :aria-label="t(`needs.contactPairing.which`)"
                :header="t(`needs.contactPairing.which`)"
                :placeholder="t(`needs.contactPairing.pickOne`)"
                class="ui-field-sm w-56"
            />
            <Picker
                v-if="farId !== undefined"
                v-model="actsAs"
                :options="roleOptions"
                :disabled="loadingRoles"
                variant="input"
                :aria-label="t(`needs.contactPairing.role`)"
                :header="t(`needs.contactPairing.role`)"
                class="ui-field-sm w-48"
            />
        </div>
        <div v-if="farId !== undefined" class="flex flex-wrap items-center gap-4">
            <label class="flex items-center gap-2 text-xs text-content">
                <ToggleSwitch v-model="approve" />
                {{ t(`needs.contactPairing.askFirst`) }}
            </label>
            <label class="flex items-center gap-2 text-xs text-content">
                <ToggleSwitch v-model="control" data-pair-control />
                {{ t(`needs.contactPairing.control`) }}
            </label>
            <label class="flex items-center gap-2 text-xs text-content">
                <input v-model.number="turnsPerHour" type="number" min="1" :max="LINK_TURNS_PER_HOUR_MAX" :class="ui.input({ size: `sm` }, `w-20`)" />
                {{ t(`needs.contactPairing.turnsAnHour`) }}
            </label>
        </div>
        <!-- Not task terms: what this sandbox may read and do over there without asking for a turn, each said in full under its switch. -->
        <div v-if="farId !== undefined" class="flex flex-col gap-2">
            <label class="flex flex-col gap-0.5">
                <span class="flex items-center gap-2 text-xs text-content">
                    <ToggleSwitch v-model="records" />
                    {{ t(`needs.contactPairing.shareRecords`) }}
                </span>
                <span class="text-2xs text-subtle">{{ t(`needs.contactPairing.shareRecordsHint`) }}</span>
            </label>
            <label class="flex flex-col gap-0.5">
                <span class="flex items-center gap-2 text-xs text-content">
                    <ToggleSwitch v-model="operate" />
                    {{ t(`needs.contactPairing.operate`) }}
                </span>
                <span class="text-2xs text-subtle">{{ t(`needs.contactPairing.operateHint`) }}</span>
            </label>
        </div>
        <Notice v-if="rolesNotice" :of="rolesNotice" />
        <div class="flex flex-wrap items-center gap-2">
            <ChatDecisionButton tone="primary" icon="check" type="submit" :loading="busy" :disabled="busy || loadingRoles || farId === undefined">
                {{ t(`needs.contactPairing.pair`) }}
            </ChatDecisionButton>
            <slot />
        </div>
    </form>
</template>
