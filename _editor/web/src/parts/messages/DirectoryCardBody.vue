<script setup lang="ts">
import type { S2sCardOffer } from "@intentic/sandbox-contract/schemas/s2s";
import { Icon, vTooltip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { languageName } from "../../models/messages/directory";
import { GRANT_ICONS, grantWord } from "../../models/messages/grantWords";

// WHAT A DIRECTORY CARD SAYS under its name and address: the sandbox's description in its own words (line breaks kept,
// folded to three lines), the keywords it is found by, the languages it answers in and what it may grant a stranger it
// accepts. The body under a search hit (DirectoryResults); this sandbox's own card is its Profile in Settings ▸ Messages,
// edited where it is read (ProfileCard). What it offers is drawn with each grant's own glyph,
// the one the owner ticked it by (GrantFace), and a language code names its language on hover.

defineProps<{
    description: string;
    keywords: readonly string[];
    languages: readonly string[];
    offers?: readonly S2sCardOffer[];
}>();

const t = useT();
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
                v-tooltip="languageName(language)"
                data-card-language
                >{{ language }}</span
            >
        </div>
        <div v-if="offers && offers.length > 0" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted" data-card-offers>
            <span>{{ t(`sandbox.messages.directory.offers`) }}</span>
            <span v-for="offer in offers" :key="offer" class="inline-flex items-center gap-1 text-content" :data-card-offer="offer">
                <Icon :name="GRANT_ICONS[offer]" class="size-3 text-muted" />{{ grantWord(offer) }}
            </span>
        </div>
    </div>
</template>
