<!-- Platform navigation for the approvals queue, bounded by how many platforms a workspace posts to, not by queue length. -->
<script lang="ts">
import type { IconName } from "@intentic/extension-ui";

export interface ApprovalScope {
    /** A platform id, `actions` for action rows; `` spells everything, so the URL omits the parameter. */
    readonly key: string;
    readonly label: string;
    /** Brand slug from the posting capability's catalog; absent with no connector installed, or for actions. */
    readonly logo?: string;
    /** A glyph for the rows that are not a platform: everything, actions, held automations. */
    readonly icon?: IconName;
    readonly total: number;
    /** Waiting for the reader: to say yes, or to clear what stopped it. */
    readonly waiting: number;
    readonly failed: number;
}
</script>

<script setup lang="ts">
import { BrandMark, type NavGroup, NavRail, Picker, type PickerOptions, Row, SkeletonRows, useDevice, useRailMemory } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "./i18n.js";

const { all, scopes, reading = false } = defineProps<{
    /** The pinned everything row: the state the rail returns to. */
    all: ApprovalScope;
    /** One row per platform the queue holds, plus the actions row when it holds any. */
    scopes: readonly ApprovalScope[];
    /** The queue is still being read: the counts and the slices are placeholders. */
    reading?: boolean;
}>();

const selected = defineModel<string>({ required: true });

// Last slice worked, kept across visits, checked against current slices so an emptied one won't reopen blank.
const picked = useRailMemory(`approvals.scope`, selected, () => scopes.map((scope) => scope.key));

// Single unlabelled group: a heading here would name a distinction the rail doesn't make.
// None while the queue is read, so the rail's `#empty` draws the slices' placeholders instead.
const groups = computed<NavGroup<ApprovalScope>[]>(() => (reading ? [] : [{ key: `scopes`, items: [...scopes] }]));

// The row's number is what the reader owes there, and there is none when they owe nothing. Until 2026-12-28 it was the slice's
// whole size in the ink of what waits, so ten finished items with one to approve read as eleven to approve.
const owed = (scope: ApprovalScope): number => scope.waiting + scope.failed;
const tone = (scope: ApprovalScope): string => (scope.failed > 0 ? `text-danger` : `text-warning`);

// A `v-tooltip` card, typed here since the extension does not depend on the kit that declares `Tip`.
interface CountTip {
    readonly title: string;
    readonly rows: readonly { label: string; value: number | string; tone?: "warning" | "danger" }[];
}
// Hover card for the row's number: failed first, then waiting, then the slice's plain size; a zero row is left out.
const note = (scope: ApprovalScope): CountTip => ({
    title: scope.label,
    rows: [
        { label: t(`approvalsView.failed`), value: scope.failed > 0 ? scope.failed : ``, tone: `danger` },
        { label: t(`approvalRail.waiting`), value: scope.waiting > 0 ? scope.waiting : ``, tone: `warning` },
        { label: t(`approvalRail.total`), value: scope.total },
    ],
});

const { mobile } = useDevice();

const owedWords = (scope: ApprovalScope): string | undefined => (owed(scope) === 0 ? undefined : t(`approvalRail.waitingCount`, { count: owed(scope) }, owed(scope)));
// Same model as the rail, what waits as a quiet description; brand marks come via the Picker's `#icon` slot.
const options = computed<PickerOptions<string>>(() => [
    { options: [{ value: ``, label: all.label, description: owedWords(all), icon: all.icon }] },
    {
        label: t(`approvalRail.slices`),
        options: scopes.map((scope) => ({ value: scope.key, label: scope.label, description: owedWords(scope), icon: scope.icon })),
    },
]);
const scopeOf = (value: string | undefined): ApprovalScope | undefined => scopes.find((scope) => scope.key === value);
</script>

<template>
    <Picker
        v-if="mobile"
        v-model="picked"
        :options="options"
        :aria-label="t(`approvalRail.approvalSlice`)"
        :header="t(`approvalRail.show`)"
        class="w-full text-xs"
    >
        <template #icon="{ option }">
            <BrandMark v-if="scopeOf(option?.value)?.logo" :size="16" :name="option?.label ?? ``" :logo="scopeOf(option?.value)?.logo" />
            <Icon v-else-if="option?.icon !== undefined" :name="option.icon" class="shrink-0 text-xs text-muted" aria-hidden="true" />
            <BrandMark v-else-if="option?.value" :size="16" :name="option.label" />
        </template>
    </Picker>

    <NavRail v-else :aria-label="t(`approvalRail.approvalSlices`)" :groups="groups">
        <!-- Ungrouped so it can't be pushed out of reach: this is the state the rail always returns to. -->
        <template #pinned>
            <Row
                as="button"
                density="dense"
                :icon="all.icon"
                :title="all.label"
                :selected="picked === ``"
                class="rounded-md"
                @click="picked = ``"
            >
                <template #meta>
                    <span v-if="reading" class="skeleton block h-2.5 w-3" aria-hidden="true" />
                    <span v-else-if="owed(all) > 0" v-tooltip.bottom="note(all)" :class="tone(all)">{{ owed(all) }}</span>
                </template>
            </Row>
        </template>

        <!-- Gap, not divider: the slices' own `flex flex-col gap-0.5`, at the rail's dense tier. -->
        <template v-if="reading" #empty>
            <div class="flex flex-col gap-0.5"><SkeletonRows :rows="3" density="dense" /></div>
        </template>

        <!-- The platform's own brand mark, the same object its posts lead with, so a slice and its posts are recognised together. -->
        <template #row="{ item: scope }">
            <Row
                :key="scope.key"
                as="button"
                density="dense"
                :icon="scope.icon"
                :title="scope.label"
                :selected="picked === scope.key"
                class="rounded-md"
                @click="picked = scope.key"
            >
                <template v-if="scope.icon === undefined" #lead="{ mark }"><BrandMark :size="mark" :name="scope.label" :logo="scope.logo" /></template>
                <template v-if="owed(scope) > 0" #meta>
                    <span v-tooltip.bottom="note(scope)" :class="tone(scope)">{{ owed(scope) }}</span>
                </template>
            </Row>
        </template>
    </NavRail>
</template>
