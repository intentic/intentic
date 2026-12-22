<script setup lang="ts">
import type { InboundLinkSummary, LinkTerms } from "@intentic/sandbox-contract/schemas/links";
import { Button, CopyButton, Notice, Picker, type PickerOption, Row, RowGroup, RowNote, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref, watch } from "vue";
import { sandboxRaw } from "../../../client/sandbox/sandboxRaw";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { linkCardId } from "../../../components/linkPairing";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { olderKey } from "../../../models/messages/olderSandboxes";
import { olderPaste } from "../../../models/messages/useOlderSandboxes";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import { inboundLinksChanged } from "../../../models/sandbox/useInboundLinks";
import { useOperation } from "../../../workbench/operations/operations";
import { useMintedTokens } from "../../../workbench/operations/useMintedTokens";
import ServicePicker from "../../sandbox/access/profiles/ServicePicker.vue";

// compat(daemon<1.437.0): the whole component; every sandbox is a contact then.
// ADDING AN OLDER SANDBOX, at the foot of Add contact: one on a build from before contacts, which the reader's own
// sandboxes above cannot pair with, is reached by a link, made by hand on both sides. "Let it hand tasks here" mints a
// link here, under the terms picked (a role, a service, whether each task waits), and shows its token once with this
// sandbox's address, to paste into that sandbox's Linked sandbox card. "Hand it tasks" takes what its owner minted
// there and adds the card here. Either is listed under Older sandboxes, and both retire once that sandbox updates.

const emit = defineEmits<{ done: [key: string] }>();

const t = useT();
const { daemonUrl, active } = useSandbox();
const { roles } = useRoles();
const open = ref<`mint` | `paste`>();
const toggle = (which: `mint` | `paste`): void => {
    open.value = open.value === which ? undefined : which;
};

// Minting: the token is the mint's, shown once and kept until put away (useMintedTokens), so leaving to paste it there
// and coming back still finds it.
const { minted, minting, notice: mintNotice, mint, forgetMinted } = useMintedTokens({
    list: async (): Promise<readonly InboundLinkSummary[]> => (await sandboxRaw(`GET /system/links`)).links,
    mint: async ({ label, terms }: { label: string; terms: LinkTerms }) => {
        const { token } = await sandboxRaw(`POST /system/links`, { input: { label, terms } });
        void inboundLinksChanged();
        return { token, label };
    },
    revoke: async () => undefined,
    owner: () => active.value?.id,
    key: `messages/older/mint`,
});
const NO_ROLE = ``;
const roleOptions = computed<readonly PickerOption<string>[]>(() => [
    { value: NO_ROLE, label: t(`sandbox.linkedSandboxes.noRole`), hint: t(`sandbox.linkedSandboxes.noRoleHint`) },
    ...roles.value.map((role) => ({ value: role.id, label: role.label ?? role.id })),
]);
const label = ref(``);
const actsAs = ref<string | undefined>(NO_ROLE);
const runAs = ref<string>();
const approve = ref(true);
const submitMint = async (): Promise<void> => {
    const named = label.value.trim();
    if (named === `` || minting.value) {
        return;
    }
    // Records stay unshared and operating off, as on every new link; its grants on the older sandbox's pane turn them on.
    const terms: LinkTerms = { approve: approve.value, turnsPerHour: 20, tasks: true, records: false, operate: false };
    if (runAs.value !== undefined) {
        terms.runAs = runAs.value;
    }
    if (actsAs.value !== undefined && actsAs.value !== NO_ROLE) {
        terms.actsAs = actsAs.value;
    }
    await mint({ label: named, terms });
    if (minted.value !== undefined) {
        label.value = ``;
        open.value = undefined;
    }
};
const address = computed(() => daemonUrl.value ?? ``);

// Pasting: the card here, named after the sandbox, which is what this sandbox's agent hands work `to`. The add is the
// ledger's run (it streams the card's apply), and its answer, the card's key here, opens the card once it is in.
const { add } = useCapabilities();
const pasting = useOperation(olderPaste());
const url = ref(``);
const token = ref(``);
const name = ref(``);
const pasteReady = computed(() => url.value.trim() !== `` && token.value.trim() !== `` && name.value.trim() !== ``);
const submitPaste = (): void => {
    if (!pasteReady.value || pasting.busy.value) {
        return;
    }
    const id = linkCardId(name.value.trim());
    const config = { url: url.value.trim(), token: token.value.trim(), name: name.value.trim() };
    void pasting.run({
        what: t(`ui.action.add`),
        failed: t(`sandbox.messages.older.couldntAdd`),
        task: async () => {
            await add({ id, kind: `link`, config });
            return olderKey(`card`, id);
        },
    });
};
watch(
    () => pasting.value.value,
    (key) => {
        if (key === undefined) {
            return;
        }
        url.value = ``;
        token.value = ``;
        name.value = ``;
        open.value = undefined;
        pasting.dismiss();
        emit(`done`, key);
    },
);
</script>

<template>
    <RowGroup :label="t(`sandbox.messages.older.title`)" data-older-add>
        <Row icon="arrow-left" :title="t(`sandbox.messages.older.letIn`)">
            <template #control>
                <Button :label="t(`sandbox.messages.older.makeToken`)" size="small" tier="quiet" :aria-expanded="open === `mint`" data-older-mint @click="toggle(`mint`)" />
            </template>
        </Row>
        <RowNote v-if="open === `mint` || minted || mintNotice" variant="block">
            <div class="flex flex-col gap-3">
                <Notice v-if="mintNotice" :of="mintNotice" />
                <form v-if="open === `mint`" class="flex flex-wrap items-center gap-2" @submit.prevent="submitMint">
                    <input
                        v-model="label"
                        type="text"
                        autocomplete="off"
                        :placeholder="t(`sandbox.linkedSandboxes.labelPlaceholder`)"
                        :aria-label="t(`capabilities.catalog.link.fields.name.label`)"
                        :class="ui.input({ size: `sm` }, `min-w-48 flex-1`)"
                    />
                    <Picker
                        v-model="actsAs"
                        :options="roleOptions"
                        variant="input"
                        :aria-label="t(`sandbox.linkedSandboxes.role`)"
                        :header="t(`sandbox.linkedSandboxes.role`)"
                        class="ui-field-sm w-44"
                    />
                    <ServicePicker v-model="runAs" class="ui-field-sm w-44" />
                    <label class="flex items-center gap-2 text-xs text-content">
                        <ToggleSwitch v-model="approve" class="ui-switch-sm" />
                        {{ t(`sandbox.linkedSandboxes.askMeFirst`) }}
                    </label>
                    <Button
                        class="ml-auto"
                        tier="accent"
                        type="submit"
                        :label="t(`sandbox.messages.older.makeToken`)"
                        size="small"
                        :loading="minting"
                        :disabled="minting || label.trim() === ``"
                    />
                </form>
                <div v-if="minted" class="flex flex-col gap-2" data-older-minted>
                    <div class="flex items-start gap-2">
                        <p class="flex-1 text-2xs text-subtle">{{ t(`sandbox.linkedSandboxes.shownOnce`) }}</p>
                        <button type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `shrink-0`)" @click="forgetMinted">
                            {{ t(`ui.action.done`) }}
                        </button>
                    </div>
                    <div class="flex items-center gap-2">
                        <span class="w-20 shrink-0 text-2xs text-subtle">{{ t(`sandbox.linkedSandboxes.address`) }}</span>
                        <code class="min-w-0 flex-1 truncate font-mono text-xs text-content">{{ address }}</code>
                        <CopyButton :text="address" :label="t(`ui.action.copy`)" />
                    </div>
                    <div class="flex items-center gap-2">
                        <span class="w-20 shrink-0 text-2xs text-subtle">{{ t(`sandbox.linkedSandboxes.token`) }}</span>
                        <code class="min-w-0 flex-1 truncate font-mono text-xs text-content">{{ minted.token }}</code>
                        <CopyButton :text="minted.token" :label="t(`ui.action.copy`)" />
                    </div>
                </div>
            </div>
        </RowNote>
        <Row icon="arrow-right" :title="t(`sandbox.messages.older.reach`)">
            <template #control>
                <Button :label="t(`sandbox.messages.older.pasteToken`)" size="small" tier="quiet" :aria-expanded="open === `paste`" data-older-paste @click="toggle(`paste`)" />
            </template>
        </Row>
        <RowNote v-if="open === `paste`" variant="block">
            <form class="flex flex-col gap-2" @submit.prevent="submitPaste">
                <Notice v-if="pasting.failure.value" :of="pasting.failure.value" />
                <input
                    v-model="url"
                    type="url"
                    autocomplete="off"
                    spellcheck="false"
                    :placeholder="t(`capabilities.catalog.link.fields.url.placeholder`)"
                    :aria-label="t(`capabilities.catalog.link.fields.url.label`)"
                    :class="ui.input({ size: `sm` })"
                />
                <input
                    v-model="token"
                    type="password"
                    autocomplete="off"
                    :placeholder="t(`capabilities.catalog.link.fields.token.placeholder`)"
                    :aria-label="t(`capabilities.catalog.link.fields.token.label`)"
                    :class="ui.input({ size: `sm` })"
                />
                <div class="flex items-center gap-2">
                    <input
                        v-model="name"
                        type="text"
                        autocomplete="off"
                        :placeholder="t(`capabilities.catalog.link.fields.name.label`)"
                        :aria-label="t(`capabilities.catalog.link.fields.name.label`)"
                        :class="ui.input({ size: `sm` }, `min-w-0 flex-1`)"
                    />
                    <Button tier="accent" type="submit" :label="t(`ui.action.add`)" size="small" :loading="pasting.busy.value" :disabled="pasting.busy.value || !pasteReady" />
                </div>
            </form>
        </RowNote>
    </RowGroup>
</template>
