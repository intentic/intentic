<script setup lang="ts">
import { computed } from "vue";
import { t } from "./i18n.js";
import { packagesOf, type VulnerablePackage } from "./sections";
import { INK } from "./severity";
import type { Alert } from "./wire";

// What opens under a batch of vulnerable packages: a line a package, worst first, with the version that settles it, over
// its worst advisory's words, drawn as text.
const { alerts, page } = defineProps<{
    alerts: readonly Alert[];
    // GitHub's own list of them.
    page: string;
}>();

const packages = computed(() => packagesOf(alerts));
const linkOf = ({ name, worst, more }: VulnerablePackage): string =>
    more === 0 ? worst.url : `${page}?${new URLSearchParams({ q: `is:open package:${name}` }).toString()}`;
const factsOf = ({ fixedIn, dev }: VulnerablePackage): string =>
    [fixedIn === undefined ? t(`package.noFix`) : t(`package.fixedIn`, { version: fixedIn }), ...(dev ? [t(`package.dev`)] : [])].join(` · `);
</script>

<template>
    <ul class="flex flex-col gap-3 py-1">
        <li v-for="one in packages" :key="one.name" class="flex min-w-0 flex-col">
            <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                <span class="shrink-0" :class="INK[one.worst.severity]">{{ one.worst.severity }}</span>
                <a :href="linkOf(one)" target="_blank" rel="noopener" class="shrink-0 font-mono text-link underline-offset-2 hover:underline">{{
                    one.name
                }}</a>
                <span class="shrink-0">{{ factsOf(one) }}</span>
                <span class="min-w-0 truncate font-mono text-xs text-subtle">{{ one.paths.join(`, `) }}</span>
            </div>
            <p class="text-xs break-words text-muted">
                {{ one.worst.message }}
                <span v-if="one.more > 0" class="text-subtle">{{ t(`package.more`, { count: one.more }) }}</span>
            </p>
        </li>
    </ul>
</template>
