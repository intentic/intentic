<script setup lang="ts">
import { AccessProfileSchema, profileAccess, type AccessProfile, type AccessProfileEntry } from "@intentic/sandbox-contract/schemas/access-profiles";
import { Await, Button, Icon, LeaveAsk, Notice, Row, RowGroup, RowNote, SkeletonRows, ui, useKeptForm } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { selfMember, useMembers } from "../../../../client/sandbox/useMembers";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import HintFacts from "../../../../components/hint/HintFacts.vue";
import type { RecordFact } from "../../../../components/hint/hintFacts";
import { idFromName } from "../../../../lib/idFromName";
import { ACCESS_WORDS, accessWord, draftProblem } from "../accessGrant";
import { useRoleReach } from "../useRoleReach";
import { useAccessProfiles } from "../../../../models/sandbox/access/useAccessProfiles";
import { useServices } from "../profiles/useServices";
import ProfileAnswers from "../profiles/ProfileAnswers.vue";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";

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
const { services } = useServices();
const { members } = useMembers();
const { roles } = useRoles();
const { namesOf } = useRoleReach();
// A new one's words are kept while its writer is somewhere else. One opened off its row is not: a copy of the rights as they
// stood days ago, saved, would give back what was taken since, so left with a change in it, it asks (LeaveAsk).
const {
    words: fresh,
    open: adding,
    clear: dropFresh,
} = useKeptForm<AccessProfile>(`access.shared`, () => ({ id: ``, label: ``, agents: `off`, credentials: { capabilities: [], secrets: [] } }));
const edited = ref<{ readonly was: string; profile: AccessProfile }>();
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
const stored = computed(() => (existing.value ? profiles.value.find((entry) => entry.id === draft.value.id) : undefined));
const readonly = computed(() => (stored.value === undefined ? !runsPeople.value : !editable(stored.value)));
const readOnlyLine = computed(() => {
    if (stored.value?.origin === `org`) {
        return t(`sandbox.accessProfiles.readOnlyOrg`);
    }
    return runsPeople.value ? t(`sandbox.accessProfiles.readOnlyOwn`) : t(`sandbox.accessProfiles.readOnly`);
});
const notice = ref<ReturnType<typeof noticeFrom>>();
const busy = computed(() => save.isPending.value || remove.isPending.value);
// Who holds each profile, worked out once for them all: people, then bots, then the roles the profile itself lists.
const holding = computed((): ReadonlyMap<string, readonly RecordFact[]> => {
    const held = new Map<string, RecordFact[]>(profiles.value.map((profile) => [profile.id, []]));
    for (const person of members.value) {
        held.get(person.profile ?? ``)?.push({ icon: `user`, text: person.email, verbatim: true });
    }
    for (const service of services.value) {
        held.get(service.profile ?? ``)?.push({ icon: `robot`, text: t(`sandbox.accessProfiles.heldBot`, { name: service.label ?? service.id }) });
    }
    for (const profile of profiles.value) {
        const listed = new Set(profile.roles);
        for (const role of listed.size === 0 ? [] : roles.value) {
            if (listed.has(role.id)) {
                held.get(profile.id)?.push({ icon: `id-card`, text: t(`sandbox.accessProfiles.heldRole`, { name: role.label ?? role.id }) });
            }
        }
    }
    return held;
});
const holders = (id: string): readonly RecordFact[] => holding.value.get(id) ?? [];
const held = (id: string): string => {
    const count = holders(id).length;
    return count === 0 ? t(`sandbox.accessProfiles.noHolders`) : t(`sandbox.accessProfiles.heldBy`, { count }, count);
};
const factsOf = (profile: AccessProfileEntry): readonly RecordFact[] => [
    ...holders(profile.id),
    ...(profile.origin === `org` ? [{ icon: `lock`, text: t(`sandbox.accessProfiles.org`) } as const] : []),
];
const start = (profile?: AccessProfileEntry): void => {
    notice.value = undefined;
    // The new one's words, if any, wait for its own button.
    adding.value = profile === undefined;
    if (profile !== undefined) {
        const copy = AccessProfileSchema.parse(profile);
        edited.value = { was: JSON.stringify(copy), profile: copy };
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
const valid = computed(() => {
    const profile = candidate.value;
    if (name.value === `` || nameTaken.value || !AccessProfileSchema.safeParse(profile).success) {
        return false;
    }
    return (
        draftProblem(
            { ...profileAccess(profile), emailSignIn: false, credentials: profile.credentials ?? `all`, aiAccounts: profile.aiAccounts ?? `all` },
            namesOf(profile.areas).length,
        ) === undefined &&
        (profile.agents !== `chat` || profile.assistants === undefined || profile.assistants.length > 0)
    );
});
const submit = async (): Promise<void> => {
    if (busy.value || !valid.value || readonly.value) {
        return;
    }
    notice.value = undefined;
    try {
        await save.mutateAsync(candidate.value);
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
                    <ProfileAnswers
                        :profile="draft"
                        :disabled="readonly || busy"
                        @change="draft = $event"
                    />
                    <p v-if="!valid && !readonly && !nameTaken && name !== ``" class="text-sm text-warning">{{ t(`sandbox.accessProfiles.incomplete`) }}</p>
                </form>
            </RowNote>
            <Row v-for="profile in profiles" :key="profile.id" :title="profile.label ?? profile.id">
                <template v-if="factsOf(profile).length > 0" #hint>
                    <HintFacts :title="held(profile.id)" :facts="factsOf(profile)" />
                </template>
                <template #meta>
                    <Icon v-if="profile.origin === `org`" name="lock" role="img" :aria-label="t(`sandbox.accessProfiles.org`)" />
                    <span>{{ ACCESS_WORDS[accessWord(profileAccess(profile))]() }} · {{ held(profile.id) }}</span>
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
