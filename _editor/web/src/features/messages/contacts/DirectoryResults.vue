<script setup lang="ts">
import type { S2sDirectoryHit } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, Icon, Notice, Row, RowGroup, RowNote, useDevice, vTooltip } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import DirectoryCardBody from "../../../parts/messages/DirectoryCardBody.vue";
import { listingServed, problemWords, useDirectorySearch, vouchLine } from "../../../models/messages/directory";
import ListingInvite from "./ListingInvite.vue";

// THE DIRECTORY'S CARDS in the add-contact pane (AddContact.vue), under the reader's own sandboxes: sandboxes that chose
// to be listed. With nothing typed yet (or a single letter) the most recently listed ones, who there is to connect with
// before the reader knows a name, headed by an invitation to list this sandbox too when it is not (ListingInvite.vue);
// with words, the cards they find by name, description or keyword. The daemon checked every one at its own address
// before it reached here, which is the normal case and so says nothing; one whose address did not answer leads its body
// with one warning line, unconfirmed and why, and one it contradicted is left out and only counted. An own domain is a
// check beside the address, vouches a fact under the words. A contact already is one press from its conversation, so
// only a blocked one says so. Add puts its address in the pane's field, which opens the same request a typed address
// does: nothing is sent until the person sends it.

const props = defineProps<{
    query: string;
    /** The reader may send a request: a maintainer, as the daemon floors the handshake. */
    manages: boolean;
}>();
const emit = defineEmits<{ pick: [address: string]; open: [contact: string] }>();

const t = useT();
// On a phone the body takes the card's whole width rather than starting under the name, where its words would wrap at
// every third one.
const { mobile } = useDevice();
const { settled, browsing, results, searching, error } = useDirectorySearch(() => props.query);
const failed = computed(() => (error.value === null ? undefined : noticeFrom(error.value, t(`sandbox.messages.directory.failed`))));
const hits = computed(() => results.value?.hits ?? []);
const dropped = computed(() => results.value?.dropped ?? 0);

const blocked = (hit: S2sDirectoryHit): boolean => hit.contact?.state === `blocked`;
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
            :indent="!mobile"
            :title="hit.card.name"
            :data-directory-hit="hit.card.address"
            :data-confirmed="hit.confirmed"
        >
            <template #lead="{ mark }">
                <Avatar :size="mark" :name="hit.card.name" :src="sandboxFace(hit.card.fingerprint)" />
            </template>
            <template #description>
                <span class="flex min-w-0 items-center gap-1">
                    <Icon
                        v-if="hit.ownDomain"
                        name="check-circle"
                        class="size-3 shrink-0 text-success"
                        role="img"
                        :aria-label="t(`sandbox.messages.directory.ownDomain`)"
                        v-tooltip="t(`sandbox.messages.directory.ownDomain`)"
                        data-own-domain
                    />
                    <span class="min-w-0 truncate">{{ hit.card.address }}</span>
                </span>
            </template>
            <template v-if="blocked(hit)" #meta>
                <span data-directory-blocked>{{ t(`sandbox.messages.pair.blocked`) }}</span>
            </template>
            <template #control>
                <Button
                    v-if="hit.contact !== undefined && hit.contact.state !== `blocked`"
                    :label="t(`sandbox.messages.pair.open`)"
                    size="small"
                    tier="quiet"
                    data-directory-open
                    @click="emit(`open`, hit.contact.id)"
                />
                <Button v-else-if="hit.contact === undefined && manages" :label="t(`sandbox.messages.directory.add`)" size="small" tier="quiet" data-directory-add @click="emit(`pick`, hit.card.address)" />
            </template>
            <template #below>
                <!-- Pulled up to its name and given the air below that a faced row's own padding leaves out, so each card reads as
                     one block, set apart from the next by more than its parts are from each other. -->
                <div class="-mt-1 flex flex-col gap-2 pb-2">
                    <p v-if="!hit.confirmed" class="flex items-start gap-1.5 text-xs" data-directory-problem>
                        <Icon name="exclamation-triangle" class="size-3 shrink-0 text-warning" />
                        <span class="min-w-0">
                            <span class="font-medium text-warning">{{ t(`sandbox.messages.directory.unconfirmed`) }}</span>
                            <span class="ml-1.5 text-muted" data-directory-why>{{ problemWords(hit) }}</span>
                        </span>
                    </p>
                    <DirectoryCardBody :description="hit.card.description" :keywords="hit.card.keywords" :languages="hit.card.languages" :offers="hit.card.offers">
                        <template v-if="vouchLine(hit)" #facts>
                            <span data-directory-vouches>{{ vouchLine(hit) }}</span>
                        </template>
                    </DirectoryCardBody>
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
