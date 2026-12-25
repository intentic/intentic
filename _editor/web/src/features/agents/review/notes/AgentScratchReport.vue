<script setup lang="ts">
import type { ScratchPath, ScratchReason } from "@intentic/sandbox-contract/schemas/git/git";
import { Button, formatBytes, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";

// What a land leaves in the conversation's copy because it looks like scratch, one row per entry with why, so a file
// that only looked like scratch can join the work and the rest can go before the copy does.

const t = useT();

const props = defineProps<{
    scratch: readonly { readonly repo: string; readonly paths: readonly ScratchPath[] }[];
    // A land, include or delete this panel has in flight.
    busy: boolean;
    // The copy is a running turn's working state, so neither action reaches it until the turn ends.
    streaming: boolean;
}>();

const emit = defineEmits<{ include: [repo: string, paths: string[]]; delete: [repo: string, paths: string[]] }>();

const { mobile } = useDevice();
// Six files of scratch filled a phone's screen before its first changed file, so there the note is its one line until it
// is pressed.
const open = ref(!mobile.value);

const count = computed(() => props.scratch.reduce((total, group) => total + group.paths.length, 0));

// Each wording spelled as its own call, so the catalog check can see every message asked for.
const REASONS: Readonly<Record<ScratchReason, () => string>> = {
    hidden: () => t(`agents.agentScratchReport.hidden`),
    byproduct: () => t(`agents.agentScratchReport.byproduct`),
    checkout: () => t(`agents.agentScratchReport.checkout`),
    oversized: () => t(`agents.agentScratchReport.oversized`),
    root: () => t(`agents.agentScratchReport.root`),
    bulk: () => t(`agents.agentScratchReport.bulk`),
    secrets: () => t(`agents.agentScratchReport.secrets`),
};

// Undefined for a checkout of its own, which the daemon does not walk.
const sizeOf = (entry: ScratchPath): string | undefined =>
    entry.files === undefined ? undefined : t(`agents.agentScratchReport.size`, { count: entry.files, size: formatBytes(entry.bytes) }, entry.files);

const labelOf = (repo: string, path: string): string => (repo === `root` ? path : `${repo}/${path}`);
</script>

<template>
    <!-- Quiet on purpose: nothing failed, and the work above lands without these. -->
    <div class="flex shrink-0 flex-col gap-1.5 rounded-md border border-border bg-overlay px-2 py-1.5">
        <component
            :is="mobile ? `button` : `span`"
            class="inline-flex items-center gap-1 text-left text-2xs font-medium text-content max-md:min-h-8"
            :type="mobile ? `button` : undefined"
            :aria-expanded="mobile ? open : undefined"
            @click="mobile && (open = !open)"
        >
            <Icon name="filter" class="text-2xs text-subtle" />{{ t(`agents.agentScratchReport.title`, { count }, count) }}
            <Icon v-if="mobile" :name="open ? `chevron-down` : `chevron-right`" class="ml-auto text-2xs text-subtle" />
        </component>
        <template v-if="open">
            <p class="text-2xs text-muted">{{ t(`agents.agentScratchReport.hint`) }}</p>
            <template v-for="group in scratch" :key="group.repo">
                <div v-for="entry in group.paths" :key="`${group.repo}:${entry.path}`" class="flex items-center gap-x-2">
                    <!-- Wraps on its own, so every row's presses stand in one column. -->
                    <span class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                        <span class="break-all font-mono text-2xs text-content">{{ labelOf(group.repo, entry.path) }}</span>
                        <span class="text-2xs text-subtle">
                            {{ REASONS[entry.reason]() }}<template v-if="sizeOf(entry) !== undefined"> · {{ sizeOf(entry) }}</template>
                        </span>
                    </span>
                    <!-- A checkout of its own cannot ride a merge, so it only ever leaves. -->
                    <Button
                        v-if="entry.reason !== 'checkout'"
                        size="small"
                        tier="boring"
                        class="shrink-0 whitespace-nowrap"
                        :disabled="busy || streaming"
                        @click="emit('include', group.repo, [entry.path])"
                        v-tooltip.bottom="{ title: t(`agents.agentScratchReport.include`), note: t(`agents.agentScratchReport.ridesNextLand`) }"
                    >
                        {{ t(`agents.agentScratchReport.include`) }}
                    </Button>
                    <Button
                        size="small"
                        tier="quiet"
                        tone="danger"
                        class="shrink-0 whitespace-nowrap"
                        :disabled="busy || streaming"
                        :aria-label="t(`agents.agentScratchReport.delete`)"
                        @click="emit('delete', group.repo, [entry.path])"
                    >
                        <Icon name="trash" /><template v-if="!mobile">{{ t(`agents.agentScratchReport.delete`) }}</template>
                    </Button>
                </div>
            </template>
        </template>
    </div>
</template>
