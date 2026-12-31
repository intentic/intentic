<!-- Where a pull request stands, fact by fact. What its section already says of every one there (that it merges cleanly) is
     left out. -->
<script setup lang="ts">
import { StandsAs, type StatusVariant } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "./i18n.js";
import type { PullFacts } from "./wire";

const { pull } = defineProps<{ pull: PullFacts }>();

interface Fact {
    readonly label: string;
    readonly word: string;
    // How it stands, for one that is a state.
    readonly tone?: StatusVariant;
}

const CHECKS = { success: `success`, failure: `danger`, pending: `warning`, none: `neutral` } as const;
const REVIEW = { approved: `success`, "changes-requested": `warning`, required: `neutral` } as const;
const MERGEABLE = { conflicting: `danger`, unknown: `neutral` } as const;

const facts = computed<readonly Fact[]>(() => [
    { label: t(`evidence.branch`), word: t(`evidence.branchInto`, { head: pull.head, base: pull.base }) },
    { label: t(`evidence.checks`), word: t(`evidence.checksState.${pull.checks}`), tone: CHECKS[pull.checks] },
    ...(pull.review === `none` ? [] : [{ label: t(`evidence.review`), word: t(`evidence.reviewState.${pull.review}`), tone: REVIEW[pull.review] }]),
    ...(pull.reviewers.length === 0 ? [] : [{ label: t(`evidence.reviewers`), word: pull.reviewers.join(`, `) }]),
    ...(pull.mergeable === `mergeable` ? [] : [{ label: t(`evidence.mergeable`), word: t(`evidence.mergeableState.${pull.mergeable}`), tone: MERGEABLE[pull.mergeable] }]),
]);
</script>

<template>
    <!-- One wrapping line where it stands over what was written, a column of its own beside it. -->
    <dl class="flex flex-wrap gap-x-4 gap-y-1.5 text-xs @3xl:grid @3xl:grid-cols-facts">
        <div v-for="fact in facts" :key="fact.label" class="flex min-w-0 items-baseline gap-1.5 @3xl:contents">
            <dt class="shrink-0 text-muted">{{ fact.label }}</dt>
            <dd class="min-w-0 wrap-anywhere text-content">
                <StandsAs v-if="fact.tone" :tone="fact.tone" :word="fact.word" capital />
                <template v-else>{{ fact.word }}</template>
            </dd>
        </div>
    </dl>
</template>
