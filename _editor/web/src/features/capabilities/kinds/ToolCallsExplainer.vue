<script setup lang="ts">
import { Icon, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, LANE } from "../../../components/explainerAtoms";

// What the (i) beside "Tool calling" draws, inside its FieldHint: the daemon's smoke test (endpoint-smoke.ts), one request
// offering one trivial tool, get_weather, sent once per model in the background; then the two ways a model answers it and
// what each means for its chats. One that calls the tool keeps the full instructions and every tool; one that writes the
// answer as prose instead runs Lean, its instructions short and its tools the core few. Bars stand in for the
// instructions and squares for the tools, so the difference is a length rather than a sentence.

const t = useT();

const OUTCOMES = [
    {
        key: `verified`,
        mark: `check-circle`,
        tone: `success`,
        // The call itself, as the model writes it: code, the same in every language.
        answer: `get_weather("Paris")`,
        code: true,
        state: () => t(`capabilities.endpointToolCalls.verified`),
        brief: `w-full`,
        tools: 8,
    },
    {
        key: `failed`,
        mark: `times-circle`,
        tone: `danger`,
        answer: undefined,
        code: false,
        state: () => t(`capabilities.toolCallsExplainer.lean`),
        brief: `w-1/3`,
        tools: 3,
    },
] as const;
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <p class="m-0 font-medium text-content">{{ t(`capabilities.toolCallsExplainer.title`) }}</p>

        <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
            <!-- The test: one tool offered to each model, once, with nobody waiting on it. -->
            <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                <span :class="BOX" class="font-mono"><Icon name="wrench" class="text-subtle" />get_weather</span>
                <Icon name="arrow-right" :class="ARROW" />
                <span :class="BOX"><Icon name="sparkles" class="text-subtle" />{{ t(`capabilities.toolCallsExplainer.eachModel`) }}</span>
                <span class="flex items-center gap-1 text-2xs text-subtle"><Icon name="clock" />{{ t(`capabilities.toolCallsExplainer.once`) }}</span>
            </div>

            <!-- How it answers, and what its chats get. -->
            <div class="mt-1 flex flex-col gap-2 border-t border-line-subtle pt-2">
                <div class="grid grid-cols-[minmax(0,3fr)_auto_minmax(0,2fr)] gap-x-1.5 text-[0.625rem] leading-none text-subtle">
                    <span :class="LANE">{{ t(`capabilities.toolCallsExplainer.answers`) }}</span>
                    <span />
                    <span :class="LANE">{{ t(`capabilities.toolCallsExplainer.chats`) }}</span>
                </div>
                <div v-for="outcome in OUTCOMES" :key="outcome.key" class="grid grid-cols-[minmax(0,3fr)_auto_minmax(0,2fr)] items-center gap-x-1.5">
                    <span class="flex min-w-0 items-center gap-1 text-2xs">
                        <Icon :name="outcome.mark" class="shrink-0" :class="toneInk(outcome.tone)" />
                        <span v-if="outcome.code" class="truncate font-mono text-content">{{ outcome.answer }}</span>
                        <span v-else class="line-clamp-2 italic leading-tight text-muted">{{ t(`capabilities.toolCallsExplainer.prose`) }}</span>
                    </span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <span class="flex min-w-0 flex-col gap-1 rounded-md border border-line bg-card px-1.5 py-1">
                        <span class="truncate text-2xs text-content">{{ outcome.state() }}</span>
                        <span class="flex items-center gap-1 text-[0.625rem] text-subtle">
                            <Icon name="align-left" class="shrink-0" />
                            <span class="h-1.5 rounded-full bg-muted/60" :class="outcome.brief" />
                        </span>
                        <span class="flex items-center gap-1 text-[0.625rem] text-subtle">
                            <Icon name="wrench" class="shrink-0" />
                            <span class="flex gap-0.5">
                                <span v-for="tool in outcome.tools" :key="tool" class="size-1.5 rounded-xs bg-muted/60" />
                            </span>
                        </span>
                    </span>
                </div>
            </div>
        </figure>

        <p class="m-0 flex min-w-0 items-center gap-3 text-2xs text-muted">
            <span class="flex items-center gap-1"
                ><Icon name="align-left" class="text-subtle" />{{ t(`capabilities.toolCallsExplainer.instructions`) }}</span
            >
            <span class="flex items-center gap-1"><Icon name="wrench" class="text-subtle" />{{ t(`capabilities.toolCallsExplainer.tools`) }}</span>
        </p>
    </div>
</template>
