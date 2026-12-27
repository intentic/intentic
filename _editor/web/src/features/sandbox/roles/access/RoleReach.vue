<script setup lang="ts">
import { type AccessProfile, type AccessProfileEntry, AccessProfileSchema } from "@intentic/sandbox-contract/schemas/access-profiles";
import { Await, Button, Notice, type NoticeModel, Picker, type PickerGroup, Row, RowGroup, RowNote, SkeletonRows } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { selfMember } from "../../../../client/sandbox/useMembers";
import { idFromName } from "../../../../lib/idFromName";
import { heldReach } from "../../../../models/sandbox/access/heldReach";
import { useAccessProfiles } from "../../../../models/sandbox/access/useAccessProfiles";
import { profilesHolding, roleBoundsWords } from "../../../../models/sandbox/roles/roleBounds";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";
import SandboxOutdatedNotice from "../../../../parts/sandbox/SandboxOutdatedNotice.vue";
import { useOperation } from "../../../../workbench/operations/operations";
import { type AccessAnswers, type AccessFacet, accessProblem, PROBLEM_LINES, ROLE_FACETS } from "../../access/answers/accessAnswers";
import AccessRows from "../../access/answers/AccessRows.vue";
import RoleAccessExplainer from "../RoleAccessExplainer.vue";
import HolderFaces, { type Holder } from "./HolderFaces.vue";

// WHAT A ROLE MAY REACH, AND THE ONE CONTROL OVER WHAT HOLDS IT. The limits are never written on the card (which sits in
// the workspace, where a conversation could edit it): they are the access listing the card in `roles`
// (schemas/access-profiles.ts), on the history volume beside the roster. The first row picks which: none, limits of its
// own, or an access others share, whose faces stand beside it. Under it, what that leaves the role, a row per kind of
// thing (access/answers/AccessRows.vue), each changed where it is read. With no access yet the rows change just the
// same: the first limit saved makes one of the role's own.
// A save reaches everyone holding the access, so changes gather into one draft and go as one write on Save, never as
// they are made.

const { roleId } = defineProps<{ roleId: string }>();
const t = useT();

const { available, loaded, profiles, save, hold: holdRole } = useAccessProfiles();
const { holds, tier } = useAccess();
const self = selfMember();
const { roles } = useRoles();

const holding = computed(() => profilesHolding(profiles.value, roleId));
const own = computed(() => holding.value.filter((profile) => profile.origin !== `org`));
const several = computed(() => own.value.length > 1);

// Why the reach is read here and not changed. An organisation's access is nobody's here to change, nor to move a card
// onto or off; one the reader's own access comes from is only the owner's or Full access's (the daemon refuses it,
// access-profiles.routes.ts).
type Hold = `rights` | `outdated` | `org` | `yours`;
const ownProfile = computed(() => (tier.value === `owner` || tier.value === `maintainer` ? undefined : self.value?.profile));
const hold = computed<Hold | undefined>(() => {
    if (!holds(`people`)) {
        return `rights`;
    }
    if (!supportsRoute(`accessProfiles.hold`)) {
        return `outdated`;
    }
    if (own.value.length < holding.value.length) {
        return `org`;
    }
    return own.value.some((profile) => profile.id === ownProfile.value) ? `yours` : undefined;
});

// An access of the role's own, named after it and limiting nothing yet: what the rows change until there is one.
const fresh = computed<AccessProfile>(() => {
    const name = roles.value.find((role) => role.id === roleId)?.label ?? roleId;
    const taken = new Set(profiles.value.map((profile) => (profile.label ?? profile.id).toLowerCase()));
    let label = name;
    for (let n = 2; taken.has(label.toLowerCase()); n += 1) {
        label = `${name} ${n}`;
    }
    return {
        id: idFromName(
            label,
            profiles.value.map((profile) => profile.id),
            `access`,
        ),
        label,
        roles: [roleId],
    };
});
// What the rows change; held to several, there is no one access to change until one is picked.
const base = computed<AccessProfile | undefined>(() =>
    hold.value === undefined && !several.value ? AccessProfileSchema.parse(own.value[0] ?? fresh.value) : undefined,
);

// Who else a change here reaches: the people, bots and other roles holding the same access.
const sharers = computed<Holder[]>(() =>
    several.value
        ? []
        : (own.value[0]?.holders ?? [])
              .filter(({ kind, id }) => kind !== `role` || id !== roleId)
              .map(({ kind, id, name }) => (kind === `role` ? { kind, key: id, name, role: { id, label: name } } : { kind, key: id, name })),
);

const open = ref<AccessFacet>();
const failure = ref<NoticeModel>();

/* ITS LIMITS, CHANGED IN THE ROWS AND SAVED AS ONE. */

const draft = ref<AccessProfile>();
const said = (access: AccessProfile | undefined): string | undefined => (access === undefined ? undefined : JSON.stringify(access));
watch(
    () => said(base.value),
    () => {
        draft.value = base.value === undefined ? undefined : { ...base.value };
    },
    { immediate: true },
);
const dirty = computed(() => said(draft.value) !== said(base.value));
const problem = computed(() => (draft.value === undefined ? undefined : accessProblem(draft.value, undefined)));
const change = (next: AccessAnswers): void => {
    if (draft.value !== undefined) {
        draft.value = { ...draft.value, ...next };
    }
};
const submit = async (): Promise<void> => {
    if (draft.value === undefined || problem.value !== undefined || pending.value) {
        return;
    }
    failure.value = undefined;
    moving.dismiss();
    try {
        await save.mutateAsync({ next: draft.value, from: own.value[0] });
        open.value = undefined;
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.accessProfiles.saveFailed`));
    }
};
const discard = (): void => {
    failure.value = undefined;
    moving.dismiss();
    draft.value = base.value === undefined ? undefined : { ...base.value };
};

/* WHICH ACCESS HOLDS IT: one control over none, its own, and the ones others share. */

const NONE = `none`;
const ITS_OWN = `own`;
const SEVERAL = `several`;
const accessValue = (id: string): string => `access:${id}`;
const nameOf = (profile: AccessProfileEntry): string => profile.label ?? profile.id;
const alone = computed(() => own.value.length === 1 && sharers.value.length === 0);
// A first limit being made is already one of its own, so the control says so before it is saved.
const picked = computed(() => {
    if (several.value) {
        return SEVERAL;
    }
    return own.value[0] !== undefined ? accessValue(own.value[0].id) : dirty.value ? ITS_OWN : NONE;
});
const options = computed((): PickerGroup[] => {
    const offer = (profile: AccessProfileEntry, icon: `lock` | `users`) => ({
        value: accessValue(profile.id),
        label: nameOf(profile),
        icon,
        description: roleBoundsWords([profile]),
        disabled: profile.id === ownProfile.value,
    });
    const held = alone.value ? own.value[0] : undefined;
    const shared = profiles.value.filter((profile) => profile.origin !== `org` && profile.id !== held?.id);
    return [
        {
            options: [
                ...(several.value ? [{ value: SEVERAL, label: own.value.map(nameOf).join(` + `), icon: `lock` as const }] : []),
                { value: NONE, label: t(`sandbox.roleAccess.noProfile`), icon: `unlock` },
                held === undefined ? { value: ITS_OWN, label: t(`sandbox.roleAccess.itsOwn`), icon: `lock` } : offer(held, `lock`),
            ],
        },
        ...(shared.length === 0 ? [] : [{ label: t(`sandbox.accessProfiles.title`), options: shared.map((profile) => offer(profile, `users`)) }]),
    ];
});

// In the operations ledger, since limits of its own are two writes and this tab may close between them.
const moving = useOperation(() => `access/roles/${roleId}/holder`);
// The sandbox moves a role in one write. Limits of its own start as a copy of the ones it had, holding it beside them
// before the move takes it off, so no moment (nor a refused second write) has it reach more than it did.
const pick = async (value: string | undefined): Promise<void> => {
    if (value === undefined || value === picked.value || moving.busy.value) {
        return;
    }
    failure.value = undefined;
    const first = value === ITS_OWN && own.value.length === 0;
    const copy = value === ITS_OWN ? { ...fresh.value, ...heldReach(own.value) } : undefined;
    const profile = copy?.id ?? profiles.value.find((entry) => accessValue(entry.id) === value)?.id;
    const run = await moving.run({
        what: t(`sandbox.roleAccess.moving`, { name: roles.value.find((role) => role.id === roleId)?.label ?? roleId }),
        failed: t(`sandbox.roleAccess.moveFailed`),
        // The control shows the new access where it was picked; a refusal is said wherever the reader has gone.
        quietWhen: () => true,
        task: async () => {
            if (copy !== undefined) {
                await save.mutateAsync({ next: copy });
            }
            if (!first) {
                await holdRole.mutateAsync({ role: roleId, profile });
            }
        },
    });
    if (first && run?.state === `done`) {
        open.value = `folders`;
    }
};
const pending = computed(() => save.isPending.value || moving.busy.value);
const refusal = computed(() => failure.value ?? moving.failure.value);

// What the rows draw: the draft as it is being made, else everything holding the role taken together.
const reach = computed<AccessAnswers>(() => draft.value ?? heldReach(holding.value));
// Who holds it besides the role, in the row's one line; their faces stand beside the control.
const line = computed(() => {
    if (several.value) {
        return t(`sandbox.roleAccess.several`);
    }
    if (sharers.value.length > 0) {
        return t(`sandbox.roleAccess.sharedWith`, { names: sharers.value.map((holder) => holder.name).join(`, `) });
    }
    return picked.value === NONE ? t(`sandbox.roleAccess.asPeople`) : t(`sandbox.roleAccess.onlyThis`);
});
</script>

<template>
    <!-- Read where the access cannot be: someone below Full access without People & access. -->
    <RowGroup v-if="!available" :label="t(`sandbox.roleAccess.heldTo`)" data-role-reach>
        <template #info><RoleAccessExplainer /></template>
        <RowNote icon="lock">{{ t(`sandbox.roleAccess.unreadable`) }}</RowNote>
    </RowGroup>
    <Await v-else :of="loaded" imprint="sandbox.role-reach">
        <template #fallback>
            <RowGroup :label="t(`sandbox.roleAccess.heldTo`)" role="status" aria-busy="true"><SkeletonRows :rows="4" description meta /></RowGroup>
        </template>
        <template #failed="{ error, retry }">
            <RowGroup :label="t(`sandbox.roleAccess.heldTo`)">
                <RowNote variant="block"><Notice :of="{ tone: `danger`, title: t(`sandbox.roleAccess.couldntRead`), detail: error }" :retry /></RowNote>
            </RowGroup>
        </template>

        <RowGroup :label="t(`sandbox.roleAccess.heldTo`)" data-role-reach>
            <template #info><RoleAccessExplainer /></template>

            <!-- Which access holds it, and the control over that. -->
            <Row
                v-if="own.length === holding.length"
                icon="shield"
                :title="t(`sandbox.roleAccess.pick`)"
                :description="line"
                :data-shared-with="sharers.length > 0 ? `` : undefined"
            >
                <template v-if="sharers.length > 0" #meta><HolderFaces :holders="sharers" :limit="3" /></template>
                <template #control>
                    <Picker
                        v-if="hold === undefined"
                        :model-value="picked"
                        :options="options"
                        :disabled="pending || dirty"
                        :aria-label="t(`sandbox.roleAccess.pick`)"
                        variant="input"
                        class="max-w-64 text-xs"
                        @update:model-value="pick"
                    />
                    <span v-else class="text-sm text-muted">{{
                        own.length === 0 ? t(`sandbox.roleAccess.noProfile`) : own.map(nameOf).join(` + `)
                    }}</span>
                </template>
            </Row>
            <!-- An organisation's: each by name, and under them what they leave the role together. -->
            <template v-else>
                <Row
                    v-for="profile in holding"
                    :key="profile.id"
                    :icon="profile.origin === `org` ? `users` : `shield`"
                    :title="nameOf(profile)"
                    :description="profile.origin === `org` ? t(`sandbox.accessProfiles.org`) : roleBoundsWords([profile])"
                />
            </template>

            <AccessRows v-model:open="open" :answers="reach" :facets="ROLE_FACETS" :readonly="draft === undefined" :disabled="pending" @change="change" />

            <RowNote v-if="hold === `rights`" icon="lock">{{ t(`sandbox.roleAccess.readOnly`) }}</RowNote>
            <RowNote v-else-if="hold === `yours`" icon="lock">{{ t(`sandbox.accessProfiles.readOnlyOwn`) }}</RowNote>
            <RowNote v-else-if="hold === `outdated`" variant="block"><SandboxOutdatedNotice :missing="t(`sandbox.roleAccess.outdated`)" /></RowNote>

            <!-- Unsaved limits, and whose they are besides the role's: the faces again where the press is. -->
            <RowNote v-if="dirty || refusal !== undefined" variant="block">
                <div class="flex flex-col gap-3">
                    <Notice v-if="refusal !== undefined" :of="refusal" />
                    <div v-if="dirty" class="flex flex-wrap items-center justify-end gap-2" data-role-reach-save>
                        <span v-if="problem !== undefined" class="mr-auto text-xs text-warning">{{ PROBLEM_LINES[problem]() }}</span>
                        <span v-else-if="sharers.length > 0" class="mr-auto flex items-center gap-2 text-xs text-warning">
                            <HolderFaces :holders="sharers" />{{ t(`sandbox.roleAccess.changesToo`) }}
                        </span>
                        <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" :disabled="pending" @click="discard" />
                        <Button
                            :label="t(`ui.action.save`)"
                            size="small"
                            tier="accent"
                            :disabled="problem !== undefined || pending"
                            :loading="save.isPending.value"
                            @click="submit"
                        />
                    </div>
                </div>
            </RowNote>
        </RowGroup>
    </Await>
</template>
