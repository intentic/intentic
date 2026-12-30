<!-- When agents start by themselves on what was found through the day. The board's Up next shows what waits for it. -->
<script setup lang="ts">
import type { FindingsStart } from "@intentic/sandbox-contract/schemas/findings";
import { Notice, type NoticeModel, Row, RowGroup, RowNote } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { timeFindings, useFindings } from "../../../../models/fleet/batches/useFindings";
import FindingsTime from "../../../../parts/fleet/FindingsTime.vue";

const t = useT();
const { findings } = useFindings();
const refusal = ref<NoticeModel | undefined>(undefined);
const set = async (start: FindingsStart): Promise<void> => {
    refusal.value = undefined;
    try {
        await timeFindings(start);
    } catch (error) {
        refusal.value = noticeFrom(error, t(`agents.batches.notSet`));
    }
};
</script>

<template>
    <RowGroup v-if="findings !== undefined" data-setting="agent-findings" :label="t(`sandbox.agentFindings.group`)">
        <Row icon="moon" :title="t(`agents.findingsTime.title`)">
            <template #control><FindingsTime :start="findings.start" @set="set" /></template>
        </Row>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
