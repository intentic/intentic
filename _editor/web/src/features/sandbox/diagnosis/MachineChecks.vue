<script setup lang="ts">
import { ui } from "@intentic/ui";
import type { HostCheck } from "@intentic/api-contract";
import { useT } from "@intentic/ui/i18n";
import { checkLabel, remedyShown, whoFixes } from "./checkWords";

// WHAT THE MACHINE CHECKED, as one short list: each thing it did not find fine, with who closes it, and one line naming
// what it found fine. The fine line answers the reader's first question ("is Docker even running?") without a
// command; the remedy is printed only for a step that is the reader's, since the fix's own button does the rest.

const { findings, passed } = defineProps<{
    readonly findings: readonly HostCheck[];
    readonly passed: readonly HostCheck[];
}>();

const t = useT();

// `ic` words a problem to follow a check's name ("the container is stopped."); on its own line it opens a sentence.
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
</script>

<template>
    <div v-if="findings.length > 0 || passed.length > 0" class="flex min-w-0 flex-col gap-2 text-xs">
        <ul v-if="findings.length > 0" class="flex min-w-0 flex-col gap-2">
            <li v-for="check in findings" :key="check.id" class="flex min-w-0 flex-col gap-0.5">
                <span class="flex min-w-0 flex-wrap items-center gap-x-1.5">
                    <Icon v-if="check.state === `fixing`" name="spinner" spin class="size-3 shrink-0 text-info" aria-hidden="true" />
                    <span v-else :class="ui.dot({ size: `md`, tone: check.state === `fail` ? `danger` : `warning` })" aria-hidden="true" />
                    <span class="font-medium text-content">{{ checkLabel(check) }}</span>
                    <span v-if="whoFixes(check)" class="text-subtle">· {{ whoFixes(check) }}</span>
                </span>
                <span v-if="check.problem" class="pl-3.5 text-muted">{{ sentence(check.problem) }}</span>
                <span v-if="remedyShown(check)" class="pl-3.5 text-content">{{ sentence(check.remedy ?? ``) }}</span>
            </li>
        </ul>
        <p v-if="passed.length > 0" class="flex min-w-0 items-start gap-1.5 text-subtle">
            <Icon name="check" class="size-3 shrink-0 text-success" aria-hidden="true" />
            <span class="sr-only">{{ t(`sandbox.diagnosis.passedLabel`) }}</span>
            <span>{{ passed.map((check) => checkLabel(check)).join(` · `) }}</span>
        </p>
    </div>
</template>
