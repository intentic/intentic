<script setup lang="ts">
import { computed } from "vue";
import type { ShellToken } from "./shellLex";
import ShellTokens from "./ShellTokens.vue";

// A command read whole: a prompt naming the directory it ran in, then a row per statement. What a finished call opens to
// (ChatCommandBody) and what the live one shows over the status line (LiveStepPeek).

const props = defineProps<{
    cwd: string | undefined;
    rows: readonly (readonly ShellToken[])[];
}>();

// The prompt names the directory as a shell prompt does: its last part.
const where = computed(() => props.cwd?.replace(/\/+$/, ``).split(`/`).at(-1));
</script>

<template>
    <div class="flex gap-1.5 font-mono text-2xs leading-relaxed text-muted">
        <span class="shrink-0 text-subtle select-none" :title="cwd">{{ where === undefined ? `$` : `${where} $` }}</span>
        <div class="min-w-0 flex-1">
            <div v-for="(row, index) in rows" :key="index" class="whitespace-pre-wrap break-all"><ShellTokens :tokens="row" /></div>
        </div>
    </div>
</template>
