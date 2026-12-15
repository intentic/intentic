<script setup lang="ts">
import type { S2sCardOffer } from "@intentic/sandbox-contract/schemas/s2s";
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { languageName } from "../../models/messages/directory";
import { GRANT_ICONS, grantWord } from "../../models/messages/grantWords";

// WHAT A DIRECTORY CARD SAYS under its name and address, read as the sandbox introducing itself: its description in its
// own words (line breaks kept, folded to three lines) directly under the name, the keywords it is found by as quiet tags,
// then one line of facts, each a muted label over plain values so where one ends reads at a glance: what it may grant a
// stranger it accepts, each grant with the glyph the owner ticked it by (GrantFace), the languages it answers in by their
// names in the reader's language, and whatever the caller adds (`#facts`: the trust hints). The
// body under a search hit (DirectoryResults); this sandbox's own card is its Profile in Settings ▸ Messages, edited where
// it is read (ProfileCard).

defineProps<{
    description: string;
    keywords: readonly string[];
    languages: readonly string[];
    offers?: readonly S2sCardOffer[];
}>();

const t = useT();
</script>

<template>
    <div class="flex min-w-0 flex-col gap-2" data-card-body>
        <p v-if="description.trim() !== ``" class="line-clamp-3 whitespace-pre-line text-sm leading-snug text-content" data-card-description>{{ description }}</p>
        <div v-if="keywords.length > 0" class="flex flex-wrap gap-1" data-card-tags>
            <span v-for="keyword in keywords" :key="keyword" class="rounded-md bg-line-subtle px-1.5 py-0.5 text-2xs leading-none text-muted" data-card-keyword>{{ keyword }}</span>
        </div>
        <div v-if="(offers && offers.length > 0) || languages.length > 0 || $slots[`facts`]" class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted" data-card-facts>
            <span v-if="offers && offers.length > 0" class="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1" data-card-offers>
                <span class="text-subtle">{{ t(`sandbox.messages.directory.offers`) }}</span>
                <span v-for="offer in offers" :key="offer" class="inline-flex items-center gap-1" :data-card-offer="offer">
                    <Icon :name="GRANT_ICONS[offer]" class="size-3 text-subtle" />{{ grantWord(offer) }}
                </span>
            </span>
            <span v-if="languages.length > 0" class="inline-flex flex-wrap items-center gap-x-2.5" data-card-languages>
                <span class="text-subtle">{{ t(`sandbox.messages.directory.languages`) }}</span>
                <span>
                    <template v-for="(language, index) in languages" :key="language"
                        ><span :data-card-language="language">{{ languageName(language) }}</span
                        ><template v-if="index < languages.length - 1">, </template></template
                    >
                </span>
            </span>
            <slot name="facts" />
        </div>
    </div>
</template>
