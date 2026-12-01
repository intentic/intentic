<script setup lang="ts">
import type { S2sCardOffer } from "@intentic/sandbox-contract/schemas/s2s";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { grantWord } from "../../models/messages/grantWords";

// WHAT A DIRECTORY CARD SAYS under its name and address: the sandbox's description in its own words (line breaks kept,
// folded to three lines), the keywords it is found by, the languages it answers in and what it may grant a stranger it
// accepts. The same body under a search hit (DirectoryResults) and in the Identity section's preview of this sandbox's
// own card (ListingRows), so the owner sees what a searcher will.

const props = defineProps<{
    description: string;
    keywords: readonly string[];
    languages: readonly string[];
    offers?: readonly S2sCardOffer[];
}>();

const t = useT();
const offered = computed(() => (props.offers === undefined || props.offers.length === 0 ? undefined : props.offers.map(grantWord).join(`, `)));
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1.5" data-card-body>
        <p v-if="description.trim() !== ``" class="line-clamp-3 whitespace-pre-line text-sm text-content" data-card-description>{{ description }}</p>
        <div v-if="keywords.length > 0 || languages.length > 0" class="flex flex-wrap items-center gap-1" data-card-tags>
            <span v-for="keyword in keywords" :key="`k:${keyword}`" class="rounded-full bg-line-subtle px-2 py-0.5 text-2xs text-content" data-card-keyword>{{ keyword }}</span>
            <span
                v-for="language in languages"
                :key="`l:${language}`"
                class="rounded-full border border-line-subtle px-2 py-0.5 font-mono text-2xs uppercase text-muted"
                :title="t(`sandbox.messages.directory.language`)"
                data-card-language
                >{{ language }}</span
            >
        </div>
        <p v-if="offered" class="text-xs text-muted">{{ t(`sandbox.messages.directory.offers`, { offers: offered }) }}</p>
    </div>
</template>
