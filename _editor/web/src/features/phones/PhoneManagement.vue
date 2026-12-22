<!-- Who carries the phone and who answers for it: whose it is, whether it is managed (asked before either way), and the code that lets it go. -->
<script setup lang="ts">
import { memberRunsCommands } from "@intentic/sandbox-contract/schemas/members";
import type { PhoneRulesConfig, PhoneRulesFacts } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, ConfirmDialog, CopyButton, Picker, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { useMembers } from "../../client/sandbox/useMembers";
import { releasing } from "../../models/phone-rules/holding";
import ExposedReason from "./ExposedReason.vue";

const t = useT();
const { config, held, manager, manages, readCode } = defineProps<{
    config: PhoneRulesConfig;
    held: PhoneRulesFacts | undefined;
    /** Who manages it, by name, while it is managed. */
    manager: string | undefined;
    manages: boolean;
    readCode: () => Promise<string | undefined>;
}>();
const emit = defineEmits<{ user: [user: string | undefined]; managed: [managed: boolean] }>();

const { members, owner } = useMembers({ enabled: () => manages });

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

// Whose agents would make switching it on a refusal; one already managed says so above, over the whole page.
const exposes = computed(() => {
    const member = config.managed ? undefined : members.value.find((each) => each.email.toLowerCase() === config.user?.toLowerCase());
    return member !== undefined && memberRunsCommands(member) ? member.email : undefined;
});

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
