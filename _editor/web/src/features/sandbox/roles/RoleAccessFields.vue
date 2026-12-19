<script setup lang="ts">
import { fenceCovers } from "@intentic/sandbox-contract/policy/fence-paths";
import { roleHome } from "@intentic/sandbox-contract/policy/role-home";
import { type AccessProfile, type AccessProfileEntry, AccessProfileSchema } from "@intentic/sandbox-contract/schemas/access-profiles";
import { Button, Notice, type NoticeModel, Picker, SectionHeader, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { selfMember, useMembers } from "../../../client/sandbox/useMembers";
import { idFromName } from "../../../lib/idFromName";
import { accessPath } from "../../../models/sandbox/sandboxNav";
import { roleBoundsWords } from "../../../models/sandbox/roles/roleBounds";
import { useAccessProfiles } from "../../../models/sandbox/access/useAccessProfiles";
import { useAreas } from "../../../models/sandbox/access/useAreas";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import { useExtensions } from "../../../models/extensions/useExtensions";
import FolderPicker from "../../../parts/sandbox/FolderPicker.vue";
import { areaName } from "../access/folders/useFolderAreas";
import ProfileAnswers from "../access/profiles/ProfileAnswers.vue";
import { useServices } from "../access/profiles/useServices";
import RoleAccessExplainer from "./RoleAccessExplainer.vue";

// A role's Access tab: where a conversation wearing it opens, and what it may reach, changed here. What a role may reach
// is never written on the card (which sits in the workspace, where a conversation could edit it): it is the access that
// lists the card in `roles` (schemas/access-profiles.ts), on the history volume beside the roster
// (docs/architecture/access.md). So this tab edits that access in place: its folders, connections, AI accounts and
// tools, saved to it, with whoever else holds it named first, since a change here reaches them too. A role no access
// holds reaches what the people it works for may, and "Limit it" gives it an access of its own, named after it. Until
// 2026-12-19 the limits were changed on Access ▸ Profiles alone, so one card was edited across two pages.

const { roleId, startIn } = defineProps<{ roleId: string; startIn: string[] }>();
const emit = defineEmits<{ "update:startIn": [folders: string[]] }>();
const t = useT();

// Who can talk to this role, read off where it opens: a person holds folders, and the ones covering the role's home are
// what hand it over (policy/role-home.ts). Nobody picks roles per person, so this line is the only place the consequence
// of a starting folder is visible while it is being chosen.
const { areas } = useAreas();
const reachedBy = computed<string[]>(() => {
    const home = roleHome({ workspace: startIn[0] === undefined ? {} : { startIn: startIn[0] } });
    return areas.value.filter((area) => fenceCovers(area.folders, home)).map(areaName);
});

const { available, profiles, save } = useAccessProfiles();
const { holds, tier } = useAccess();
const self = selfMember();
const { roles } = useRoles();
const { members } = useMembers({ enabled: available });
const { services } = useServices();
const holding = computed<AccessProfileEntry[]>(() => profiles.value.filter((profile) => profile.roles?.includes(roleId) === true));

// The one limit the bounds phrase cannot name: which extensions' tools and skills a profile keeps, by the names their
// tiles carry (an id no installed extension has stays as written). Nothing when the profile leaves every enabled one.
const { extensions: installed } = useExtensions();
const extensionsWords = (profile: AccessProfileEntry): string | undefined => {
    const named = profile.tools?.extensions;
    if (named === undefined) {
        return undefined;
    }
    if (named.length === 0) {
        return t(`sandbox.roleAccess.noExtensions`);
    }
    const names = named.map((id) => installed.value.find((extension) => extension.id === id)?.manifest.name ?? id);
    return t(`sandbox.roleAccess.extensions`, { names: names.join(`, `) });
};
const boundsOf = (profile: AccessProfileEntry): string =>
    [roleBoundsWords([profile]), extensionsWords(profile)].filter((words) => words !== undefined).join(` · `);
// An organisation's access is read-only here: it can hold a card, but nobody in this sandbox changes it or moves a card
// onto or off it.
const fromOrg = computed(() => holding.value.filter((profile) => profile.origin === `org`));
const own = computed(() => holding.value.filter((profile) => profile.origin !== `org`));
const runsPeople = computed(() => holds(`people`) && supportsRoute(`accessProfiles.save`));
const mayMove = computed(() => runsPeople.value && fromOrg.value.length === 0 && own.value.length <= 1);
// The one access edited here: the sandbox's own that alone holds the card, unless it is the one the reader's own access
// comes from, which only the owner or Full access changes (the daemon refuses it, access-profiles.routes.ts).
const ownProfile = computed(() => (tier.value === `owner` || tier.value === `maintainer` ? undefined : self.value?.profile));
const edited = computed<AccessProfileEntry | undefined>(() =>
    mayMove.value && own.value.length === 1 && own.value[0]?.id !== ownProfile.value ? own.value[0] : undefined,
);

const NONE = ``;
const options = computed(() => [
    { value: NONE, label: t(`sandbox.roleAccess.noProfile`) },
    ...profiles.value.filter((profile) => profile.origin !== `org`).map((profile) => ({ value: profile.id, label: profile.label ?? profile.id })),
]);
const picked = computed(() => own.value[0]?.id ?? NONE);

// Who else a change here reaches: the people, bots and other roles holding the same access.
const sharedWith = computed<string[]>(() => {
    const profile = edited.value;
    if (profile === undefined) {
        return [];
    }
    return [
        ...members.value.filter((person) => person.profile === profile.id).map((person) => person.email),
        ...services.value.filter((service) => service.profile === profile.id).map((service) => service.label ?? service.id),
        ...roles.value.filter((role) => role.id !== roleId && profile.roles?.includes(role.id) === true).map((role) => role.label ?? role.id),
    ];
});

const failure = ref<NoticeModel | undefined>(undefined);
const stored = (profile: AccessProfileEntry): AccessProfile => {
    const { origin: _origin, ...rest } = profile;
    return rest;
};
// Off every access of the sandbox's own that lists it, onto the one picked: two writes at most, the second only once
// the first is in, so a refusal never leaves the card on two.
const pick = async (id: string | undefined): Promise<void> => {
    failure.value = undefined;
    const next = id ?? NONE;
    try {
        for (const profile of own.value.filter((entry) => entry.id !== next)) {
            await save.mutateAsync({ ...stored(profile), roles: (profile.roles ?? []).filter((role) => role !== roleId) });
        }
        const target = profiles.value.find((profile) => profile.id === next && profile.origin !== `org`);
        if (target !== undefined && target.roles?.includes(roleId) !== true) {
            await save.mutateAsync({ ...stored(target), roles: [...(target.roles ?? []), roleId] });
        }
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.roleAccess.moveFailed`));
    }
};

// A card no access holds gets one of its own, named after it and limiting nothing yet: its answers then show here.
const limit = async (): Promise<void> => {
    failure.value = undefined;
    const role = roles.value.find((entry) => entry.id === roleId);
    const taken = new Set(profiles.value.map((profile) => (profile.label ?? profile.id).toLowerCase()));
    let label = role?.label ?? roleId;
    for (let n = 2; taken.has(label.toLowerCase()); n += 1) {
        label = `${role?.label ?? roleId} ${n}`;
    }
    try {
        await save.mutateAsync({ id: idFromName(label, profiles.value.map((profile) => profile.id), `access`), label, roles: [roleId] });
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.roleAccess.moveFailed`));
    }
};

// Its answers, changed here and saved as one: a save rewrites every person holding it, so a run of picks is one write.
const draft = ref<AccessProfile>();
watch(
    () => (edited.value === undefined ? undefined : JSON.stringify(stored(edited.value))),
    (now) => {
        draft.value = now === undefined ? undefined : AccessProfileSchema.parse(JSON.parse(now));
    },
    { immediate: true },
);
const dirty = computed(() => edited.value !== undefined && draft.value !== undefined && JSON.stringify(draft.value) !== JSON.stringify(stored(edited.value)));
// A fence admitting nothing reaches nothing, which nobody means; the daemon's own schema decides the rest.
const valid = computed(
    () => draft.value !== undefined && AccessProfileSchema.safeParse(draft.value).success && (draft.value.areas === undefined || draft.value.areas.length > 0),
);
const submit = async (): Promise<void> => {
    if (draft.value === undefined || !valid.value || save.isPending.value) {
        return;
    }
    failure.value = undefined;
    try {
        await save.mutateAsync(draft.value);
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.accessProfiles.saveFailed`));
    }
};
const discard = (): void => {
    draft.value = edited.value === undefined ? undefined : stored(edited.value);
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <div class="flex flex-col gap-1">
            <SectionHeader :label="t(`sandbox.roleForm.startsIn`)" />
            <FolderPicker
                :model-value="startIn"
                :label="t(`sandbox.roleForm.startsIn`)"
                :placeholder="t(`sandbox.roleForm.wholeWorkspace`)"
                @update:model-value="(folders: string[]) => emit(`update:startIn`, folders)"
            />
            <span class="text-2xs text-subtle">{{
                reachedBy.length === 0 ? t(`sandbox.roleForm.reachedByNobody`) : t(`sandbox.roleForm.reachedBy`, { areas: reachedBy.join(`, `) })
            }}</span>
            <span class="text-xs text-subtle">{{ t(`sandbox.roleForm.everySessionWorksIn`) }}</span>
        </div>

        <div class="flex flex-col gap-3" data-role-reach>
            <SectionHeader :label="t(`sandbox.roleAccess.heldTo`)">
                <template #info>
                    <RoleAccessExplainer />
                </template>
                <template v-if="dirty" #actions>
                    <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" :disabled="save.isPending.value" @click="discard" />
                    <Button
                        :label="t(`ui.action.save`)"
                        size="small"
                        tier="accent"
                        :disabled="!valid || save.isPending.value"
                        :loading="save.isPending.value"
                        @click="submit"
                    />
                </template>
            </SectionHeader>
            <!-- Read where the access cannot be: someone below Full access without People & access. -->
            <p v-if="!available" class="m-0 text-xs text-subtle">{{ t(`sandbox.roleAccess.unreadable`) }}</p>
            <template v-else>
                <label v-if="mayMove" class="flex max-w-xl items-center justify-between gap-3 text-sm">
                    <span>{{ t(`sandbox.roleAccess.pick`) }}</span>
                    <Picker
                        :model-value="picked"
                        :options="options"
                        :disabled="save.isPending.value"
                        :aria-label="t(`sandbox.roleAccess.pick`)"
                        variant="input"
                        @update:model-value="pick"
                    />
                </label>

                <!-- Its access, changed here; whoever else holds it is named first, since the change reaches them too. -->
                <template v-if="edited !== undefined && draft !== undefined">
                    <p v-if="sharedWith.length > 0" class="m-0 text-xs text-warning" data-shared-with>
                        {{ t(`sandbox.roleAccess.sharedWith`, { names: sharedWith.join(`, `) }) }}
                    </p>
                    <ProfileAnswers :profile="draft" holder="role" :disabled="save.isPending.value" @change="draft = $event" />
                </template>

                <!-- Several, or an organisation's: what each allows, changed where it is shared. -->
                <ul v-else-if="holding.length > 0" class="m-0 flex list-none flex-col gap-1 p-0">
                    <li v-for="profile in holding" :key="profile.id" class="flex items-baseline gap-2 text-sm">
                        <span class="font-medium text-content">{{ profile.label ?? profile.id }}</span>
                        <span class="text-xs text-subtle">{{ boundsOf(profile) }}</span>
                        <span v-if="profile.origin === `org`" class="text-xs text-subtle">{{ t(`sandbox.accessProfiles.org`) }}</span>
                    </li>
                </ul>
                <div v-else class="flex flex-wrap items-center justify-between gap-3">
                    <p class="m-0 text-xs text-subtle">{{ t(`sandbox.roleAccess.none`) }}</p>
                    <Button
                        v-if="runsPeople"
                        :label="t(`sandbox.roleAccess.limit`)"
                        size="small"
                        tier="boring"
                        :disabled="save.isPending.value"
                        :loading="save.isPending.value"
                        @click="limit"
                    />
                </div>
                <p v-if="!runsPeople" class="m-0 text-xs text-subtle">{{ t(`sandbox.roleAccess.readOnly`) }}</p>
                <RouterLink v-else-if="edited === undefined && holding.length > 0" :to="accessPath(`shared`)" :class="ui.textButton({ tone: `quiet` })">{{
                    t(`sandbox.roleAccess.editProfiles`)
                }}</RouterLink>
            </template>
            <Notice v-if="failure !== undefined" :of="failure" />
        </div>
    </div>
</template>
