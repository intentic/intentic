<!-- The repositories the board reads, as a rail: every one at once (pinned), then each by what it owes the reader. -->
<script lang="ts">
import type { IconName } from "@intentic/extension-ui";

export interface RepoScope {
    /** A repository's folder in the workspace; `` is every repository, so the URL leaves the parameter out. */
    readonly key: string;
    readonly label: string;
    readonly icon: IconName;
    /** What waits on the reader there (owed.ts). */
    readonly owed: number;
    readonly open: number;
    /** It could not be read, or a pull request's checks fail with nobody on them: the red point. */
    readonly trouble: boolean;
}
</script>

<script setup lang="ts">
import { type NavGroup, NavRail, Picker, type PickerOptions, Row, useDevice, useRailMemory } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "./i18n.js";

const { all, scopes } = defineProps<{
    /** The pinned row: every repository, the state the rail returns to. */
    all: RepoScope;
    scopes: readonly RepoScope[];
}>();

const selected = defineModel<string>({ required: true });

// The repository last worked on, kept across visits, checked against the ones read now so a repository unmapped since
// does not reopen blank.
const picked = useRailMemory(`forge-inbox.repo`, selected, () => scopes.map((scope) => scope.key));

// One unlabelled group: a heading would name a distinction the rail does not make.
const groups = computed<NavGroup<RepoScope>[]>(() => [{ key: `repos`, items: [...scopes] }]);

const tone = (scope: RepoScope): string => (scope.trouble ? `text-danger` : scope.owed > 0 ? `text-warning` : `text-subtle`);

// A `v-tooltip` card, typed here since the extension does not depend on the kit that declares `Tip`.
interface CountTip {
    readonly title: string;
    readonly rows: readonly { label: string; value: number | string; tone?: "warning" | "danger" }[];
}
const note = (scope: RepoScope): CountTip => ({
    title: scope.label,
    rows: [
        { label: t(`rail.owed`), value: scope.owed > 0 ? scope.owed : ``, tone: `warning` },
        { label: t(`rail.open`), value: scope.open },
    ],
});

const { mobile } = useDevice();

const options = computed<PickerOptions<string>>(() => [
    { options: [{ value: ``, label: all.label, description: String(all.owed), icon: all.icon }] },
    { label: t(`rail.repos`), options: scopes.map((scope) => ({ value: scope.key, label: scope.label, description: String(scope.owed), icon: scope.icon })) },
]);
</script>

<template>
    <Picker v-if="mobile" v-model="picked" :options="options" :aria-label="t(`rail.repos`)" :header="t(`rail.show`)" class="w-full text-xs" />

    <NavRail v-else :aria-label="t(`rail.repos`)" :groups="groups">
        <!-- Ungrouped so it cannot be pushed out of reach: this is the state the rail always returns to. -->
        <template #pinned>
            <Row as="button" density="dense" :icon="all.icon" :title="all.label" :selected="picked === ``" class="rounded-md" @click="picked = ``">
                <template #meta>
                    <span v-tooltip.bottom="note(all)" :class="tone(all)">{{ all.owed }}</span>
                </template>
            </Row>
        </template>

        <template #row="{ item: scope }">
            <Row :key="scope.key" as="button" density="dense" :icon="scope.icon" :title="scope.label" :selected="picked === scope.key" class="rounded-md" @click="picked = scope.key">
                <template #meta>
                    <span v-tooltip.bottom="note(scope)" :class="tone(scope)">{{ scope.owed }}</span>
                </template>
            </Row>
        </template>
    </NavRail>
</template>
