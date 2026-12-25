<script setup lang="ts">
import type { S2sDirectoryHit } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, FACE_SIZES, Icon, vTooltip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import DirectoryCardBody from "../../../parts/messages/DirectoryCardBody.vue";
import { problemWords, vouchLine } from "../../../models/messages/directory";

// ONE LISTED SANDBOX, a tile of the directory (DirectoryResults.vue): its face, its name and address, what it says of
// itself, and the one press for it. The daemon checked every one at its own address before it reached here, which is the
// normal case and so says nothing; one whose address did not answer leads its words with one warning line, unconfirmed
// and why. An own domain is a check beside the address, vouches a fact under the words. A contact already is one press
// from its conversation, so only a blocked one says so. A person's own is led by a larger portrait, since a person is
// who they are before what they do, and what a stranger may be granted there is left out while it is messages alone.

const props = defineProps<{
    hit: S2sDirectoryHit;
    /** The reader may send a request: a maintainer, as the daemon floors the handshake. */
    manages: boolean;
}>();
const emit = defineEmits<{ pick: []; open: [contact: string] }>();

const t = useT();
const card = computed(() => props.hit.card);
// Taking messages is what being listed means, so it is said only beside something more.
const offers = computed(() => (card.value.offers.some((offer) => offer !== `message`) ? card.value.offers : []));
</script>

<template>
    <article class="flex min-w-0 flex-col gap-2.5 rounded-xl bg-card p-3.5" :data-directory-hit="card.address" :data-confirmed="hit.confirmed">
        <header class="flex items-center gap-3">
            <Avatar :size="card.personal === true ? FACE_SIZES.card : FACE_SIZES.row" :name="card.name" :src="sandboxFace(card.fingerprint)" />
            <div class="min-w-0 flex-1">
                <h3 class="line-clamp-2 text-sm leading-snug font-medium wrap-anywhere text-content" v-tooltip.top.overflow="card.name">{{ card.name }}</h3>
                <p class="flex min-w-0 items-center gap-1 text-xs text-muted">
                    <Icon
                        v-if="hit.ownDomain"
                        name="check-circle"
                        class="size-3 shrink-0 text-success"
                        role="img"
                        :aria-label="t(`sandbox.messages.directory.ownDomain`)"
                        v-tooltip="t(`sandbox.messages.directory.ownDomain`)"
                        data-own-domain
                    />
                    <span class="min-w-0 truncate" v-tooltip.top.overflow="card.address">{{ card.address }}</span>
                </p>
            </div>
            <span v-if="hit.contact?.state === `blocked`" class="shrink-0 text-xs text-muted" data-directory-blocked>{{ t(`sandbox.messages.pair.blocked`) }}</span>
            <Button v-else-if="hit.contact" :label="t(`sandbox.messages.pair.open`)" size="small" tier="quiet" class="touch-target -mr-1.5 shrink-0" data-directory-open @click="emit(`open`, hit.contact.id)" />
            <Button v-else-if="manages" :label="t(`sandbox.messages.directory.add`)" size="small" tier="quiet" class="touch-target -mr-1.5 shrink-0" data-directory-add @click="emit(`pick`)" />
        </header>
        <p v-if="!hit.confirmed" class="flex items-start gap-1.5 text-xs" data-directory-problem>
            <Icon name="exclamation-triangle" class="size-3 shrink-0 text-warning" />
            <span class="min-w-0">
                <span class="font-medium text-warning">{{ t(`sandbox.messages.directory.unconfirmed`) }}</span>
                <span class="ml-1.5 text-muted" data-directory-why>{{ problemWords(hit) }}</span>
            </span>
        </p>
        <DirectoryCardBody :description="card.description" :keywords="card.keywords" :languages="card.languages" :offers="offers">
            <template v-if="vouchLine(hit)" #facts>
                <span data-directory-vouches>{{ vouchLine(hit) }}</span>
            </template>
        </DirectoryCardBody>
    </article>
</template>
