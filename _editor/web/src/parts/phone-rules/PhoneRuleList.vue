<!-- Phone rules as a list of plain sentences, each opened where it stands to be changed; the same for one phone's own, an organisation's, and either only read. -->
<script setup lang="ts">
import { PHONE_RULES_MAX, type PhoneRule } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Button, DisclosureRow, Icon, type IconName, Row, ROW_BLOCK_PAD, RowGroup, RowNote, useRowDensity } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { appNames, type PhoneApp } from "../../models/phone-rules/phoneApps";
import { draftOf, newDraft, type RuleDraft } from "../../models/phone-rules/ruleDraft";
import { ruleLine, ruleTitle } from "../../models/phone-rules/phoneRuleWords";
import RuleEditor from "./RuleEditor.vue";

const t = useT();

const {
    rules,
    label,
    told = [],
    editable = false,
    max = PHONE_RULES_MAX,
    pending = false,
    empty,
} = defineProps<{
    rules: readonly PhoneRule[];
    label: string;
    told?: readonly PhoneApp[];
    editable?: boolean;
    max?: number;
    /** The list is part of a form that is saved as a whole. */
    pending?: boolean;
    /** What an empty list says; the plain "No rules" without one. */
    empty?: string;
}>();
const emit = defineEmits<{ write: [rule: PhoneRule]; remove: [id: string] }>();
defineSlots<{
    /** Under a rule's own line: time given on it, a request waiting. */
    note?: (props: { rule: PhoneRule }) => unknown;
    /** What the reader may do to a rule besides changing it. */
    action?: (props: { rule: PhoneRule }) => unknown;
}>();

const tier = useRowDensity(() => undefined);
const nameOf = computed(() => appNames(told));

const GLYPHS: Readonly<Record<PhoneRule[`kind`], IconName>> = { block: `lock`, hours: `moon`, limit: `clock`, streak: `repeat` };

// One rule open at a time; a new one is written as the row it becomes, first in the list.
const open = ref<string>();
const draft = ref<RuleDraft>();

const start = (): void => {
    open.value = undefined;
    draft.value = newDraft(rules);
};
const add = (rule: PhoneRule): void => {
    draft.value = undefined;
    emit(`write`, rule);
};
const keep = (rule: PhoneRule): void => {
    open.value = undefined;
    emit(`write`, rule);
};
const remove = (id: string): void => {
    open.value = undefined;
    emit(`remove`, id);
};
</script>

<template>
    <RowGroup :label="label">
        <template v-if="editable && draft === undefined && rules.length < max" #actions>
            <Button size="small" tier="boring" :label="t(`phoneRules.list.add`)" @click="start">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>

        <div v-if="draft !== undefined">
            <Row icon="plus" :title="t(`phoneRules.list.new`)" />
            <div class="border-t border-line-subtle" :class="ROW_BLOCK_PAD[tier]">
                <RuleEditor :from="draft" :told="told" :pending="pending" @save="add" @cancel="draft = undefined" />
            </div>
        </div>

        <RowNote v-if="rules.length === 0 && draft === undefined" variant="empty">{{ empty ?? t(`phoneRules.list.empty`) }}</RowNote>

        <template v-for="rule in rules" :key="rule.id">
            <DisclosureRow
                v-if="editable"
                body="drawer"
                :icon="GLYPHS[rule.kind]"
                :open="open === rule.id"
                @update:open="(on) => (open = on ? rule.id : undefined)"
            >
                <template #title
                    ><span :class="{ 'text-muted': !rule.enabled }">{{ ruleTitle(rule, nameOf) }}</span></template
                >
                <template #description>
                    <span class="block">{{ ruleLine(rule, nameOf) }}</span>
                    <slot name="note" :rule="rule" />
                </template>
                <template #control>
                    <slot name="action" :rule="rule" />
                    <ToggleSwitch
                        :model-value="rule.enabled"
                        :aria-label="t(`phoneRules.list.switch`, { rule: ruleTitle(rule, nameOf) })"
                        @update:model-value="(enabled: boolean) => emit(`write`, { ...rule, enabled })"
                    />
                </template>
                <template #below>
                    <RuleEditor
                        :from="draftOf(rule)"
                        :told="told"
                        :pending="pending"
                        removable
                        @save="keep"
                        @cancel="open = undefined"
                        @remove="remove(rule.id)"
                    />
                </template>
            </DisclosureRow>
            <Row v-else :icon="GLYPHS[rule.kind]">
                <template #title
                    ><span :class="{ 'text-muted': !rule.enabled }">{{ ruleTitle(rule, nameOf) }}</span></template
                >
                <template #description>
                    <span class="block">{{ ruleLine(rule, nameOf) }}</span>
                    <slot name="note" :rule="rule" />
                </template>
                <template v-if="!rule.enabled" #meta>{{ t(`phoneRules.list.off`) }}</template>
                <template v-if="$slots[`action`]" #control><slot name="action" :rule="rule" /></template>
            </Row>
        </template>
    </RowGroup>
</template>
