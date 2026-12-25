<script setup lang="ts">
import type { S2sDomainClaim } from "@intentic/sandbox-contract/schemas/s2s";
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { vouchFacts } from "../../../models/messages/attestations";
import { useAttestations } from "../../../models/messages/useMessages";
import { useOpenAdvanced } from "../../../parts/sandbox/pageDetail";
import { seekSetting } from "../../../workbench/hub/settingAnchor";

// WHAT ADVANCED HOLDS THAT WAITS ON THE READER, on Simple, where those groups stand on Advanced: a custom domain whose DNS
// record is not found, a vouch the identity no longer carries. One line each, in plain words, and a press opens Advanced
// at the group that settles it. With nothing owed it draws nothing, so Simple never names a domain or a vouch otherwise.

const { domains } = defineProps<{ domains: readonly S2sDomainClaim[] }>();

const t = useT();
const { attestations } = useAttestations(true);
const openAdvanced = useOpenAdvanced();

interface Owed {
    readonly key: string;
    readonly title: string;
    readonly line: string;
    /** The card on Advanced that settles it (messagesLevel.ts). */
    readonly card: `messages-domains` | `messages-vouches`;
}
const owed = computed((): readonly Owed[] => [
    ...domains
        .filter((claim) => !claim.verified)
        .map((claim): Owed => ({ key: `domain:${claim.domain}`, title: claim.domain, line: t(`sandbox.messages.owed.domain`), card: `messages-domains` })),
    ...attestations.value
        .filter((row) => !row.published)
        .map(
            (row): Owed => ({
                key: `vouch:${row.id}`,
                title: vouchFacts(row.attestation)?.issuer ?? t(`sandbox.messages.attestations.otherType`, { type: row.attestation.type }),
                line: t(`sandbox.messages.owed.vouch`),
                card: `messages-vouches`,
            }),
        ),
]);
const open = (item: Owed): void => {
    openAdvanced();
    void seekSetting(item.card);
};
</script>

<template>
    <RowGroup v-if="owed.length > 0" :label="t(`sandbox.words.needsAttention`)" data-messages-owed>
        <Row
            v-for="item in owed"
            :key="item.key"
            interactive
            header-button
            chevron
            :title="item.title"
            :data-owed="item.key"
            @click="open(item)"
            @header-click="open(item)"
        >
            <template #description><span class="text-warning">{{ item.line }}</span></template>
        </Row>
    </RowGroup>
</template>
