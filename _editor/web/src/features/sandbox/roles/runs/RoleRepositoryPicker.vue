<!-- Every repository a tick, for a role's checkout: found by name past a screenful, its size beside it (flagged when it is
     large), and what one conversation's copy comes to underneath, moving with each tick. The first box is every
     repository, the ones added later included. The sizes are the Disk card's measurement, read when this opens. -->
<script setup lang="ts">
import { Checkbox, Icon, SearchBar } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { rpcQuery } from "../../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../../client/sandbox/useSandboxQuery";
import { useTier } from "../../../../client/sandbox/useTier";
import { copyBytes, LARGE_CHECKOUT, splitRepositories, withRepository } from "./repositoryChoice";

const t = useT();

const { repos } = defineProps<{ repos: readonly string[] }>();
const carried = defineModel<string[] | undefined>({ required: true });

// A maintainer's read, as the Disk card's is; for anyone else the list stands without sizes.
const { canShip } = useTier();
const { query: storage } = useSandboxQuery({ ...rpcQuery(`system.storage`, undefined, { unpersisted: true }), enabled: canShip, staleTime: 5 * 60_000 });
const bytes = computed<ReadonlyMap<string, number>>(() => new Map((storage.data.value?.repositoryCheckouts ?? []).map((repo) => [repo.repo, repo.bytes])));

// A list that fits the panel is read, not searched.
const SEARCHED = 8;
const words = ref(``);
const found = computed(() => {
    const needle = words.value.trim().toLowerCase();
    return needle === `` ? repos : repos.filter((repo) => repo.toLowerCase().includes(needle));
});

const split = computed(() => splitRepositories(repos, carried.value));
const held = computed(() => new Set(split.value.held));
const copy = computed(() => copyBytes(split.value.held, bytes.value));
const large = (repo: string): boolean => (bytes.value.get(repo) ?? 0) >= LARGE_CHECKOUT;

const setEvery = (on: unknown): void => {
    carried.value = on === true ? undefined : [];
};
const set = (repo: string, on: unknown): void => {
    carried.value = withRepository(repos, carried.value, repo, on === true);
};

const LINE = `ui-row-select flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-content max-md:min-h-11`;
</script>

<template>
    <div class="flex min-h-0 flex-col md:w-80">
        <SearchBar
            v-if="repos.length > SEARCHED"
            v-model="words"
            clearable
            :placeholder="t(`sandbox.roleRunsOn.findRepository`)"
            :aria-label="t(`sandbox.roleRunsOn.findRepository`)"
        />
        <div class="flex min-h-0 flex-col p-1">
            <label v-if="words.trim() === ``" :class="LINE">
                <Checkbox
                    binary
                    size="small"
                    :model-value="carried === undefined"
                    :indeterminate="carried !== undefined && split.held.length > 0"
                    @update:model-value="setEvery"
                />
                <span class="min-w-0 flex-1 truncate font-medium" data-select-title>{{ t(`sandbox.roleForm.everyRepository`) }}</span>
                <span class="shrink-0 text-2xs text-subtle">{{ t(`sandbox.roleRunsOn.laterToo`) }}</span>
            </label>
            <ul v-if="found.length > 0" class="flex min-h-0 flex-col overflow-y-auto border-t border-line-subtle pt-1 mt-1 md:max-h-72" :class="words.trim() !== `` && `border-t-0`">
                <li v-for="repo in found" :key="repo">
                    <label :class="LINE">
                        <Checkbox binary size="small" :model-value="held.has(repo)" @update:model-value="(on: unknown) => set(repo, on)" />
                        <span class="min-w-0 flex-1 truncate" v-tooltip.top.overflow="repo" data-select-title>{{ repo }}</span>
                        <span
                            v-if="bytes.has(repo)"
                            class="flex shrink-0 items-center gap-1 text-2xs tabular-nums"
                            :class="large(repo) ? `text-warning` : `text-subtle`"
                        >
                            <Icon v-if="large(repo)" name="exclamation-triangle" aria-hidden="true" />{{ formatBytes(bytes.get(repo) ?? 0) }}
                        </span>
                    </label>
                </li>
            </ul>
            <p v-else-if="repos.length > 0" class="px-2 py-3 text-center text-2xs text-subtle">{{ t(`ui.pickerPanel.noMatches`) }}</p>
        </div>
        <!-- On a phone the sheet scrolls the whole list, so this holds its bottom edge, where a tick can be seen to move it. -->
        <p v-if="copy !== undefined" class="border-t border-line px-3 py-2 text-2xs text-muted max-md:sticky max-md:bottom-0 max-md:z-10 max-md:bg-card" role="status">
            {{ t(`sandbox.roleForm.checkoutCost`, { bytes: formatBytes(copy) }) }}
        </p>
    </div>
</template>
