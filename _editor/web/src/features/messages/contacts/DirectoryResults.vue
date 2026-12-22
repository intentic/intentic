<script setup lang="ts">
import type { S2sDirectoryHit } from "@intentic/sandbox-contract/schemas/s2s";
import { Notice, RowNote, Section } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { directoryGroups, useDirectorySearch } from "../../../models/messages/directory";
import DirectoryTile from "./DirectoryTile.vue";

// WHOM THERE IS TO CONTACT, in the add-contact pane (AddContact.vue): the sandboxes that chose to be listed, people's own
// apart from projects and services, since looking for a person and looking for something to be done are two errands. With
// nothing typed yet (or a single letter) it is who there is to meet, which the platform picks across owners and gives
// both kinds in turn; with words, the cards they find by name, description or keyword. A group with nobody in it is not
// drawn. A sandbox of the reader's own that the pane already lists is not listed twice (`listed`). One the daemon found
// its address contradicts is left out and only counted. Add puts a card's address in the pane's field, which opens the
// same request a typed address does: nothing is sent until the person sends it.

const props = defineProps<{
    query: string;
    /** The reader may send a request: a maintainer, as the daemon floors the handshake. */
    manages: boolean;
    /** Addresses the pane lists already, above. */
    listed: ReadonlySet<string>;
}>();
const emit = defineEmits<{ pick: [hit: S2sDirectoryHit]; open: [contact: string] }>();

const t = useT();
const { settled, browsing, results, searching, error } = useDirectorySearch(() => props.query);
const failed = computed(() => (error.value === null ? undefined : noticeFrom(error.value, t(`sandbox.messages.directory.failed`))));
const groups = computed(() => directoryGroups((results.value?.hits ?? []).filter((hit) => !props.listed.has(hit.card.address)), browsing.value));
const dropped = computed(() => results.value?.dropped ?? 0);
</script>

<template>
    <div class="flex flex-col gap-6" :data-directory="browsing ? `browse` : `search`">
        <Notice v-if="failed" :of="failed" />
        <Section v-for="group in groups" :key="group.kind" :label="group.kind === `people` ? t(`sandbox.messages.directory.people`) : t(`sandbox.messages.directory.projects`)" :data-directory-group="group.kind">
            <div class="grid grid-cols-1 gap-2 @md:grid-cols-2 @3xl:grid-cols-3">
                <DirectoryTile v-for="hit in group.hits" :key="hit.card.address" :hit="hit" :manages="manages" @pick="emit(`pick`, hit)" @open="(id) => emit(`open`, id)" />
            </div>
        </Section>
        <Section v-if="groups.length === 0 && (searching || results)" :label="t(`sandbox.messages.directory.title`)">
            <RowNote v-if="searching" variant="empty">{{ t(`sandbox.messages.directory.searching`) }}</RowNote>
            <RowNote v-else variant="empty" data-directory-none>
                {{ browsing ? t(`sandbox.messages.directory.noneListed`) : t(`sandbox.messages.directory.noMatch`, { query: settled }) }}
            </RowNote>
        </Section>
        <RowNote v-if="dropped > 0" icon="exclamation-triangle" tone="warning" data-directory-dropped>{{ t(`sandbox.messages.directory.dropped`, { count: dropped }, dropped) }}</RowNote>
    </div>
</template>
