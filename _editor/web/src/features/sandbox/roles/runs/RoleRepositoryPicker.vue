<!-- Every repository a tick, for a role's checkout (RepositoryTicks.vue): its size beside it (flagged when it is large), and
     what one conversation's copy comes to underneath, moving with each tick. The first box is every repository, the ones
     added later included. The sizes are the Disk card's measurement, read when this opens. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import RepositoryTicks from "../../../../components/pick/RepositoryTicks.vue";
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

const split = computed(() => splitRepositories(repos, carried.value));
const copy = computed(() => copyBytes(split.value.held, bytes.value));
const large = (repo: string): boolean => (bytes.value.get(repo) ?? 0) >= LARGE_CHECKOUT;
</script>

<template>
    <RepositoryTicks
        :repos
        :held="split.held"
        :every="carried === undefined"
        :every-note="t(`sandbox.roleRunsOn.laterToo`)"
        @every="(on) => (carried = on ? undefined : [])"
        @set="(repo, on) => (carried = withRepository(repos, carried, repo, on))"
    >
        <template #note="{ repo }">
            <span
                v-if="bytes.has(repo)"
                class="flex shrink-0 items-center gap-1 text-2xs tabular-nums"
                :class="large(repo) ? `text-warning` : `text-subtle`"
            >
                <Icon v-if="large(repo)" name="exclamation-triangle" aria-hidden="true" />{{ formatBytes(bytes.get(repo) ?? 0) }}
            </span>
        </template>
        <template #foot>
            <!-- On a phone the sheet scrolls the whole list, so this holds its bottom edge, where a tick can be seen to move it. -->
            <p
                v-if="copy !== undefined"
                class="border-t border-line px-3 py-2 text-2xs text-muted max-md:sticky max-md:bottom-0 max-md:z-10 max-md:bg-card"
                role="status"
            >
                {{ t(`sandbox.roleForm.checkoutCost`, { bytes: formatBytes(copy) }) }}
            </p>
        </template>
    </RepositoryTicks>
</template>
