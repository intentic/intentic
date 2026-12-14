<script setup lang="ts">
import type { SecretFinding } from "@intentic/sandbox-contract/schemas/git/backup";
import { findingPlace } from "../../../../models/changes/backup/backupWords";

// What the secret check found, one line each: where, then what it looks like. Never a value; the daemon never sends one.
const { findings } = defineProps<{ findings: readonly SecretFinding[] }>();
</script>

<template>
    <ul class="flex flex-col gap-0.5" data-backup-findings>
        <li v-for="finding in findings" :key="`${finding.path}:${finding.line}:${finding.rule}`" class="flex min-w-0 items-baseline gap-2 text-2xs">
            <bdi class="min-w-0 truncate font-mono text-content" v-tooltip.top.overflow="findingPlace(finding)">{{ findingPlace(finding) }}</bdi>
            <span class="shrink-0 text-muted">{{ finding.rule }}</span>
        </li>
    </ul>
</template>
