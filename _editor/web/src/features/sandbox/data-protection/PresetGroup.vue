<script setup lang="ts">
import type { Measure, PresetItem } from "@intentic/sandbox-contract/schemas/compliance";
import { Button, ConfirmDialog, Notice, type NoticeModel, Row, RowGroup, RowNote, StatusBadge } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import Checkbox from "primevue/checkbox";
import { computed, ref } from "vue";
import { useAccess } from "../../../client/sandbox/access/useAccess";
import HintedTitle from "./HintedTitle.vue";
import PresetExplainer from "./PresetExplainer.vue";
import { deletesRecords, keyOf, presetLabel, presetValue, type Recommendation, statusTone } from "./dataProtection";
import { usePreset } from "./useCompliance";

// The public-office preset's changes, each filed under the protection it switches and applied together after a
// confirmation. Under Secure they are Recommended: ticked to start with, Apply the step's one bright button. Under
// Comfort they are Stricter settings: the same list with nothing ticked and a plain Apply (useRecommends.ts). Applying
// is Full access's (the daemon's floor): anybody else reads the same list, with the ticks and Apply held.

const { entries, recommends } = defineProps<{ entries: readonly Recommendation[]; recommends: boolean }>();

const t = useT();
const access = useAccess();
const mayApply = computed(() => access.can(`compliance.applyPreset`));
// Said once it is known, so the owner never reads that somebody else applies these while their access loads.
const othersApply = computed(() => access.known.value && !mayApply.value);
const { items, error: presetError, apply } = usePreset();

const name = computed(() => (recommends ? t(`sandbox.dataProtection.recommended`) : t(`sandbox.dataProtection.stricter`)));
const changeable = computed(() => entries.flatMap((entry) => entry.changes));

// Recommended, every change starts ticked and unticking is the deliberate act; on offer, ticking is.
const chosen = ref<Set<string>>();
const picked = computed<ReadonlySet<string>>(() => chosen.value ?? new Set(recommends ? changeable.value.map((item) => item.id) : []));
const toggle = (item: PresetItem, on: boolean): void => {
    const next = new Set(picked.value);
    if (on) {
        next.add(item.id);
    } else {
        next.delete(item.id);
    }
    chosen.value = next;
};
const pickedItems = computed(() => changeable.value.filter((item) => picked.value.has(item.id)));

const confirming = ref(false);
const outcome = ref<NoticeModel>();
const applyPicked = async (): Promise<void> => {
    confirming.value = false;
    outcome.value = undefined;
    try {
        const result = await apply.mutateAsync(pickedItems.value.map((item) => item.id));
        chosen.value = undefined;
        const done: NoticeModel = { tone: `success`, title: t(`sandbox.dataProtection.applied`, { count: result.applied.length }, result.applied.length) };
        outcome.value =
            result.skipped.length === 0 ? done : { ...done, detail: t(`sandbox.dataProtection.skipped`, { count: result.skipped.length }, result.skipped.length) };
    } catch (error) {
        outcome.value = noticeFrom(error, t(`sandbox.dataProtection.couldntApply`));
    }
};

// A shortened period deletes what is past it, which changing the setting back does not undo.
const description = computed(() => {
    const effect = t(`sandbox.dataProtection.confirmDescription`);
    return pickedItems.value.some(deletesRecords) ? `${effect} ${t(`sandbox.dataProtection.confirmDeletes`)}` : effect;
});

const nameOf = (measure: Measure): string => t(`sandbox.dataProtection.measure.${keyOf(measure.id)}.name`);
const whatOf = (measure: Measure): string => t(`sandbox.dataProtection.measure.${keyOf(measure.id)}.what`);
const statusOf = (measure: Measure): string => t(`sandbox.dataProtection.status.${measure.status}`);
const reasonOf = (item: PresetItem): string => t(`sandbox.dataProtection.unavailable.${keyOf(item.id)}`);
</script>

<template>
    <div v-if="presetError || outcome || entries.length > 0 || recommends" class="flex flex-col gap-6">
        <Notice v-if="presetError" :of="{ tone: `danger`, title: t(`sandbox.dataProtection.couldntReadPreset`), detail: presetError }" />
        <Notice v-if="outcome" :of="outcome" />

        <RowGroup v-if="entries.length > 0" :label="name">
            <template #info>
                <PresetExplainer :recommends :name />
            </template>
            <!-- The group's own action, in its header like every other group's: it does what the ticks below say, and the
                 dialog it opens lists them before anything changes. -->
            <template #actions>
                <Button
                    :tier="recommends ? `accent` : `boring`"
                    size="small"
                    :disabled="!mayApply || pickedItems.length === 0"
                    :loading="apply.isPending.value"
                    :label="pickedItems.length === 0 ? t(`ui.action.apply`) : t(`sandbox.dataProtection.apply`, { count: pickedItems.length }, pickedItems.length)"
                    @click="confirming = true"
                />
            </template>
            <RowNote v-if="othersApply" :label="t(`sandbox.dataProtection.fullAccessApplies`)" />
            <Row v-for="entry in entries" :key="entry.measure.id" indent>
                <template #title><HintedTitle :title="nameOf(entry.measure)">{{ whatOf(entry.measure) }}</HintedTitle></template>
                <template #control>
                    <StatusBadge :variant="statusTone(entry.measure.status, recommends)" :label="statusOf(entry.measure)" size="xs" />
                </template>
                <template #below>
                    <!-- The unticked box's edge, named here: Comfort starts with every box unticked, and the light look's own edge
                         resolves to nothing (`--color-surface-300` is dropped from the build as unused). -->
                    <div class="flex flex-col gap-1.5 [--p-checkbox-border-color:var(--color-line-strong)]">
                        <label v-for="item in entry.changes" :key="item.id" class="flex cursor-pointer items-start gap-2 text-xs">
                            <Checkbox
                                :model-value="picked.has(item.id)"
                                binary
                                size="small"
                                :disabled="!mayApply"
                                :input-id="`preset-${item.id}`"
                                @update:model-value="(on: unknown) => toggle(item, on === true)"
                            />
                            <span>
                                <span class="text-content">{{ presetLabel(item) }}:</span>
                                <span class="px-1 text-muted">{{ presetValue(item, item.current) }} →</span>
                                <span class="font-medium text-content">{{ presetValue(item, item.proposed) }}</span>
                            </span>
                        </label>
                        <p v-for="item in entry.unavailable" :key="item.id" class="text-xs text-muted">{{ presetLabel(item) }}: {{ reasonOf(item) }}</p>
                    </div>
                </template>
            </Row>
        </RowGroup>
        <Notice v-else-if="recommends && items !== undefined" tone="success">{{ t(`sandbox.dataProtection.nothingToChange`) }}</Notice>

        <ConfirmDialog
            :open="confirming"
            :header="t(`sandbox.dataProtection.confirmHeader`)"
            :description="description"
            :confirm-label="t(`sandbox.dataProtection.apply`, { count: pickedItems.length }, pickedItems.length)"
            :destructive="false"
            :items="pickedItems"
            size="md"
            @cancel="confirming = false"
            @confirm="applyPicked"
        >
            <template #item="{ item }">{{ presetLabel(item) }}: {{ presetValue(item, item.current) }} → {{ presetValue(item, item.proposed) }}</template>
        </ConfirmDialog>
    </div>
</template>
