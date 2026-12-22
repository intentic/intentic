<!-- What the phone says about itself beyond its rules being met: the day's use, apps coming and going, notifications with certain words. -->
<script setup lang="ts">
import type { PhoneReport } from "@intentic/sandbox-contract/schemas/phone-rules";
import { DisclosureRow, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { appNames, type PhoneApp } from "../../models/phone-rules/phoneApps";
import { noticesWords } from "../../models/phone-rules/phoneRuleWords";
import NoticesEditor from "./NoticesEditor.vue";

const t = useT();
const { report, manages, told } = defineProps<{ report: PhoneReport; manages: boolean; told: readonly PhoneApp[] }>();
const emit = defineEmits<{ write: [report: PhoneReport] }>();

const open = ref(false);
const notices = computed(() => (report.notices === undefined ? undefined : noticesWords(report.notices, appNames(told))));

const writeNotices = (next: PhoneReport[`notices`]): void => {
    open.value = false;
    const { notices: _was, ...rest } = report;
    emit(`write`, next === undefined ? rest : { ...rest, notices: next });
};
</script>

<template>
    <RowGroup :label="t(`phoneRules.report.title`)">
        <!-- Sent whatever is switched below: what the rules themselves are for. -->
        <Row icon="lock">
            <template #title>{{ t(`phoneRules.report.always`) }}</template>
            <template v-if="manages" #meta>{{ t(`phoneRules.report.alwaysOn`) }}</template>
        </Row>
        <template v-if="manages">
            <Row icon="usage" :title="t(`phoneRules.report.usage`)">
                <template #control>
                    <ToggleSwitch
                        :model-value="report.usage"
                        :aria-label="t(`phoneRules.report.usage`)"
                        @update:model-value="(usage: boolean) => emit(`write`, { ...report, usage })"
                    />
                </template>
            </Row>
            <Row icon="download" :title="t(`phoneRules.report.apps`)">
                <template #control>
                    <ToggleSwitch
                        :model-value="report.apps"
                        :aria-label="t(`phoneRules.report.apps`)"
                        @update:model-value="(apps: boolean) => emit(`write`, { ...report, apps })"
                    />
                </template>
            </Row>
            <DisclosureRow
                v-model:open="open"
                body="drawer"
                icon="envelope"
                :title="t(`phoneRules.report.notices`)"
                :description="notices ?? t(`phoneRules.report.noticesNone`)"
            >
                <template #below>
                    <NoticesEditor :notices="report.notices" :told="told" @save="writeNotices" @cancel="open = false" />
                </template>
            </DisclosureRow>
        </template>
        <template v-else>
            <Row v-if="report.usage" icon="usage" :title="t(`phoneRules.report.usage`)" />
            <Row v-if="report.apps" icon="download" :title="t(`phoneRules.report.apps`)" />
            <Row v-if="notices !== undefined" icon="envelope" :title="t(`phoneRules.report.notices`)" :description="notices" />
        </template>
    </RowGroup>
</template>
