<script setup lang="ts">
import { Icon, type Tip, useDevice } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { hookSkippedWhy, usePushFlow } from "../../../../models/changes/usePushFlow";

// The push in flight, in the press bar's one reading line, in the place its button left: the run's clock, or what just
// went out. `line` is the panel's words for either; `pressed` says its own press is spinning for this run, so the line
// drops its spinner and starts on the message's column rather than after an empty slot.
const { line, pressed } = defineProps<{ line: string; pressed: boolean }>();

const pushFlow = usePushFlow();
const { mobile } = useDevice();

// What a push brought in on its way, drawn as the press beside it counts what comes in: the words would not fit this line.
const pulledIn = computed(() => (pushFlow.running.value ? 0 : (pushFlow.pushed.value?.pulledIn ?? 0)));
// Why no pre-push hook ran in what just went. The line says that in place of how much went, and on a desktop panel in place
// of what came in too: there is no room for them side by side, and the tip has both counts.
const hooksSkipped = computed(() => (pushFlow.running.value ? undefined : pushFlow.pushed.value?.hooksSkipped));
const words = computed(() => (hooksSkipped.value === undefined ? line : t(`workspace.usePushFlow.pushedHookSkipped`)));

// The one fact the line has no room for: what is going out, spelled out on a phone, which has no hover. Undefined once
// nothing is in flight.
const hint = computed<string | undefined>(() =>
    pushFlow.running.value
        ? t(`workspace.reviewPanel.sendingWhat`, { what: pushFlow.pending.value?.what ?? t(`workspace.reviewPanel.yourCommits`) })
        : undefined,
);

// The same fact as a card, where there is a pointer to raise it.
const tip = computed((): Tip | undefined => {
    if (mobile.value) {
        return undefined;
    }
    if (pushFlow.running.value) {
        return { title: t(`ui.status.sending`), rows: [{ label: t(`workspace.reviewPanel.toRemote`), value: pushFlow.pending.value?.what ?? `` }] };
    }
    return pulledIn.value > 0 || hooksSkipped.value !== undefined
        ? { title: pushFlow.pushedLine.value ?? ``, note: hookSkippedWhy(hooksSkipped.value) }
        : undefined;
});
</script>

<template>
    <span class="flex min-w-0 flex-1 basis-28 items-center gap-1.5 text-2xs text-muted" v-tooltip.right="tip">
        <!-- The panels' leading-glyph slot (ReviewPanel's LEAD). -->
        <span v-if="!pushFlow.running.value || !pressed" class="flex w-2.5 shrink-0 items-center justify-center">
            <Icon v-if="!pushFlow.running.value" name="check-circle" class="text-success" />
            <Icon v-else name="spinner" spin class="text-link" />
        </span>
        <span v-if="mobile && hint" class="flex min-w-0 flex-1 flex-col">
            <span class="truncate whitespace-nowrap">{{ line }}</span>
            <span class="truncate whitespace-nowrap font-mono text-3xs text-subtle">{{ hint }}</span>
        </span>
        <template v-else-if="pulledIn > 0">
            <span class="sr-only">{{ pushFlow.pushedLine.value }}</span>
            <span class="min-w-0 truncate whitespace-nowrap" :aria-hidden="hooksSkipped === undefined ? true : undefined">{{ words }}</span>
            <span v-if="hooksSkipped === undefined || mobile" class="inline-flex shrink-0 items-center tabular-nums" aria-hidden="true"><Icon name="arrow-down" class="text-3xs" />{{ pulledIn }}</span>
        </template>
        <span v-else class="min-w-0 flex-1 truncate whitespace-nowrap">{{ words }}</span>
    </span>
</template>
