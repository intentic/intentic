<script setup lang="ts">
import { DiffStat, StatusBadge, type Tip } from "@intentic/ui";
import { computed } from "vue";
import { useLayout } from "../../../workbench/window/useLayout";
import type { LineStat } from "@intentic/code-read";
import { addedIn, shownStat, weightFill } from "../../../models/workspace/changes/changeWeight";
import { useT } from "@intentic/ui/i18n";

// The +/- badge for a changed file; every surface (rows, headings, diff bar) renders through this so their
// numbers agree. Code-only by default, git's raw number is one hover away; a file with no such reading falls
// back to git's, and an all-comments change shows a 'comments' tag, not +0 −0. `of` scales the rail to this reading.

const t = useT();

const { code, additions, deletions, of, whole = false, generated = 0 } = defineProps<{
    // Comments-stripped diff, as the daemon counted it; absent when there's no such reading, so git's numbers apply.
    code?: LineStat;
    // Git's own, comments included.
    additions?: number;
    deletions?: number;
    // The largest addition in this list; when present, the rail is drawn and scaled to it.
    of?: number;
    // A whole body of work's total, which a board card also counts: said in git's reading whatever the diff shows, so the
    // card's +N/−M and the review's header are one number. The code-only reading moves to the hover.
    whole?: boolean;
    // With `whole`: how many lockfiles and built files the total leaves out, named in the hover.
    generated?: number;
}>();

const { showComments } = useLayout();

// True when the surface shows code alone; the only mode where the props above matter.
const stripped = computed(() => !showComments.value && !whole);
const shown = computed(() => shownStat(stripped.value, code, additions, deletions));
const commentsOnly = computed(
    () => stripped.value && code?.additions === 0 && code.deletions === 0 && ((additions ?? 0) > 0 || (deletions ?? 0) > 0),
);

// Git's reading, formatted the way the badge formats numbers, for the hover text.
const full = computed(() => [additions ? `+${additions}` : ``, deletions ? `−${deletions}` : ``].filter(Boolean).join(` `));
// Only when the two readings differ; otherwise the hover would repeat the number below it.
const hint = computed<Tip | undefined>(() => (whole ? wholeHint.value : strippedHint.value));
// A total said in git's reading names the code-only one in its hover, while the diff beneath shows code alone.
const wholeHint = computed<Tip | undefined>(() => {
    const uncounted = generated === 0 ? [] : [{ label: t(`shared.generatedFiles`), value: generated }];
    if (showComments.value || code === undefined || (code.additions === (additions ?? 0) && code.deletions === (deletions ?? 0))) {
        return uncounted.length === 0 ? undefined : { title: t(`shared.changes`), rows: uncounted };
    }
    const codeOnly = [code.additions ? `+${code.additions}` : ``, code.deletions ? `−${code.deletions}` : ``].filter(Boolean).join(` `) || `0`;
    return { title: t(`common.reviewStat.withComments`), rows: [{ label: t(`common.reviewStat.codeOnly`), value: codeOnly }, ...uncounted] };
});
const strippedHint = computed<Tip | undefined>(() => {
    if (!stripped.value || code === undefined || (code.additions === (additions ?? 0) && code.deletions === (deletions ?? 0))) {
        return undefined;
    }
    return {
        title: commentsOnly.value ? t(`common.reviewStat.commentsOnly`) : t(`common.reviewStat.codeOnly`),
        rows: [{ label: t(`common.reviewStat.withComments`), value: full.value }],
    };
});

// Rail: this file's added lines against the list's largest addition (see changeWeight.ts for the compressive
// scale). No rail for a zero-addition row (gap, not an empty track); no tooltip, since the number is already beside it.
const fill = computed<number | undefined>(() => {
    const added = addedIn(shown.value);
    return of === undefined || of <= 0 || added <= 0 ? undefined : weightFill(added, of);
});
</script>

<template>
    <StatusBadge
        v-if="commentsOnly"
        variant="neutral"
        icon="eye-slash"
        size="xs"
        :label="t(`common.reviewStat.comments`)"
        class="shrink-0"
        v-tooltip.top="hint"
    />
    <!-- The hover is the only place both readings appear; the badge itself only ever shows one number. -->
    <span v-else-if="hint !== undefined" class="inline-flex shrink-0" v-tooltip.top="hint">
        <DiffStat :additions="shown.additions" :deletions="shown.deletions" />
    </span>
    <DiffStat v-else :additions="shown.additions" :deletions="shown.deletions" />
    <!-- Follows the numbers so bars share a right edge despite variable-width counts; aria-hidden, decorative only. -->
    <span v-if="fill !== undefined" class="flex h-0.75 w-5 shrink-0 overflow-hidden rounded-full bg-overlay" aria-hidden="true">
        <span class="h-full rounded-full bg-success" :style="{ width: `${fill * 100}%` }"></span>
    </span>
</template>
