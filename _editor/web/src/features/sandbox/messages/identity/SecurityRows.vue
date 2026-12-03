<script setup lang="ts">
import type { S2sMe } from "@intentic/sandbox-contract/schemas/s2s";
import { Button, ConfirmDialog, InfoHint, Notice, Row, RowGroup, RowNote } from "@intentic/ui";
import { formatDate } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useTier } from "../../../../client/sandbox/useTier";
import Fingerprint from "../../../../parts/messages/Fingerprint.vue";
import { useMessagesApi } from "../../../../models/messages/messagesApi";
import RecoveryKey from "./RecoveryKey.vue";
import { useIdentityWrite } from "./useIdentityWrite";

// SECURITY: the key every message to and from this sandbox is signed and sealed with, and the recovery key that brings
// it back. The key reads as when it was made; its fingerprint, which a person compares aloud only when someone adds this
// sandbox and asks, is shown on request rather than leading the page. Rotate replaces the key (vouched for by the old one,
// every contact told). The recovery key is the owner's alone (RecoveryKey).

const props = defineProps<{ me: S2sMe }>();

const t = useT();
const api = useMessagesApi();
const { isOwner } = useTier();
const { busy, notice, run } = useIdentityWrite();

const made = computed(() => {
    const issued = props.me.document.issuedAt;
    return issued === undefined ? undefined : t(`sandbox.messages.identity.issued`, { date: formatDate(issued) });
});
const showing = ref(false);
const rotating = ref(false);
const rotate = async (): Promise<void> => {
    if (await run(`rotate`, () => api.rotate(), t(`sandbox.messages.identity.rotateFailed`))) {
        rotating.value = false;
    }
};
</script>

<template>
    <RowGroup :label="t(`sandbox.messages.security.title`)" data-security>
        <template #info>
            <InfoHint :label="t(`sandbox.messages.security.about`)">
                <span class="block text-xs text-content">{{ t(`sandbox.messages.security.aboutBody`) }}</span>
            </InfoHint>
        </template>

        <Row :title="t(`sandbox.messages.identity.key`)" :description="made" data-key>
            <template #control>
                <Button
                    :label="showing ? t(`sandbox.messages.identity.hideFingerprint`) : t(`sandbox.messages.identity.showFingerprint`)"
                    size="small"
                    tier="quiet"
                    :aria-expanded="showing"
                    data-show-fingerprint
                    @click="showing = !showing"
                />
                <Button :label="t(`sandbox.messages.identity.rotate`)" size="small" tier="boring" :disabled="busy !== undefined" @click="rotating = true" />
            </template>
            <template v-if="showing" #below>
                <div class="flex flex-col gap-2" data-own-fingerprint>
                    <p class="text-xs text-muted">{{ t(`sandbox.messages.identity.fingerprintHint`) }}</p>
                    <Fingerprint :fingerprint="me.document.fingerprint" size="lg" />
                </div>
            </template>
        </Row>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>

        <RecoveryKey v-if="isOwner" :me="me" />

        <ConfirmDialog
            :open="rotating"
            :header="t(`sandbox.messages.identity.rotateAsk`)"
            :description="t(`sandbox.messages.identity.rotateWhat`)"
            :confirm-label="t(`sandbox.messages.identity.rotate`)"
            confirm-icon="refresh"
            tone="warning"
            :loading="busy === `rotate`"
            @confirm="rotate"
            @cancel="rotating = false"
        />
    </RowGroup>
</template>
