<!-- THE ENVELOPE, OPENED: what can be proven about one item, in the order a sceptic asks. First the verdict in one line,
     beside the face the card wears (the signing key's, which names the key in its three words), then each check that was run with its result, then the facts (what it is, its hash, who signed, what ties the name to
     the signer, who relayed it, when), then the two documents themselves: the source's own signed original, byte for
     byte, and the schema.org record the card was drawn from. "Verify again" runs the check once more on the stored
     original. -->
<script setup lang="ts">
import { Button, Code, formatDateTime, Icon, InfoTable, messageOr, Modal, Notice, SectionHeader } from "@intentic/extension-ui";
import { computed } from "vue";
import { t } from "../i18n.js";
import type { Item, Source } from "../wire";
import { domainOf, npubOf, present } from "./envelope";
import { identityHash, nameOfHash } from "@intentic/sandbox-contract/ids/key-face";
import SenderFace from "./SenderFace.vue";
import { useEnvelope, useVerify } from "./useFeed";

const { item, source, canWrite } = defineProps<{ item: Item; source: Source | undefined; canWrite: boolean }>();
const emit = defineEmits<{ updated: [item: Item] }>();
const open = defineModel<boolean>("open", { required: true });

// The whole envelope, original included; the feed's copy until it arrives.
const whole = useEnvelope(computed(() => (open.value ? item.id : undefined)));
const envelope = computed(() => whole.data.value ?? item);
const proof = computed(() => envelope.value.proof);
const verify = useVerify((next) => emit(`updated`, next));

const who = computed(() => {
    const binding = proof.value.binding;
    if (binding?.verified === true && binding.kind !== `key`) {
        return binding.kind === `handle` ? `@${binding.value}` : binding.value;
    }
    return proof.value.signer === undefined ? (source?.label ?? ``) : nameOfHash(identityHash(proof.value.signer));
});
const face = computed(() => present(envelope.value, source).face);
const VERDICT = {
    verified: { icon: `check-circle`, ink: `text-success` },
    failed: { icon: `exclamation-triangle`, ink: `text-danger` },
    pending: { icon: `clock`, ink: `text-muted` },
    unsigned: { icon: `globe`, ink: `text-muted` },
} as const;
const verdict = computed(() => VERDICT[proof.value.status]);
const verdictWords = computed(() => t(`proof.verdict.${proof.value.status}`, { who: who.value }));
const note = computed(() => {
    const { status, via, detail } = proof.value;
    if (status === `unsigned`) {
        return t(`proof.unsignedNote`, { host: via ?? domainOf(envelope.value.record.url) ?? source?.label ?? `` });
    }
    return status === `pending` ? t(`proof.pendingNote`) : detail;
});

const facts = computed<string[][]>(() => {
    const { record, id, fetchedAt } = envelope.value;
    const { signer, scheme, binding, via, checkedAt } = proof.value;
    const bound = binding === undefined ? undefined : `${t(`proof.binding.${binding.kind}`)}: ${binding.kind === `key` ? nameOfHash(identityHash(binding.value)) : binding.value}${binding.level === undefined ? `` : ` · ${t(`proof.level`, { level: binding.level })}`}${binding.verified ? `` : ` (${t(`proof.claimed`)})`}`;
    const rows: (readonly [string, string | undefined])[] = [
        [t(`envelope.type`), `${t(`envelope.types.${record[`@type`]}`)} · ${record[`@type`]}`],
        [t(`envelope.hash`), id],
        // A Nostr key as its npub, the form people recognise it by; any other signer as it was given.
        [t(`envelope.signer`), signer === undefined ? undefined : (npubOf(signer) ?? signer)],
        [t(`envelope.scheme`), t(`proof.scheme.${scheme}`)],
        [t(`envelope.binding`), bound],
        [t(`envelope.via`), via],
        [t(`envelope.source`), source?.label],
        [t(`envelope.published`), record.datePublished === undefined ? undefined : formatDateTime(Date.parse(record.datePublished))],
        [t(`envelope.read`), formatDateTime(fetchedAt)],
        [t(`envelope.checked`), checkedAt === undefined ? undefined : formatDateTime(checkedAt)],
        [t(`envelope.original`), record.url ?? envelope.value.nativeUrl],
    ];
    return rows.filter((row): row is readonly [string, string] => row[1] !== undefined && row[1] !== ``).map(([label, value]) => [label, value]);
});

const originalJson = computed(() => (envelope.value.original === undefined ? undefined : JSON.stringify(envelope.value.original, null, 2)));
const recordJson = computed(() => JSON.stringify(envelope.value.record, null, 2));
</script>

<template>
    <Modal v-model:open="open" size="lg" :header="t(`envelope.title`)">
        <div class="flex flex-col gap-5">
            <div class="flex items-start gap-3">
                <SenderFace :face :size="40" />
                <div class="min-w-0">
                    <p class="flex items-center gap-1.5 text-base font-semibold text-content"><Icon :name="verdict.icon" class="shrink-0" :class="verdict.ink" />{{ verdictWords }}</p>
                    <p v-if="note" class="mt-0.5 text-sm text-muted">{{ note }}</p>
                </div>
            </div>

            <section v-if="proof.checks.length > 0" class="flex flex-col gap-1.5">
                <SectionHeader :label="t(`envelope.checks`)" :heading="3" density="dense" />
                <ul class="flex flex-col gap-1">
                    <li v-for="(check, index) in proof.checks" :key="index" class="flex min-w-0 items-baseline gap-2 text-sm">
                        <Icon :name="check.ok ? `check` : `times-circle`" class="shrink-0" :class="check.ok ? `text-success` : `text-danger`" />
                        <span class="shrink-0 text-content">{{ t(`proof.check.${check.check}`) }}</span>
                        <span v-if="check.value" v-tooltip.overflow="check.value" class="min-w-0 truncate font-mono text-2xs text-muted">{{ check.value }}</span>
                    </li>
                </ul>
            </section>

            <section class="flex flex-col gap-1.5">
                <SectionHeader :label="t(`envelope.facts`)" :heading="3" density="dense" />
                <InfoTable :rows="facts" class="break-all" />
            </section>

            <Code v-if="originalJson !== undefined" :code="originalJson" lang="json" :label="t(`envelope.signedOriginal`)" copyable :clamp-lines="8" />
            <p v-else class="text-xs text-muted">{{ t(`envelope.noOriginal`) }}</p>
            <Code :code="recordJson" lang="json" :label="t(`envelope.record`)" copyable :clamp-lines="8" />

            <Notice v-if="verify.error.value !== null" :of="{ tone: `danger`, title: t(`envelope.verifyFailed`), detail: messageOr(verify.error.value, ``) }" />
        </div>
        <template v-if="canWrite && proof.scheme !== `https`" #footer>
            <Button :label="t(`envelope.verify`)" tier="boring" :loading="verify.isPending.value" @click="verify.mutate(item.id)">
                <template #icon><Icon name="refresh" /></template>
            </Button>
        </template>
    </Modal>
</template>
