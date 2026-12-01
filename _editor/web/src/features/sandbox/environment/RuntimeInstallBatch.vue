<script setup lang="ts">
import type { EnvironmentRecurring } from "@intentic/sandbox-contract/schemas/environment";
import { BrandMark, Button, timeAgo } from "@intentic/ui";
import { computed, ref } from "vue";
import { runtimeInstallVisual } from "./environmentVisual";
import { useT } from "@intentic/ui/i18n";
import RuntimeInstallAdvice from "./RuntimeInstallAdvice.vue";
import RuntimeInstallRow from "./RuntimeInstallRow.vue";

// Runtime installs one shared command made (`apt-get install a b c` records a, b and c), as one row: one answer for
// the batch, since that is how it was installed and how it is usually judged. Opening it lists the members as the
// single rows they are, each with its own verbs, for the one that is the exception.

const t = useT();

const { entries, canOperate, busy } = defineProps<{
    entries: readonly EnvironmentRecurring[];
    canOperate: boolean;
    busy: boolean;
}>();

const emit = defineEmits<{ decide: [tools: readonly string[], decision: `adopt` | `dismiss` | `restore`] }>();

const open = ref(false);
const first = computed(() => entries[0]!);
const names = computed(() => entries.map((entry) => entry.tool).join(`, `));
const kinds = computed(() => [...new Set(entries.map((entry) => entry.kind))].join(` + `));
const sessions = computed(() => Math.max(...entries.map((entry) => entry.sessions)));
const lastAt = computed(() => Math.max(...entries.map((entry) => entry.lastAt)));

// The batch speaks with one voice only where its members agree; otherwise each says its own when opened.
const advice = computed(() => {
    const [head, ...rest] = entries.map((entry) => entry.advice);
    return head !== undefined && rest.every((other) => other?.verdict === head.verdict && other.reason === head.reason && other.path === head.path)
        ? head
        : undefined;
});

// Every member dismissed reads as one dismissed batch, undone as one; otherwise the press dismisses whoever is left.
const declined = computed(() => entries.every((entry) => entry.declined === true));
const answer = (): void => {
    if (declined.value) {
        emit(`decide`, entries.map((entry) => entry.tool), `restore`);
        return;
    }
    open.value = false;
    emit(`decide`, entries.filter((entry) => entry.declined !== true).map((entry) => entry.tool), `dismiss`);
};
</script>

<template>
    <div data-runtime-install-batch :class="declined ? `opacity-70` : undefined">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1.5" :class="advice === undefined ? `pb-1.5` : undefined">
            <button
                type="button"
                :aria-expanded="open"
                class="group flex min-w-40 flex-1 items-center gap-2.5 rounded-sm py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary-500"
                @click="open = !open"
            >
                <BrandMark
                    plain
                    :size="18"
                    :name="first.tool"
                    :logo="runtimeInstallVisual(first.tool, first.kind).logo"
                    :icon="runtimeInstallVisual(first.tool, first.kind).icon"
                    :idle="declined"
                />
                <span class="flex min-w-0 flex-col">
                    <span v-tooltip.bottom.overflow="names" class="min-w-0 truncate text-sm font-medium text-content">{{ names }}</span>
                    <span class="truncate font-mono text-2xs tabular-nums text-subtle">
                        {{ kinds }} · {{ t(`sandbox.runtimeInstalls.installedTogether`, { count: entries.length }, entries.length) }} ·
                        {{ t(`sandbox.runtimeInstalls.sessions`, { count: sessions }, sessions) }} · {{ timeAgo(lastAt, { days: true }) }}
                    </span>
                </span>
                <Icon name="chevron-right" class="shrink-0 text-xs text-subtle transition group-hover:text-muted" :class="open ? `rotate-90` : ``" aria-hidden="true" />
            </button>
            <div class="ml-auto flex shrink-0 items-center gap-1">
                <Button
                    v-if="canOperate"
                    size="small"
                    tier="quiet"
                    :label="declined ? t(`sandbox.runtimeInstalls.undoAll`) : t(`sandbox.runtimeInstalls.dismissAll`)"
                    :disabled="busy"
                    @click="answer"
                />
            </div>
        </div>
        <RuntimeInstallAdvice v-if="advice !== undefined" :advice="advice" :sessions="sessions" :last-at="lastAt" class="pb-2 pl-7" />

        <!-- The members, indented to the name and ruled like the list they came out of. -->
        <div v-if="open" class="flex flex-col divide-y divide-line-subtle pb-1.5 pl-7">
            <RuntimeInstallRow
                v-for="entry in entries"
                :key="entry.tool"
                :entry="entry"
                :can-operate="canOperate"
                :busy="busy"
                :quiet="advice !== undefined"
                @decide="(decision) => emit(`decide`, [entry.tool], decision)"
            />
        </div>
    </div>
</template>
