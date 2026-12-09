<script setup lang="ts">
import type { S2sDirectoryHit } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, Notice, Row, RowGroup, RowNote, StatusBadge } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import DirectoryCardBody from "../../../parts/messages/DirectoryCardBody.vue";
import { listingServed, useDirectorySearch, vouchLine } from "../../../models/messages/directory";
import ListingInvite from "./ListingInvite.vue";

// THE DIRECTORY'S CARDS in the add-contact pane (AddContact.vue), under the reader's own sandboxes: sandboxes that chose
// to be listed. With nothing typed yet (or a single letter) the most recently listed ones, who there is to connect with
// before the reader knows a name, headed by an invitation to list this sandbox too when it is not (ListingInvite.vue);
// with words, the cards they find by name, description or keyword. The daemon checked every one at its own address
// before it reached here; one whose address did not answer is shown unconfirmed, with why, and one it contradicted is
// left out and only counted. Own domain and vouches are trust hints beside it. Add puts its address in the pane's
// field, which opens the same request a typed address does: nothing is sent until the person sends it.

const props = defineProps<{
    query: string;
    /** The reader may send a request: a maintainer, as the daemon floors the handshake. */
    manages: boolean;
}>();
const emit = defineEmits<{ pick: [address: string]; open: [contact: string] }>();

const t = useT();
const { settled, browsing, results, searching, error } = useDirectorySearch(() => props.query);
const failed = computed(() => (error.value === null ? undefined : noticeFrom(error.value, t(`sandbox.messages.directory.failed`))));
const hits = computed(() => results.value?.hits ?? []);
const dropped = computed(() => results.value?.dropped ?? 0);

const contactLine = (hit: S2sDirectoryHit): string | undefined =>
    hit.contact === undefined ? undefined : hit.contact.state === `blocked` ? t(`sandbox.messages.pair.blocked`) : t(`sandbox.messages.pair.already`);
</script>

<template>
    <RowGroup :label="browsing ? t(`sandbox.messages.directory.recent`) : t(`sandbox.messages.directory.title`)" :data-directory="browsing ? `recent` : `search`">
        <template v-if="failed" #lead>
            <Notice :of="failed" />
        </template>
        <ListingInvite v-if="browsing && manages && listingServed()" />
        <Row
            v-for="hit in hits"
            :key="hit.card.address"
            lead="face"
            indent
            :title="hit.card.name"
            :description="hit.card.address"
            :data-directory-hit="hit.card.address"
            :data-confirmed="hit.confirmed"
        >
            <template #lead="{ mark }">
                <Avatar :size="mark" :name="hit.card.name" :src="sandboxFace(hit.card.fingerprint)" />
            </template>
            <template #meta>
                <StatusBadge
                    :variant="hit.confirmed ? `success` : `warning`"
                    :label="hit.confirmed ? t(`sandbox.messages.directory.confirmed`) : t(`sandbox.messages.directory.unconfirmed`)"
                    size="xs"
                    dot
                />
                <StatusBadge v-if="hit.ownDomain" variant="info" :label="t(`sandbox.messages.directory.ownDomain`)" size="xs" data-own-domain />
            </template>
            <template #control>
                <Button
                    v-if="hit.contact !== undefined && hit.contact.state !== `blocked`"
                    :label="t(`sandbox.messages.pair.open`)"
                    size="small"
                    tier="quiet"
                    @click="emit(`open`, hit.contact.id)"
                />
                <Button v-else-if="hit.contact === undefined && manages" :label="t(`sandbox.messages.directory.add`)" size="small" tier="quiet" data-directory-add @click="emit(`pick`, hit.card.address)" />
            </template>
            <template #below>
                <div class="flex flex-col gap-1.5">
                    <DirectoryCardBody :description="hit.card.description" :keywords="hit.card.keywords" :languages="hit.card.languages" :offers="hit.card.offers" />
                    <p v-if="!hit.confirmed" class="text-xs text-warning" data-directory-problem>
                        {{ hit.problem ?? t(`sandbox.messages.directory.unconfirmedWhy`) }}
                    </p>
                    <p v-if="vouchLine(hit) || contactLine(hit)" class="text-xs text-muted">
                        {{ [vouchLine(hit), contactLine(hit)].filter(Boolean).join(` · `) }}
                    </p>
                </div>
            </template>
        </Row>
        <RowNote v-if="searching && hits.length === 0" variant="empty">{{ t(`sandbox.messages.directory.searching`) }}</RowNote>
        <RowNote v-else-if="results && hits.length === 0" variant="empty" data-directory-none>
            {{ browsing ? t(`sandbox.messages.directory.noneListed`) : t(`sandbox.messages.directory.noMatch`, { query: settled }) }}
        </RowNote>
        <RowNote v-if="dropped > 0" icon="exclamation-triangle" tone="warning" data-directory-dropped>{{ t(`sandbox.messages.directory.dropped`, { count: dropped }, dropped) }}</RowNote>
    </RowGroup>
</template>
