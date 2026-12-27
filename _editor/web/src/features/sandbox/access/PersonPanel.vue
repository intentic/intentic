<script setup lang="ts">
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import { assistantRoleOf } from "@intentic/sandbox-contract/schemas/members";
import { Button, Notice, type NoticeModel, Picker, RowGroup, Section, SegmentedControl, SurfaceGround, ToggleSwitch } from "@intentic/ui";
import { computed, onBeforeUnmount, ref, useId, watch } from "vue";
import { useAccessProfiles } from "../../../models/sandbox/access/useAccessProfiles";
import { type AccessDraft, draftGrant, draftProblem, rightsFor } from "./accessGrant";
import { type AccessAnswers as Answers, type AccessFacet, drivesAgents, FULL_FACETS, PROBLEM_LINES } from "./answers/accessAnswers";
import AccessAnswers from "./answers/AccessAnswers.vue";
import AccessRows from "./answers/AccessRows.vue";
import { OPEN_BOUNDS, type PanelBounds } from "./person/accessBounds";
import PersonRights from "./person/PersonRights.vue";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";
import PersonCard from "./PersonCard.vue";
import { useRoleReach } from "./useRoleReach";
import { profilesHolding } from "../../../models/sandbox/roles/roleBounds";
import { personWriteKey } from "./parts/useRosterWrites";
import { autosaveOf, flushAutosave } from "../../../workbench/autosave/autosave";
import { clashNotice } from "../../../workbench/autosave/autosaveNotice";
import { rebasedDraft, sameDraft } from "../../../workbench/autosave/rebase";
import type { Held } from "../../../workbench/autosave/revisionWrite";
import { useT } from "@intentic/ui/i18n";

// ONE PERSON'S ACCESS, opened under their tile: first whether they manage the sandbox (full access, every answer below at
// once), else a shared access, or answers of their own in the rows every access is answered in (answers/AccessAnswers.vue);
// then the parts of the sandbox they may also run (PersonRights), and how they sign in. Changes save as they are made,
// like a role's: a run of clicks is one write, and an answer the daemon would refuse (a chat with no folder, a narrowed
// answer with nothing ticked) waits here, said, instead of being sent. Mounted once per person, so a draft never carries
// from one to the next; one still waiting when the panel closes is sent on its way out.
// Someone given People & access edits within `bounds` (person/accessBounds.ts): their own panel and a Full access person's
// are drawn whole but read-only, saying who changes them, and Full access and the rights they lack cannot be picked.
// Advanced, the Access page's one switch (SandboxAccess.vue), adds the rows asked rarely, the rights and how they sign in.

const t = useT();
const advanced = usePageAdvanced();

const {
    email,
    pending,
    initial,
    revision,
    busy = false,
    notice,
    bounds = OPEN_BOUNDS,
} = defineProps<{
    email: string;
    // Whether their invite is still out, for the line under the address and its Resend.
    pending: boolean;
    // What the daemon holds for them, as it holds it now: the panel opens on it, and follows it where it was not changed here.
    initial: AccessDraft;
    // The revision of the daemon's row `initial` was read from, which a save made from it names; absent for a person the
    // daemon holds no row for.
    revision?: string | undefined;
    busy?: boolean;
    notice?: NoticeModel | undefined;
    // What the person editing may change here; the owner and Full access may change everything.
    bounds?: PanelBounds;
}>();
const emit = defineEmits<{ save: [email: string, draft: AccessDraft, held: Held<AccessDraft>]; remove: [email: string]; resend: [email: string] }>();

const draft = ref<AccessDraft>(initial);
const { available: profilesAvailable, profiles } = useAccessProfiles();
const profileOptions = computed(() => [{ value: ``, label: t(`sandbox.accessProfiles.ownAnswers`) }, ...profiles.value.map((profile) => ({ value: profile.id, label: profile.label ?? profile.id }))]);
const chosenProfile = computed(() => profiles.value.find((profile) => profile.id === draft.value.profile));
const ownAnswers = ref<AccessDraft>(initial);
// A shared access holds answers alone, so what it is called and which roles it holds stay behind.
const answersOf = ({ agents = `run`, areas, edit, lands, credentials, aiAccounts, tools, assistants }: AccessProfile): Answers => ({
    agents,
    areas,
    edit,
    lands,
    credentials,
    aiAccounts,
    tools,
    assistants,
});
const chooseProfile = (id: string | undefined): void => {
    const profile = profiles.value.find((entry) => entry.id === id);
    // Rights ride beside a shared access, never in one, so picking or leaving one keeps the ones its way of working can carry.
    const { emailSignIn, manages } = draft.value;
    if (profile === undefined) {
        draft.value = { ...ownAnswers.value, profile: undefined, emailSignIn, manages: rightsFor(ownAnswers.value.agents ?? `run`, manages) };
        return;
    }
    if (draft.value.profile === undefined) {
        ownAnswers.value = draft.value;
    }
    const answers = answersOf(profile);
    draft.value = { manage: false, ...answers, profile: profile.id, emailSignIn, manages: rightsFor(answers.agents ?? `run`, manages) };
};
const set = (change: Partial<AccessDraft>): void => {
    draft.value = { ...draft.value, ...change };
};

const { talksTo } = useRoleReach();
const problem = computed(() => draftProblem(draft.value, talksTo(draft.value)));

// Each change is handed on as it is made; the wait that makes a run of clicks one write, the write and what it came to
// are the app's, under this person's key (useRosterWrites, workbench/autosave/autosave.ts), and outlive this panel. Saved
// is read from there, so it is the sandbox's answer, never the moment the write was asked for; a refusal stays said,
// this panel opened again included, until the next change, which is its retry.
const written = computed(() => autosaveOf(personWriteKey(email)));
// What each answer is called on screen, for a change made elsewhere to one the reader changed too.
const ACCESS_FIELDS = new Map([
    [`manage`, () => t(`sandbox.sandboxAccess.accessSection`)],
    [`profile`, () => t(`sandbox.accessProfiles.title`)],
    [`tools`, () => t(`sandbox.accessProfiles.tools`)],
    [`assistants`, () => t(draft.value.agents === `chat` ? `sandbox.accessProfiles.assistants` : `sandbox.assistantRole.title`)],
    [`agents`, () => t(`sandbox.sandboxAccess.agentsSection`)],
    [`lands`, () => t(`sandbox.sandboxAccess.homeLands`)],
    [`areas`, () => t(`sandbox.sandboxAccess.seeSection`)],
    [`edit`, () => t(`sandbox.sandboxAccess.editSection`)],
    [`manages`, () => t(`sandbox.sandboxAccess.rightsSection`)],
    [`aiAccounts`, () => t(`sandbox.sandboxAccess.aiAccountsSection`)],
    [`credentials`, () => t(`sandbox.sandboxAccess.reachSection`)],
    [`emailSignIn`, () => t(`sandbox.sandboxAccess.signInWithCode`)],
]);
// A refusal is said by the tab (`notice`); what this panel says itself is a change of the reader's that replaced one
// made elsewhere.
const panelNotice = computed(() => notice ?? clashNotice(written.value, (field) => ACCESS_FIELDS.get(field)?.() ?? field));
// The grant last handed on, so a change that comes back to it (a switch flipped twice) sends nothing new.
let handed = JSON.stringify(draftGrant(email, initial));
watch(draft, () => {
    const grant = JSON.stringify(draftGrant(email, draft.value));
    if (problem.value !== undefined || (grant === handed && written.value === undefined)) {
        return;
    }
    handed = grant;
    emit(`save`, email, draft.value, held);
});
// Closing the panel sends what still waits at once rather than a moment later.
onBeforeUnmount(() => void flushAutosave(personWriteKey(email)));

// The daemon's row the draft stands on and its revision: the one it opened on, moved whenever the roster brings this
// person back changed, a save of this panel's included. Every save sends their whole grant from the draft, so a draft
// left as it opened would hand back, at the next change here, what another manager, a second window or an agent changed
// meanwhile. The answers this panel has not changed follow the roster (workbench/autosave/rebase.ts); the ones it changed
// keep their value. The roster holding the row already, only what this panel changed on top of it is left to hand on:
// a draft that only followed it hands on nothing, and one carrying a change of its own hands it on again, rebased, in
// place of the write still waiting. A save names the revision when it goes, so one made from a row since replaced is
// moved onto the row as stored instead of taking it back (revisionWrite.ts).
const held: Held<AccessDraft> = { standing: { base: initial, revision } };
watch(
    () => [initial, revision] as const,
    ([stored, at]) => {
        const { base } = held.standing;
        held.standing = { base: stored, revision: at };
        if (sameDraft(stored, base)) {
            return;
        }
        const moved = rebasedDraft(stored, base, draft.value);
        handed = JSON.stringify(draftGrant(email, stored));
        if (!sameDraft(moved, draft.value)) {
            draft.value = moved;
        }
    },
);

// What the panel says of its own state, beside the address: held back, on its way, or what the daemon holds.
interface SaveStatus {
    readonly text: string;
    readonly tone: `muted` | `success` | `warning`;
}
const status = computed((): SaveStatus => {
    if (problem.value !== undefined || notice !== undefined || written.value?.state === `failed`) {
        return { text: t(`sandbox.sandboxAccess.notSaved`), tone: `warning` };
    }
    if (busy || (written.value !== undefined && written.value.state !== `clashed`)) {
        return { text: t(`sandbox.sandboxAccess.saving`), tone: `muted` };
    }
    return { text: t(`sandbox.sandboxAccess.saved`), tone: `success` };
});

// The rights a way of working cannot carry go with the move: none for chatting or home only, no AI accounts of their
// own with agents off.
const answer = (change: Answers): void =>
    set(change.agents === undefined ? change : { ...change, manages: rightsFor(change.agents, draft.value.manages) });

// An assistant wearing a role that has an access spends what that access allows, in place of these answers of theirs
// (sandbox-contract `assistantRoleOf`), so what they would spend is asked on the role instead.
const spends = computed(() => {
    const role = assistantRoleOf(draft.value);
    return drivesAgents(draft.value.agents ?? `run`) && (role === undefined || profilesHolding(profiles.value, role).length === 0);
});

// ACCESS: managing the sandbox is every other answer at once, so it is the first thing asked rather than a switch found
// after the rest has been set up by hand. The answers below are kept while it is on, so turning it off again gives them back;
// a person who managed from the start comes down to running agents across the workspace.
// Coming down with nothing to come back to hands over no rights either: each is a part of the sandbox given on purpose.
// What their conversations spend is not part of managing: the AI accounts and connections picked carry across either way,
// so "full access, but only on these accounts" is one switch away from what was just picked. A reach with nothing picked
// (where a new person starts) is not carried up: nobody choosing full access means "and no connections".
const beforeManage = ref<AccessDraft>();
const pickManage = (on: boolean): void => {
    const { credentials, aiAccounts } = draft.value;
    if (on) {
        beforeManage.value = draft.value;
        const nothing = credentials !== undefined && credentials.capabilities.length === 0 && credentials.secrets.length === 0;
        set({ manage: true, profile: undefined, credentials: nothing ? undefined : credentials });
        return;
    }
    const back = beforeManage.value;
    // A profile's own answers come back whole; answers of their own keep what was picked while they managed.
    const spend = back?.profile === undefined ? { credentials, aiAccounts } : {};
    set(
        back === undefined
            ? { manage: false, agents: `run`, areas: undefined, edit: undefined, manages: undefined }
            : { ...back, ...spend, emailSignIn: draft.value.emailSignIn, manage: false },
    );
};

type Level = `custom` | `full`;
const fullHeld = computed(() => bounds.locked === undefined && !bounds.full);
const LEVELS = computed(() => [
    {
        value: `custom` as const,
        label: t(`sandbox.sandboxAccess.accessCustom`),
        title: { title: t(`sandbox.sandboxAccess.tipCustomTitle`), note: t(`sandbox.sandboxAccess.tipCustomNote`) },
    },
    {
        value: `full` as const,
        label: t(`sandbox.sandboxAccess.accessFull`),
        // Not theirs to grant when People & access is all they hold; the hover card says whose it is. A panel read-only
        // whole holds every choice still already, the one picked included, so this one is not dimmed a second time.
        disabled: fullHeld.value,
        title: { title: t(`sandbox.sandboxAccess.tipFullTitle`), note: fullHeld.value ? t(`sandbox.sandboxAccess.tipFullLockedNote`) : t(`sandbox.sandboxAccess.tipFullNote`) },
    },
]);
// Full access said in the same words the custom answers use, so the reader sees what it hands over before picking it:
// every part custom access hands out one at a time, their own access included, and every setting.
// What their conversations spend is not in it: those two are still pickers, asked below it.
const FULL = computed(() => [
    { label: t(`sandbox.sandboxAccess.agentsSection`), value: t(`sandbox.sandboxAccess.fullAgentsValue`) },
    { label: t(`sandbox.sandboxAccess.seeSection`), value: t(`sandbox.sandboxAccess.wholeWorkspace`) },
    { label: t(`sandbox.sandboxAccess.editSection`), value: t(`sandbox.sandboxAccess.editEverything`) },
    { label: t(`sandbox.sandboxAccess.rightsSection`), value: t(`sandbox.sandboxAccess.fullRightsValue`) },
    { label: t(`sandbox.sandboxAccess.fullSettings`), value: t(`sandbox.sandboxAccess.fullSettingsValue`) },
]);
// Read-only for the person editing, and why, in one quiet line: their own access, or a Full access person's.
const locked = computed(() => bounds.locked !== undefined);
const lockLine = computed(() =>
    bounds.locked === undefined ? undefined : bounds.locked === `own` ? t(`sandbox.sandboxAccess.lockedOwn`) : t(`sandbox.sandboxAccess.lockedFull`),
);
// Whether a full-access person is held to some of what the sandbox spends: said once, since a terminal (part of full
// access) still reaches the whole box, and whoever grants it should know the limit is a rule for people they trust.
const fullButLimited = computed(() => draft.value.manage && (draft.value.aiAccounts !== undefined || draft.value.credentials !== undefined));

const fullOpen = ref<AccessFacet>();
const confirmingRemove = ref(false);
const signInId = useId();
</script>

<template>
    <section class="flex flex-col gap-5 rounded-xl bg-card p-4 shadow-sm md:p-5" :aria-label="email">
        <!-- The person as their card draws them, so a long address gives way the same way here; the presses about them
             (send the invite again, take access away) sit after it and drop under it when the panel is narrow. -->
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
            <PersonCard
                :email="email"
                :line="pending ? t(`sandbox.sandboxAccess.invitePending`) : t(`sandbox.sandboxAccess.member`)"
                :avatar="36"
                flush
                class="min-w-48 flex-1"
            />
            <div class="ml-auto flex shrink-0 items-center gap-1">
                <span
                    v-if="bounds.locked === undefined"
                    class="mr-1 flex items-center gap-1 text-xs"
                    :class="{ 'text-success': status.tone === `success`, 'text-warning': status.tone === `warning`, 'text-muted': status.tone === `muted` }"
                    role="status"
                >
                    <Icon v-if="status.tone === `success`" name="check" class="text-2xs" />{{ status.text }}
                </span>
                <template v-if="confirmingRemove">
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="confirmingRemove = false" />
                    <Button tier="accent" :label="t(`sandbox.sandboxAccess.removeAccess`)" size="small" tone="danger" :loading="busy" @click="emit(`remove`, email)" />
                </template>
                <template v-else>
                    <Button v-if="pending" :label="t(`sandbox.sandboxAccess.resend`)" size="small" tier="quiet" :disabled="busy" @click="emit(`resend`, email)">
                        <template #icon><Icon name="send" /></template>
                    </Button>
                    <Button v-if="bounds.locked === undefined" :label="t(`ui.action.remove`)" size="small" tier="quiet" tone="danger" :disabled="busy" @click="confirmingRemove = true">
                        <template #icon><Icon name="trash" /></template>
                    </Button>
                </template>
            </div>
        </div>

        <Notice v-if="panelNotice" :of="panelNotice" />
        <p v-else-if="problem !== undefined" class="text-xs text-warning">{{ PROBLEM_LINES[problem]() }}</p>
        <p v-if="lockLine" class="text-xs text-muted">{{ lockLine }}</p>

        <!-- Read-only for whoever may not change it: every answer stays drawn, and a disabled fieldset holds every control
             in it still, as an organisation's lock does (OrgHeldSection.vue). -->
        <fieldset :disabled="locked" class="flex min-w-0 flex-col gap-5">
            <Section :label="t(`sandbox.sandboxAccess.accessSection`)">
                <SegmentedControl
                    wrap
                    :model-value="draft.manage ? `full` : `custom`"
                    :options="LEVELS"
                    :class="{ 'opacity-60': locked }"
                    @update:model-value="(level: Level) => pickManage(level === `full`)"
                />
            </Section>

            <Section v-if="profilesAvailable && !draft.manage" :label="t(`sandbox.accessProfiles.title`)">
                <Picker
                    :model-value="draft.profile ?? ``"
                    :options="profileOptions"
                    variant="input"
                    :disabled="locked"
                    :aria-label="t(`sandbox.accessProfiles.title`)"
                    @update:model-value="chooseProfile"
                />
            </Section>
            <template v-if="draft.manage">
                <dl class="flex flex-col gap-2">
                    <div v-for="row in FULL" :key="row.label" class="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
                        <dt class="shrink-0 text-xs text-muted sm:w-44 sm:text-sm">{{ row.label }}</dt>
                        <dd class="text-sm text-content">{{ row.value }}</dd>
                    </div>
                </dl>

                <SurfaceGround>
                    <RowGroup>
                        <AccessRows v-model:open="fullOpen" :answers="draft" :facets="FULL_FACETS" :readonly="locked" person @change="set" />
                    </RowGroup>
                </SurfaceGround>

                <p v-if="fullButLimited" class="text-xs text-muted">{{ t(`sandbox.sandboxAccess.fullLimitNote`) }}</p>
            </template>
            <!-- Someone's shared access is read here and changed where it is shared. -->
            <AccessAnswers v-else-if="chosenProfile" :answers="chosenProfile" :spends="spends" readonly />
            <AccessAnswers v-else-if="draft.profile === undefined" :answers="draft" :spends="spends" :person="email" :readonly="locked" @change="answer" />

            <!-- Beside their own answers or a profile alike: rights are handed to a person, never through a profile. -->
            <PersonRights
                v-if="advanced && !draft.manage"
                :agents="draft.agents ?? `run`"
                :manages="draft.manages"
                :grantable="bounds.rights"
                @change="(manages) => set({ manages })"
            />

            <div v-if="advanced" class="-mx-1 flex flex-col border-t border-line-subtle pt-3">
                <div class="flex items-center gap-3 px-1 py-1.5">
                    <label :for="signInId" class="flex min-w-0 flex-1 cursor-pointer flex-col">
                        <span class="text-sm text-content">{{ t(`sandbox.sandboxAccess.signInWithCode`) }}</span>
                        <span class="text-xs text-muted">{{ t(`sandbox.sandboxAccess.signInWithCodeNote`) }}</span>
                    </label>
                    <ToggleSwitch
                        :input-id="signInId"
                        :model-value="draft.emailSignIn"
                        :disabled="locked"
                        class="ui-switch-sm shrink-0"
                        @update:model-value="(on: boolean) => set({ emailSignIn: on })"
                    />
                </div>
            </div>
        </fieldset>
    </section>
</template>
