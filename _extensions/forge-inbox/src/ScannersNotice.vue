<script setup lang="ts">
import { Button, ConfirmDialog, Notice } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { t } from "./i18n.js";
import type { RepoState, ScannersVerb } from "./wire";

// The one question about the repositories whose dependency alerts are off on GitHub (scanners.ts): switch them on, which
// is confirmed over the list since it changes each repository's settings, or leave them off for good.
const { repos, busy } = defineProps<{ repos: readonly RepoState[]; busy: boolean }>();
const emit = defineEmits<{ press: [verb: ScannersVerb, repos: readonly string[]] }>();

const asking = ref(false);
const names = computed(() => repos.map((repo) => repo.repo));
const uncoded = computed(() => repos.filter((repo) => repo.off?.includes(`code-scanning`) === true).length);
const turnOn = (): void => {
    asking.value = false;
    emit(`press`, `on`, names.value);
};
</script>

<template>
    <Notice tone="info">
        {{ t(`scanners.off`, { count: repos.length }, repos.length) }}
        <template #actions>
            <Button :label="t(`scanners.turnOn`)" size="small" tier="accent" :disabled="busy" @click="asking = true" />
            <Button :label="t(`scanners.leaveOff`)" size="small" tier="boring" :disabled="busy" @click="emit(`press`, `leave`, names)" />
        </template>
    </Notice>
    <ConfirmDialog
        :open="asking"
        :header="t(`scanners.header`)"
        :description="t(`scanners.description`)"
        :confirm-label="t(`scanners.turnOn`)"
        :destructive="false"
        @cancel="asking = false"
        @confirm="turnOn"
    >
        <div class="flex flex-col gap-3">
            <ul class="flex max-h-60 flex-col gap-1 overflow-y-auto text-sm">
                <li v-for="repo in repos" :key="repo.repo" class="truncate">
                    <a
                        :href="`${repo.url}/settings/security_analysis`"
                        target="_blank"
                        rel="noopener"
                        class="text-link underline-offset-2 hover:underline"
                        >{{ repo.project }}</a
                    >
                </li>
            </ul>
            <p v-if="uncoded > 0" class="text-xs text-muted">{{ t(`scanners.codeScanning`, { count: uncoded }, uncoded) }}</p>
        </div>
    </ConfirmDialog>
</template>
