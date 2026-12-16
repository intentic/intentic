<!-- Secrets before the inventory is read: the groups a sandbox in use shows, owed secrets first, then the one answer that
     stands for every row, then the owner's own, each row a key name ending in the disclosure chevron the real row draws
     by itself. One of the owner's rows carries a note, as one usually does. Drawn by the inventory's own wait and by the
     wait for the page's code (SandboxHub.vue), so the two cannot differ; the code's wait draws the strip above it too,
     inert, which the inventory's own wait has for real. -->
<script setup lang="ts">
import { RowGroup, SkeletonRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import GuardrailRowOutline from "../../../parts/sandbox/GuardrailRowOutline.vue";
import SecretsToolbar from "./SecretsToolbar.vue";

const { toolbar = true } = defineProps<{
    /** Whether the strip above the inventory is drawn as well: only while the page's own code is on its way. */
    toolbar?: boolean;
}>();

const t = useT();
</script>

<template>
    <div role="status" aria-busy="true" class="flex flex-col gap-6">
        <span class="sr-only">{{ t(`sandbox.sandboxSecrets.readingSandboxsSecrets`) }}</span>
        <SecretsToolbar v-if="toolbar" inert aria-hidden="true" filter query="" scope="all" />
        <RowGroup :label="t(`sandbox.words.needsAttention`)">
            <SkeletonRows :rows="2" description />
        </RowGroup>
        <RowGroup :label="t(`sandbox.sandboxSecrets.newHost.group`)">
            <GuardrailRowOutline use-case="secrets.newHost" :note="t(`sandbox.sandboxSecrets.newHost.note`)" />
        </RowGroup>
        <RowGroup :label="t(`sandbox.sandboxSecrets.secrets`)">
            <SkeletonRows :rows="4" />
            <SkeletonRows :rows="1" description />
        </RowGroup>
    </div>
</template>
