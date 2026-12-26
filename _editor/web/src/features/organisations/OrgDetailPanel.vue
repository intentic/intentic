<script setup lang="ts">
import type { OrgDetail, OrgRole } from "@intentic/api-contract";
import type { OrgSectionMode, OrgTerminal } from "@intentic/sandbox-contract/schemas/organisation";
import { Button, Notice, Row, RowGroup, RowNote, SegmentedControl, ToggleSwitch, ui, useKeptForm } from "@intentic/ui";
import { formatDateTime } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { isSendKey } from "@intentic/ui/keys";
import { formatUntil } from "@intentic/ui/time";
import { computed, nextTick, ref } from "vue";
import { useAccount } from "../../client/auth/useAccount";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { apiClient } from "../../lib/useApi";
import { useOperations } from "../../workbench/operations/operations";
import FactsHint, { type HintFact } from "../../components/FactsHint.vue";
import InstallStickForm from "../../components/InstallStickForm.vue";
import { saveKeyFile, type StickOptions } from "../../components/installStick";
import OrgAccessPolicy from "./OrgAccessPolicy.vue";
import OrgRequests from "./OrgRequests.vue";
import { changeOrg, joinOrg, type OrgChange, orgScope } from "./orgConsole";
import { useOrgPolicyDraft } from "./useOrgPolicyDraft";
import { usePageAdvanced } from "../../parts/sandbox/pageDetail";

// One organisation as its console shows it: the policy, section by section; who is in it; which sandboxes it holds.
// An admin edits all three; a member reads the policy their sandboxes are held to and nothing about anyone else, which
// is also all the platform answers them (OrgDetailSchema).

const { org } = defineProps<{ org: OrgDetail }>();

const t = useT();
const { sandboxes } = useSandbox();
const { user } = useAccount();
const admin = computed(() => org.role === `admin`);
// The preset's pins, who may be given access and the access profiles are the page's Advanced side (OrgConsole.vue).
const advanced = usePageAdvanced();

// Every change is the account's run under this organisation (orgConsole.ts): one at a time, whichever panel pressed it,
// its answer written where the console reads the organisation, its refusal shown here or, with this panel gone, said
// as a receipt. The newest change speaks for the panel.
const changes = useOperations<OrgDetail | null>(() => orgScope(org.id));
const busy = changes.busy;
const notice = computed(() => changes.all.value.at(-1)?.failure);
const act = (name: string, change: OrgChange): Promise<OrgDetail | null | undefined> =>
    busy.value ? Promise.resolve(undefined) : changeOrg(org.id, name, change);

// THE POLICY, edited as a draft and saved as one new edition: how each section is held, which groups of the
// public-office preset every sandbox is pinned to (the daemon holds them on what it reads, whatever its files say), and
// whether only the organisation's people may be given access (removing someone then removes them everywhere).
const { profiles, ceiling, phoneRules, draft, pins, membersOnly, terminal, dirty, rules, expectedVersion, accept } = useOrgPolicyDraft(() => org);
const MODES: readonly OrgSectionMode[] = [`open`, `locked`, `hidden`];
const modeOptions = computed(() => MODES.map((mode) => ({ value: mode, label: t(`organisations.mode.${mode}`) })));
const TERMINALS: readonly OrgTerminal[] = [`full-access`, `admins`];
const terminalOptions = computed(() => TERMINALS.map((who) => ({ value: who, label: t(`organisations.terminal.${who}`) })));
const terminalFacts = computed<readonly HintFact[]>(() => [
    { icon: `code`, text: t(`organisations.terminal.hint.reach`) },
    { icon: `robot`, text: t(`organisations.terminal.hint.agents`) },
    { icon: `sync`, text: t(`organisations.terminal.hint.sync`) },
]);
const savePolicy = async (): Promise<void> => {
    const input = { orgId: org.id, rules: rules.value, expectedVersion: expectedVersion.value };
    const saved = await act(`policy`, {
        what: t(`organisations.working.saving`, { name: org.name }),
        failed: t(`organisations.detail.couldntSave`),
        call: () => apiClient.org.setPolicy(input),
    });
    if (saved !== undefined && saved !== null) {
        accept(saved);
    }
};

// Ctrl+Enter (⌘+Enter) in any of the policy's fields is Save policy's, held as the button is. A list field writes the
// draft on `change`, which a keystroke has not fired yet, so it is told first and the save waits a tick for the draft.
const onPolicyKey = async (event: KeyboardEvent): Promise<void> => {
    if (!admin.value || busy.value || !isSendKey(event)) {
        return;
    }
    event.preventDefault();
    event.target?.dispatchEvent(new Event(`change`, { bubbles: true }));
    await nextTick();
    if (dirty.value) {
        await savePolicy();
    }
};

// Each group's (i): what the group governs as its headline, then the three ways a part is held as a legend, what a
// required setting withstands, and what "only this organisation's people" does to someone removed.
const modeLegend = computed<readonly HintFact[]>(() => [
    { icon: `unlock`, term: t(`organisations.mode.open`), text: t(`organisations.detail.legend.open`) },
    { icon: `lock`, term: t(`organisations.mode.locked`), text: t(`organisations.detail.legend.locked`) },
    { icon: `eye-slash`, term: t(`organisations.mode.hidden`), text: t(`organisations.detail.legend.hidden`) },
    { icon: `shield`, text: t(`organisations.detail.legend.admins`) },
    { icon: `send`, text: t(`organisations.detail.legend.asks`) },
]);
const presetFacts = computed<readonly HintFact[]>(() => [
    { icon: `arrow-up`, text: t(`organisations.preset.hint.stricter`) },
    { icon: `undo`, text: t(`organisations.preset.hint.putBack`) },
]);
const membersOnlyFacts = computed<readonly HintFact[]>(() => [
    { icon: `sign-out`, text: t(`organisations.detail.membersOnlyHint.removed`) },
    { icon: `clock`, text: t(`organisations.detail.membersOnlyHint.soon`) },
]);

// THE PEOPLE.
const { words: email, clear: clearEmail } = useKeptForm(`account.organisation.person`, () => ``);
const role = ref<OrgRole>(`member`);
const roleOptions = computed(() => ([`member`, `admin`] as const).map((value) => ({ value, label: t(`organisations.role.${value}`) })));
const addMember = async (): Promise<void> => {
    const input = { orgId: org.id, email: email.value.trim(), role: role.value };
    const added = await act(`member/add`, {
        what: t(`organisations.working.adding`, { email: input.email, name: org.name }),
        failed: t(`organisations.detail.couldntAdd`),
        call: () => apiClient.org.addMember(input),
    });
    if (added !== undefined && email.value.trim() === input.email) {
        clearEmail();
    }
};
const removeMember = async (address: string): Promise<void> => {
    await act(`member/remove/${address}`, {
        what: t(`organisations.working.removing`, { email: address, name: org.name }),
        failed: t(`organisations.detail.couldntRemove`),
        call: () => apiClient.org.removeMember({ orgId: org.id, email: address }),
    });
};

// THE SANDBOXES. An admin binds one they own; a sandbox already here, or someone else's, is not offered.
const bindable = computed(() => sandboxes.value.filter((sandbox) => sandbox.tier === `owner` && !(org.sandboxes ?? []).some((bound) => bound.id === sandbox.id)));
const toBind = ref(``);
const bind = async (): Promise<void> => {
    const sandboxId = toBind.value;
    if (sandboxId === ``) {
        return;
    }
    await act(`sandbox/bind/${sandboxId}`, {
        what: t(`organisations.working.binding`, { name: org.name }),
        failed: t(`organisations.detail.couldntBind`),
        // Adding it here is the owner's word on both sides: the sandbox hears it at once where it is awake, and where it
        // is not its row says what is left to do.
        call: async () => {
            const bound = await apiClient.org.bindSandbox({ orgId: org.id, sandboxId });
            return (await joinOrg(org.id, sandboxId)) ?? bound;
        },
    });
};
const letIn = async (sandboxId: string): Promise<void> => {
    await act(`sandbox/join/${sandboxId}`, {
        what: t(`organisations.working.lettingIn`, { name: org.name }),
        failed: t(`organisations.detail.couldntLetIn`),
        call: async () => {
            const joined = await joinOrg(org.id, sandboxId);
            if (joined === undefined) {
                throw new Error(t(`organisations.detail.sandboxAway`));
            }
            return joined;
        },
    });
};
const unbind = async (sandboxId: string): Promise<void> => {
    await act(`sandbox/unbind/${sandboxId}`, {
        what: t(`organisations.working.releasing`, { name: org.name }),
        failed: t(`organisations.detail.couldntUnbind`),
        call: () => apiClient.org.unbindSandbox({ orgId: org.id, sandboxId }),
    });
};
// Whether a sandbox's daemon has said it holds the current edition; one that never asked is waiting too. A daemon that
// once came back holding less than it had (its copy deleted, broken or restored) says when, as evidence for the admin.
const applied = (held: number | undefined): string =>
    held === org.policyVersion ? t(`organisations.detail.applied`, { version: held }) : t(`organisations.detail.pending`, { version: org.policyVersion });
// Whose account it is under is said only where it means something: the cloud machine somebody pays for, and one only its
// owner can open yet.
type OrgBox = NonNullable<OrgDetail[`sandboxes`]>[number];
const mine = (sandbox: OrgBox): boolean => sandbox.ownerEmail.toLowerCase() === user.value?.email.toLowerCase();
const standing = (sandbox: OrgBox): readonly string[] => {
    if (sandbox.joined === false) {
        return [mine(sandbox) ? t(`organisations.detail.onlyYou`) : t(`organisations.detail.onlyOwner`, { owner: sandbox.ownerEmail })];
    }
    return sandbox.cloud === true ? [t(`organisations.detail.cloud`, { owner: sandbox.ownerEmail })] : [];
};
const sandboxLine = (sandbox: OrgBox): string => [...standing(sandbox), applied(sandbox.policyApplied)].join(` · `);

// What an admin's answer opened in one sandbox alone, closed again from here.
const openedLine = ({ section, until }: NonNullable<OrgBox[`opened`]>[number]): string => {
    const name = t(`organisations.section.${section}`);
    return until === undefined ? t(`organisations.detail.openedHere`, { section: name }) : t(`organisations.detail.openedUntil`, { section: name, until: formatUntil(Date.parse(until)) });
};
const endAsk = async (askId: string): Promise<void> => {
    await act(`ask/end/${askId}`, {
        what: t(`organisations.working.closing`, { name: org.name }),
        failed: t(`organisations.detail.couldntClose`),
        call: () => apiClient.org.endAsk({ orgId: org.id, askId }),
    });
};

// THE STICKS. A key file puts every PC installed with it in this organisation, each with a sandbox of its own that belongs
// to the organisation. It is saved where the platform answers, so leaving the page meanwhile loses no key.
const stickSaved = ref(false);
const makeInstallKey = async ({ extras }: StickOptions): Promise<void> => {
    const made = await act(`install-key/make`, {
        what: t(`organisations.working.makingInstallKey`, { name: org.name }),
        failed: t(`capabilities.installStick.couldNotSave`),
        call: async () => {
            const { file, org: now } = await apiClient.org.makeInstallKey({ orgId: org.id });
            saveKeyFile(`intentic-organisation.json`, file, extras);
            return now;
        },
    });
    stickSaved.value = made !== undefined;
};
const revokeInstallKey = async (keyId: string): Promise<void> => {
    await act(`install-key/revoke/${keyId}`, {
        what: t(`organisations.working.revokingInstallKey`, { name: org.name }),
        failed: t(`organisations.detail.couldntRevoke`),
        call: () => apiClient.org.revokeInstallKey({ orgId: org.id, keyId }),
    });
};
const installKeyLine = (key: NonNullable<OrgDetail[`installKeys`]>[number]): string =>
    [
        key.madeBy,
        t(`organisations.detail.stickComputers`, key.computers),
        ...(key.lastUsedAt === undefined ? [] : [t(`organisations.detail.stickLastUsed`, { date: formatDateTime(Date.parse(key.lastUsedAt)) })]),
    ].join(` · `);
</script>

<template>
    <div class="flex flex-col gap-6">
        <Notice v-if="notice" :of="notice" />

        <OrgRequests v-if="admin" :org="org" :answered="advanced" :busy="busy" :act="act" />

        <RowGroup :label="t(`organisations.detail.policy`, { version: org.policyVersion })">
            <template #info>
                <FactsHint
                    :label="t(`settings.explainers.about`, { name: t(`organisations.detail.legend.title`) })"
                    :title="t(`organisations.detail.policyScope`)"
                    :facts="modeLegend"
                />
            </template>
            <Row v-for="row in draft" :key="row.section" :title="t(`organisations.section.${row.section}`)">
                <template #control>
                    <SegmentedControl v-if="admin" v-model="row.mode" :options="modeOptions" :aria-label="t(`organisations.section.${row.section}`)" size="xs" />
                    <span v-else class="text-xs text-subtle">{{ t(`organisations.mode.${row.mode}`) }}</span>
                </template>
            </Row>
            <Row>
                <template #title>
                    {{ t(`organisations.terminal.title`) }}
                    <FactsHint
                        class="ml-1 align-[-0.125em]"
                        :label="t(`settings.explainers.about`, { name: t(`organisations.terminal.title`) })"
                        :title="t(`organisations.terminal.hint.title`)"
                        :facts="terminalFacts"
                    />
                </template>
                <template #control>
                    <SegmentedControl v-if="admin" v-model="terminal" :options="terminalOptions" :aria-label="t(`organisations.terminal.title`)" size="xs" />
                    <span v-else class="text-xs text-subtle">{{ t(`organisations.terminal.${terminal}`) }}</span>
                </template>
            </Row>
        </RowGroup>

        <RowGroup v-if="advanced" :label="t(`organisations.preset.group`)">
            <template #info>
                <FactsHint
                    :label="t(`settings.explainers.about`, { name: t(`organisations.preset.group`) })"
                    :title="t(`organisations.preset.scope`)"
                    :facts="presetFacts"
                />
            </template>
            <Row v-for="row in pins" :key="row.group" :title="t(`organisations.preset.${row.group}`)">
                <template #control>
                    <ToggleSwitch v-if="admin" v-model="row.pinned" :aria-label="t(`organisations.preset.${row.group}`)" />
                    <span v-else class="text-xs text-subtle">{{ row.pinned ? t(`organisations.preset.pinned`) : t(`organisations.preset.notPinned`) }}</span>
                </template>
            </Row>
            <Row>
                <template #title>
                    {{ t(`organisations.detail.membersOnly`) }}
                    <FactsHint
                        class="ml-1 align-[-0.125em]"
                        :label="t(`settings.explainers.about`, { name: t(`organisations.detail.membersOnly`) })"
                        :title="t(`organisations.detail.membersOnly`)"
                        :facts="membersOnlyFacts"
                    />
                </template>
                <template #control>
                    <ToggleSwitch v-if="admin" v-model="membersOnly" :aria-label="t(`organisations.detail.membersOnly`)" />
                    <span v-else class="text-xs text-subtle">{{ membersOnly ? t(`organisations.preset.pinned`) : t(`organisations.preset.notPinned`) }}</span>
                </template>
            </Row>
        </RowGroup>

        <OrgAccessPolicy
            v-if="advanced"
            v-model:profiles="profiles"
            v-model:ceiling="ceiling"
            v-model:phone-rules="phoneRules"
            :readonly="!admin"
            @keydown="onPolicyKey"
        />
        <div v-if="admin">
            <Button tier="accent" :label="t(`organisations.detail.savePolicy`)" size="small" :disabled="!dirty || busy" :loading="busy" @click="savePolicy" />
        </div>

        <RowGroup v-if="admin" :label="t(`organisations.detail.members`)">
            <Row v-for="member in org.members ?? []" :key="member.email" icon="user" :title="member.email" :description="t(`organisations.role.${member.role}`)">
                <template #control>
                    <Button :label="t(`ui.action.remove`)" size="small" tier="quiet" tone="danger" :disabled="busy" @click="removeMember(member.email)" />
                </template>
            </Row>
            <RowNote variant="block">
                <form class="flex flex-wrap items-center gap-2" @submit.prevent="addMember">
                    <input
                        v-model="email"
                        type="email"
                        autocomplete="off"
                        :placeholder="t(`organisations.detail.emailPlaceholder`)"
                        :aria-label="t(`organisations.detail.emailPlaceholder`)"
                        :class="ui.input({ size: `sm` }, `min-w-48 flex-1`)"
                    />
                    <SegmentedControl v-model="role" :options="roleOptions" :aria-label="t(`organisations.detail.members`)" size="xs" />
                    <Button tier="accent" type="submit" :label="t(`organisations.detail.add`)" size="small" :disabled="busy || email.trim() === ``" />
                </form>
            </RowNote>
        </RowGroup>

        <RowGroup v-if="admin" :label="t(`organisations.detail.sandboxes`)">
            <Row
                v-for="sandbox in org.sandboxes ?? []"
                :key="sandbox.id"
                icon="box"
                :title="sandbox.name"
                :description="sandboxLine(sandbox)"
                indent
            >
                <template #control>
                    <Button
                        v-if="sandbox.joined === false && mine(sandbox)"
                        :label="t(`organisations.detail.letIn`)"
                        size="small"
                        tier="boring"
                        :disabled="busy"
                        @click="letIn(sandbox.id)"
                    />
                    <Button :label="t(`organisations.detail.unbind`)" size="small" tier="quiet" :disabled="busy" @click="unbind(sandbox.id)" />
                </template>
                <template v-if="(sandbox.opened ?? []).length > 0 || sandbox.policyResetAt !== undefined" #below>
                    <ul class="flex flex-col gap-1 text-xs text-muted">
                        <li v-if="sandbox.policyResetAt !== undefined">{{ t(`organisations.detail.policyReset`, { date: formatDateTime(Date.parse(sandbox.policyResetAt)) }) }}</li>
                        <li v-for="one in sandbox.opened" :key="one.askId" class="flex items-center gap-2">
                            {{ openedLine(one) }}
                            <button type="button" :class="ui.textButton({ flush: true })" :disabled="busy" @click="endAsk(one.askId)">{{ t(`organisations.detail.closeAgain`) }}</button>
                        </li>
                    </ul>
                </template>
            </Row>
            <RowNote v-if="(org.sandboxes ?? []).length === 0">{{ t(`organisations.detail.noSandboxes`) }}</RowNote>
            <RowNote v-if="bindable.length > 0" variant="block">
                <form class="flex flex-wrap items-center gap-2" @submit.prevent="bind">
                    <select v-model="toBind" :aria-label="t(`organisations.detail.pickSandbox`)" :class="ui.input({ size: `sm` }, `min-w-48 flex-1`)">
                        <option value="" disabled>{{ t(`organisations.detail.pickSandbox`) }}</option>
                        <option v-for="sandbox in bindable" :key="sandbox.id" :value="sandbox.id">{{ sandbox.name }}</option>
                    </select>
                    <Button tier="accent" type="submit" :label="t(`organisations.detail.bind`)" size="small" :disabled="busy || toBind === ``" />
                </form>
                <p class="mt-2 text-2xs text-subtle">{{ t(`organisations.detail.bindNote`) }}</p>
            </RowNote>
        </RowGroup>

        <RowGroup v-if="admin && org.installKeys" :label="t(`organisations.detail.installSticks`)">
            <Row
                v-for="key in org.installKeys"
                :key="key.id"
                icon="key"
                :title="t(`organisations.detail.stickSavedOn`, { date: formatDateTime(Date.parse(key.createdAt)) })"
                :description="installKeyLine(key)"
            >
                <template #control>
                    <Button :label="t(`organisations.detail.revokeStick`)" size="small" tier="quiet" tone="danger" :disabled="busy" @click="revokeInstallKey(key.id)" />
                </template>
            </Row>
            <RowNote variant="block">
                <InstallStickForm
                    :saving="busy"
                    :note="stickSaved ? t(`capabilities.installStick.saved`) : t(`organisations.detail.stickNote`)"
                    @save="makeInstallKey"
                />
            </RowNote>
        </RowGroup>
    </div>
</template>
