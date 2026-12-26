<!-- HOW THIS SANDBOX RUNS (settings `mode`, @intentic/constants sandbox-mode.ts), the first of the Overview's facts: hands-off,
     where Intentic handles the code, or hands-on, where the reader does. For a maintainer (settings writes are maintainer
     and up at the daemon) "Change" opens the question the sandbox was made with, anchored to the row, with what the switch
     would change said under the pick before Save. Below maintainer the row is read only. Absent on a daemon whose settings
     predate the mode, which would drop the field. -->
<script setup lang="ts">
import type { SandboxMode } from "@intentic/constants";
import { Button, Notice, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useTemplateRef, watch } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import { modeSwitchLines, useSandboxMode } from "../../../../models/sandbox/mode/useSandboxMode";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import ModeChoice from "../../../../parts/sandbox/ModeChoice.vue";
import ModeHint from "../hints/ModeHint.vue";
import { useOrgPolicy } from "../../../../client/sandbox/access/useOrgPolicy";
import OverviewSettingRow from "../row/OverviewSettingRow.vue";
import OverviewValue from "../row/OverviewValue.vue";

const t = useT();
const { canShip } = useTier();
// The mode is one of the agent's settings: where the organisation holds those, the row is read by everyone.
const { policy, modeOf } = useOrgPolicy();
const heldBy = computed(() => (modeOf(`agent`) === `open` ? undefined : policy.value?.orgName));
const canChange = computed(() => canShip.value && heldBy.value === undefined);
const { mode, settings, switchTo, saving, refusal } = useSandboxMode();

const advanced = usePageAdvanced();
const answer = computed(() =>
    mode.value === `hands-off`
        ? { name: t(`sandbox.mode.handsOff.name`), line: t(`sandbox.mode.handsOff.line`) }
        : { name: t(`sandbox.mode.handsOn.name`), line: t(`sandbox.mode.handsOn.line`) },
);

const open = ref(false);
const value = useTemplateRef<InstanceType<typeof OverviewValue>>(`value`);
const draft = ref<SandboxMode>(`hands-on`);
// Each opening starts from what the sandbox runs as now, so a pick abandoned with Cancel is not waiting next time.
watch(open, (opened) => {
    if (opened && mode.value !== undefined) {
        draft.value = mode.value;
    }
});
const lines = computed(() => (mode.value === undefined ? [] : modeSwitchLines(mode.value, draft.value, settings.value?.rules ?? [], settings.value?.turnBreaks)));

const save = async (): Promise<void> => {
    if (await switchTo(draft.value)) {
        open.value = false;
    }
};
</script>

<template>
    <OverviewSettingRow
        v-if="mode !== undefined"
        data-setting="overview-mode"
        :icon="mode === `hands-off` ? `sparkles` : `user`"
        :label="t(`sandbox.mode.howItRuns`)"
    >
        <template #hint><ModeHint /></template>
        <OverviewValue
            ref="value"
            :text="answer.name"
            :gloss="advanced ? undefined : answer.line"
            :mark="canChange ? `pencil` : undefined"
            :verb="t(`sandbox.sandboxOverview.change`)"
            @click="open = canChange"
        >
            <template v-if="heldBy !== undefined" #aside>{{ t(`common.access.short.org`, { org: heldBy }) }}</template>
        </OverviewValue>
        <template v-if="canChange">
            <!-- The question heads the panel on both: the sheet's title on a phone, the panel's first line on a desktop. -->
            <ResponsiveOverlay
                v-model="open"
                :anchor="value?.pressed ?? undefined"
                :header="t(`sandbox.mode.question`)"
                side="bottom"
                cross="start"
                panel-class="w-pop"
                padded
                titled
            >
                <template #default="{ titleId }">
                    <div class="flex flex-col gap-3" data-sandbox-mode-editor>
                        <ModeChoice v-model="draft" :labelled-by="titleId ?? ``" />
                        <ul v-if="lines.length > 0" class="flex list-disc flex-col gap-1 pl-4 text-xs text-muted">
                            <li v-for="line in lines" :key="line">{{ line }}</li>
                        </ul>
                        <Notice v-if="refusal" :of="refusal" />
                        <div class="flex items-center justify-end gap-2 border-t border-line-subtle pt-3">
                            <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="open = false" />
                            <Button tier="accent" :label="t(`ui.action.save`)" size="small" :loading="saving" :disabled="draft === mode || saving" @click="save" />
                        </div>
                    </div>
                </template>
            </ResponsiveOverlay>
        </template>
    </OverviewSettingRow>
</template>
