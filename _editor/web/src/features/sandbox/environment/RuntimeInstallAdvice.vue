<script setup lang="ts">
import type { InstallAdvice } from "@intentic/sandbox-contract/schemas/environment";
import { timeAgo } from "@intentic/ui";
import { computed } from "vue";
import { useT } from "@intentic/ui/i18n";

// The daemon's advice for a runtime install nobody has answered (install-advice.ts), as one line: what to do, in the
// verdict's tone, then the one fact it rests on. Text on the row, not a badge or a box: it is read, not scanned past.

const t = useT();

const { advice, sessions, lastAt } = defineProps<{
    advice: InstallAdvice;
    sessions: number;
    lastAt: number;
}>();

const VERDICTS = {
    add: { label: () => t(`sandbox.runtimeInstalls.adviceAdd`), tone: `text-success` },
    dismiss: { label: () => t(`sandbox.runtimeInstalls.adviceDismiss`), tone: `text-content` },
    wait: { label: () => t(`sandbox.runtimeInstalls.adviceWait`), tone: `text-subtle` },
} as const;
const verdict = computed(() => VERDICTS[advice.verdict]);

const REASONS = {
    recurring: () => t(`sandbox.runtimeInstalls.reasonRecurring`, { count: sessions }, sessions),
    "repo-script": () => t(`sandbox.runtimeInstalls.reasonRepoScript`, { path: advice.path ?? `` }),
    "project-image": () => t(`sandbox.runtimeInstalls.reasonProjectImage`, { path: advice.path ?? `` }),
    unused: () => t(`sandbox.runtimeInstalls.reasonUnused`, { ago: timeAgo(lastAt, { days: true }) }),
    "one-session": () => t(`sandbox.runtimeInstalls.reasonOneSession`),
    gone: () => t(`sandbox.runtimeInstalls.reasonGone`),
} satisfies Record<InstallAdvice[`reason`], () => string>;
const reason = computed(() => REASONS[advice.reason]());
</script>

<template>
    <p data-install-advice class="text-xs leading-relaxed">
        <span class="font-medium" :class="verdict.tone">{{ verdict.label() }}</span>
        <span class="text-muted"> · {{ reason }}</span>
    </p>
</template>
