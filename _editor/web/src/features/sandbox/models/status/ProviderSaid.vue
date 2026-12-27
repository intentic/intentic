<!-- The reason on file for an account or a key, whole, in the card behind the line that stands for it: set as a quote under
     the provider's mark. Nearly always the provider's own sentence, and the sandbox's where it gave none, so the label
     claims neither. -->
<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { useT } from "@intentic/ui/i18n";
import ProviderLogo from "../../../../parts/providers/ProviderLogo.vue";

defineProps<{ provider: AgentProvider; words: string; since?: string | undefined }>();

const t = useT();
</script>

<template>
    <div class="flex flex-col gap-1.5">
        <p class="m-0 flex items-center gap-1.5 text-2xs text-subtle">
            <ProviderLogo :provider="provider" class="shrink-0" />
            <span>{{ t(`sandbox.accountStatus.said`) }}</span>
            <span v-if="since" class="ml-auto tabular-nums">{{ since }}</span>
        </p>
        <blockquote class="m-0 border-l-2 border-line-strong pl-2.5 leading-relaxed text-muted wrap-anywhere">{{ words }}</blockquote>
    </div>
</template>
