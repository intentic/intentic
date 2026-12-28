<!-- Secrets' strip above its inventory: the filter with its scope, then the page's two presses. None of it depends on what
     the inventory says but the scope's counts, so it is drawn by the page itself (SandboxSecrets.vue) and, inert, by the
     wait for the page's code (SecretsOutline.vue): the same strip in both. -->
<script setup lang="ts">
import { Button, FilterBar, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import type { SecretScope } from "./secretRows";

const { filter, counts = undefined, adding = false } = defineProps<{
    /** Whether the filter is offered: while the inventory is read, and once it is long enough to need one. */
    filter: boolean;
    /** The scope's counts, once the inventory has answered. */
    counts?: { readonly all: number; readonly missing: number; readonly unused: number };
    /** A new secret is being named, so Add is held. */
    adding?: boolean;
}>();
const query = defineModel<string>("query", { required: true });
const scope = defineModel<SecretScope>("scope", { required: true });
const emit = defineEmits<{ add: [] }>();

const t = useT();
const scopeOptions = computed(() => [
    { label: t(`sandbox.words.all`), value: `all` as const, badge: counts?.all },
    { label: t(`sandbox.sandboxSecrets.missing`), value: `missing` as const, badge: counts?.missing, tone: `warning` as const },
    // Holding a value nobody has spent in a month: what a tidy-up starts from.
    { label: t(`sandbox.sandboxSecrets.unused`), value: `unused` as const, badge: counts?.unused },
]);
</script>

<template>
    <!-- Filter and scope narrow everything below as one control; the page's actions sit beside it, so adding a secret
         needs no section of its own while there is nothing in it yet. -->
    <div data-setting="secrets-add" class="flex flex-wrap items-center justify-end gap-2">
        <!-- 18rem before the presses beside it go to a line of their own: `flex-1` alone has no width to wrap at, so on a
             phone the field was squeezed to a single letter of what was typed rather than the buttons moving down. -->
        <FilterBar v-if="filter" v-model="query" :placeholder="t(`sandbox.sandboxSecrets.keyAccountWhatUses`)" class="min-w-[min(100%,18rem)] flex-1">
            <template #controls><SegmentedControl v-model="scope" :options="scopeOptions" /></template>
        </FilterBar>
        <Button :label="t(`sandbox.sandboxSecrets.addSecret`)" size="small" tier="boring" :disabled="adding" @click="emit(`add`)">
            <template #icon><Icon name="plus" /></template>
        </Button>
        <Button :as="RouterLink" :to="here(page.capabilities())" :label="t(`sandbox.sandboxSecrets.manageCapabilities`)" size="small" tier="boring" />
    </div>
</template>
