<!-- Who carries the phone and who answers for it: whose it is, whether it is managed (asked before either way), and the code that lets it go. -->
<script setup lang="ts">
import { agentsRunCommands } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { PhoneRulesConfig, PhoneRulesFacts } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, ConfirmDialog, CopyButton, Notice, type NoticeModel, Picker, Row, RowGroup, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { useMembers } from "../../client/sandbox/useMembers";
import { useAccessProfiles } from "../../models/sandbox/access/useAccessProfiles";
import { phoneKeptFrom, withPhone } from "../../models/phone-rules/assistantReach";
import { releasing } from "../../models/phone-rules/holding";
import { here, page } from "../../lib/routes/links";
import ExposedReason from "./ExposedReason.vue";

const t = useT();
const { phone, config, held, manager, manages, readCode } = defineProps<{
    phone: string;
    config: PhoneRulesConfig;
    held: PhoneRulesFacts | undefined;
    /** Who manages it, by name, while it is managed. */
    manager: string | undefined;
    manages: boolean;
    readCode: () => Promise<string | undefined>;
}>();
const emit = defineEmits<{ user: [user: string | undefined]; managed: [managed: boolean] }>();

const { members, owner } = useMembers({ enabled: () => manages });
const { profiles, save } = useAccessProfiles();

// The owner's phone is the one that names nobody.
const OWNER = ``;
const people = computed(() => {
    const listed = members.value.map((member) => member.email);
    const user = config.user;
    const known = user === undefined || user === owner.value || listed.includes(user) ? listed : [...listed, user];
    return [
        { value: OWNER, label: owner.value ?? t(`phoneRules.manage.owner`) },
        ...known.filter((email) => email !== owner.value).map((email) => ({ value: email, label: email })),
    ];
});
const user = computed(() => (config.user === undefined || config.user === owner.value ? OWNER : config.user));

// Let go from here and not heard by the phone yet: it is managed until then, and the code is still the way to free it by hand.
const letting = computed(() => releasing({ config, held }));

const answered = computed((): string | undefined => {
    if (letting.value) {
        return t(`phoneRules.holding.releasing`);
    }
    if (!config.managed || held === undefined) {
        return undefined;
    }
    return held.management === `accepted`
        ? t(`phoneRules.manage.accepted`)
        : held.management === `declined`
          ? t(`phoneRules.manage.declined`)
          : t(`phoneRules.manage.pending`);
});

const carrier = computed(() => members.value.find((each) => each.email.toLowerCase() === config.user?.toLowerCase()));
// Whose agents would make switching it on a refusal; one already managed says so above, over the whole page.
const exposes = computed(() =>
    !config.managed && carrier.value !== undefined && agentsRunCommands(carrier.value, profiles.value) ? carrier.value.email : undefined,
);

// The phone's card is kept from their agents by an access: one press where it is the access of the role their assistant wears.
const kept = computed(() => (carrier.value === undefined ? undefined : phoneKeptFrom(carrier.value, profiles.value, phone)));
const reachFailure = ref<NoticeModel>();
const letReach = async (): Promise<void> => {
    if (kept.value?.by !== `role`) {
        return;
    }
    const { origin: _origin, ...profile } = kept.value.profile;
    reachFailure.value = undefined;
    try {
        await save.mutateAsync(withPhone(profile, phone));
    } catch (error) {
        reachFailure.value = noticeFrom(error, t(`sandbox.accessProfiles.saveFailed`));
    }
};

// The person who carries it is told by whom.
const title = computed(() =>
    config.managed && manager !== undefined
        ? t(`phoneRules.manage.managedBy`, { manager })
        : config.managed || letting.value
          ? t(`phoneRules.manage.managed`)
          : t(`phoneRules.manage.notManaged`),
);

// Which way the switch was pressed, until it is confirmed or left.
const asked = ref<`on` | `off`>();
const confirm = (): void => {
    emit(`managed`, asked.value === `on`);
    asked.value = undefined;
    code.value = undefined;
};

const code = ref<string>();
const reveal = async (): Promise<void> => {
    code.value = await readCode();
};
</script>

<template>
    <RowGroup :label="manages ? t(`phoneRules.manage.title`) : t(`phoneRules.manage.titleUser`)">
        <template v-if="manages">
            <Row icon="user" :title="t(`phoneRules.manage.user`)">
                <template v-if="kept !== undefined && carrier !== undefined" #description>
                    <span data-phone-kept>{{ t(`phoneRules.manage.kept`, { person: carrier.email }) }}&#32;</span>
                    <button
                        v-if="kept.by === `role` && kept.profile.origin !== `org`"
                        type="button"
                        :class="ui.textButton()"
                        :disabled="save.isPending.value"
                        @click="letReach"
                    >
                        {{ t(`phoneRules.manage.letReach`) }}
                    </button>
                    <RouterLink v-else :to="here(page.sandboxSettings(`access`, { query: { open: carrier.email } }))" class="whitespace-nowrap text-link hover:underline">{{
                        t(`phoneRules.manage.openAccess`)
                    }}</RouterLink>
                </template>
                <template #control>
                    <Picker
                        variant="ghost"
                        :model-value="user"
                        :options="people"
                        label-class="truncate"
                        class="max-w-48"
                        :aria-label="t(`phoneRules.manage.user`)"
                        @update:model-value="(picked) => emit(`user`, picked === OWNER ? undefined : picked)"
                    />
                </template>
            </Row>
            <Row icon="shield" :title="t(`phoneRules.manage.managed`)">
                <template v-if="exposes !== undefined || answered !== undefined" #description>
                    <span v-if="answered !== undefined" class="block">{{ answered }}</span>
                    <ExposedReason v-if="exposes !== undefined" :person="exposes" />
                </template>
                <template #control>
                    <!-- It stands where it was pressed while that is being confirmed, and goes back with a Cancel. -->
                    <ToggleSwitch
                        :disabled="exposes !== undefined"
                        :model-value="asked === undefined ? config.managed : asked === `on`"
                        :aria-label="t(`phoneRules.manage.managed`)"
                        @update:model-value="(on: boolean) => (asked = on ? `on` : `off`)"
                    />
                </template>
            </Row>
            <Row v-if="config.managed || letting" icon="key" :title="t(`phoneRules.manage.code`)" :description="t(`phoneRules.manage.codeUse`)">
                <template #control>
                    <Button v-if="code === undefined" size="small" tier="quiet" :label="t(`phoneRules.manage.show`)" @click="reveal" />
                    <span v-else class="flex items-center gap-1 font-mono text-sm tabular-nums text-content"
                        >{{ code }}<CopyButton :text="code"
                    /></span>
                </template>
            </Row>
        </template>
        <Row
            v-else
            icon="shield"
            :title="title"
            :description="
                letting
                    ? t(`phoneRules.holding.releasing`)
                    : config.managed
                      ? t(`phoneRules.manage.managedUser`)
                      : t(`phoneRules.manage.notManagedUser`)
            "
        />
    </RowGroup>

    <ConfirmDialog
        :open="asked !== undefined"
        :destructive="false"
        :header="asked === `off` ? t(`phoneRules.manage.letGo`) : t(`phoneRules.manage.start`)"
        :description="asked === `off` ? t(`phoneRules.manage.letGoMeans`) : t(`phoneRules.manage.startMeans`)"
        :confirm-label="asked === `off` ? t(`phoneRules.manage.letGoConfirm`) : t(`phoneRules.manage.startConfirm`)"
        @confirm="confirm"
        @cancel="asked = undefined"
    />
</template>
