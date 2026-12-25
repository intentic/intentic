<script setup lang="ts">
import { Button, Icon, toneFill, toneInk } from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { evacueeState, evacuationWords } from "../../../models/sandbox/devices/placement/evacuation";
import type { EvacuationAsk, EvacuationPlanRead, EvacuationRun } from "./useEvacuation";
import type { MoveRun } from "./useSandboxMove";

// EVERY SANDBOX OFF ONE COMPUTER, SAID BEFORE AND WHILE (2026-12-15): the move strip's sibling for "Move all to…", under
// the board's columns. Before the press it says what they hold against the target's room (and why not, when they do not
// fit), then one line per sandbox: its size, or its own gate's refusal, since that one stays. Once pressed it becomes the
// run: which one goes now, and each one's state, the one going in its own move's words (its card carries the bar).

const t = useT();

const { ask, plan, run, legOf, hostOf } = defineProps<{
    /** Staged, before the press. */
    ask?: EvacuationAsk | undefined;
    plan?: EvacuationPlanRead | undefined;
    /** Pressed: running, or ended and not yet put away. */
    run?: EvacuationRun | undefined;
    /** A sandbox's own move, as its card reads it. */
    legOf: (slug: string) => MoveRun | undefined;
    /** The host id of the computer the board lists a sandbox on now. */
    hostOf: (slug: string) => string | undefined;
}>();
const emit = defineEmits<{ cancel: []; confirm: []; dismiss: [] }>();

const ready = computed(() => (plan?.state === `ready` ? plan.answer : undefined));
const words = computed(() => (ready.value === undefined ? undefined : evacuationWords(ready.value)));
const progress = computed(() => run?.progress);

const tone = computed(() => {
    if (run !== undefined) {
        return run.state === `failed` ? `danger` : `info`;
    }
    return plan?.state === `failed` || (words.value !== undefined && !words.value.go) ? `danger` : `info`;
});

/** One line per sandbox, before the press: what it holds, or why it stays. */
const planned = computed(() =>
    (ready.value?.sandboxes ?? []).map((sandbox) => ({
        slug: sandbox.slug,
        label: sandbox.label,
        size: sandbox.plan.ok ? formatBinaryBytes(sandbox.plan.bytes) : undefined,
        self: sandbox.plan.ok && sandbox.plan.self,
        refusal: sandbox.plan.ok ? undefined : sandbox.plan.message,
    })),
);

type Mark =
    | { readonly icon: `spinner` | `check-circle` | `exclamation-triangle`; readonly tone: `info` | `success` | `danger`; readonly words: string }
    | { readonly icon: undefined; readonly words: string };

const going = (said: string): Mark => ({ icon: `spinner`, tone: `info`, words: said });
const moved = (): Mark => ({ icon: `check-circle`, tone: `success`, words: t(`sandbox.placement.evacuate.movedOne`) });
const stuck = (said: string): Mark => ({ icon: `exclamation-triangle`, tone: `danger`, words: said });

// Listed on the target by the board's own reading: arrived, the page's own after its handover included.
const arrived = (slug: string): boolean => progress.value !== undefined && hostOf(slug) === progress.value.toHost;

/** A sandbox's own move, in its card's words, once it has begun. */
const legMark = (leg: MoveRun, slug: string, to: string): Mark => {
    switch (leg.state) {
        case `running`:
            return going(leg.progress?.away === undefined ? (leg.progress?.words ?? t(`sandbox.placement.starting`, { to })) : t(`sandbox.placement.comingBack`, { to }));
        case `failed`:
            return stuck(leg.failure?.detail ?? leg.failure?.title ?? ``);
        case `done`:
            return leg.value?.kind === `overdue` && !arrived(slug) ? going(t(`sandbox.placement.comingBack`, { to })) : moved();
    }
};

/** One line per sandbox while it runs: its own move's state first, the run's order where it has none yet. */
const markOf = (slug: string): Mark => {
    const at = progress.value;
    const leg = legOf(slug);
    if (leg !== undefined) {
        return legMark(leg, slug, at?.to ?? ``);
    }
    const state = at === undefined ? undefined : evacueeState(at, slug);
    if (state?.kind === `failed`) {
        return stuck(state.message);
    }
    if (state?.kind === `moved` || arrived(slug)) {
        return moved();
    }
    return { icon: undefined, words: run?.state === `running` ? t(`sandbox.placement.evacuate.waiting`) : t(`sandbox.placement.evacuate.notMoved`) };
};

const marked = computed(() => (progress.value?.order ?? []).map((entry) => ({ ...entry, mark: markOf(entry.slug) })));

const title = computed(() => {
    const at = progress.value;
    if (run !== undefined && at !== undefined) {
        if (run.state === `running`) {
            return at.at === undefined
                ? t(`sandbox.placement.evacuate.starting`, { to: at.to })
                : t(`sandbox.placement.evacuate.moving`, { at: at.at + 1, count: at.order.length, to: at.to });
        }
        if (run.state === `failed`) {
            return run.failure?.title ?? ``;
        }
        const arrivedCount = marked.value.filter((entry) => entry.mark.icon === `check-circle`).length;
        return t(`sandbox.placement.evacuate.ended`, { moved: arrivedCount, to: at.to }, arrivedCount);
    }
    return ask === undefined ? `` : t(`sandbox.placement.evacuate.title`, { from: ask.from.name, to: ask.to.name });
});
</script>

<template>
    <section :class="toneFill(tone, `soft`, `@container flex flex-col gap-3 rounded-xl px-4 py-3`)" :aria-label="title">
        <div class="flex flex-col gap-3 @2xl:flex-row @2xl:items-start">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <p class="text-sm font-medium text-content" :role="run ? `status` : undefined">{{ title }}</p>

                <!-- BEFORE THE PRESS: the room, then each sandbox. -->
                <template v-if="!run">
                    <p v-if="plan?.state === `reading`" class="flex items-center gap-1.5 text-sm text-muted" role="status">
                        <Icon name="spinner" spin class="shrink-0 text-xs" aria-hidden="true" />{{ t(`sandbox.placement.evacuate.reading`) }}
                    </p>
                    <p v-else-if="plan?.state === `failed`" class="flex items-start gap-1.5 text-sm text-content" role="alert">
                        <Icon name="exclamation-triangle" :class="toneInk(`danger`, `shrink-0 text-xs`)" aria-hidden="true" /><span class="min-w-0">{{ plan.message }}</span>
                    </p>
                    <template v-else-if="words">
                        <p class="text-sm text-content" :role="words.go ? undefined : `alert`">{{ words.room }}</p>
                        <p v-if="words.sharedWhy" class="flex items-start gap-1.5 text-sm text-content">
                            <Icon name="exclamation-triangle" :class="toneInk(`danger`, `shrink-0 text-2xs`)" aria-hidden="true" /><span class="min-w-0">{{ words.sharedWhy }}</span>
                        </p>
                    </template>
                </template>
                <p v-else-if="run.state === `failed` && run.failure?.detail" class="break-words text-sm text-content" role="alert">{{ run.failure.detail }}</p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center gap-2">
                <template v-if="!run">
                    <Button tier="quiet" size="small" :label="t(`sandbox.placement.cancel`)" @click="emit(`cancel`)" />
                    <Button v-if="words?.go" tier="accent" size="small" :label="t(`sandbox.placement.evacuate.moveAll`)" @click="emit(`confirm`)" />
                </template>
                <Button v-else-if="run.state !== `running`" tier="quiet" size="small" :label="t(`sandbox.placement.dismiss`)" @click="emit(`dismiss`)" />
            </div>
        </div>

        <!-- Each sandbox, in the order they go: a list rather than cards, the cards are on the board above. -->
        <ol v-if="!run && planned.length > 0" class="flex flex-col gap-1" :aria-label="t(`sandbox.placement.evacuate.which`)">
            <li v-for="entry in planned" :key="entry.slug" class="flex min-w-0 items-baseline gap-2 text-xs">
                <span class="min-w-0 shrink-0 truncate font-medium text-content">{{ entry.label }}</span>
                <span v-if="entry.size" class="shrink-0 tabular-nums text-muted">{{ entry.size }}</span>
                <span v-if="entry.self" class="min-w-0 truncate text-muted">{{ t(`sandbox.placement.evacuate.selfLast`) }}</span>
                <span v-if="entry.refusal" class="flex min-w-0 items-baseline gap-1.5 text-content">
                    <Icon name="exclamation-triangle" :class="toneInk(`danger`, `shrink-0 text-2xs`)" aria-hidden="true" />
                    <span class="min-w-0">{{ words?.sharedWhy ? t(`sandbox.placement.evacuate.staysShort`) : t(`sandbox.placement.evacuate.stays`, { why: entry.refusal }) }}</span>
                </span>
            </li>
        </ol>
        <ol v-else-if="run && progress" class="flex flex-col gap-1" :aria-label="t(`sandbox.placement.evacuate.which`)">
            <li v-for="entry in marked" :key="entry.slug" class="flex min-w-0 items-baseline gap-2 text-xs">
                <span class="flex size-3 shrink-0 items-center justify-center self-center">
                    <Icon v-if="entry.mark.icon" :name="entry.mark.icon" :spin="entry.mark.icon === `spinner`" :class="toneInk(entry.mark.tone, `text-2xs`)" aria-hidden="true" />
                    <span v-else class="size-1.5 rounded-full border border-line-strong" aria-hidden="true" />
                </span>
                <span class="min-w-0 shrink-0 truncate font-medium text-content">{{ entry.label }}</span>
                <span class="min-w-0 break-words" :class="entry.mark.icon === `exclamation-triangle` ? `text-content` : `text-muted`">{{ entry.mark.words }}</span>
            </li>
        </ol>
    </section>
</template>
