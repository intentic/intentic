<script setup lang="ts">
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { Card, formatCompact, formatPercent, Section } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { cacheHitRate, totalsOf, totalTokens } from "./usageChart";
import { type TokenKind, tokenParts } from "./usageInsights";

// What the tokens were: one bar of the window's tokens split by what each one was (read fresh, written to the cache,
// served from it, written back), and the cache hit rate it implies, beside last period's. Ink, not provider colours:
// these are kinds of token, and every provider's tokens come in all four.

const t = useT();

const { current, previous } = defineProps<{ current: readonly UsageRollupRow[]; previous: readonly UsageRollupRow[] | undefined }>();

const totals = computed(() => totalsOf(current));
const parts = computed(() => tokenParts(totals.value));
const hitRate = computed(() => cacheHitRate(totals.value));
const hitDelta = computed(() => {
    const before = previous === undefined ? undefined : cacheHitRate(totalsOf(previous));
    return hitRate.value === undefined || before === undefined ? undefined : hitRate.value - before;
});
const perTurn = computed(() => (totals.value.turns === 0 ? undefined : totalTokens(totals.value) / totals.value.turns));

// Four steps of the ink, darkest for what was read fresh (the dear part), lightest for what the cache served. The
// figure printed inside a block takes the ink that reads on it.
// Output takes the house hue: the one kind the model wrote rather than read.
const NEAR_BLACK = `#1c1917`;
const KIND = {
    input: {
        fill: `color-mix(in oklab, var(--color-content) 88%, transparent)`,
        ink: `var(--color-card)`,
        label: () => t(`sandbox.usageTokens.input`),
    },
    cacheWrite: {
        fill: `color-mix(in oklab, var(--color-content) 58%, transparent)`,
        ink: `var(--color-card)`,
        label: () => t(`sandbox.usageTokens.cacheWrite`),
    },
    cacheRead: {
        // allow(tones): the lightest of the four steps of ink, not a ground.
        fill: `color-mix(in oklab, var(--color-content) 16%, transparent)`,
        ink: `var(--color-content)`,
        label: () => t(`sandbox.usageTokens.cacheRead`),
    },
    output: { fill: `var(--color-primary-600)`, ink: NEAR_BLACK, label: () => t(`sandbox.usageTokens.output`) },
} as const satisfies Record<TokenKind, { fill: string; ink: string; label: () => string }>;
const label = (kind: TokenKind): string => KIND[kind].label();

// A block prints its share only where the figure fits with room on both sides; the legend carries it otherwise.
const PRINTS_AT = 9;
</script>

<template>
    <Section class="flex flex-col" :label="t(`sandbox.usageTokens.tokens`)">
        <Card class="@container flex flex-1 flex-col gap-5">
            <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                <div class="flex min-w-0 flex-col gap-1">
                    <span class="text-2xs text-muted">{{ t(`sandbox.usageTokens.total`) }}</span>
                    <span class="text-2xl font-medium leading-none text-content">{{ formatCompact(totalTokens(totals)) }}</span>
                    <span v-if="perTurn !== undefined" class="text-2xs text-subtle">{{
                        t(`sandbox.usageTokens.perTurn`, { tokens: formatCompact(perTurn) })
                    }}</span>
                </div>
                <div class="flex min-w-0 flex-col gap-1 text-right">
                    <span class="text-2xs text-muted">{{ t(`sandbox.usageTokens.cacheHitRate`) }}</span>
                    <span class="text-2xl font-medium leading-none text-content">{{ hitRate === undefined ? `—` : formatPercent(hitRate, 0) }}</span>
                    <!-- In points, not percent of a percent: 78% to 82% is four points better, which is what a reader means. -->
                    <span
                        class="text-2xs tabular-nums"
                        :class="hitDelta === undefined || Math.abs(hitDelta) < 0.5 ? `text-subtle` : hitDelta > 0 ? `text-success` : `text-warning`"
                    >
                        {{
                            hitDelta === undefined
                                ? t(`sandbox.usageTokens.ofPromptInput`)
                                : Math.abs(hitDelta) < 0.05
                                  ? t(`sandbox.usageTokens.sameAsBefore`)
                                  : t(`sandbox.usageTokens.points`, {
                                        points: `${hitDelta > 0 ? `↑` : `↓`} ${Math.abs(hitDelta).toFixed(Math.abs(hitDelta) < 10 ? 1 : 0)}`,
                                    })
                        }}
                    </span>
                </div>
            </div>

            <!-- The whole split as one tall bar, each kind its own block with its share printed where it fits. -->
            <div
                class="flex h-7 gap-0.5"
                role="img"
                :aria-label="parts.map((part) => `${label(part.kind)} ${formatPercent(part.share, 0)}`).join(`, `)"
            >
                <div
                    v-for="part in parts.filter((entry) => entry.tokens > 0)"
                    :key="part.kind"
                    v-tooltip.top="`${label(part.kind)} · ${formatCompact(part.tokens)} · ${formatPercent(part.share, 0)}`"
                    class="ui-grow-x flex min-w-1 items-center overflow-hidden rounded-sm px-2 text-2xs font-medium tabular-nums transition-[flex-grow] duration-300"
                    :style="{ flexGrow: part.share, flexBasis: 0, background: KIND[part.kind].fill, color: KIND[part.kind].ink }"
                >
                    <span v-if="part.share >= PRINTS_AT">{{ formatPercent(part.share, 0) }}</span>
                </div>
            </div>

            <ul class="grid grid-cols-1 gap-x-6 gap-y-2 @sm:grid-cols-2">
                <li v-for="part in parts" :key="part.kind" class="flex min-w-0 items-center gap-2 text-xs">
                    <span class="size-2.5 shrink-0 rounded-2xs" :style="{ background: KIND[part.kind].fill }" />
                    <span class="min-w-0 flex-1 truncate text-muted">{{ label(part.kind) }}</span>
                    <span class="tabular-nums text-content">{{ formatCompact(part.tokens) }}</span>
                </li>
            </ul>
        </Card>
    </Section>
</template>
