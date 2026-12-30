<!-- What stands behind a failure's one sentence, each folded and one open at a time: the run's report, how earlier tries ended,
and what the item is to do; then the run itself. Most readers press none of them, so together they take one line. -->
<script setup lang="ts">
import type { ApprovalSummary, FailedTry } from "@intentic/sandbox-contract/schemas/approvals";
import { formatDayMonthTime, Icon, ui } from "@intentic/extension-ui";
import { computed, ref, useId } from "vue";
import ActionBody from "../ActionBody.vue";
import FoldedProse from "../FoldedProse.vue";
import { t } from "../i18n.js";
import RunLink from "../RunLink.vue";
import { toldOf } from "./failure";

const { item } = defineProps<{ item: ApprovalSummary }>();

type Part = "report" | "earlier" | "plan";
const open = ref<Part | undefined>(undefined);
const panel = useId();

const report = computed(() => toldOf(item).report);
// Newest first: the last one is what this try is read against.
const earlier = computed(() => (item.earlier ?? []).toReversed());
const whenOf = ({ finishedAt, startedAt }: FailedTry): string => {
    const at = finishedAt ?? startedAt;
    return at === undefined ? `` : formatDayMonthTime(at);
};
const parts = computed<readonly { readonly key: Part; readonly label: string }[]>(() => [
    ...(report.value === undefined ? [] : [{ key: `report` as const, label: t(`failure.report`) }]),
    ...(earlier.value.length === 0 ? [] : [{ key: `earlier` as const, label: t(`failure.earlier`, { count: earlier.value.length }, earlier.value.length) }]),
    // A post is on its card whole; an action the reader said yes to once is not read again unless they ask.
    ...(item.kind === `action` ? [{ key: `plan` as const, label: t(`failure.plan`) }] : []),
]);
// A part can go while it is open, as the item is carried out again.
const shown = computed(() => parts.value.find(({ key }) => key === open.value)?.key);
</script>

<template>
    <div v-if="parts.length > 0 || item.conversationId" class="flex max-w-read flex-col gap-3">
        <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <button
                v-for="part in parts"
                :key="part.key"
                type="button"
                :class="ui.textButton({ tone: `quiet` })"
                :aria-expanded="shown === part.key"
                :aria-controls="panel"
                @click="open = shown === part.key ? undefined : part.key"
            >
                {{ part.label }}
                <Icon :name="shown === part.key ? `chevron-up` : `chevron-down`" class="text-2xs" />
            </button>
            <RunLink :item="item" />
        </div>
        <div v-if="shown" :id="panel">
            <FoldedProse v-if="shown === `report` && report" :source="report" fine class="wrap-anywhere" />
            <ol v-else-if="shown === `earlier`" class="flex flex-col gap-3">
                <li v-for="(past, index) in earlier" :key="index" class="flex flex-col gap-0.5 text-sm">
                    <span class="flex flex-wrap items-baseline gap-x-3 text-xs text-muted">
                        <span class="tabular-nums">{{ whenOf(past) }}</span>
                        <RunLink :item="past" />
                    </span>
                    <span class="text-content wrap-anywhere">{{ toldOf(past).words }}</span>
                </li>
            </ol>
            <ActionBody v-else-if="item.kind === `action`" :action="item" />
        </div>
    </div>
</template>
