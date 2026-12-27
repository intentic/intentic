<script setup lang="ts">
import {
    type AccessHolder,
    type AccessProfile,
    type AccessProfileEntry,
    AccessProfileSchema,
    profileAccess,
} from "@intentic/sandbox-contract/schemas/access-profiles";
import { Await, Button, Icon, LeaveAsk, Notice, RoleFace, Row, RowGroup, RowNote, Section, SkeletonRows, ui, useKeptForm } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { selfMember } from "../../../../client/sandbox/useMembers";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import HintFacts from "../../../../components/hint/HintFacts.vue";
import type { RecordFact } from "../../../../components/hint/hintFacts";
import MultiPick from "../../../../components/pick/MultiPick.vue";
import { idFromName } from "../../../../lib/idFromName";
import { useAccessProfiles } from "../../../../models/sandbox/access/useAccessProfiles";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import { ACCESS_WORDS, type AccessAnswers, accessProblem, accessWord, drivesAgents, PROBLEM_LINES } from "../answers/accessAnswers";
import AccessAnswersFields from "../answers/AccessAnswers.vue";
import { useRoleReach } from "../useRoleReach";

// ACCESS ▸ SHARED ACCESS: the access several holders share, named once (stored as access profiles,
// schemas/access-profiles.ts). People, bots and roles hold one; each row says what its people do and how many hold it,
// names them on its own name, and opens on its answers, Simple or Advanced as the Access page's one switch draws it (SandboxAccess.vue).
const t = useT();
// Whoever runs people and access writes the sandbox's profiles; below Full access, never the one their own access comes
// from, which the daemon refuses (access-profiles.routes.ts), since that would let them widen it.
const { holds, tier } = useAccess();
const self = selfMember();
const runsPeople = computed(() => holds(`people`));
const ownProfile = computed(() => (tier.value === `owner` || tier.value === `maintainer` ? undefined : self.value?.profile));
const editable = (profile: AccessProfileEntry): boolean => runsPeople.value && profile.origin !== `org` && profile.id !== ownProfile.value;
const { profiles, loaded, save, remove } = useAccessProfiles();
const { roles } = useRoles();
const { talksTo } = useRoleReach();
const advanced = usePageAdvanced();
// A new one's words are kept while its writer is somewhere else. One opened off its row is not: a copy of the rights as they
// stood days ago, saved, would give back what was taken since, so left with a change in it, it asks (LeaveAsk).
const {
    words: fresh,
    open: adding,
    clear: dropFresh,
} = useKeptForm<AccessProfile>(`access.shared`, () => ({ id: ``, label: ``, agents: `off`, credentials: { capabilities: [], secrets: [] } }));
const edited = ref<{ readonly from: AccessProfileEntry; readonly was: string; profile: AccessProfile }>();
const existing = computed(() => edited.value !== undefined);
const opened = computed(() => existing.value || adding.value);
const draft = computed({
    get: () => edited.value?.profile ?? fresh.value,
    set: (profile) => {
        if (edited.value === undefined) {
            fresh.value = profile;
        } else {
            edited.value.profile = profile;
        }
    },
});
const changed = computed(() => edited.value !== undefined && JSON.stringify(edited.value.profile) !== edited.value.was);
const close = (): void => {
    if (existing.value) {
        edited.value = undefined;
    } else {
        dropFresh();
    }
};
const readonly = computed(() => (edited.value === undefined ? !runsPeople.value : !editable(edited.value.from)));
const readOnlyLine = computed(() => {
    if (edited.value?.from.origin === `org`) {
        return t(`sandbox.accessProfiles.readOnlyOrg`);
    }
    return runsPeople.value ? t(`sandbox.accessProfiles.readOnlyOwn`) : t(`sandbox.accessProfiles.readOnly`);
});
const notice = ref<ReturnType<typeof noticeFrom>>();
const busy = computed(() => save.isPending.value || remove.isPending.value);
// Who holds each, as the sandbox lists them (compat(daemon<1.481.0): one that does not says nothing of it).
const HOLDER_FACT: Readonly<Record<AccessHolder["kind"], (name: string) => RecordFact>> = {
    person: (name) => ({ icon: `user`, text: name, verbatim: true }),
    bot: (name) => ({ icon: `robot`, text: t(`sandbox.accessProfiles.heldBot`, { name }) }),
    role: (name) => ({ icon: `id-card`, text: t(`sandbox.accessProfiles.heldRole`, { name }) }),
};
const held = ({ holders }: AccessProfileEntry): string => {
    if (holders === undefined) {
        return ``;
    }
    return holders.length === 0 ? t(`sandbox.accessProfiles.noHolders`) : t(`sandbox.accessProfiles.heldBy`, { count: holders.length }, holders.length);
};
const factsOf = (profile: AccessProfileEntry): readonly RecordFact[] => [
    ...(profile.holders ?? []).map(({ kind, name }) => HOLDER_FACT[kind](name)),
    ...(profile.origin === `org` ? [{ icon: `lock`, text: t(`sandbox.accessProfiles.org`) } as const] : []),
];
const start = (profile?: AccessProfileEntry): void => {
    notice.value = undefined;
    // The new one's words, if any, wait for its own button.
    adding.value = profile === undefined;
    if (profile !== undefined) {
        const copy = AccessProfileSchema.parse(profile);
        edited.value = { from: profile, was: JSON.stringify(copy), profile: copy };
    }
};
// A profile is named, never given an id: a new one's id is folded from its name when it is saved and fixed from then on,
// so renaming it moves what everyone reads and never what a person or a service points at. The one-line purpose it once
// had is gone with the id field: the name and the access it grants say what it is.
const name = computed(() => draft.value.label?.trim() ?? ``);
const candidate = computed<AccessProfile>(() => {
    const { brief: _brief, ...profile } = draft.value;
    const id = existing.value ? profile.id : idFromName(name.value, profiles.value.map((entry) => entry.id), `profile`);
    return { ...profile, id, ...(name.value === `` ? { label: undefined } : { label: name.value }) };
});
// Two profiles by one name would be one choice in every picker that offers them.
const nameTaken = computed(
    () =>
        name.value !== `` &&
        profiles.value.some((entry) => entry.id !== candidate.value.id && (entry.label ?? entry.id).toLowerCase() === name.value.toLowerCase()),
);
const problem = computed(() => accessProblem(candidate.value, talksTo(candidate.value)));
const valid = computed(() => name.value !== `` && !nameTaken.value && problem.value === undefined && AccessProfileSchema.safeParse(candidate.value).success);
const change = (next: AccessAnswers): void => {
    draft.value = { ...draft.value, ...next };
};
// A bot's or a role's conversations spend from it however its people work, so what it reaches is asked with a role on it.
const spends = computed(() => drivesAgents(draft.value.agents ?? `run`) || (draft.value.roles ?? []).length > 0);
// The roles held to it: a conversation wearing one reaches no more than this access, whoever it works for. A card is
// listed here rather than pointing here itself, since the card sits in the workspace where a conversation could edit it.
const roleSections = computed(() => [{ key: `roles`, entries: roles.value.map((role) => ({ value: role.id, label: role.label ?? role.id })) }]);
const submit = async (): Promise<void> => {
    if (busy.value || !valid.value || readonly.value) {
        return;
    }
    notice.value = undefined;
    try {
        await save.mutateAsync({ next: candidate.value, from: edited.value?.from });
        close();
    } catch (error) {
        notice.value = noticeFrom(error, t(`sandbox.accessProfiles.saveFailed`));
    }
};
const destroy = async (id: string): Promise<void> => {
    if (busy.value) {
        return;
    }
    notice.value = undefined;
    try {
        await remove.mutateAsync(id);
    } catch (error) {
        notice.value = noticeFrom(error, t(`sandbox.accessProfiles.removeFailed`));
    }
};
</script>
<template>
    <Await :of="loaded" imprint="sandbox.access.profiles">
        <!-- Until it has been seen once: the group under its real header, a couple of profiles each with its reach under its
             name and its Edit beside it, and the button that adds one, which gives the header its height. -->
        <template #fallback>
            <RowGroup :label="t(`sandbox.accessProfiles.title`)" role="status" aria-busy="true">
                <template v-if="runsPeople && supportsRoute(`accessProfiles.save`)" #actions>
                    <Button :label="t(`sandbox.accessProfiles.add`)" size="small" tier="boring" disabled
                        ><template #icon><Icon name="plus" /></template
                    ></Button>
                </template>
                <SkeletonRows :rows="2" :lead="false" meta />
            </RowGroup>
        </template>
        <RowGroup data-setting="access-shared" :label="t(`sandbox.accessProfiles.title`)">
            <template #actions
                ><Button
                    v-if="runsPeople && supportsRoute(`accessProfiles.save`) && !opened"
                    :label="t(`sandbox.accessProfiles.add`)"
                    size="small"
                    tier="boring"
                    @click="start()"
                    ><template #icon><Icon name="plus" /></template></Button
            ></template>
            <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
            <RowNote v-if="opened" variant="block">
                <form class="flex flex-col gap-4" @submit.prevent="submit">
                    <LeaveAsk :when="changed && !readonly && !busy" @leave="close" />
                    <div class="flex flex-wrap items-center gap-2">
                        <strong class="mr-auto text-sm">{{ existing ? name || draft.id : t(`sandbox.accessProfiles.add`) }}</strong
                        ><Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" :disabled="busy" @click="close" /><Button
                            tier="accent"
                            v-if="!readonly"
                            type="submit"
                            :label="t(`ui.action.save`)"
                            size="small"
                            :disabled="!valid || busy"
                            :loading="busy"
                        />
                    </div>
                    <p v-if="readonly" class="text-sm text-muted">{{ readOnlyLine }}</p>
                    <label class="flex flex-col gap-1 text-sm"
                        >{{ t(`sandbox.accessProfiles.label`)
                        }}<input
                            v-model="draft.label"
                            :disabled="readonly"
                            required
                            maxlength="60"
                            :placeholder="t(`sandbox.accessProfiles.namePlaceholder`)"
                            :class="ui.input()"
                    /></label>
                    <p v-if="nameTaken" class="text-sm text-warning">{{ t(`sandbox.accessProfiles.nameTaken`, { name }) }}</p>
                    <AccessAnswersFields :answers="draft" :spends="spends" :readonly="readonly" :disabled="busy" @change="change" />
                    <Section v-if="advanced || (draft.roles ?? []).length > 0" :label="t(`sandbox.accessProfiles.roles`)">
                        <MultiPick
                            :sections="roleSections"
                            :picked="draft.roles ?? []"
                            :disabled="readonly || busy"
                            :aria-label="t(`sandbox.accessProfiles.roles`)"
                            :search-label="t(`sandbox.accessProfiles.roles`)"
                            @change="(ids) => (draft = { ...draft, roles: ids.length === 0 ? undefined : ids })"
                            ><template #mark="{ value, size }"
                                ><RoleFace :role="roles.find((role) => role.id === value) ?? { id: value }" :size="size" /></template
                        ></MultiPick>
                    </Section>
                    <p v-if="problem !== undefined && !readonly" class="text-sm text-warning">{{ PROBLEM_LINES[problem]() }}</p>
                </form>
            </RowNote>
            <Row v-for="profile in profiles" :key="profile.id" :title="profile.label ?? profile.id">
                <template v-if="factsOf(profile).length > 0" #hint>
                    <HintFacts :title="held(profile)" :facts="factsOf(profile)" />
                </template>
                <template #meta>
                    <Icon v-if="profile.origin === `org`" name="lock" role="img" :aria-label="t(`sandbox.accessProfiles.org`)" />
                    <span>{{ [ACCESS_WORDS[accessWord(profileAccess(profile))](), held(profile)].filter(Boolean).join(` · `) }}</span>
                </template>
                <template #control
                    ><Button
                        :label="editable(profile) ? t(`ui.action.edit`) : t(`sandbox.accessProfiles.view`)"
                        size="small"
                        tier="quiet"
                        @click="start(profile)" /><Button
                        v-if="editable(profile) && supportsRoute(`accessProfiles.remove`)"
                        :label="t(`ui.action.delete`)"
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :disabled="busy"
                        @click="destroy(profile.id)"
                /></template>
            </Row>
            <RowNote v-if="profiles.length === 0 && !opened" variant="empty">{{ t(`sandbox.accessProfiles.empty`) }}</RowNote>
        </RowGroup>
    </Await>
</template>
